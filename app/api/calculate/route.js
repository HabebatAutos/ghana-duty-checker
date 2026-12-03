import Anthropic from '@anthropic-ai/sdk'
import { checkEligibility } from '@/lib/dutyCalculator'
import { get, set, TTL } from '@/lib/cache'
import { supabaseAdmin } from '@/lib/supabase'
import { fetchAllRates, getRateForOrigin } from '@/lib/fx'
import fs from 'fs/promises'
import path from 'path'
import { PRESET_DATA } from '@/app/components/presets-data'

// Import Duty rate by 6-digit WCO HS Code subheading. Replaces the
// previous flat 10% assumption, which was verified wrong: real ICUMS
// transaction records show duty varies by vehicle/engine classification —
// as low as 5% for small-engine passenger cars, up to 20% for hybrids and
// large-engine vehicles. Every rate below was cross-checked against real
// ICUMS tax-list records before being added (see project history); this
// is treated as best-current-knowledge, not permanently final — update
// here if a future ICUMS sample shows a different rate for a given code.
//
// Codes are 6 digits (e.g. "870323"): the first 6 digits of the full HS
// Code determine the tariff classification. Anything after that (e.g. the
// trailing "2000" in "8703232000") is a Ghana-specific statistical/used-
// vs-new suffix that doesn't change the applicable rate.
const HS_CODE_DUTY_RATES = {
  // Heavy equipment (forklifts, excavators, etc.)
  '842710': 0.05, '842720': 0.05, '842790': 0.05, '842890': 0.05,
  '842951': 0.05, '842952': 0.05, '842959': 0.05,
  // Tractors / agricultural & works trucks
  '870120': 0.05, '870121': 0.05, '870122': 0.05, '870191': 0.05,
  // Buses / minibuses
  '870210': 0.05, '870220': 0.05, '870230': 0.05, '870240': 0.05, '870290': 0.05,
  // Passenger cars (8703.xx) — the core of the product
  '870310': 0.20, // hybrid/other special drive variant
  '870321': 0.05, // petrol ≤1000cc
  '870322': 0.10, // petrol 1001-1500cc
  '870323': 0.10, // petrol 1501-3000cc
  '870324': 0.20, // petrol >3000cc
  '870331': 0.05, // diesel ≤1500cc
  '870332': 0.10, // diesel mid band
  '870333': 0.20, // diesel large band
  '870340': 0.20, // hybrid
  '870350': 0.10, // hybrid/plug-in variant
  '870360': 0.20, // hybrid/EV-adjacent variant
  '870370': 0.10, // hybrid variant
  '870380': 0.20, // EV-adjacent classification (0% EV incentive, if applicable, is handled separately — see resolveDutyRate)
  '870390': 0.10, // other/unclassified passenger vehicle
  // Trucks / pickups (8704.xx)
  '870421': 0.05, '870422': 0.05, '870423': 0.05,
  '870431': 0.05, '870432': 0.05,
  '870441': 0.05, '870442': 0.05,
  '870451': 0.05, '870452': 0.05,
  '870460': 0.05, '870490': 0.05,
  // Special-purpose trucks (cranes, drilling, etc.)
  '870510': 0.05, '870540': 0.05, '870590': 0.05,
  // Motorcycles
  '871110': 0.20, '871120': 0.20, '871130': 0.20,
  '871140': 0.20, '871150': 0.20, '871190': 0.20,
  // Construction/works vehicles
  '871640': 0.05,
  // Boats
  '890399': 0.20,
};

// Used when a vehicle's HS Code is missing, unrecognized, or belongs to a
// classification not yet in the table above. 10% was the site's safe
// interim flat rate while the tiered table above was being verified
// against real ICUMS data — kept as the fallback so an unverified/unknown
// vehicle gets the same protective middle estimate it was already getting,
// rather than silently defaulting to either extreme (5% or 20%).
const DEFAULT_DUTY_RATE = 0.10;

// Age-based depreciation bands, replacing the previous flat/coarse
// 0% / 30% / 50% assumption. Verified against live ICUMS/Unipass output
// (Aug 2026 Corolla sample: a ~4-year-old vehicle showed 40% depreciation,
// not 30%) and cross-checked against GRA's published schedule:
//   < 6 months            : 0%
//   6 months  - 1.5 years : 15%
//   1.5 years - 2.5 years : 30%
//   2.5 years - 5 years   : 40%
//   5+ years              : 50% (ceiling — separate over-age CIF penalty
//                                 handles vehicles past 10 years, see
//                                 overagePenaltyRate below)
// These are step bands, not a continuous taper — a vehicle crosses
// straight from one rate to the next at each boundary.
const DEPRECIATION_BANDS = [
  { maxYears: 0.5, rate: 0 },
  { maxYears: 1.5, rate: 0.15 },
  { maxYears: 2.5, rate: 0.30 },
  { maxYears: 5,   rate: 0.40 },
  { maxYears: Infinity, rate: 0.50 },
];

// Resolves the depreciation rate for a vehicle. Two modes:
//
// 1. actualBuildDate supplied (e.g. from a VIN door-jamb sticker, dealer
//    invoice, or listing like "07/25") -- use it directly. This is the
//    only way to actually resolve the ambiguity described below, since it
//    doesn't infer anything: the user is reporting a fact.
// 2. No actualBuildDate -- fall back to assuming manufacture at mid-year
//    (July 1) of the stated model year. This is a genuine guess, not a
//    verified figure.
//
// Why we no longer try to be clever about mode 2 for recent model years:
// we tried flooring the resulting 0% band to 15% on the theory that
// "current model year" vehicles are usually already 6+ months old by the
// time they're assessed (confirmed on a real 2026 Honda CR-V: GRA showed
// 15%, not 0%). That floor was reverted after a second real record -- a
// 2026 Honda Civic Sport Touring, same model year, same CA origin,
// assessed weeks apart from the CR-V -- came back at a confirmed exact 0%
// from GRA (and its VIN sticker separately confirmed a July 2025 build,
// proving real build dates for the same model year and trim genuinely
// spread across a 12-18 month window). There is no safe default in either
// direction from year alone, so mode 2 no longer guesses which side to
// lean on: the ageConfidence flag marks the result 'uncertain' whenever
// it lands on the 0% band without a confirmed date, so callers can
// disclose that instead of presenting it as settled.
function resolveDepreciationRate(manufactureYear, actualBuildDate = null) {
  const now = new Date();
  let manufactureDate;
  let confirmed = false;

  if (actualBuildDate) {
    const parsed = new Date(actualBuildDate);
    if (!isNaN(parsed.getTime())) {
      manufactureDate = parsed;
      confirmed = true;
    }
  }

  if (!confirmed) {
    manufactureDate = new Date(parseInt(manufactureYear), 6, 1); // July 1 of stated model year
  }

  const ageInYears = (now - manufactureDate) / (1000 * 60 * 60 * 24 * 365.25);
  const band = DEPRECIATION_BANDS.find(b => ageInYears < b.maxYears) || DEPRECIATION_BANDS[DEPRECIATION_BANDS.length - 1];

  const ageConfidence = confirmed ? 'confirmed' : (band.rate === 0 ? 'uncertain' : 'assumed');

  return { rate: band.rate, ageInYears, ageConfidence };
}

// Normalizes a raw HS Code (any punctuation/spacing) down to its 6-digit
// WCO subheading, then resolves the Import Duty rate to apply. Returns
// both the rate and the resolved code so the result payload can show
// exactly which classification/rate was used, for transparency and for
// spot-checking future calculations against ICUMS.
function resolveDutyRate(rawHsCode) {
  const digitsOnly = String(rawHsCode || '').replace(/[^0-9]/g, '');
  const subheading = digitsOnly.length >= 6 ? digitsOnly.slice(0, 6) : '';
  if (subheading && HS_CODE_DUTY_RATES[subheading] !== undefined) {
    return { rate: HS_CODE_DUTY_RATES[subheading], resolvedCode: subheading, matched: true };
  }
  return { rate: DEFAULT_DUTY_RATE, resolvedCode: subheading || null, matched: false };
}

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || 'mock-key' })

const MSRP_PROMPT = `You are an expert vehicle valuation assistant specializing in international automotive markets.
Your task is to provide a comprehensive list of standard factory trim packages and model variations for a specified vehicle model year, with accurate original manufacturer suggested retail prices in the requested market's currency.

Return ONLY a valid JSON array of objects. Do not wrap the response in markdown code blocks or include conversational text.

Each object in the array MUST use exactly these keys:
- "trim": string, the trim level name (e.g. "E 300", "E 300 AMG Line")
- "price": number, the numeric MSRP as it would have been priced new, with no currency symbols, commas, or text
- "currency": string, the 3-letter ISO currency code (e.g. "EUR", "USD")
- "engine": string, engine description (e.g. "2.0L 4-cyl Gasoline")
- "body_style": string, body style (e.g. "Sedan")
- "fuel_type": string, fuel type (e.g. "Gasoline", "Diesel", "Hybrid")

Prices must reflect realistic, differentiated market pricing per trim level, not a single repeated estimate across all trims. Use your best knowledge of actual manufacturer pricing for that model year and market.`;

const MARKET_CONFIG = {
  'USA':          { currency: 'USD', code: 'US' },
  'US':           { currency: 'USD', code: 'US' },
  'Canada':       { currency: 'CAD', code: 'CA' },
  'CA':           { currency: 'CAD', code: 'CA' },
  'UAE':          { currency: 'AED', code: 'AE' },
  'AE':           { currency: 'AED', code: 'AE' },
  'Japan':        { currency: 'JPY', code: 'JP' },
  'JP':           { currency: 'JPY', code: 'JP' },
  'China':        { currency: 'CNY', code: 'CN' },
  'CN':           { currency: 'CNY', code: 'CN' },
  'Germany':      { currency: 'EUR', code: 'DE' },
  'DE':           { currency: 'EUR', code: 'DE' },
  'Belgium':      { currency: 'EUR', code: 'BE' },
  'BE':           { currency: 'EUR', code: 'BE' },
  'Netherlands':  { currency: 'EUR', code: 'NL' },
  'NL':           { currency: 'EUR', code: 'NL' },
  'UK':           { currency: 'GBP', code: 'GB' },
  'GB':           { currency: 'GBP', code: 'GB' },
  'South Korea':  { currency: 'KRW', code: 'KR' },
  'Korea':        { currency: 'KRW', code: 'KR' },
  'KR':           { currency: 'KRW', code: 'KR' },
};

const SANITY = {
  USD: { min: 3000,    max: 500000    },
  CAD: { min: 3000,    max: 500000    },
  AED: { min: 10000,   max: 2000000   },
  JPY: { min: 300000,  max: 50000000  },
  CNY: { min: 30000,   max: 5000000   },
  EUR: { min: 3000,    max: 400000    },
  GBP: { min: 3000,    max: 400000    },
  KRW: { min: 5000000, max: 500000000 },
};

// Helper to normalize country names and codes into clean 2-letter ISO codes
function normalizeOriginCode(rawVal) {
  if (!rawVal) return '';
  const str = String(rawVal).trim().toUpperCase();
  if (str === 'CN' || str === 'CHINA') return 'CN';
  if (str === 'US' || str === 'USA' || str === 'UNITED STATES') return 'US';
  if (str === 'CA' || str === 'CANADA') return 'CA';
  if (str === 'JP' || str === 'JAPAN') return 'JP';
  if (str === 'KR' || str === 'KOREA' || str === 'SOUTH KOREA') return 'KR';
  if (str === 'AE' || str === 'UAE' || str === 'UNITED ARAB EMIRATES') return 'AE';
  if (str === 'DE' || str === 'GERMANY') return 'DE';
  if (str === 'BE' || str === 'BELGIUM') return 'BE';
  if (str === 'NL' || str === 'NETHERLANDS') return 'NL';
  if (str === 'GB' || str === 'UK' || str === 'UNITED KINGDOM') return 'GB';
  if (str === 'ES' || str === 'SPAIN') return 'ES';
  if (str === 'MX' || str === 'MEXICO') return 'MX';
  return str;
}

// Preset Filename Registry
const PRESET_FILENAME_MAP = {
  // --- NEW TOYOTA DATASETS ---
  'toyota-aqua': 'toyota_aqua.json',
  'toyotaaqua': 'toyota_aqua.json',
  'toyota-auris': 'toyota_auris.json',
  'toyotaauris': 'toyota_auris.json',
  'toyota-prius': 'toyota_prius.json',
  'toyotaprius': 'toyota_prius.json',
  'toyota-verso': 'toyota_verso.json',
  'toyotaverso': 'toyota_verso.json',
  'toyota-avanza': 'toyota_avanza.json',
  'toyotaavanza': 'toyota_avanza.json',
  'toyota-pickup': 'toyota_pickup.json',
  'toyotapickup': 'toyota_pickup.json',
  'toyota-hilux': 'toyota_pickup.json',
  'toyotahilux': 'toyota_pickup.json',
  'toyota-alphard': 'toyota_alphard.json',
  'toyotaalphard': 'toyota_alphard.json',

  // --- NEW VOLKSWAGEN DATASETS ---
  'volkswagen-touareg': 'volkswagen_touareg.json',
  'volkwagentouareg': 'volkswagen_touareg.json',
  'vw-touareg': 'volkswagen_touareg.json',
  'vwtouareg': 'volkswagen_touareg.json',
  'volkswagen-tiguan': 'volkswagen_tiguan.json',
  'volkwagentiguan': 'volkswagen_tiguan.json',
  'vw-tiguan': 'volkswagen_tiguan.json',
  'vwtiguan': 'volkswagen_tiguan.json',
  'volkswagen-golf': 'volkswagen_golf.json',
  'volkwagengolf': 'volkswagen_golf.json',
  'vw-golf': 'volkswagen_golf.json',
  'vwgolf': 'volkswagen_golf.json',
  'volkswagen-jetta': 'volkswagen_jetta.json',
  'volkwagenjetta': 'volkswagen_jetta.json',
  'vw-jetta': 'volkswagen_jetta.json',
  'vwjetta': 'volkswagen_jetta.json',

  // --- EXISTING DATASETS ---
  'acura-mdx': 'acura_mdx.json',
  'acura-rdx': 'acura_rdx.json',
  'acura-tlx': 'acura_tlx.json',
  'acuramdx': 'acura_mdx.json',
  'acurardx': 'acura_rdx.json',
  'acuratlx': 'acura_tlx.json',
  'bmw-320i': 'bmw_320i.json',
  'bmw-328i': 'bmw_328i.json',
  'bmw-330i': 'bmw_330i.json',
  'bmw-335i': 'bmw_335i.json',
  'bmw-3series': 'bmw_3_series.json',
  'bmw-530i': 'bmw_530i.json',
  'bmw-535i': 'bmw_535i.json',
  'bmw-550i': 'bmw_550i.json',
  'bmw-5series': 'bmw_5_series.json',
  'bmw-7series': 'bmw_7_series.json',
  'bmw-m5': 'bmw_m5.json',
  'bmw-x1': 'bmw_x1.json',
  'bmw-x3': 'bmw_x3.json',
  'bmw-x4': 'bmw_x4.json',
  'bmw-x5': 'bmw_x5.json',
  'bmw-x6': 'bmw_x6.json',
  'bmw-x7': 'bmw_x7.json',
  'bmw320i': 'bmw_320i.json',
  'bmw328i': 'bmw_328i.json',
  'bmw330i': 'bmw_330i.json',
  'bmw335i': 'bmw_335i.json',
  'bmw3series': 'bmw_3_series.json',
  'bmw530i': 'bmw_530i.json',
  'bmw535i': 'bmw_535i.json',
  'bmw550i': 'bmw_550i.json',
  'bmw5series': 'bmw_5_series.json',
  'bmw7series': 'bmw_7_series.json',
  'bmwm5': 'bmw_m5.json',
  'bmwx1': 'bmw_x1.json',
  'bmwx3': 'bmw_x3.json',
  'bmwx4': 'bmw_x4.json',
  'bmwx5': 'bmw_x5.json',
  'bmwx6': 'bmw_x6.json',
  'bmwx7': 'bmw_x7.json',
  'chevrolet-aveo': 'chevrolet_aveo.json',
  'chevrolet-corvette': 'chevrolet_corvette.json',
  'chevrolet-cruze': 'chevrolet_cruze.json',
  'chevrolet-equinox': 'chevrolet_equinox.json',
  'chevrolet-malibu': 'chevrolet_malibu.json',
  'chevrolet-sonic': 'chevrolet_sonic.json',
  'chevrolet-spark': 'chevrolet_spark.json',
  'chevrolet-suburban': 'chevrolet_suburban.json',
  'chevrolet-traverse': 'chevrolet_traverse.json',
  'chevrolet-trax': 'chevrolet_trax.json',
  'chevroletaveo': 'chevrolet_aveo.json',
  'chevroletcorvette': 'chevrolet_corvette.json',
  'chevroletcruze': 'chevrolet_cruze.json',
  'chevroletequinox': 'chevrolet_equinox.json',
  'chevroletmalibu': 'chevrolet_malibu.json',
  'chevroletsonic': 'chevrolet_sonic.json',
  'chevroletspark': 'chevrolet_spark.json',
  'chevroletsuburban': 'chevrolet_suburban.json',
  'chevrolettraverse': 'chevrolet_traverse.json',
  'chevrolettrax': 'chevrolet_trax.json',
  'ford-bronco': 'ford_bronco.json',
  'ford-edge': 'ford_edge.json',
  'ford-escape': 'ford_escape.json',
  'ford-expedition': 'ford_expedition.json',
  'ford-explorer': 'ford_explorer.json',
  'ford-f150': 'ford_f150.json',
  'ford-f250': 'ford_f_250.json',
  'ford-fiesta': 'ford_fiesta.json',
  'ford-focus': 'ford_focus.json',
  'ford-fusion': 'ford_fusion.json',
  'ford-maverick': 'ford_maverick.json',
  'ford-mondeo': 'ford_mondeo.json',
  'ford-mustang': 'ford_mustang.json',
  'ford-ranger': 'ford_ranger.json',
  'ford-transit': 'ford_transit.json',
  'fordbronco': 'ford_bronco.json',
  'fordedge': 'ford_edge.json',
  'fordescape': 'ford_escape.json',
  'fordexpedition': 'ford_expedition.json',
  'fordexplorer': 'ford_explorer.json',
  'fordf150': 'ford_f150.json',
  'fordf250': 'ford_f_250.json',
  'fordfiesta': 'ford_fiesta.json',
  'fordfocus': 'ford_focus.json',
  'fordfusion': 'ford_fusion.json',
  'fordmaverick': 'ford_maverick.json',
  'fordmondeo': 'ford_mondeo.json',
  'fordmustang': 'ford_mustang.json',
  'fordranger': 'ford_ranger.json',
  'fordtransit': 'ford_transit.json',
  'honda-accord': 'honda_accord.json',
  'honda-accordex': 'honda_accord_ex.json',
  'honda-city': 'honda_city.json',
  'honda-civic': 'Honda_Civic.json',
  'honda-crv': 'HondaCRv_Dataset.json',
  'honda-crvhybrid': 'honda_crv_hybrid.json',
  'honda-fits': 'honda_fits.json',
  'honda-hrv': 'honda_hrv.json',
  'honda-insight': 'honda_insight.json',
  'honda-jazz': 'honda_jazz.json',
  'honda-odyssey': 'honda_odyssey.json',
  'honda-passport': 'honda_passport.json',
  'honda-pilot': 'honda_pilot.json',
  'honda-ridgeline': 'honda_ridgeline.json',
  'honda-vezel': 'honda_vezel.json',
  'hondaaccord': 'honda_accord.json',
  'hondaaccordex': 'honda_accord_ex.json',
  'hondacity': 'honda_city.json',
  'hondacivic': 'Honda_Civic.json',
  'hondacrv': 'HondaCRv_Dataset.json',
  'hondacrvhybrid': 'honda_crv_hybrid.json',
  'hondafits': 'honda_fits.json',
  'hondahrv': 'honda_hrv.json',
  'hondainsight': 'honda_insight.json',
  'hondajazz': 'honda_jazz.json',
  'hondaodyssey': 'honda_odyssey.json',
  'hondapassport': 'honda_passport.json',
  'hondapilot': 'honda_pilot.json',
  'hondaridgeline': 'honda_ridgeline.json',
  'hondavezel': 'honda_vezel.json',
  'hyundai-accent': 'hyundai_accent.json',
  'hyundai-avantemd': 'hyundai_avantemd.json',
  'hyundai-drandeur': 'hyundai_drandeur.json',
  'hyundai-elantra': 'hyundai_elantra.json',
  'hyundai-genesis': 'hyundai_genesis.json',
  'hyundai-getz': 'hyundai_getz.json',
  'hyundai-grandeur': 'hyundai_grandeur.json',
  'hyundai-h1': 'hyundai_h1.json',
  'hyundai-i10': 'hyundai_i10.json',
  'hyundai-i20': 'hyundai_i20.json',
  'hyundai-ix35': 'hyundai_ix35.json',
  'hyundai-kona': 'hyundai_kona.json',
  'hyundai-palisade': 'hyundai_palisade.json',
  'hyundai-santacruz': 'hyundai_santacruz.json',
  'hyundai-santafe': 'hyundai_santafe.json',
  'hyundai-sonata': 'hyundai_sonata.json',
  'hyundai-tucson': 'hyundai_tucson.json',
  'hyundai-veloster': 'hyundai_veloster.json',
  'hyundaiaccent': 'hyundai_accent.json',
  'hyundaiavantemd': 'hyundai_avantemd.json',
  'hyundaidrandeur': 'hyundai_drandeur.json',
  'hyundaielantra': 'hyundai_elantra.json',
  'hyundaigenesis': 'hyundai_genesis.json',
  'hyundaigetz': 'hyundai_getz.json',
  'hyundaigrandeur': 'hyundai_grandeur.json',
  'hyundaih1': 'hyundai_h1.json',
  'hyundaii10': 'hyundai_i10.json',
  'hyundaii20': 'hyundai_i20.json',
  'hyundaiix35': 'hyundai_ix35.json',
  'hyundaikona': 'hyundai_kona.json',
  'hyundaipalisade': 'hyundai_palisade.json',
  'hyundaisantacruz': 'hyundaisantacruz.json',
  'hyundaisantafe': 'hyundai_santafe.json',
  'hyundaisonata': 'hyundai_sonata.json',
  'hyundaitucson': 'hyundai_tucson.json',
  'hyundaiveloster': 'hyundai_veloster.json',
  'kia-carens': 'kia_carens.json',
  'kia-carnival': 'kia_carnival.json',
  'kia-ceed': 'kia_cee_d.json',
  'kia-cerato': 'kia_cerato.json',
  'kia-forte': 'kia_forte.json',
  'kia-k5': 'kia_k5.json',
  'kia-morning': 'kia_morning.json',
  'kia-niro': 'kia_niro.json',
  'kia-optima': 'kia_optima.json',
  'kia-pride': 'kia_pride.json',
  'kia-rio': 'kia_rio.json',
  'kia-sedona': 'kia_sedona.json',
  'kia-seltos': 'kia_seltos.json',
  'kia-sorento': 'kia_sorento.json',
  'kia-soul': 'kia_soul.json',
  'kia-sportage': 'kia_sportage.json',
  'kia-telluride': 'kia_telluride.json',
  'kiacarens': 'kia_carens.json',
  'kiacarnival': 'kia_carnival.json',
  'kiaceed': 'kia_cee_d.json',
  'kiacerato': 'kia_cerato.json',
  'kiaforte': 'kia_forte.json',
  'kiak5': 'kia_k5.json',
  'kiamorning': 'kia_morning.json',
  'kiamorningpicanto': 'kia_morning.json',
  'kianiro': 'kia_niro.json',
  'kiaoptima': 'kia_opt_json',
  'kiaoptimak5': 'kia_optima.json',
  'kiapride': 'kia_pride.json',
  'kiario': 'kia_rio.json',
  'kiasedona': 'kia_sedona.json',
  'kiaseltos': 'kia_seltos.json',
  'kiasorento': 'kia_sorento.json',
  'kiasoul': 'kia_soul.json',
  'kiasportage': 'kia_sportage.json',
  'kiatelluride': 'kia_telluride.json',
  'landrover-defender': 'landrover_defender.json',
  'landrover-discovery': 'landrover_discovery.json',
  'landrover-discoverysport': 'landrover_discovery_sport.json',
  'landrover-evoque': 'landrover_evoque.json',
  'landrover-rangerover': 'landrover_range_rover.json',
  'landrover-rangeroverevoque': 'landrover_range_rover_evoque.json',
  'landrover-rangeroversport': 'landrover_range_rover_sport.json',
  'landrover-rangerovervelar': 'landrover_range_rover_velar.json',
  'landroverdefender': 'landrover_defender.json',
  'landroverdiscovery': 'landrover_discovery.json',
  'landroverdiscoverysport': 'landrover_discovery_sport.json',
  'landroverevoque': 'landrover_evoque.json',
  'landroverrangerover': 'landrover_range_rover.json',
  'landroverrangeroverevoque': 'landrover_range_rover_evoque.json',
  'landroverrangeroversport': 'landrover_range_rover_sport.json',
  'landroverrangerovervelar': 'landrover_range_rover_velar.json',
  'mercedes-benzgclass': 'mercedes_benz_g_class.json',
  'mercedes-benzglsclass': 'mercedes_benz_gls_class.json',
  'mercedes-benzs-class': 'mercedes_benz_s-class.json',
  'mercedes-sprinter': 'mercedes_sprinter.json',
  'mercedes_benz-gla': 'mercedes_benz_gla.json',
  'mercedes_benz-glc': 'mercedes_benz_glc.json',
  'mercedes_benz-gle': 'mercedes_benz_gle.json',
  'mercedes_benz-c250': 'mercedes_benz_c250.json',
  'mercedes_benz-c300': 'mercedes_benz_c300.json',
  'mercedesbenzc250': 'mercedes_benz_c250.json',
  'mercedesbenzc300': 'mercedes_benz_c300.json',
  'mercedesbenzgclass': 'mercedes_benz_g_class.json',
  'mercedesbenzgla': 'mercedes_benz_gla.json',
  'mercedesbenzglc': 'mercedes_benz_glc.json',
  'mercedesbenzgle': 'mercedes_benz_gle.json',
  'mercedesbenzglsclass': 'mercedes_benz_gls_class.json',
  'mercedesbenzs-class': 'mercedes_benz_s-class.json',
  'mercedessprinter': 'mercedes_sprinter.json',
  'mitsubishi-asx': 'mitsubishi_asx.json',
  'mitsubishi-colt': 'mitsubishi_colt.json',
  'mitsubishi-eclipse': 'mitsubishi_eclipse.json',
  'mitsubishi-eclipsecross': 'mitsubishi_eclipse_cross.json',
  'mitsubishi-l200': 'mitsubishi_l200.json',
  'mitsubishi-lancer': 'mitsubishi_lancer.json',
  'mitsubishi-mirage': 'mitsubishi_mirage.json',
  'mitsubishi-montero': 'mitsubishi_montero.json',
  'mitsubishi-monterosport': 'mitsubishi_montero_sport.json',
  'mitsubishi-outlander': 'mitsubishi_outlander.json',
  'mitsubishi-outlanderphev': 'mitsubishi_outlander_phev.json',
  'mitsubishi-outlandersport': 'mitsubishi_outlander_sport.json',
  'mitsubishi-pajero': 'mitsubishi_pajero.json',
  'mitsubishi-pajerosport': 'mitsubishi_pajero_sport.json',
  'mitsubishi-rvr': 'mitsubishi_rvr.json',
  'mitsubishiasx': 'mitsubishi_asx.json',
  'mitsubishicolt': 'mitsubishi_colt.json',
  'mitsubishieclipse': 'mitsubishi_eclipse.json',
  'mitsubishieclipsecross': 'mitsubishi_eclipse_cross.json',
  'mitsubishil200': 'mitsubishi_l200.json',
  'mitsubishilancer': 'mitsubishi_lancer.json',
  'mitsubishimirage': 'mitsubishi_mirage.json',
  'mitsubishimontero': 'mitsubishi_montero.json',
  'mitsubishimonterosport': 'mitsubishi_montero_sport.json',
  'mitsubishioutlander': 'mitsubishi_outlander.json',
  'mitsubishioutlanderphev': 'mitsubishi_outlander_phev.json',
  'mitsubishioutlandersport': 'mitsubishi_outlander_sport.json',
  'mitsubishipajero': 'mitsubishi_pajero.json',
  'mitsubishipajerosport': 'mitsubishi_pajero_sport.json',
  'mitsubishirvr': 'mitsubishi_rvr.json',
  'nissan-altima': 'nissan_altima.json',
  'nissan-caravan': 'nissan_caravan.json',
  'nissan-frontier': 'nissan_frontier.json',
  'nissan-hardbody_np300': 'nissan_hardbody_np300.json',
  'nissan-hardbodynp300': 'nissan_hardbody_np300.json',
  'nissan-juke': 'nissan_juke.json',
  'nissan-kicks': 'nissan_kicks.json',
  'nissan-march': 'nissan_march.json',
  'nissan-maxima': 'nissam_maxima.json',
  'nissan-micra': 'nissan_micra.json',
  'nissan-navara': 'nissan_navara.json',
  'nissan-note': 'nissan_note.json',
  'nissan-pathfinder': 'nissan_pathfinder.json',
  'nissan-patrol': 'nissan_patrol.json',
  'nissan-pickup': 'nissan_pickup.json',
  'nissan-qashqai': 'nissan_qashqai.json',
  'nissan-quest': 'nissan_quest.json',
  'nissan-rogue': 'nissan_rogue.json',
  'nissan-sentra': 'nissan_sentra.json',
  'nissan-vehicles': 'nissan_vehicles.json',
  'nissan-versa': 'nissan_versa.json',
  'nissan-xtrail': 'nissan_x_trail.json',
  'nissanaltima': 'nissan_altima.json',
  'nissancaravan': 'nissan_caravan.json',
  'nissanfrontier': 'nissan_frontier.json',
  'nissanhardbodynp300': 'nissan_hardbody_np300.json',
  'nissanjuke': 'nissan_juke.json',
  'nissankicks': 'nissan_kicks.json',
  'nissanmarch': 'nissan_march.json',
  'nissanmaxima': 'nissam_maxima.json',
  'nissanmicra': 'nissan_micra.json',
  'nissannavara': 'nissan_navara.json',
  'nissannote': 'nissan_note.json',
  'nissannp300': 'nissan_hardbody_np300.json',
  'nissanpathfinder': 'nissan_pathfinder.json',
  'nissanpatrol': 'nissan_patrol.json',
  'nissanpickup': 'nissan_pickup.json',
  'nissanqashqai': 'nissan_qashqai.json',
  'nissanquest': 'nissan_quest.json',
  'nissanrogue': 'nissan_rogue.json',
  'nissansentra': 'nissan_sentra.json',
  'nissanvehicles': 'nissan_vehicles.json',
  'nissanversa': 'nissan_versa.json',
  'nissanxtrail': 'nissan_x_trail.json',
  'toyota-4runner': 'toyota_4_runner.json',
  'toyota-avalon': 'toyota_avalon.json',
  'toyota-avensis': 'toyota_avensis.json',
  'toyota-belta': 'toyota_belta.json',
  'toyota-c-hr': 'toyota_c-hr.json',
  'toyota-camry': 'toyota_camry.json',
  'toyota-corolla': 'toyota_corolla.json',
  'toyota-corollaaxio': 'toyota_corolla_axio.json',
  'toyotacorollacross': 'toyota_corolla_cross.json',
  'toyota-crown': 'toyota_crown.json',
  'toyota-fortuner': 'toyota_fortuner.json',
  'toyota-grandhighlander': 'toyota_grand_highlander.json',
  'toyota-harrier': 'toyota_harrier.json',
  'toyota-hiace': 'toyota_hiace.json',
  'toyota-highlander': 'toyota_highlander.json',
  'toyota-landcruiser': 'toyota_landCruiser.json',
  'toyota-landcruiserprado': 'toyota_landcruiserprado.json',
  'toyota-matrix': 'toyota_matrix.json',
  'toyota-noah': 'toyota_noah.json',
  'toyota-premio': 'toyota_premio.json',
  'toyota-rav4': 'toyota_rav4.json',
  'toyota-sienna': 'toyota_sienna.json',
  'toyota-sienta': 'toyota_sienta.json',
  'toyota-tacoma': 'toyota_tacoma.json',
  'toyota-tundra': 'toyota_tundra.json',
  'toyota-venza': 'toyota_venza.json',
  'toyota-vios': 'toyota_vios.json',
  'toyota-vitz': 'toyota_vitz.json',
  'toyota-voxy': 'toyota_voxy.json',
  'toyota-yaris': 'Toyota_yaris.json',
  'toyota4runner': 'toyota_4_runner.json',
  'toyotaavalon': 'toyota_avalon.json',
  'toyotaavensis': 'toyota_avensis.json',
  'toyotabelta': 'toyota_belta.json',
  'toyotac-hr': 'toyota_c-hr.json',
  'toyotacamry': 'toyota_camry.json',
  'toyotacorolla': 'toyota_corolla.json',
  'toyotacorollaaxio': 'toyota_corolla_axio.json',
  'toyotacorollacross': 'toyota_corolla_cross.json',
  'toyotacrown': 'toyota_crown.json',
  'toyotafortuner': 'toyota_fortuner.json',
  'toyotagrandhighlander': 'toyota_grand_highlander.json',
  'toyotaharrier': 'toyota_harrier.json',
  'toyotahiace': 'toyota_hiace.json',
  'toyotahighlander': 'toyota_highlander.json',
  'toyotalandcruiser': 'toyotalandcruiser.json',
  'toyotalandcruiserprado': 'toyotalandcruiserprado.json',
  'toyotamatrix': 'toyota_matrix.json',
  'toyotanoah': 'toyota_noah.json',
  'toyotapremio': 'toyota_premio.json',
  'toyotarav4': 'toyota_rav4.json',
  'toyotasienna': 'toyota_sienna.json',
  'toyotasienta': 'toyota_sienta.json',
  'toyotatacoma': 'toyota_tacoma.json',
  'toyotatundra': 'toyota_tundra.json',
  'toyotavenza': 'toyota_venza.json',
  'toyotavios': 'toyota_vios.json',
  'toyotavitz': 'toyota_vitz.json',
  'toyotavoxy': 'toyota_voxy.json',
  'toyotayaris': 'Toyota_yaris.json',
};

async function readDynamicCache(key) {
  try {
    const { data, error } = await supabaseAdmin
      .from('dynamic_msrp_cache')
      .select('lineup')
      .eq('cache_key', key)
      .maybeSingle();
    if (error) throw error;
    return data?.lineup || null;
  } catch (err) {
    console.error('[SUPABASE CACHE READ ERROR]', err.message);
    return null;
  }
}

async function writeToDynamicCache(key, catalogData) {
  try {
    const { error } = await supabaseAdmin
      .from('dynamic_msrp_cache')
      .upsert({ cache_key: key, lineup: catalogData, cached_at: new Date().toISOString() });
    if (error) throw error;
  } catch (err) {
    console.error('[SUPABASE CACHE WRITE ERROR]', err.message);
  }
}

function normalizeLineupProperties(array, userEngine = '', userBodyType = '', targetCurrency = 'USD') {
  if (!Array.isArray(array)) return [];
  return array.map(item => {
    const cleanPrice = item.price ?? item.msrp ?? item.base_price ?? item.hdv ?? item.HDV ?? item.value;
    const cleanCurrency = item.currency || item.Currency || targetCurrency;
    const sanity = SANITY[cleanCurrency] || SANITY.USD;
    
    let verifiedPrice = parseFloat(cleanPrice);
    if (isNaN(verifiedPrice) || verifiedPrice < sanity.min || verifiedPrice > sanity.max) {
      const fallbacks = { USD: 22000, CAD: 28000, AED: 80000, JPY: 2200000, CNY: 150000, EUR: 20000, GBP: 17000, KRW: 25000000 };
      verifiedPrice = fallbacks[cleanCurrency] || 22000;
    }

    let resolvedTrim = 'Base / Standard';
    const candidateTrim = item.trim ?? item['Trim Level'] ?? item['Trim'];
    if (candidateTrim !== undefined && candidateTrim !== null) {
      const trimStr = String(candidateTrim).trim();
      if (trimStr !== '' && trimStr.toUpperCase() !== 'NIL' && trimStr.toUpperCase() !== 'NA' && trimStr.toUpperCase() !== 'N/A' && trimStr.toUpperCase() !== 'NAN') {
        resolvedTrim = trimStr;
      }
    }

    return {
      trim: String(resolvedTrim).trim(),
      body_style: userBodyType || item.body_style || item['Body Style'] || 'Sedan',
      engine: userEngine || item.engine || item.Engine || 'Standard Spec',
      fuel_type: item.fuel_type || item['Fuel Type'] || 'Gasoline',
      price: verifiedPrice,
      currency: cleanCurrency,
      originCode: normalizeOriginCode(item.originCode || item.origin || item['Origin Code']) || '',
      hsCode: item.hsCode || item.hs_code || item['HS Code'] || '',
      // Real per-variant specs (fuel, engine, transmission, drivetrain, ...)
      // when the source data carries them; null otherwise, so the UI never
      // shows invented specs.
      specs: item.specs || null,
      isFallback: item.isFallback || false,
      source: item.source || 'Verified Technical Specification Baseline',
      notes: item.notes || ''
    };
  });
}

// Reads the per-variant specifications a data/*.json row carries (fuel,
// engine size, cylinders, turbo, transmission, drivetrain, seats, body).
// Returns null when the row has none of the meaningful ones, so cards for
// makes that have not been upgraded yet keep their old layout. Rows that
// came from the PRESET_DATA registry never carry real specs (the registry
// stores only a defaulted body type), so they always return null.
function extractSpecs(row) {
  if (!row || row.__fromPreset) return null;
  const num = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const str = (v) => {
    const s = String(v ?? '').trim();
    if (!s) return null;
    return ['NAN', 'NULL', 'NA', 'N/A', 'NONE'].includes(s.toUpperCase()) ? null : s;
  };

  let fuel = str(row['Fuel Type'] ?? row.fuel_type);
  if (fuel && fuel.toLowerCase() === 'gasoline') fuel = 'Petrol';
  const turboRaw = str(row['Turbo'] ?? row.turbo);

  const specs = {
    fuel,
    engineL: num(row['Engine Capacity (L)'] ?? row.engineL),
    engineCc: num(row['Engine Capacity (cc)'] ?? row.engineCc),
    cylinders: num(row['Cylinders'] ?? row.cylinders),
    turbo: turboRaw ? /^(yes|true|y|1)$/i.test(turboRaw) : null,
    transmission: str(row['Transmission'] ?? row.transmission),
    drivetrain: str(row['Drivetrain'] ?? row.drivetrain),
    seats: num(row['Seats'] ?? row.seats),
    bodyStyle: str(row['Body Style'] ?? row.body_style),
  };

  const meaningful = specs.fuel || specs.engineL || specs.engineCc || specs.transmission || specs.drivetrain;
  return meaningful ? specs : null;
}

// Pulls matching rows out of the auto-generated PRESET_DATA registry
// (app/components/presets-data.js) for a given year/make/model, and
// normalizes them into the same { trim, price, currency, originCode, ... }
// shape the local data/ file scanner below produces. This lets the two
// sources merge into one deduplicated lineup rather than being two
// disconnected paths — a vehicle that only exists in PRESET_DATA (no
// matching data/*.json file) or only in the local files (not yet present
// in the PRESET_DATA export) is found either way.
function getPresetDataMatches(year, make, model, targetCode) {
  const normMake = make.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normModel = model.toLowerCase().replace(/[^a-z0-9]/g, '');

  const yearMatches = PRESET_DATA.filter(row => {
    const rowMake = String(row.make || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const rowModel = String(row.model || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return String(row.year) === String(year) && rowMake === normMake && rowModel === normModel;
  });

  if (yearMatches.length === 0) return { matches: [], availableOrigins: [], isFallbackOrigin: false };

  const rawAvailableCodes = yearMatches
    .map(row => normalizeOriginCode(row.origin || row.originCode || ''))
    .filter(Boolean);
  const availableOrigins = Array.from(new Set(rawAvailableCodes)).sort();

  let matches = yearMatches.filter(row => {
    const rowCode = normalizeOriginCode(row.origin || row.originCode || '');
    if (!rowCode) return true;
    return rowCode === targetCode ||
      (targetCode === 'US' && (rowCode === 'USA' || rowCode === 'U.S.')) ||
      (targetCode === 'CA' && rowCode === 'CANADA') ||
      (targetCode === 'DE' && (rowCode === 'GERMANY' || rowCode === 'DEUTSCHLAND')) ||
      (targetCode === 'BE' && rowCode === 'BELGIUM') ||
      (targetCode === 'GB' && (rowCode === 'UK' || rowCode === 'UNITED KINGDOM')) ||
      (targetCode === 'NL' && rowCode === 'NETHERLANDS') ||
      (targetCode === 'JP' && rowCode === 'JAPAN') ||
      (targetCode === 'KR' && (rowCode === 'KOREA' || rowCode === 'SOUTH KOREA')) ||
      (targetCode === 'CN' && rowCode === 'CHINA') ||
      (targetCode === 'AE' && (rowCode === 'UAE' || rowCode === 'UNITED ARAB EMIRATES'));
  });

  let isFallbackOrigin = false;
  if (matches.length === 0) {
    matches = yearMatches;
    isFallbackOrigin = true;
  }

  return { matches, availableOrigins, isFallbackOrigin };
}

async function fetchMsrpLineup(year, make, model, origin, userEngine = '', userBodyType = '', isBackgroundSync = false, originCode = '', vin = '') {
  const cleanMake = make.toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanModel = model.toLowerCase().replace(/[^a-z0-9]/g, '');
  
  const market = MARKET_CONFIG[origin] || MARKET_CONFIG[originCode] || MARKET_CONFIG['USA'];
  const targetCurrency = market.currency;
  const targetCode = normalizeOriginCode(originCode || market.code || 'US');
  
  const engineToken = userEngine ? userEngine.toLowerCase().replace(/[^a-z0-9]/g, '') : 'default';
  const fileCacheKey = `${year}-${cleanMake}-${cleanModel}-${targetCode}-${engineToken}`;

  // 1. AUTOMATED LOCAL SPREADSHEET SCANNER + PRESET_DATA REGISTRY (MERGED)
  //
  // Previously this block returned early the moment the local data/*.json
  // scanner found any matches, meaning PRESET_DATA (app/components/
  // presets-data.js) was never consulted at all — a vehicle that only
  // exists in one of the two sources (e.g. Audi A3 was only in
  // PRESET_DATA, no matching data/*.json file) would incorrectly get
  // treated as having a single/no result instead of the union of both.
  // Both sources are now always gathered and merged before deduplication,
  // so every trigger (preset click, manual entry, VIN lookup) sees every
  // unique trim available across both.
  let fileMatches = [];
  let fileAvailableOrigins = [];
  let fileIsFallbackOrigin = false;

  try {
    const dataDirPath = path.join(process.cwd(), 'data');
    const files = await fs.readdir(dataDirPath);
    
    const normMake = make.toLowerCase().replace(/[^a-z0-9]/g, '');
    const normModel = model.toLowerCase().replace(/[^a-z0-9]/g, '');
    
    // Strict Match: Include specific model files OR bulk brand range files (e.g. gra_2010-2025_infiniti.json)
    let matchedFiles = files.filter(file => {
      if (!file.endsWith('.json') || file === 'dynamic_cache.json' || file === 'models_list.json') return false;
      const fileLow = file.toLowerCase().replace(/[^a-z0-9]/g, '');
      
      // If it's a bulk GRA range file for the brand, make sure it matches the brand and contains the model text
      if (fileLow.startsWith('gra_') || fileLow.startsWith('gra-')) {
        return fileLow.includes(normMake) && fileLow.includes(normModel);
      }
      
      return fileLow.includes(normMake) && fileLow.includes(normModel);
    });

    let targetPresetFile = null;
    if (matchedFiles.length > 0) {
      matchedFiles.sort((a, b) => a.length - b.length);
      targetPresetFile = matchedFiles[0];
    }
    
    // Safety Net: Fall back to dictionary maps
    if (!targetPresetFile) {
      let carKey = `${cleanMake}-${cleanModel}`;
      if (!PRESET_FILENAME_MAP[carKey]) carKey = `${cleanMake}${cleanModel}`;
      targetPresetFile = PRESET_FILENAME_MAP[carKey];
    }

    if (targetPresetFile) {
      const filePath = path.join(dataDirPath, targetPresetFile);
      const rawData = await fs.readFile(filePath, 'utf-8');
      const repairedRawData = rawData.replace(/:\s*NaN\b/gi, ': null');
      const parsedData = JSON.parse(repairedRawData);

      // Extract array whether root is an array or an object wrapper
      const records = Array.isArray(parsedData) 
        ? parsedData 
        : (parsedData.data || parsedData.records || Object.values(parsedData).find(v => Array.isArray(v)) || []);

      // Filter 1: Match Year
      const yearMatches = records.filter(row => {
        const rowYear = row.year ?? row['Year of Manufacture'] ?? row['Year'];
        return String(rowYear) === String(year);
      });

      // Extract distinct origin codes available for this year
      const rawAvailableCodes = yearMatches.map(row => {
        const rawOrigin = row['Origin Code'] ?? row['origin_code'] ?? row['Origin'] ?? row['origin'] ?? '';
        return normalizeOriginCode(rawOrigin);
      }).filter(Boolean);
      fileAvailableOrigins = Array.from(new Set(rawAvailableCodes)).sort();

      // Filter 2: Flexible Origin Code Matching (Handles global export hub variants)
      fileMatches = yearMatches.filter(row => {
        const rawOrigin = row['Origin Code'] ?? row['origin_code'] ?? row['Origin'] ?? row['origin'] ?? '';
        const rowCode = normalizeOriginCode(rawOrigin);
        if (!rowCode) return true; // Include rows lacking explicit origin tags as universal fallback
        return rowCode === targetCode || 
               // North America
               (targetCode === 'US' && (rowCode === 'USA' || rowCode === 'U.S.')) ||
               (targetCode === 'CA' && rowCode === 'CANADA') ||
               // Europe
               (targetCode === 'DE' && (rowCode === 'GERMANY' || rowCode === 'DEUTSCHLAND')) ||
               (targetCode === 'BE' && rowCode === 'BELGIUM') ||
               (targetCode === 'GB' && (rowCode === 'UK' || rowCode === 'UNITED KINGDOM')) ||
               (targetCode === 'NL' && rowCode === 'NETHERLANDS') ||
               // Asia & Middle East
               (targetCode === 'JP' && rowCode === 'JAPAN') ||
               (targetCode === 'KR' && (rowCode === 'KOREA' || rowCode === 'SOUTH KOREA')) ||
               (targetCode === 'CN' && rowCode === 'CHINA') ||
               (targetCode === 'AE' && (rowCode === 'UAE' || rowCode === 'UNITED ARAB EMIRATES'));
      });

      if (fileMatches.length === 0 && yearMatches.length > 0) {
        fileMatches = yearMatches;
        fileIsFallbackOrigin = true;
      }
    }
  } catch (fileErr) {
    console.error(`[PRESET INTERCEPT ERROR]`, fileErr.message);
  }

  // Pull PRESET_DATA matches and normalize them into the same raw-row
  // shape (Trim/HDV/Currency/Origin Code keys) fileMatches rows use, so
  // both can flow through the exact same dedup loop below unmodified.
  const { matches: presetDataRaw, availableOrigins: presetDataOrigins, isFallbackOrigin: presetDataIsFallback } =
    getPresetDataMatches(year, make, model, targetCode);
  const presetDataMatches = presetDataRaw.map(row => ({
    'Trim Level': row.trim,
    'HDV': row.hdv,
    'Currency': row.currency,
    'Origin Code': row.origin || row.originCode,
    'Fuel Type': row.fuel_type,
    'Body Style': row.bodyType,
    'HS Code': row.hsCode,
    __fromPreset: true,
  }));

  const matches = [...fileMatches, ...presetDataMatches];
  const availableOrigins = Array.from(new Set([...fileAvailableOrigins, ...presetDataOrigins])).sort();
  // Only treat this as an origin fallback if BOTH sources had to fall back —
  // if either source has a direct match for the requested origin, that's
  // not a fallback situation, the other source just happened to be empty.
  const isFallbackOrigin = matches.length > 0
    ? (fileMatches.length === 0 || fileIsFallbackOrigin) && (presetDataMatches.length === 0 || presetDataIsFallback)
    : false;

  if (matches.length > 0) {
    try {
      const uniqueVariants = {};
      
      matches.forEach(row => {
        let rawTrim = 'Base / Standard';
        const candidateTrim = row.trim ?? row['Trim Level'] ?? row['Trim'];
        if (candidateTrim !== undefined && candidateTrim !== null) {
          const trimStr = String(candidateTrim).trim();
          if (trimStr !== '' && trimStr.toUpperCase() !== 'NIL' && trimStr.toUpperCase() !== 'NA' && trimStr.toUpperCase() !== 'N/A' && trimStr.toUpperCase() !== 'NAN') {
            rawTrim = trimStr;
          }
        }

        const cleanTrim = String(rawTrim).toUpperCase().trim();
        const hdv = parseFloat(row.hdv ?? row['HDV'] ?? row['price'] ?? row['MSRP'] ?? row['CIF NCY'] ?? 0);
        const rowCurrency = row.currency ?? row['Currency'] ?? targetCurrency;
        
        const rawRowOrigin = row['Origin Code'] ?? row['origin_code'] ?? row['Origin'] ?? row['origin'] ?? targetCode;
        const rowOriginCode = normalizeOriginCode(rawRowOrigin) || targetCode;

        // The 6-digit WCO subheading (e.g. "870323" from "8703232000") is
        // what actually determines the duty tier — see HS_CODE_DUTY_RATES
        // below. Everything past digit 6 is a country-specific suffix.
        const rawRowHsCode = row.hsCode ?? row.hs_code ?? row['HS Code'] ?? '';
        const hsDigitsOnly = String(rawRowHsCode || '').replace(/[^0-9]/g, '');
        const rowHsCode = hsDigitsOnly.length >= 6 ? hsDigitsOnly.slice(0, 6) : '';

        if (cleanTrim === 'NAN' || isNaN(hdv) || hdv === 0) return;

        // Dedup key includes price so two genuinely different price points
        // for what's nominally "the same" trim name (e.g. one source's
        // rounding vs another's, or a real trim-level price difference
        // between sources) aren't silently collapsed into just one of them.
        //
        // When a row carries real specs, fuel type and engine size join the
        // key too: a petrol 1.2L and a diesel 1.5L sharing a trim name and
        // price are different cars (and can sit under different HS codes).
        // A row with no specs (the PRESET_DATA copy of the same record)
        // joins any group already sharing its trim/price/origin instead of
        // creating a duplicate card.
        const specs = extractSpecs(row);
        const baseKey = `${cleanTrim}::${hdv}::${rowOriginCode}`;
        const rowBody = String(row.body_style || row['Body Style'] || '').trim().toUpperCase();
        // Spec-bearing rows merge only when EVERY field matches (specs, body
        // style and HS code). Rows that differ in anything, including HS code
        // alone, stay as separate cards so each keeps its own duty rate.
        // A spec-less row (the PRESET_DATA copy) joins an existing spec-bearing
        // group for the same trim/price/origin; otherwise it is keyed by HS
        // code too.
        const dedupKey = specs
          ? `${baseKey}::${JSON.stringify(specs)}::${rowBody}::${rowHsCode}`
          : (Object.keys(uniqueVariants).find(k => uniqueVariants[k].specs && uniqueVariants[k].baseKey === baseKey)
              || `${baseKey}::nospec::${rowHsCode}`);

        if (!uniqueVariants[dedupKey]) {
          uniqueVariants[dedupKey] = {
            trimName: cleanTrim,
            baseKey,
            hdv,
            currency: rowCurrency,
            originCode: rowOriginCode,
            hsCode: rowHsCode,
            fuelType: row.fuel_type || row['Fuel Type'] || 'Gasoline',
            bodyStyle: row.body_style || row['Body Style'] || '',
            specs,
            count: 0
          };
        }
        // If this dedup group's first-seen row had no HS Code but a later
        // row for the same trim/price/origin does, backfill it rather than
        // leaving the group permanently without one.
        if (!uniqueVariants[dedupKey].hsCode && rowHsCode) {
          uniqueVariants[dedupKey].hsCode = rowHsCode;
        }
        uniqueVariants[dedupKey].count += 1;
      });

      // Drop a spec-less group when a spec-bearing group exists for the same
      // trim/price/origin (can happen if the registry row was read first).
      const specBaseKeys = new Set(
        Object.values(uniqueVariants).filter(v => v.specs).map(v => v.baseKey)
      );
      const variantList = Object.values(uniqueVariants).filter(
        v => v.specs || !specBaseKeys.has(v.baseKey)
      );

      const compiledPresetLineup = variantList.map(variant => {
        let adjustedTrim = variant.trimName;
        if (userEngine) {
          const cleanEngine = userEngine.toUpperCase().trim();
          adjustedTrim = adjustedTrim.replace(/\b\d+\.\d+\s*L\b/gi, cleanEngine);
          adjustedTrim = adjustedTrim.replace(/\b\d+L\b/gi, cleanEngine);
          adjustedTrim = adjustedTrim.replace(/\b\d{1,2},?\d{2,3}\s*cc\b/gi, cleanEngine);
        }

        const finalTrimLabel = adjustedTrim.toUpperCase().includes(model.toUpperCase())
          ? adjustedTrim
          : `${model.toUpperCase()} ${adjustedTrim}`;

        return {
          trim: finalTrimLabel === `${model.toUpperCase()} NIL` ? `${model.toUpperCase()} Base` : finalTrimLabel,
          body_style: userBodyType || variant.bodyStyle || 'Sedan',
          engine: userEngine || 'Standard Spec',
          fuel_type: variant.fuelType,
          price: variant.hdv || 0,
          currency: variant.currency || targetCurrency,
          originCode: variant.originCode || targetCode,
          hsCode: variant.hsCode || '',
          specs: variant.specs || null,
          isFallback: isFallbackOrigin,
          source: isFallbackOrigin ? 'GRA Customs Appraisal Record (Alternative Origin)' : 'GRA Customs Appraisal Terminal Record',
          notes: isFallbackOrigin 
            ? `Note: General market valuation applied (No direct ${targetCode} records found for ${year}).` 
            : `Verified GRA record for origin [${targetCode}].`
        };
      }).sort((a, b) => a.price - b.price);

      if (compiledPresetLineup.length > 0) {
        return {
          lineup: normalizeLineupProperties(compiledPresetLineup, userEngine, userBodyType, targetCurrency),
          isFallback: isFallbackOrigin,
          availableOrigins: availableOrigins,
          requestedOrigin: targetCode
        };
      }
    } catch (dedupErr) {
      console.error(`[LINEUP MERGE/DEDUP ERROR]`, dedupErr.message);
    }
  }

  // 2. SUPABASE DYNAMIC CACHE INTERCEPTION
  const cachedLineup = await readDynamicCache(fileCacheKey);
  if (cachedLineup) {
    return {
      lineup: normalizeLineupProperties(cachedLineup, userEngine, userBodyType, targetCurrency),
      isFallback: false,
      availableOrigins: [targetCode],
      requestedOrigin: targetCode
    };
  }

  // 3. MEMORY CACHE INTERCEPTION
  const cKey = `lineup:${year}:${make}:${model}:${targetCode}:${engineToken}:${targetCurrency}`.toLowerCase().replace(/\s+/g, ':');
  const cachedMemory = get(cKey);
  if (cachedMemory) {
    return {
      lineup: normalizeLineupProperties(cachedMemory, userEngine, userBodyType, targetCurrency),
      isFallback: false,
      availableOrigins: [targetCode],
      requestedOrigin: targetCode
    };
  }

  // BUDGET PROTECTOR SHIELD: Abort live AI queries for manual free searches. 
  // AI is strictly reserved for paid/token-backed VIN lookups or explicit system overrides.
  const isVinRequest = vin && vin.trim().length === 17;
  if (!isVinRequest || !process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY === 'mock-key') {
    // No local match, no cache, and not eligible for a live AI lookup — do NOT
    // fabricate a price. A made-up number presented as a GRA-sourced figure is
    // worse than no number at all for a customs duty calculator. Tell the
    // caller plainly that we have nothing, and point them at VIN lookup,
    // which IS allowed to consult AI and will very likely resolve this.
    return {
      lineup: [],
      isFallback: true,
      noDataAvailable: true,
      availableOrigins: [],
      requestedOrigin: targetCode
    };
  }

  // 4. LIVE LLM HOOK (Only executes for verified VIN lookup users)
  try {
    console.log(`[EXTERNAL CLAUDE QUERY CALL] Authorized VIN lookup spending request for: ${year} ${make} ${model} (${targetCode})`);
    const query = `Provide the complete breakdown list of standard factory trim variations, engines, and original MSRP values for a ${year} ${make} ${model} with an engine capacity size of ${userEngine || 'standard'} within the ${origin || targetCode} market.`;
    const response = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 4096,
      system: [{ type: 'text', text: MSRP_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: query }]
    });

    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    const clean = jsonMatch ? jsonMatch[0] : text.trim();
    const lineup = JSON.parse(clean);
    const normalized = normalizeLineupProperties(lineup, userEngine, userBodyType, targetCurrency);

    const fallbackCount = lineup.filter(item => {
      const raw = item.price ?? item.msrp ?? item.base_price ?? item.hdv ?? item.HDV ?? item.value;
      return isNaN(parseFloat(raw));
    }).length;
    if (fallbackCount > 0) {
      console.warn(`[AI PRICE PARSE WARNING] ${fallbackCount}/${lineup.length} trims missing/unparseable price field for ${year} ${make} ${model} (${targetCode})`);
    }

    set(cKey, normalized, TTL.MSRP);
    await writeToDynamicCache(fileCacheKey, normalized);

    return {
      lineup: normalized,
      isFallback: false,
      availableOrigins: [targetCode],
      requestedOrigin: targetCode
    };
  } catch (aiErr) {
    console.error('[AI STREAM FAIL]', aiErr.message);
  }

  // Even a paid, token-eligible VIN request can land here if AI itself
  // errored or returned unusable data. The user already spent a token on
  // the expectation of a real answer — give them an honest "not found"
  // rather than a fabricated price that has nothing to do with their vehicle.
  return {
    lineup: [],
    isFallback: true,
    noDataAvailable: true,
    availableOrigins: [],
    requestedOrigin: targetCode
  };
}

// Calls the shared FX logic directly (see lib/fx.js) instead of making
// an HTTP request back to this app's own /api/exchange-rate route.
// That self-fetch was the real source of the FALLBACK APPLIED errors.
async function fetchRates(origin) {
  const rates = await fetchAllRates();
  const currency = getRateForOrigin(origin);
  const rateToGhs = rates[currency.code];

  return {
    currency_code: currency.code,
    currency_symbol: currency.symbol,
    rate_to_ghs: rateToGhs,
    usd_to_ghs: rates.USD_GHS,
    all_rates: rates,
    date: rates.date,
    source: rates.source,
    label: `1 ${currency.code} = GH₵ ${rateToGhs}`,
  };
}

export async function POST(request) {
  try {
    const body = await request.json()
    let { year, make, model, trim, engine, bodyType, origin, originCode, purchasePrice, freight, vin, condition, customPurchasePriceUsd, isBackgroundSync, useManualMsrp = false, applyWithholdingTax = true, actualBuildDate = null } = body
    // actualBuildDate: optional, user-supplied real manufacture date (e.g.
    // from a VIN door-jamb sticker, invoice, or listing showing "07/25").
    // Only a real reported date resolves the depreciation ambiguity
    // described at resolveDepreciationRate -- there is no reliable way to
    // infer it from model year alone.
    // WHT toggle: defaults to true (matches today's hardcoded-on behavior)
    // so existing calls from page.js — before it's updated with the actual
    // toggle UI — keep producing the same totals users see now. Once
    // page.js sends an explicit applyWithholdingTax value from the new
    // toggle, this default no longer matters for those requests. WHT is a
    // user-side fact (tied to their taxpayer/registration status) that
    // only the user can confirm, so this can never be inferred — it's
    // either explicitly on, explicitly off, or defaults on.
    let extendedNhtsaData = null

    if (vin && vin.trim().length === 17) {
      try {
        const nhtsaRes = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin.trim()}?format=json`)
        if (nhtsaRes.ok) {
          const nhtsaData = await nhtsaRes.json()
          const vehicle = nhtsaData?.Results?.[0]
          if (vehicle && (vehicle.ErrorCode === "0" || vehicle.ErrorCode === "1")) {
            year = year || vehicle.ModelYear
            make = make || vehicle.Make
            model = model || vehicle.Model
            trim = trim || vehicle.Trim
            engine = engine || (vehicle.DisplacementL ? `${vehicle.DisplacementL}L` : (vehicle.DisplacementCC ? `${parseFloat(vehicle.DisplacementCC)/1000}L` : ''))
            bodyType = bodyType || vehicle.BodyClass
            
            const plant = vehicle.PlantCountry?.toLowerCase() || '';
            if (plant.includes('canada') || vin.trim().startsWith('2')) { origin = 'Canada'; originCode = 'CA'; }
            else if (plant.includes('japan') || vin.trim().startsWith('J')) { origin = 'Japan'; originCode = 'JP'; }
            else if (plant.includes('korea') || vin.trim().startsWith('K')) { origin = 'South Korea'; originCode = 'KR'; }
            else if (plant.includes('germany') || vin.trim().startsWith('W')) { origin = 'Germany'; originCode = 'DE'; }
            else if (plant.includes('belgium')) { origin = 'Belgium'; originCode = 'BE'; }
            else { origin = origin || 'USA'; originCode = originCode || 'US'; }
          }
        }
      } catch (vinErr) { console.error('[VIN PASSTHROUGH FAILED]', vinErr.message) }
    }

    if (!year || !make || !model) {
      return Response.json({ success: true, isLineup: true, lineup: [], isFallback: false, requestedOrigin: 'US', availableOrigins: [], exchange_rates: {} });
    }

    const eligibility = checkEligibility({ vehicleYear: parseInt(year), origin, bodyType })
    const structuralIneligibility = eligibility.errors?.some(
      err => !err.toLowerCase().includes('year') && !err.toLowerCase().includes('age') && !err.toLowerCase().includes('old')
    );
    if (!eligibility.eligible && structuralIneligibility) {
      return Response.json({ success: false, error: 'Vehicle ineligible for port entry', errors: eligibility.errors });
    }

    const freightUsd = parseFloat(freight) || 1500

    const [lineupData, fxData] = await Promise.all([
      fetchMsrpLineup(year, make, model, origin, engine, bodyType, isBackgroundSync, originCode, vin),
      fetchRates(origin),
    ]);

    const lineup = lineupData?.lineup || (Array.isArray(lineupData) ? lineupData : []);
    const isFallback = lineupData?.isFallback || false;
    const noDataAvailable = lineupData?.noDataAvailable || false;
    const availableOrigins = lineupData?.availableOrigins || [];
    const market = MARKET_CONFIG[origin] || MARKET_CONFIG[originCode] || MARKET_CONFIG['USA'];
    const requestedOrigin = lineupData?.requestedOrigin || normalizeOriginCode(originCode || market?.code || 'US');

    // SAFETY CHECK: Never silently override a genuine GRA record with manual entry
    if (useManualMsrp && purchasePrice && parseFloat(purchasePrice) > 0) {
      // If a GRA-verified preset exists, reject the manual override
      if (body.selectedSource && body.selectedSource.includes('Preset')) {
        return Response.json({
          success: false,
          error: 'A verified GRA record already exists for this vehicle. Manual override not permitted when official records are available.',
          isLineup: false
        });
      }
    }

    // Determine MSRP source type (single source of truth)
    let msrp_source_type = 'gra_verified'; // default

    if (useManualMsrp && purchasePrice && parseFloat(purchasePrice) > 0) {
      // User explicitly checked "I know the exact original price" and entered a value
      msrp_source_type = 'user_provided';
    } else if (body.selectedSource && /\bAI\b/.test(body.selectedSource)) {
      // The selected price came from AI VIN lookup. Match the standalone
      // word "AI" only — a loose .includes('ai') substring match previously
      // false-positived on words like "Appraisal" (which contains "ai"),
      // mislabeling genuine GRA preset data as AI-assisted.
      msrp_source_type = 'ai_assisted';
    } else if (body.selectedSource && body.selectedSource.includes('Preset')) {
      // Preset = local database, so it's GRA verified
      msrp_source_type = 'gra_verified';
    } else if (body.selectedPrice) {
      // Price came from a trim card selection (local database)
      msrp_source_type = 'gra_verified';
    }

    const activePrice = useManualMsrp && purchasePrice && parseFloat(purchasePrice) > 0
      ? parseFloat(purchasePrice)
      : body.selectedPrice
        ? parseFloat(body.selectedPrice)
        : null;

    const activeCurrency = body.selectedCurrency || (lineup[0]?.currency || 'USD');
    const activeSource = body.selectedSource || (lineup[0]?.source || 'Estimated Baseline');
    const activeTrimLabel = body.selectedTrim || null;
    // Carries the trim card's HS Code through to duty calculation. Manual-
    // MSRP entries (useManualMsrp) have no trim card and thus no HS Code —
    // that's expected and handled by HS_CODE_DUTY_RATES' default fallback.
    const activeHsCode = body.selectedHsCode || (lineup[0]?.hsCode) || '';

    const rateToGhs = fxData.all_rates?.[activeCurrency] || fxData.rate_to_ghs;
    const usdToGhs  = fxData.usd_to_ghs || fxData.rate_to_ghs;

    if (activePrice !== null) {
      let finalPurchasePriceUsd = 0;
      if (condition === 'used' && customPurchasePriceUsd) {
        finalPurchasePriceUsd = parseFloat(customPurchasePriceUsd);
      } else {
        const purchasePriceNative = parseFloat(purchasePrice) || 0;
        finalPurchasePriceUsd = activeCurrency === 'USD' ? purchasePriceNative : (purchasePriceNative * rateToGhs) / usdToGhs;
      }

      // Compute calculations cleanly
      const usdToOrigin = activeCurrency === 'USD' ? 1 : usdToGhs / rateToGhs;
      const freightNative = freightUsd * usdToOrigin;
      // Integer-year age, used only for the over-age CIF penalty bands
      // below (those are defined in whole-year cutoffs, e.g. "11 or 12
      // years"). Previously hardcoded to 2026 — now derived from the
      // actual current date so this doesn't silently go stale.
      const age = new Date().getFullYear() - parseInt(year);
      const { rate: depRate, ageConfidence } = resolveDepreciationRate(year, actualBuildDate);
      const depreciatedNative = activePrice * (1 - depRate);
      const insuranceNative = depreciatedNative * 0.01;
      const cifNative = depreciatedNative + freightNative + insuranceNative;
      const cifGhs = cifNative * rateToGhs;
      const cifUsd = cifGhs / usdToGhs;

      let overagePenaltyRate = 0;
      if (age === 11 || age === 12) overagePenaltyRate = 0.05;
      else if (age >= 13 && age <= 15) overagePenaltyRate = 0.20;
      else if (age >= 16) overagePenaltyRate = 0.50;
      const overagePenaltyGhs = cifGhs * overagePenaltyRate;

      // Import Duty rate now resolved per-vehicle from its HS Code via
      // HS_CODE_DUTY_RATES (see table near top of file). A flat rate was
      // tried twice here and verified wrong both times — 10% undercounted
      // large/hybrid vehicles, a since-reverted flat 20% overcounted
      // small-engine vehicles. Real ICUMS data confirms duty genuinely
      // varies by classification (5%/10%/20% depending on engine size and
      // vehicle type), so a single constant can't be correct for every
      // vehicle. activeHsCode was carried through from the selected trim
      // card; DEFAULT_DUTY_RATE (10%) applies when it's missing (e.g.
      // manual MSRP entries with no trim card) or unrecognized.
      const { rate: importDutyRate, resolvedCode: resolvedHsCode, matched: hsCodeMatched } = resolveDutyRate(activeHsCode);
      const importDuty   = cifGhs * importDutyRate;
      const nhil         = cifGhs * 0.025;
      const getfund      = cifGhs * 0.025;
      const importVat    = cifGhs * 0.15;
      const ecowas       = cifGhs * 0.005;
      const examFee      = cifGhs * 0.01;
      const network      = cifGhs * 0.004;
      const specialLevy  = cifGhs * 0.02;
      const eximLevy     = cifGhs * 0.0075;
      const auLevy       = cifGhs * 0.002;
      const disinfection = 35 * usdToGhs;
      // GHC 0.50 FLAT FEE — CORRECTED BACK from an earlier mistaken change
      // to cifGhs * 0.005. That change was based on a single ambiguous
      // early sample; two independent August 2026 ICUMS transactions
      // (Toyota Camry, Toyota Corolla — different CIF bases) both show
      // Vehicle Certification (Tax Code 16) as an identical flat 0.5,
      // not a value that scales with CIF. Reverted to match reality.
      const certFee      = 0.50;
      // 1% of CIF. Confirmed active via ICUMS samples (Tax Code 56, "1%
      // Withholding Tax on Import"), but it does NOT apply to every
      // importer — it's tied to the importer's own taxpayer/registration
      // status, which only the user can confirm. Controlled by the
      // applyWithholdingTax toggle (default true, see note at body
      // destructuring above) rather than always-on.
      const withholdingTax = applyWithholdingTax ? cifGhs * 0.01 : 0;

      const totalDutyGhs = importDuty + nhil + getfund + importVat + ecowas + examFee + network + specialLevy + eximLevy + auLevy + certFee + withholdingTax + 14.50 + disinfection + overagePenaltyGhs;
      const dynamicExchangeLabel = `1 ${activeCurrency} = GHC ${rateToGhs.toLocaleString('en-US', { minimumFractionDigits: 4 })}`;

      // Trim labels built by fetchMsrpLineup already prepend the model name
      // when it's not already present (see finalTrimLabel above), so a
      // multi-word model like "Accord Hybrid" ends up fully contained in
      // its own trim string, e.g. trim = "Accord Hybrid Touring". Naively
      // joining [model, trim] then duplicates it: "Accord Hybrid Accord
      // Hybrid Touring". Strip the model prefix back out of the trim
      // before joining, so the trim contributes only its distinguishing
      // part ("Touring") to the final label.
      const resolvedTrimLabel = activeTrimLabel || trim || '';
      const modelUpper = String(model || '').trim().toUpperCase();
      const trimUpper = String(resolvedTrimLabel).trim().toUpperCase();
      const trimWithoutModel = (modelUpper && trimUpper.startsWith(modelUpper))
        ? resolvedTrimLabel.trim().slice(model.trim().length).trim()
        : resolvedTrimLabel;

      return Response.json({
        success: true, isLineup: false, extendedSpecifications: extendedNhtsaData,
        result: {
          vehicle_label: [year, make, model, trimWithoutModel].filter(Boolean).join(' '),
          msrp_source: activeSource,
          msrp_source_type: msrp_source_type,
          exchange_rate: rateToGhs, exchange_rate_usd: usdToGhs,
          exchange_label: dynamicExchangeLabel, currency_code: activeCurrency,
          vehicle_age: age, depreciation_pct: depRate * 100, depreciation_confidence: ageConfidence, hdv_origin: Math.round(activePrice), hdv_currency: activeCurrency,
          withholding_tax_applied: applyWithholdingTax,
          hdv_formatted: `${Math.round(activePrice).toLocaleString()} ${activeCurrency}`, depreciated_value_origin: Math.round(depreciatedNative),
          freight_origin: Math.round(freightNative), insurance_origin: Math.round(insuranceNative), cif_origin: Math.round(cifNative),
          cif_ghs: parseFloat(cifGhs.toFixed(2)), cif_usd: parseFloat(cifUsd.toFixed(2)), overage_rate_label: overagePenaltyRate > 0 ? `${overagePenaltyRate * 100}%` : '0%',
          hs_code: resolvedHsCode,
          hs_code_matched: hsCodeMatched,
          import_duty_rate_label: `${(importDutyRate * 100).toFixed(0)}%${hsCodeMatched ? '' : ' (default — HS Code unavailable or unrecognized)'}`,
          duties: {
            import_duty: importDuty, nhil, getfund, import_vat: importVat, ecowas, exam_fee: examFee, network_charges: network,
            network_nhil: network * 0.025, network_getfund: network * 0.025, network_vat: network * 0.15, special_import_levy: specialLevy,
            exim_levy: eximLevy, au_levy: auLevy, cert_fee: certFee, withholding_tax: withholdingTax, shippers_fee: 9.00, moti_fee: 5.00, disinfection_fee: disinfection, overage_penalty: overagePenaltyGhs
          },
          total_duty_ghs: parseFloat(totalDutyGhs.toFixed(2)), total_duty_usd: parseFloat((totalDutyGhs / usdToGhs).toFixed(2)),
          purchase_price_usd: finalPurchasePriceUsd, freight_usd: freightUsd, insurance_usd: (insuranceNative / usdToOrigin),
          landed_cost_usd: parseFloat((finalPurchasePriceUsd + freightUsd + (insuranceNative / usdToOrigin) + (totalDutyGhs / usdToGhs)).toFixed(2)),
          landed_cost_ghs: parseFloat(((finalPurchasePriceUsd + freightUsd + (insuranceNative / usdToOrigin) + (totalDutyGhs / usdToGhs)) * usdToGhs).toFixed(2))
        }
      });
    }

    return Response.json({
      success: true, 
      isLineup: true, 
      lineup, 
      isFallback,
      noDataAvailable,
      requestedOrigin,
      availableOrigins,
      extendedSpecifications: extendedNhtsaData, 
      exchange_rates: fxData.all_rates
    });

  } catch (err) {
    return Response.json({ success: false, error: err.message, lineup: [], isLineup: true, isFallback: false, availableOrigins: [] });
  }
}