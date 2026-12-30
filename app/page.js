'use client'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useTokens } from './Context/TokenContext'
import PresetSelector from './components/PresetSelector'
import PricingModal from './components/PricingModal'
import { getGuaziLink, GUAZI_ORIGIN, GUAZI_LOGO, GUAZI_REF, guaziKey } from './components/guazi'
import { getCfjLink } from './components/car_from_japan'
import modelsList from '@/data/models_list.json'
// Convert a raw make_model entry like "audi_a1" into a clean display label "Audi A1".
// Alphanumeric tokens (e.g. "np300", "VS7") are upper-cased as codes rather than title-cased,
// and parenthetical alt-names (e.g. "(atlas)") are preserved with their own casing.
function formatModelLabel(raw) {
  return String(raw)
    .split(/[_\s]+/)
    .filter(Boolean)
    .map(token => {
      const match = token.match(/^([(]*)([^()]*)([)]*)$/);
      const prefix = match ? match[1] : '';
      const core = match ? match[2] : token;
      const suffix = match ? match[3] : '';
      let formatted;
      if (/\d/.test(core)) {
        formatted = core.toUpperCase();
      } else if (core.length) {
        formatted = core.charAt(0).toUpperCase() + core.slice(1).toLowerCase();
      } else {
        formatted = core;
      }
      return prefix + formatted + suffix;
    })
    .join(' ');
}
// Normalize models_list.json once into { raw, make, modelLabel } entries.
// Handles multi-word model tokens (e.g. "audi_e_tron") by splitting only on the first underscore.
const MODEL_INDEX = modelsList.map(item => {
  const raw = typeof item === 'string' ? item : (item.make_model || '');
  const firstUnderscore = raw.indexOf('_');
  const makeToken = firstUnderscore === -1 ? raw : raw.slice(0, firstUnderscore);
  const modelToken = firstUnderscore === -1 ? '' : raw.slice(firstUnderscore + 1);
  // A key ending in _cn (e.g. honda_accord_cn) is a Chinese-market-only model that must stay
  // separate from the multi-country model of the same name. It is selected as "Accord CN"
  // (which is what finds honda_accord_cn.json) and shown with a red CN tag in the picker.
  const isCn = /_cn$/i.test(modelToken);
  const baseToken = isCn ? modelToken.replace(/_cn$/i, '') : modelToken;
  return {
    raw,
    make: makeToken,
    isCn,
    displayLabel: formatModelLabel(baseToken),
    modelLabel: formatModelLabel(baseToken) + (isCn ? ' CN' : ''),
  };
}).filter(m => m.make && m.modelLabel);
const CONTINENT_ORIGIN_GROUPS = [
  {
    continent: 'North America',
    countries: [
      { label: 'USA', value: 'USA', code: 'US', currency: 'USD' },
      { label: 'Canada', value: 'Canada', code: 'CA', currency: 'CAD' }
    ]
  },
  {
    continent: 'Europe',
    countries: [
      { label: 'Germany', value: 'Germany', code: 'DE', currency: 'EUR' },
      { label: 'Belgium', value: 'Belgium', code: 'BE', currency: 'EUR' },
      { label: 'UK', value: 'UK', code: 'GB', currency: 'GBP' },
      { label: 'Netherlands', value: 'Netherlands', code: 'NL', currency: 'EUR' }
    ]
  },
  {
    continent: 'Asia & Middle East',
    countries: [
      { label: 'Japan', value: 'Japan', code: 'JP', currency: 'JPY' },
      { label: 'South Korea', value: 'South Korea', code: 'KR', currency: 'KRW' },
      { label: 'China', value: 'China', code: 'CN', currency: 'CNY' },
      { label: 'UAE', value: 'UAE', code: 'AE', currency: 'AED' }
    ]
  }
];
// Turns a lineup item's real specs (fuel, engine, transmission, drivetrain)
// into the small labelled chips shown on a trim card. Only values that exist
// in the data are returned, so a card never shows a made-up spec.
const SPEC_CHIP_STYLES = {
  slate: { background: '#f1f5f9', color: '#334155' },
  amber: { background: '#fef3c7', color: '#92400e' },
  green: { background: '#dcfce7', color: '#166534' },
};
function buildSpecChips(specs) {
  if (!specs) return [];
  const chips = [];
  if (specs.fuel) {
    const tone = /diesel/i.test(specs.fuel) ? 'amber' : /hybrid|electric|\bev\b/i.test(specs.fuel) ? 'green' : 'slate';
    chips.push({ label: specs.fuel, tone });
  }
  const liters = specs.engineL || (specs.engineCc ? specs.engineCc / 1000 : null);
  if (liters) {
    let engine = `${liters.toFixed(1)}L`;
    if (specs.cylinders) engine += ` ${specs.cylinders}-cyl`;
    if (specs.turbo) engine += ' Turbo';
    chips.push({ label: engine, tone: 'slate' });
  }
  if (specs.transmission) chips.push({ label: specs.transmission, tone: 'slate' });
  if (specs.drivetrain) chips.push({ label: specs.drivetrain, tone: 'slate' });
  return chips;
}
function getOriginCode(originValue) {
  for (const group of CONTINENT_ORIGIN_GROUPS) {
    const found = group.countries.find(c => c.value === originValue);
    if (found) return found.code;
  }
  return 'US';
}
// Used as a fallback when a preset record doesn't carry its own currency
// field — reuses the same origin→currency mapping already defined above
// rather than duplicating it.
function getCurrencyForOrigin(originValue) {
  for (const group of CONTINENT_ORIGIN_GROUPS) {
    const found = group.countries.find(c => c.value === originValue);
    if (found) return found.currency;
  }
  return 'USD';
}
function findContinentForCountry(countryValue) {
  for (const group of CONTINENT_ORIGIN_GROUPS) {
    if (group.countries.some(c => c.value === countryValue)) {
      return group.continent;
    }
  }
  return 'North America';
}
function fmtGhs(n) {
  return 'GHC ' + parseFloat(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtUsd(n) {
  return '$' + parseFloat(n || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}
function normaliseBodyType(nhtsa) {
  if (!nhtsa) return 'Sedan';
  const b = nhtsa.toLowerCase();
  if (b.includes('pickup') || b.includes('truck')) return 'Pickup Truck';
  if (b.includes('suv') || b.includes('sport utility') || b.includes('multipurpose') || b.includes('multi-purpose')) return 'SUV';
  if (b.includes('van') || b.includes('minivan')) return 'Van / Minivan';
  if (b.includes('hatchback')) return 'Hatchback';
  if (b.includes('coupe')) return 'Coupe';
  if (b.includes('bus') || b.includes('minibus')) return 'Bus';
  if (b.includes('electric')) return 'Electric Vehicle (EV)';
  return 'Sedan';
}
// Mobile Scroll Utility Function (Updated to scroll further down to action button)
function scrollToCalculator() {
  if (typeof window !== 'undefined' && window.innerWidth < 768) {
    const el = document.getElementById('calculator-action-section');
    if (el) {
      const yOffset = -20;
      const y = el.getBoundingClientRect().top + window.pageYOffset + yOffset;
      window.scrollTo({ top: y, behavior: 'smooth' });
    }
  }
}
export default function Home() {
  const { tokens, isUnlimited, spendToken } = useTokens()
  const [mode, setMode] = useState('free');
  const [activeContinent, setActiveContinent] = useState('North America');
  const [origin, setOrigin] = useState('USA');
  const [condition, setCondition] = useState('used');  
  const [actualCost, setActualCost] = useState('');    
  const [fields, setFields] = useState({
    year: '', make: '', model: '', trim: '', engine: '', bodyType: 'Sedan'
  });
  const [modelQuery, setModelQuery] = useState('');
  const [showModelSuggestions, setShowModelSuggestions] = useState(false);
  const [vin, setVin] = useState('');
  const [vinData, setVinData] = useState(null);
  const [vinStatus, setVinStatus] = useState('');
  const [vinError, setVinError] = useState('');
  const [purchasePrice, setPurchasePrice] = useState('');
  const [useManualMsrp, setUseManualMsrp] = useState(false);
  // WHT is a user-side fact (tied to the importer's own taxpayer/
  // registration status with GRA) — only the user can say whether it
  // applies to them, so this can't be inferred from vehicle data. Defaults
  // to true, matching the calculator's original always-on behavior, so
  // nobody's estimate silently changes just because this toggle shipped.
  const [applyWithholdingTax, setApplyWithholdingTax] = useState(true);
  // Optional real manufacture date (e.g. from a VIN door-jamb sticker,
  // dealer invoice, or listing). Only a user-reported real date resolves
  // the depreciation ambiguity for current/near-current model year
  // vehicles -- there's no reliable way to infer it from model year alone
  // (confirmed on two real 2026 Hondas: one built July 2025 that GRA
  // depreciated 15%, another that came back a confirmed 0%). Left blank
  // by default since most users won't have this on hand.
  const [actualBuildDate, setActualBuildDate] = useState('');
  const [freight, setFreight] = useState('1500');
  const [calcStatus, setCalcStatus] = useState('');
  const [calcError, setCalcError] = useState('');
  
  const [masterLineup, setMasterLineup] = useState([]);
  const [dropdownTrims, setDropdownTrims] = useState([]);
  const [lineupMeta, setLineupMeta] = useState({ isFallback: false, availableOrigins: [] });
  
  const [lineupLoading, setLineupLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  // INTERACTIVE POPUP MODAL HOOK STATES
  const [isPricingModalOpen, setIsPricingModalOpen] = useState(false);
  const [isLeadModalOpen, setIsLeadModalOpen] = useState(false);
  const [leadTargetType, setLeadTargetType] = useState('');  
  const [leadSubmitting, setLeadSubmitting] = useState(false);
  const [leadError, setLeadError] = useState('');
  const [leadForm, setLeadForm] = useState({ name: '', phone: '', email: '', notes: '', pickup: '', method: 'RoRo', timeline: 'Ready to ship now' });
  const [clearingAgentLeadSent, setClearingAgentLeadSent] = useState(false);
  const [cfjCopied, setCfjCopied] = useState(false);
  const [guaziCopied, setGuaziCopied] = useState(false);
  const [shippingLeadSent, setShippingLeadSent] = useState(false);
  async function fetchLineupForFields(targetFields, targetOrigin, allowAIFallback, vinOverride = null, manualMsrpOptions = null) {
    if (!targetFields.year || !targetFields.make || !targetFields.model) return;
    setLineupLoading(true);
    setCalcError('');
    setResult(null);
    setMasterLineup([]);
    setDropdownTrims([]);
    setLineupMeta({ isFallback: false, availableOrigins: [], noDataAvailable: false });
    const originCode = getOriginCode(targetOrigin);
    try {
      const res = await fetch('/api/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year: targetFields.year,
          make: targetFields.make,
          model: targetFields.model,
          engine: targetFields.engine,
          bodyType: targetFields.bodyType,
          origin: targetOrigin,
          originCode: originCode,
          freight,
          condition,
          vin: vinOverride || null,
          isLineupQuery: true,
          isBackgroundSync: !allowAIFallback,
          useManualMsrp: manualMsrpOptions?.useManualMsrp || false,
          purchasePrice: manualMsrpOptions?.purchasePrice || null,
          applyWithholdingTax,
          actualBuildDate: actualBuildDate || null,
        }),
      });
      const data = await res.json();
      if (res.ok && data.isLineup && data.noDataAvailable) {
        setLineupMeta({ isFallback: false, availableOrigins: [], noDataAvailable: true });
      } else if (res.ok && data.isLineup && data.lineup) {
        setMasterLineup(data.lineup);
        setLineupMeta({
          isFallback: !!data.isFallback,
          availableOrigins: data.availableOrigins || [],
          noDataAvailable: false
        });
        
        const extractedTrims = data.lineup.map(item => {
          const modelName = targetFields.model.toUpperCase();
          let cleanLabel = item.trim.toUpperCase();
          if (cleanLabel.startsWith(modelName)) {
            cleanLabel = cleanLabel.replace(modelName, '').trim();
          }
          return cleanLabel;
        });
        
        const uniqueOptions = Array.from(new Set(extractedTrims)).filter(Boolean).sort();
        setDropdownTrims(uniqueOptions);
        setTimeout(scrollToCalculator, 100);
      } else if (data.error) {
        setCalcError(data.error);
      }
    } catch (err) {
      console.error('Lineup integration failed:', err.message);
      setCalcError('Connection failed. Please check your internet network and try again.');
    } finally {
      setLineupLoading(false);
    }
  }
  function handleSelectOrigin(newOrigin) {
    setOrigin(newOrigin);
    setResult(null);
    setClearingAgentLeadSent(false);
    setShippingLeadSent(false);
    if (fields.year && fields.make && fields.model) {
      fetchLineupForFields(fields, newOrigin, false, vinData?.vin || null);
    }
  }
  function handleLoadVehiclePreset(payload) {
    setMode('free');
    const newFields = {
      year: String(payload.year || ''),
      make: payload.make || '',
      model: payload.model || '',
      trim: '', 
      engine: payload.engine || '',
      bodyType: payload.bodyType || 'Sedan'
    };
    const targetOrigin = payload.origin || 'USA';
    setFields(newFields);
    setModelQuery(newFields.model || '');
    setShowModelSuggestions(false);
    setOrigin(targetOrigin);
    setActiveContinent(findContinentForCountry(targetOrigin));
    setPurchasePrice('');
    setCondition('used'); 
    setVin('');
    setVinData(null);
    setCalcError('');
    setResult(null);
    setClearingAgentLeadSent(false);
    setShippingLeadSent(false);

    // Quick Presets used to manufacture a single fake trim entry directly
    // from payload.hdv (one price, no variant choice). That diverged from
    // the real local-file lineup fetchMsrpLineup returns — e.g. a preset
    // click showed 1 "Base / Standard" Accord trim while the real US
    // record actually has 17 trims (LX, Sport, EX-L, Touring, etc), which
    // only appeared once the user manually switched origin and back. A
    // single-trim shortcut is also actively unhelpful for anyone whose
    // preferred trim isn't the base model. So a preset click now runs the
    // same real lineup search manual entry and origin-switching already
    // use, giving the full, correct trim list immediately on first click.
    fetchLineupForFields(newFields, targetOrigin, false, null);
  }
  function handleManualCalculateTrigger() {
    if (!fields.year || !fields.make || !fields.model) {
      setCalcError('Please enter the Year, Make, and Model of the vehicle.');
      return;
    }
    setResult(null);
    setClearingAgentLeadSent(false);
    setShippingLeadSent(false);
    fetchLineupForFields(fields, origin, true, vinData?.vin || null);
  }
  async function runCalculationWithUserMsrp() {
    if (!purchasePrice || parseFloat(purchasePrice) <= 0) {
      setCalcError('Please enter a valid MSRP price.');
      return;
    }
    
    setResult(null);
    setClearingAgentLeadSent(false);
    setShippingLeadSent(false);
    setCalcStatus('Calculating itemized customs duty and port clearing taxes...');
    
    try {
      const res = await fetch('/api/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year: fields.year,
          make: fields.make,
          model: fields.model,
          trim: `${fields.model} User-Provided MSRP`,
          engine: fields.engine,
          bodyType: fields.bodyType,
          origin,
          originCode: getOriginCode(origin),
          purchasePrice,
          freight,
          condition,
          vin: vinData?.vin || null,
          selectedPrice: parseFloat(purchasePrice),
          selectedCurrency: 'USD',
          selectedSource: 'User-Provided MSRP',
          selectedTrim: `${fields.model} User-Provided MSRP`,
          useManualMsrp: true,
          isLineupQuery: false,
          isBackgroundSync: false,
          applyWithholdingTax,
          actualBuildDate: actualBuildDate || null
        }),
      });
      
      const data = await res.json();
      setCalcStatus('');
      
      if (!res.ok) {
        setCalcError(data.error || 'Calculation failed. Please check your inputs and try again.');
        return;
      }
      
      setResult(data.result);
      setTimeout(scrollToCalculator, 100);
    } catch (e) {
      setCalcStatus('');
      setCalcError('Connection error. Please check your network connection.');
    }
  }
  async function decodeVin() {
    const v = vin.trim().toUpperCase();
    if (v.length !== 17) { setVinError('Please enter a full 17-character VIN (Chassis Number).'); return; }
    if (!isUnlimited && tokens < 1) {
      setVinError('You have no tokens left. Please buy tokens to use automatic VIN lookup.');
      setIsPricingModalOpen(true);
      return;
    }
    setVinError('');
    setVinStatus('Searching VIN in official database...');
    setVinData(null);
    setResult(null);
    setMasterLineup([]);
    setDropdownTrims([]);
    setClearingAgentLeadSent(false);
    setShippingLeadSent(false);
    try {
      const res = await fetch(`/api/decode-vin?vin=${v}`);
      const data = await res.json();
      if (!res.ok) {
        setVinStatus('');
        setMode('free');
        setVinError('Could not auto-fill details for this VIN. Please enter car details manually.');
        return;
      }
      const spendOk = await spendToken();
      if (!spendOk) {
        setVinStatus('');
        setVinError('Could not process token payment. Please try again or buy more tokens.');
        setIsPricingModalOpen(true);
        return;
      }
      const v2 = data.vehicle;
      const newFields = {
        year: v2.year || '',
        make: v2.make || '',
        model: v2.model || '',
        trim: '', 
        engine: v2.engine || '',
        bodyType: normaliseBodyType(v2.bodyType),
      };
      setFields(newFields);
      setModelQuery(newFields.model || '');
      setShowModelSuggestions(false);
        
      let detectedOrigin = 'USA';
      if (v2.plantCountry) {
        const plant = v2.plantCountry.toLowerCase();
        if (plant.includes('canada') || v.startsWith('2')) detectedOrigin = 'Canada';
        else if (plant.includes('belgium')) detectedOrigin = 'Belgium';
        else if (plant.includes('germany') || v.startsWith('W')) detectedOrigin = 'Germany';
        else if (plant.includes('netherlands')) detectedOrigin = 'Netherlands';
        else if (plant.includes('japan') || v.startsWith('J')) detectedOrigin = 'Japan';
        else if (plant.includes('korea') || v.startsWith('K')) detectedOrigin = 'South Korea';
        else if (plant.includes('china') || v.startsWith('L')) detectedOrigin = 'China';
        else if (plant.includes('united kingdom') || v.startsWith('S')) detectedOrigin = 'UK';
        else if (plant.includes('united arab emirates') || plant.includes('uae')) detectedOrigin = 'UAE';
      }
      setOrigin(detectedOrigin);
      setActiveContinent(findContinentForCountry(detectedOrigin));
      setVinData(v2);
      setVinStatus('');
      fetchLineupForFields(newFields, detectedOrigin, false, v);
    } catch (e) {
      setVinStatus('');
      setVinError('VIN lookup timed out. Please try again or fill in the details manually.');
    }
  }
  async function runFinalCalculation(selectedOption) {
    setCalcError('');
    setCalcStatus('Calculating itemized customs duty and port clearing taxes...');
         
    try {
      const res = await fetch('/api/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year: fields.year,
          make: fields.make,
          model: fields.model,
          trim: selectedOption.trim,
          engine: fields.engine,
          bodyType: fields.bodyType,
          origin,
          originCode: getOriginCode(origin),
          purchasePrice, 
          freight,
          condition,
          customPurchasePriceUsd: condition === 'used' && actualCost ? actualCost : null,
          vin: vinData?.vin || null,
          selectedPrice: selectedOption.price,
          selectedCurrency: selectedOption.currency,
          selectedSource: selectedOption.source,
          selectedTrim: selectedOption.trim,
          selectedHsCode: selectedOption.hsCode || null,
          isLineupQuery: false,
          isBackgroundSync: false,
          applyWithholdingTax,
          actualBuildDate: actualBuildDate || null
        }),
      });
         
      const data = await res.json();
      setCalcStatus('');
         
      if (!res.ok) {
        setCalcError(data.error || 'Calculation failed. Please check your inputs and try again.');
        return;
      }
      setResult(data.result);
      setTimeout(scrollToCalculator, 100);
    } catch (e) {
      setCalcStatus('');
      setCalcError('Connection error. Please check your network connection.');
    }
  }
  async function downloadPdf() {
    if (!result) return;
    setPdfLoading(true);
    try {
      const res = await fetch('/api/generate-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          result,
          vehicleData: { ...fields, origin, originCode: getOriginCode(origin), vin: vinData?.vin || null },
          isLeadSubmitted: clearingAgentLeadSent || shippingLeadSent
        }),
      });
      if (!res.ok) throw new Error('PDF generation failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CEDIDUTY-Report-${result.vehicle_label?.replace(/\s+/g, '-') || 'Statement'}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      alert('Could not download PDF. Please try again in a few moments.');
    }
    setPdfLoading(false);
  }
  function switchMode(m) {
    setMode(m);
    setResult(null);
    setMasterLineup([]);
    setDropdownTrims([]);
    setCalcError('');
    setPurchasePrice('');
    setUseManualMsrp(false);
    if (m === 'free') setVinData(null);
  }
  function triggerOpenLeadModal(serviceTypeString) {
    setLeadTargetType(serviceTypeString);
    setLeadError('');
    setLeadForm({ name: '', phone: '', email: '', notes: '', pickup: '', method: 'RoRo', timeline: 'Ready to ship now' });
    setIsLeadModalOpen(true);
  }
  async function executeLeadFormSubmission(e) {
    e.preventDefault();
    setLeadError('');
    setLeadSubmitting(true);
    try {
      // For shipping requests, fold the shipping-specific answers into the notes
      // so they reach whoever receives the lead without needing a route change.
      const isShippingLead = leadTargetType === 'Shipping Services';
      const shippingSummary = isShippingLead
        ? `Pickup location: ${leadForm.pickup || 'Not provided'} | Method: ${leadForm.method} | Timeline: ${leadForm.timeline}`
        : '';
      const combinedNotes = [shippingSummary, leadForm.notes].filter(Boolean).join('\n');
      const response = await fetch('/api/send-lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadDetails: { ...leadForm, notes: combinedNotes, type: leadTargetType },
          vehicleContext: { ...fields, origin, originCode: getOriginCode(origin), vin: vinData?.vin || null },
          calculationResult: result
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setLeadError(data.error || 'Could not send request. Please try again.');
        setLeadSubmitting(false);
        return;
      }
      if (leadTargetType === 'Clearing Agent Support') {
        setClearingAgentLeadSent(true);
      } else {
        setShippingLeadSent(true);
      }
      setIsLeadModalOpen(false);
      alert('Request sent successfully! An agent will get in touch with you shortly.');
    } catch (err) {
      setLeadError('Network connection timeout. Please try submitting again.');
    } finally {
      setLeadSubmitting(false);
    }
  }
  const displayedLineupCards = masterLineup.filter(item => {
    if (!fields.trim) return true;
    const itemTrimUpper = item.trim.toUpperCase();
    const searchTrimUpper = fields.trim.toUpperCase();
    return itemTrimUpper.includes(searchTrimUpper) || searchTrimUpper.includes(itemTrimUpper);
  });
  const d = result?.duties || {};
  // Guazi affiliate link: only for China origin and only for mapped models.
  const guaziLink = result ? getGuaziLink(origin, fields.make, fields.model, fields.year) : null;
  // Car From Japan referral box: Japan origin only.
  const cfjLink = result ? getCfjLink(origin, fields.make, fields.model, fields.year) : null;
  useEffect(() => {
    if (result && origin === GUAZI_ORIGIN && !guaziLink && typeof window !== 'undefined' && window.gtag) {
      window.gtag('event', 'guazi_unmapped', { model_key: guaziKey(fields.make, fields.model), year: Number(fields.year) || null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  return (
    <div suppressHydrationWarning>
      <style suppressHydrationWarning>{`
        .premium-input-field { transition: all 0.2s ease-in-out !important; border: 1px solid #d1d5db !important; border-radius: 8px !important; width: 100% !important; box-sizing: border-box !important; }
        .premium-input-field:focus { border-color: #05643c !important; box-shadow: 0 0 0 3px rgba(5, 100, 60, 0.18) !important; outline: none !important; }
        .premium-card-wrapper { border-radius: 16px !important; border: 1px solid #e2e8f0 !important; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05) !important; background: #ffffff !important; overflow: hidden; width: 100%; box-sizing: border-box; }
        .premium-interactive-tab { transition: all 0.2s ease !important; border-radius: 6px !important; }
        .premium-interactive-tab.active { box-shadow: inset 0 2px 4px rgba(0,0,0,0.06), 0 4px 6px -1px rgba(5, 100, 60, 0.2) !important; }
        .mode-tab:not(.active) { background-color: transparent !important; color: #334155 !important; }
        .report-section-title { font-size: 14px; font-weight: 750; color: #1e293b; background: #f8fafc; padding: 8px 12px; margin-top: 24px; border-left: 4px solid #05643c; border-radius: 0 4px 4px 0; }
        .report-table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
        .report-table td { padding: 10px 12px; border-bottom: 1px solid #f1f5f9; }
        .td-label { color: #475569; }
        .td-value { text-align: right; font-weight: 600; color: #0f172a; }
        .total-row td { background: #f0fdf4; font-weight: 700 !important; color: #166534 !important; border-top: 2px solid #bbf7d0; }
        .marketplace-card { border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; background: #fafafa; display: flex; flex-direction: column; justify-content: space-between; gap: 12px; transition: all 0.2s ease; }
        .marketplace-card:hover { border-color: #05643c; background: #ffffff; box-shadow: 0 4px 12px rgba(0,0,0,0.03); }
        .modal-overlay-blur { position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(15, 23, 42, 0.6); backdrop-filter: blur(4px); z-index: 999; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
        .modal-inner-surface { background: #ffffff; width: 100%; max-width: 460px; border-radius: 16px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.1), 0 10px 10px -5px rgba(0,0,0,0.04); overflow: hidden; animation: modalPop 0.25s cubic-bezier(0.16, 1, 0.3, 1); }
        @keyframes modalPop { from { opacity: 0; transform: scale(0.95) translateY(10px); } to { opacity: 1; transform: scale(1) translateY(0); } }
        
        .app-container-grid {
          display: grid;
          grid-template-columns: 1fr;
          gap: 20px;
          max-width: 1440px;
          margin: 0 auto;
          width: 100%;
          padding: 0 16px;
          box-sizing: border-box;
        }
        .sidebar-wrap { display: contents; }
        .presets-item { order: 1; }
        .calculator-item { order: 2; }
        .howitworks-item { order: 3; }
        @media (min-width: 1024px) {
          .app-container-grid {
            grid-template-columns: minmax(0, 1.8fr) 380px;
            gap: 28px;
            padding: 0 24px;
            align-items: start;
          }
          .calculator-item { order: initial; }
          .sidebar-wrap {
            display: flex;
            flex-direction: column;
            gap: 20px;
          }
          .presets-item { order: initial; }
          .howitworks-item { order: initial; }
        }
        .guazi-box {
          margin-top: 16px;
          padding: 16px;
          border: 1px solid #bbf7d0;
          border-radius: 10px;
          background-color: #f0fdf4;
          background-image:
            linear-gradient(90deg, #f0fdf4 0%, #f0fdf4 38%, rgba(240,253,244,0) 70%),
            url(/guazi-logo.png);
          background-repeat: no-repeat;
          background-position: right center;
          background-size: 100% 100%, cover;
          min-height: 128px;
          box-sizing: border-box;
        }
        .guazi-box-text { max-width: 72%; }
        .cfj-box {
          margin-top: 16px;
          padding: 16px;
          border: 1px solid #bfdbfe;
          border-radius: 10px;
          background-color: #eff6ff;
          background-image:
            linear-gradient(90deg, #eff6ff 0%, #eff6ff 38%, rgba(239,246,255,0) 70%),
            url(/cfj-banner.png);
          background-repeat: no-repeat;
          background-position: right center;
          background-size: 100% 100%, cover;
          min-height: 190px;
          box-sizing: border-box;
        }
        .cfj-box-text { max-width: 72%; }
        @media (max-width: 640px) {
          .guazi-box {
            background-image:
              linear-gradient(180deg, #f0fdf4 0%, #f0fdf4 40%, rgba(240,253,244,0) 100%),
              url(/guazi-logo.png);
            background-size: 100% 100%, 100% auto;
            background-position: center, center bottom;
            padding-bottom: 130px;
            min-height: 0;
          }
          .guazi-box-text { max-width: 100%; }
          .cfj-box {
            background-image:
              linear-gradient(180deg, #eff6ff 0%, #eff6ff 40%, rgba(239,246,255,0) 100%),
              url(/cfj-banner.png);
            background-size: 100% 100%, 100% auto;
            background-position: center, center bottom;
            padding-bottom: 130px;
            min-height: 0;
          }
          .cfj-box-text { max-width: 100%; }
        }
        .responsive-form-grid {
          display: grid;
          grid-template-columns: 1fr;
          gap: 16px;
          margin-bottom: 20px;
        }
        @media (min-width: 640px) {
          .responsive-form-grid {
            grid-template-columns: 1fr 1fr;
          }
        }
        .metrics-grid {
          display: grid;
          grid-template-columns: 1fr;
          gap: 12px;
          margin: 20px 0;
        }
        @media (min-width: 640px) {
          .metrics-grid {
            grid-template-columns: 1fr 1fr 1fr;
          }
        }
        .responsive-two-cols {
          display: grid;
          grid-template-columns: 1fr;
          gap: 16px;
        }
        @media (min-width: 640px) {
          .responsive-two-cols {
            grid-template-columns: 1fr 1fr;
          }
        }
      `}</style>
      {/* BACKGROUND IMAGE & OVERLAY */}
      <div style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', zIndex: -2, overflow: 'hidden', backgroundColor: '#090d16' }}>
        <Image src="/bg-hero.jpg" alt="Tema Harbor Terminal Background" fill priority quality={95} style={{ objectFit: 'cover' }} />
        <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', background: 'linear-gradient(180deg, rgba(15, 23, 42, 0.20) 0%, rgba(15, 23, 42, 0.40) 100%)' }} />
      </div>
      <div className="hero" style={{ background: 'linear-gradient(135deg, #05643c, #047857)', padding: '32px 16px', color: '#ffffff', textAlign: 'center', marginBottom: '24px', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%' }}>
        
        {/* HERO LOGO & TITLE CONTAINER */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '14px', marginBottom: '16px', background: 'rgba(255, 255, 255, 0.12)', padding: '6px 20px 6px 10px', borderRadius: '50px', border: '1px solid rgba(255, 255, 255, 0.2)', backdropFilter: 'blur(8px)', boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}>
          <Image 
            src="/logo.png" 
            alt="CEDIDUTY Official Logo" 
            width={72} 
            height={72}
            priority
            style={{ 
              width: '72px', 
              height: '72px', 
              objectFit: 'contain', 
              filter: 'drop-shadow(0 3px 6px rgba(0,0,0,0.3))',
              imageRendering: '-webkit-optimize-contrast'
            }} 
          />
          <span style={{ fontSize: '26px', fontWeight: '900', letterSpacing: '0.06em', color: '#ffffff', textShadow: '0 2px 4px rgba(0,0,0,0.2)' }}>CEDIDUTY</span>
        </div>
        <h1 style={{ margin: '0 0 6px 0', fontSize: 'clamp(24px, 5vw, 32px)', fontWeight: '800', letterSpacing: '-0.025em', textAlign: 'center', width: '100%' }}>
          Ghana Vehicle Import Duty Calculator
        </h1>
        <p style={{ margin: '0 auto 16px auto', fontSize: '14px', opacity: 0.95, fontWeight: '400', textAlign: 'center', maxWidth: '600px', lineHeight: '1.4' }}>
          Instant GRA Customs Tax & Port Duty Estimator • Compliant with Customs Act 2015 (Act 891)
        </p>
        
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap', width: '100%' }}>
          {['Official GRA Formulas', 'Live BoG Exchange Rates', 'Instant VIN Lookup', '100% Free Duty Reports'].map((badge) => (
            <span key={badge} style={{ fontSize: '11px', fontWeight: '600', background: 'rgba(255, 255, 255, 0.16)', padding: '5px 12px', borderRadius: '20px', border: '1px solid rgba(255, 255, 255, 0.25)', backdropFilter: 'blur(4px)' }}>
              {badge}
            </span>
          ))}
        </div>
      </div>
      <div className="app-container-grid">
        
        {/* MAIN CALCULATOR FORM & RESULTS */}
        <div className="page-content calculator-item" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          <div className="premium-card-wrapper">
            <div className="card-body" style={{ padding: '20px' }}>
              
              <div className="mode-tabs" style={{ display: 'flex', width: '100%', borderRadius: '10px', padding: '4px', background: '#f1f5f9', marginBottom: '20px', boxSizing: 'border-box' }}>
                <button 
                  className={`mode-tab premium-interactive-tab ${mode === 'free' ? 'active' : ''}`} 
                  onClick={() => switchMode('free')}
                  style={{ 
                    flex: 1, padding: '10px', borderRadius: '8px', border: 'none', fontSize: '12px', fontWeight: '700', cursor: 'pointer', transition: 'all 0.2s ease', 
                    backgroundColor: mode === 'free' ? '#05643c' : 'transparent', color: mode === 'free' ? '#ffffff' : '#334155' 
                  }}
                >
                  📋 Manual Search (Free)
                </button>
                <button 
                  className={`mode-tab premium-interactive-tab ${mode === 'premium' ? 'active' : ''}`} 
                  onClick={() => switchMode('premium')}
                  style={{ 
                    flex: 1, padding: '10px', borderRadius: '8px', border: 'none', fontSize: '12px', fontWeight: '700', cursor: 'pointer', transition: 'all 0.2s ease', 
                    backgroundColor: mode === 'premium' ? '#0f172a' : 'transparent', color: mode === 'premium' ? '#ffffff' : '#334155', 
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' 
                  }}
                >
                  ⚡ Instant VIN Autofill 
                  <span style={{ backgroundColor: mode === 'premium' ? '#e2e8f0' : '#cbd5e1', color: '#0f172a', padding: '2px 6px', borderRadius: '6px', fontSize: '10px', fontWeight: '800' }}>
                    1 TOKEN
                  </span>
                </button>
              </div>
              {mode === 'premium' && (
                <div style={{ padding: '16px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '20px', boxSizing: 'border-box' }}>
                  <div style={{ fontSize: '14px', fontWeight: '600', color: '#1e293b', marginBottom: '4px' }}>Automatic VIN Search</div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '14px', lineHeight: '1.4' }}>
                    Type in your 17-character Chassis Number (VIN) to automatically fetch your car specifications. Uses 1 token from your balance.
                  </div>
                  <div className="form-group full" style={{ marginBottom: 0 }}>
                    <div className="vin-row" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <input id="vin-input-field" className="form-input premium-input-field" type="text" placeholder="e.g. 1FTEW1EP9HFC23632" maxLength={17} value={vin} onChange={e => setVin(e.target.value.toUpperCase())} style={{ flex: 1, minWidth: '200px', padding: '10px 12px' }} />
                      <button className="vin-decode-btn" style={{ borderRadius: '8px', padding: '10px 18px', background: '#05643c', color: '#ffffff', fontWeight: '700', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={decodeVin}>Decode VIN</button>
                    </div>
                    {vinStatus && <div className="status-bar" style={{ marginTop: '8px', fontSize: '12px', color: '#05643c' }}>{vinStatus}</div>}
                    
                    {vinError && (
                      <div style={{ marginTop: '12px', padding: '10px 14px', background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <span style={{ fontSize: '12px', color: '#dc2626', fontWeight: '500' }}>{vinError}</span>
                        {!isUnlimited && tokens < 1 && (
                          <button
                            type="button"
                            onClick={() => setIsPricingModalOpen(true)}
                            style={{ background: '#05643c', color: '#ffffff', border: '1px solid #05643c', padding: '6px 14px', borderRadius: '6px', fontWeight: '700', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap' }}
                          >
                            Buy Tokens 🪙
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {mode === 'free' && (
                <div style={{ padding: '12px 16px', background: '#f0fdf4', borderRadius: '8px', border: '1px solid #bbf7d0', color: '#166534', fontSize: '12px', fontWeight: '500', marginBottom: '20px', lineHeight: '1.4' }}>
                  💡 <strong>Free Mode Active:</strong> Select a car from the quick presets or choose from our verified database models below to calculate duty instantly for free.
                </div>
              )}
              <div className="responsive-form-grid">
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Year of Manufacture *</label>
                  <input className="form-input premium-input-field" type="number" placeholder="e.g. 2022" value={fields.year} onChange={e => setFields(p => ({ ...p, year: e.target.value }))} disabled={mode === 'premium' && !vinData} style={{ padding: '10px 12px' }} />
                </div>
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Car Make *</label>
                  <input
                    className="form-input premium-input-field"
                    type="text"
                    placeholder="e.g. Hyundai, Toyota"
                    value={fields.make}
                    onChange={e => {
                      const val = e.target.value;
                      setFields(p => ({ ...p, make: val, model: '' }));
                      setModelQuery('');
                      setShowModelSuggestions(false);
                    }}
                    disabled={mode === 'premium' && !vinData}
                    style={{ padding: '10px 12px' }}
                  />
                </div>
                {/* PREDETERMINED SMART MODEL SELECTION FIELD — make-scoped, selection-only search */}
                <div className="form-group" style={{ position: 'relative' }}>
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Car Model *</label>
                  {(() => {
                    const normalizedMake = fields.make.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
                    const query = modelQuery.trim().toLowerCase();
                    const matchedModels = (normalizedMake && query.length >= 2)
                      ? MODEL_INDEX.filter(m => m.make === normalizedMake && m.modelLabel.toLowerCase().includes(query))
                      : [];
                    const modelKnownMake = normalizedMake && MODEL_INDEX.some(m => m.make === normalizedMake);
                    return (
                      <>
                        <input
  className="form-input premium-input-field"
  type="text"
  placeholder={
    mode === 'premium'
      ? 'Enter any model name...'
      : !fields.make
        ? 'Enter car make first...'
        : 'Type 2+ letters (e.g. "el" for Elantra)...'
  }
  value={mode === 'premium' ? fields.model : modelQuery}
  onChange={e => {
    const val = e.target.value;
    if (mode === 'premium') {
      setFields(p => ({ ...p, model: val }));
    } else {
      setModelQuery(val);
      setFields(p => ({ ...p, model: '' }));
      setShowModelSuggestions(val.trim().length >= 2);
    }
  }}
  onFocus={() => setShowModelSuggestions(modelQuery.trim().length >= 2)}
  onBlur={() => setTimeout(() => setShowModelSuggestions(false), 150)}
  disabled={mode === 'premium' && !vinData}
  autoComplete="off"
  style={{ padding: '10px 12px' }}
/>
                        {mode === 'free' && showModelSuggestions && matchedModels.length > 0 && (
                          <ul style={{
                            position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20,
                            margin: '4px 0 0 0', padding: '4px', listStyle: 'none',
                            background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px',
                            boxShadow: '0 10px 25px -5px rgba(0,0,0,0.1)', maxHeight: '220px', overflowY: 'auto'
                          }}>
                            {matchedModels.map(m => (
                              <li
                                key={m.raw}
                                onMouseDown={() => {
                                  setFields(p => ({ ...p, model: m.modelLabel }));
                                  setModelQuery(m.modelLabel);
                                  setShowModelSuggestions(false);
                                  if (m.isCn) {
                                    // Chinese-only models only have China-origin records.
                                    setOrigin('China');
                                    setActiveContinent(findContinentForCountry('China'));
                                  }
                                }}
                                style={{ position: 'relative', padding: m.isCn ? '8px 10px 8px 42px' : '8px 10px', fontSize: '13px', color: '#1e293b', cursor: 'pointer', borderRadius: '6px' }}
                                onMouseEnter={e => { e.currentTarget.style.background = '#f0fdf4'; }}
                                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                              >
                                {m.isCn && (
                                  <span style={{ position: 'absolute', top: 0, left: 0, background: '#dc2626', color: '#ffffff', fontSize: '10px', fontWeight: '800', letterSpacing: '0.04em', lineHeight: 1, padding: '4px 7px', borderRadius: '6px 0 6px 0' }}>
                                    CN
                                  </span>
                                )}
                                {m.displayLabel}
                              </li>
                            ))}
                          </ul>
                        )}
                        {mode === 'free' && showModelSuggestions && query.length >= 2 && matchedModels.length === 0 && (
                          <div style={{
                            position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20,
                            marginTop: '4px', padding: '10px 12px', fontSize: '12px', color: '#92400e',
                            background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px'
                          }}>
                            {modelKnownMake
                              ? `No preloaded model matches "${modelQuery.trim()}" for ${fields.make}.`
                              : `No preloaded models found for "${fields.make}". Check the spelling, or use VIN Autofill for custom imports.`}
                          </div>
                        )}
                      </>
                    );
                  })()}
                  {mode === 'free' && (
                    <span style={{ fontSize: '10px', color: '#64748b', marginTop: '3px', display: 'block' }}>
                      Enter the make first, then type at least 2 letters and select a model from the list.
                    </span>
                  )}
                </div>
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Trim Variant (Optional)</label>
                  <input 
                    className="form-input premium-input-field" 
                    type="text" 
                    list="available-trim-options" 
                    placeholder={dropdownTrims.length > 0 ? 'Select trim variant...' : 'Optional — Leave blank'}
                    value={fields.trim} 
                    onChange={e => setFields(p => ({ ...p, trim: e.target.value }))} 
                    style={{ padding: '10px 12px' }}
                  />
                  <datalist id="available-trim-options">
                    {dropdownTrims.map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </datalist>
                </div>
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Engine Capacity Size</label>
                  <input className="form-input premium-input-field" type="text" placeholder="Optional — e.g. 2.0L" value={fields.engine} onChange={e => setFields(p => ({ ...p, engine: e.target.value }))} style={{ padding: '10px 12px' }} />
                </div>
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Body Type</label>
                  <select className="form-select premium-input-field" value={fields.bodyType} onChange={e => setFields(p => ({ ...p, bodyType: e.target.value }))} style={{ padding: '10px 12px' }}>
                    <option>Sedan</option>
                    <option>SUV</option>
                    <option>Pickup Truck</option>
                    <option>Van / Minivan</option>
                    <option>Hatchback</option>
                    <option>Commercial / Heavy Duty</option>
                    <option>Minibus/Bus</option>
                  </select>
                </div>
              </div>
              <div className="responsive-form-grid" style={{ marginBottom: '16px' }}>
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Customs Base Price / MSRP (USD)</label>
                  <input className="form-input premium-input-field" type="number" placeholder="Estimated original price" value={purchasePrice} onChange={e => setPurchasePrice(e.target.value)} style={{ padding: '10px 12px' }} />
                </div>
                {condition === 'used' && (
                  <div className="form-group">
                    <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Actual Purchase Price (USD)</label>
                    <input className="form-input premium-input-field" type="number" placeholder="What you paid for the car" value={actualCost} onChange={e => setActualCost(e.target.value)} style={{ padding: '10px 12px' }} />
                  </div>
                )}
                <div className="form-group">
                  <label className="form-label" style={{ fontSize: '12px', fontWeight: '700', color: '#334155', display: 'block', marginBottom: '6px' }}>Freight Shipping Cost (USD)</label>
                  <input className="form-input premium-input-field" type="number" value={freight} onChange={e => setFreight(e.target.value)} style={{ padding: '10px 12px' }} />
                  <button
                    type="button"
                    onClick={() => triggerOpenLeadModal('Shipping Services')}
                    style={{ background: 'none', border: 'none', padding: 0, marginTop: '4px', fontSize: '11px', color: '#05643c', fontWeight: '600', textDecoration: 'underline', cursor: 'pointer', textAlign: 'left' }}
                  >
                    Not sure of your shipping cost? Get a real quote
                  </button>
                </div>
              </div>
              {/* ACTUAL BUILD DATE — optional, resolves the depreciation ambiguity for
                  current/near-current model year vehicles instead of guessing */}
              <div className="form-group full" style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '16px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px' }}>
                <div style={{ flex: 1 }}>
                  <label htmlFor="actual-build-date" style={{ fontSize: '12px', color: '#334155', display: 'block', marginBottom: '6px', lineHeight: '1.4' }}>
                    <strong>Actual Manufacture Date (optional)</strong> — for a current or upcoming model year vehicle, depreciation can genuinely be 0% or 15% depending on when it was actually built, and we can't tell which without this. Check the door-jamb VIN sticker (shows a date like "07/25") or your invoice. Leave blank if you don't have it.
                  </label>
                  <input
                    id="actual-build-date"
                    className="form-input premium-input-field"
                    type="month"
                    value={actualBuildDate}
                    onChange={e => setActualBuildDate(e.target.value)}
                    style={{ padding: '10px 12px', maxWidth: '200px' }}
                  />
                </div>
              </div>
              {/* WITHHOLDING TAX TOGGLE — user-side fact only the importer can confirm */}
              <div className="form-group full" style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '16px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px' }}>
                <input
                  type="checkbox"
                  id="apply-wht-checkbox"
                  checked={applyWithholdingTax}
                  onChange={e => setApplyWithholdingTax(e.target.checked)}
                  style={{ marginTop: '2px', cursor: 'pointer' }}
                />
                <label htmlFor="apply-wht-checkbox" style={{ fontSize: '12px', color: '#334155', cursor: 'pointer', margin: 0, lineHeight: '1.4' }}>
                  <strong>Apply 1% Withholding Tax (WHT)</strong> — WHT doesn't apply to every importer. Turn this on only if you're a VAT/TIN-registered importer subject to withholding tax on this transaction. If you're unsure, leave it on to match the standard estimate, or check with your clearing agent.
                </label>
              </div>
              {/* REACTIVE CONTINENT & COUNTRY ORIGIN SELECTOR - PRESERVED EXACTLY */}
              <div className="form-group full" style={{ marginTop: 16 }}>
                <label className="form-label" style={{ fontWeight: '700', color: '#1e293b', marginBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '4px', fontSize: '12px' }}>
                  <span>Country Shipping From (Origin Code Filter) *</span>
                  <span style={{ fontSize: '11px', fontWeight: '600', color: '#05643c' }}>
                    Active Origin: {origin} [{getOriginCode(origin)}]
                  </span>
                </label>
                
                {/* Tier 1: Continent Region Tabs */}
                <div style={{ display: 'flex', gap: '6px', marginBottom: '10px', flexWrap: 'wrap' }}>
                  {CONTINENT_ORIGIN_GROUPS.map(group => (
                    <button
                      key={group.continent}
                      type="button"
                      onClick={() => setActiveContinent(group.continent)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: '6px',
                        fontSize: '11px',
                        fontWeight: '700',
                        border: activeContinent === group.continent ? '1px solid #05643c' : '1px solid #cbd5e1',
                        backgroundColor: activeContinent === group.continent ? '#05643c' : '#f8fafc',
                        color: activeContinent === group.continent ? '#ffffff' : '#475569',
                        cursor: 'pointer',
                        flex: '1 1 auto',
                        textAlign: 'center'
                      }}
                    >
                      {group.continent}
                    </button>
                  ))}
                </div>
                {/* Tier 2: Country Selector Pills */}
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', padding: '10px', background: '#f1f5f9', borderRadius: '10px' }}>
                  {CONTINENT_ORIGIN_GROUPS.find(g => g.continent === activeContinent)?.countries.map(c => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => handleSelectOrigin(c.value)}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '20px',
                        fontSize: '11px',
                        fontWeight: '700',
                        border: origin === c.value ? '2px solid #05643c' : '1px solid #cbd5e1',
                        backgroundColor: origin === c.value ? '#ffffff' : 'transparent',
                        color: origin === c.value ? '#05643c' : '#334155',
                        cursor: 'pointer',
                        boxShadow: origin === c.value ? '0 2px 4px rgba(0,0,0,0.06)' : 'none'
                      }}
                    >
                      {c.label} ({c.code})
                    </button>
                  ))}
                </div>
              </div>
              {/* CALCULATOR ACTION SECTION WRAPPER TARGET FOR MOBILE AUTO-SCROLL */}
              <div id="calculator-action-section" style={{ display: 'flex', gap: '12px', marginTop: '20px' }}>
                <button className="calc-btn" style={{ flex: 1, borderRadius: '8px', padding: '12px', fontSize: '14px', fontWeight: '700' }} onClick={handleManualCalculateTrigger}>
                  Fetch Trims & Calculate Duty
                </button>
              </div>
              {calcStatus && <div className="status-bar" style={{ marginTop: '10px', fontSize: '12px', color: '#05643c' }}>{calcStatus}</div>}
              {calcError && <div className="error-msg" style={{ marginTop: '10px', fontSize: '12px', color: '#dc2626' }}>{calcError}</div>}
            </div>
          </div>
          {lineupLoading && !result && (
            <div className="premium-card-wrapper" style={{ padding: '30px', textAlign: 'center', color: '#4b5563' }}>
              <div style={{ display: 'inline-block', width: '24px', height: '24px', border: '3px solid #05643c', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 1s linear infinite', marginBottom: '12px' }} />
              <p style={{ margin: 0, fontSize: '13px', fontWeight: '500' }}>
                Fetching official GRA valuation records for {fields.year} {fields.make} {fields.model} [{getOriginCode(origin)}]...
              </p>
            </div>
          )}
          {lineupMeta.noDataAvailable && !result && !lineupLoading && (
            <div className="premium-card-wrapper" style={{ padding: '24px', textAlign: 'center' }}>
              <div style={{ fontSize: '28px', marginBottom: '8px' }}>🔍</div>
              <h4 style={{ margin: '0 0 6px 0', fontSize: '15px', color: '#0f172a' }}>
                No pricing data available for {fields.year} {fields.make} {fields.model}
              </h4>
              <p style={{ margin: '0 auto 16px auto', maxWidth: '440px', fontSize: '13px', color: '#64748b', lineHeight: '1.5' }}>
                {vinData
                  ? "We couldn't retrieve a verified value for this vehicle, even through our AI-assisted lookup. Please try again shortly, or contact support for manual assistance."
                  : "This vehicle isn't in our local records yet. You have two options below:"}
              </p>
              
              {/* MANUAL MSRP ENTRY - ONLY SHOWS HERE */}
              <div style={{ background: '#fffbeb', padding: '16px', borderRadius: '12px', border: '1px solid #fde68a', marginBottom: '16px', textAlign: 'left' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '12px' }}>
                  <input
                    type="checkbox"
                    id="manual-msrp-checkbox"
                    checked={useManualMsrp}
                    onChange={e => setUseManualMsrp(e.target.checked)}
                    style={{ marginTop: '2px', cursor: 'pointer' }}
                  />
                  <label htmlFor="manual-msrp-checkbox" style={{ fontSize: '13px', fontWeight: '600', color: '#92400e', cursor: 'pointer', margin: 0 }}>
                    I know the exact original price — use this instead of GRA records
                  </label>
                </div>
                {useManualMsrp && (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <input
                      className="form-input premium-input-field"
                      type="number"
                      placeholder="Original MSRP in USD"
                      value={purchasePrice}
                      onChange={e => setPurchasePrice(e.target.value)}
                      style={{ flex: 1, minWidth: '180px', padding: '10px 12px' }}
                    />
                    <button
                      onClick={() => runCalculationWithUserMsrp()}
                      style={{ borderRadius: '8px', padding: '10px 18px', background: '#05643c', color: '#ffffff', fontWeight: '700', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}
                    >
                      Calculate Duty with My Price
                    </button>
                  </div>
                )}
              </div>

              {!vinData && (
                <button
                  onClick={() => {
                    switchMode('premium');
                    setTimeout(() => {
                      const vinField = document.getElementById('vin-input-field');
                      if (vinField) {
                        vinField.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }
                    }, 100);
                  }}
                  className="calc-btn"
                  style={{ borderRadius: '8px', padding: '10px 20px', fontSize: '13px', fontWeight: '700' }}
                >
                  Or Switch to VIN Lookup
                </button>
              )}
            </div>
          )}
          {displayedLineupCards.length > 0 && !result && !lineupLoading && (
            <div className="premium-card-wrapper" style={{ padding: '20px' }}>
              
              {lineupMeta.isFallback ? (
                <div style={{ padding: '14px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', marginBottom: '16px', color: '#92400e' }}>
                  <div style={{ fontWeight: '700', fontSize: '14px' }}>
                    ⚠️ No Direct GRA Records Found for {origin} [{getOriginCode(origin)}]
                  </div>
                  <p style={{ margin: '6px 0 0 0', fontSize: '12px', lineHeight: '1.4', color: '#b45309' }}>
                    Showing available valuation variants recorded from other export hubs: <strong>{lineupMeta.availableOrigins.join(', ')}</strong>.
                  </p>
                </div>
              ) : (
                <div className="result-header" style={{ marginBottom: '16px' }}>
                  <h3 style={{ margin: '0 0 4px 0', fontSize: '16px', color: '#ffffff' }}>
                    Select Trim Level for {fields.year} {fields.make} {fields.model} [{getOriginCode(origin)}]
                  </h3>
                  <p style={{ margin: 0, fontSize: '12px', color: 'rgba(255,255,255,0.85)' }}>
                    Showing {displayedLineupCards.length} official GRA variants recorded for origin code: <strong>{getOriginCode(origin)} ({origin})</strong>.
                  </p>
                </div>
              )}
              <div className="responsive-two-cols">
                {displayedLineupCards.map((opt, idx) => (
                  <div
                    key={idx}
                    onClick={() => runFinalCalculation(opt)}
                    style={{ background: '#ffffff', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '14px', cursor: 'pointer', transition: 'all 0.2s ease', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxSizing: 'border-box' }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '8px' }}>
                        <h4 style={{ color: '#05643c', margin: 0, fontSize: '14px', fontWeight: '700' }}>{opt.trim}</h4>
                        <span style={{ fontSize: '10px', fontWeight: '800', padding: '2px 6px', borderRadius: '4px', backgroundColor: opt.originCode === getOriginCode(origin) ? '#dcfce7' : '#f1f5f9', color: opt.originCode === getOriginCode(origin) ? '#15803d' : '#475569', whiteSpace: 'nowrap' }}>
                          {opt.originCode || getOriginCode(origin)} SPEC
                        </span>
                      </div>
                      {opt.specs ? (
                        <>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '0 0 6px 0' }}>
                            {buildSpecChips(opt.specs).map((chip, chipIdx) => (
                              <span
                                key={chipIdx}
                                style={{ ...SPEC_CHIP_STYLES[chip.tone], fontSize: '11px', fontWeight: '600', padding: '2px 8px', borderRadius: '999px', whiteSpace: 'nowrap' }}
                              >
                                {chip.label}
                              </span>
                            ))}
                          </div>
                          {(opt.specs.bodyStyle || opt.specs.seats) && (
                            <p style={{ color: '#6b7280', margin: '0 0 8px 0', fontSize: '12px' }}>
                              {[opt.specs.bodyStyle, opt.specs.seats ? `${opt.specs.seats} seats` : null].filter(Boolean).join(' · ')}
                            </p>
                          )}
                        </>
                      ) : (
                        <p style={{ color: '#6b7280', margin: '0 0 8px 0', fontSize: '12px' }}>
                          {opt.body_style || fields.bodyType} {opt.engine ? `— ${opt.engine}` : ''}
                        </p>
                      )}
                    </div>
                    <p style={{ color: '#111827', margin: '6px 0 0 0', fontSize: '13px', fontWeight: '600' }}>
                      Customs Base Price: <span>{(opt.price ?? 0).toLocaleString()} {opt.currency}</span>
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
          {result && (
            <div className="premium-card-wrapper result-card" style={{ padding: '20px' }}>
              <div className="result-header">
                <h3 style={{ margin: '0 0 4px 0', fontSize: '18px', color: '#0f172a' }}>{result.vehicle_label}</h3>
                <p style={{ margin: '0 0 16px 0', fontSize: '12px', color: '#64748b' }}>Customs Exchange Rate: {result.exchange_label} — Tema / Takoradi Port</p>
              </div>
              <div className="metrics-grid">
                <div className="metric-cell" style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: '500' }}>CIF Value</div>
                  <div style={{ fontSize: '15px', fontWeight: '700', color: '#0f172a', marginTop: '2px' }}>{fmtGhs(result.cif_ghs)}</div>
                  <div style={{ fontSize: '10px', color: '#94a3b8' }}>({fmtUsd(result.cif_usd)})</div>
                </div>
                <div className="metric-cell" style={{ background: '#f0fdf4', padding: '12px', borderRadius: '8px', border: '1px solid #bbf7d0' }}>
                  <div style={{ fontSize: '11px', color: '#166534', fontWeight: '500' }}>Total Duty & Taxes Payable</div>
                  <div style={{ fontSize: '15px', fontWeight: '700', color: '#05643c', marginTop: '2px' }}>{fmtGhs(result.total_duty_ghs)}</div>
                  <div style={{ fontSize: '10px', color: '#78716c' }}>({fmtUsd(result.total_duty_usd)})</div>
                </div>
                <div className="metric-cell" style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: '500' }}>Estimated Landed Cost</div>
                  <div style={{ fontSize: '15px', fontWeight: '700', color: '#0f172a', marginTop: '2px' }}>{fmtUsd(result.landed_cost_usd)}</div>
                  <div style={{ fontSize: '10px', color: '#94a3b8' }}>Total budget needed</div>
                </div>
              </div>
              {result.msrp_source_type === 'user_provided' && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', backgroundColor: '#fef3c7', borderLeft: '4px solid #fbbf24', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '16px' }}>⚠️</span>
                  <div>
                    <h4 style={{ color: '#92400e', margin: '0 0 2px 0', fontSize: '13px', fontWeight: '600' }}>MSRP Not Verified</h4>
                    <p style={{ color: '#b45309', margin: '0', fontSize: '12px', lineHeight: '1.4' }}>
                      The original manufacturer price used in this calculation was <strong>provided directly by you</strong> and has not been verified against GRA records or any external source. Final duty may vary based on port valuation.
                    </p>
                  </div>
                </div>
              )}
              {result.msrp_source_type === 'ai_assisted' && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', backgroundColor: '#ede9fe', borderLeft: '4px solid #a78bfa', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '16px' }}>ℹ️</span>
                  <div>
                    <h4 style={{ color: '#6d28d9', margin: '0 0 2px 0', fontSize: '13px', fontWeight: '600' }}>MSRP AI-Estimated</h4>
                    <p style={{ color: '#7c3aed', margin: '0', fontSize: '12px', lineHeight: '1.4' }}>
                      The original manufacturer price used in this calculation was <strong>estimated using AI-assisted research</strong> and has not been independently verified against GRA records. Final duty may vary based on port valuation.
                    </p>
                  </div>
                </div>
              )}
              {result.withholding_tax_applied === false && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', backgroundColor: '#f0f9ff', borderLeft: '4px solid #38bdf8', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '16px' }}>ℹ️</span>
                  <div>
                    <h4 style={{ color: '#075985', margin: '0 0 2px 0', fontSize: '13px', fontWeight: '600' }}>Withholding Tax Excluded</h4>
                    <p style={{ color: '#0369a1', margin: '0', fontSize: '12px', lineHeight: '1.4' }}>
                      This estimate <strong>does not include</strong> the 1% Withholding Tax, based on your selection. If it turns out WHT applies to your import, add roughly 1% of the CIF value to this total.
                    </p>
                  </div>
                </div>
              )}
              {result.depreciation_confidence === 'uncertain' && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', backgroundColor: '#fff9e6', borderLeft: '4px solid #d97706', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '16px' }}>⚠️</span>
                  <div>
                    <h4 style={{ color: '#92400e', margin: '0 0 2px 0', fontSize: '13px', fontWeight: '600' }}>Depreciation Not Confirmed</h4>
                    <p style={{ color: '#b45309', margin: '0', fontSize: '12px', lineHeight: '1.4' }}>
                      This vehicle's model year is recent enough that GRA's actual depreciation could be <strong>0% or 15%</strong> depending on exactly when it was built, and we have no way to know which without the real manufacture date. This estimate assumes 0%. If it turns out to be 15%, expect the duty total to run higher. Enter the actual manufacture date above (check the VIN door-jamb sticker) for an exact figure.
                    </p>
                  </div>
                </div>
              )}
              {result.depreciation_confidence === 'confirmed' && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', backgroundColor: '#f0fdf4', borderLeft: '4px solid #22c55e', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '16px' }}>✓</span>
                  <div>
                    <h4 style={{ color: '#166534', margin: '0 0 2px 0', fontSize: '13px', fontWeight: '600' }}>Depreciation Based on Confirmed Build Date</h4>
                    <p style={{ color: '#15803d', margin: '0', fontSize: '12px', lineHeight: '1.4' }}>
                      This estimate uses the manufacture date you provided rather than an assumption, so the {result.depreciation_pct}% depreciation applied here is exact, not estimated.
                    </p>
                  </div>
                </div>
              )}
              {result.vehicle_age >= 11 && (
                <div className="overage-warning-box" style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', backgroundColor: '#fff9e6', borderLeft: '4px solid #d97706', padding: '12px', borderRadius: '8px', marginBottom: '16px' }}>
                  <span style={{ fontSize: '16px' }}>⚠️</span>
                  <div>
                    <h4 style={{ color: '#92400e', margin: '0 0 2px 0', fontSize: '13px', fontWeight: '600' }}>Over-Age Penalty Fee Included</h4>
                    <p style={{ color: '#b45309', margin: '0', fontSize: '12px', lineHeight: '1.4' }}>
                      This car is <strong>{result.vehicle_age} years old</strong>. Cars older than 10 years attract an extra penalty of <strong>{result.overage_rate_label || '0%'}</strong>.
                    </p>
                  </div>
                </div>
              )}
              <div className="report-section-title">Section 1 — Customs CIF Value Breakdown</div>
              <div style={{ overflowX: 'auto' }}>
                <table className="report-table">
                  <tbody>
                    <tr>
                      <td className="td-label">Original Customs Base Price (MSRP / HDV)</td>
                      <td className="td-value">{result.hdv_formatted}</td>
                    </tr>
                    <tr>
                      <td className="td-label">
                        Age Depreciation Discount ({result.depreciation_pct}%)
                        {result.depreciation_confidence === 'uncertain' && <span style={{ color: '#b45309', fontWeight: '600' }}> — unconfirmed</span>}
                        {result.depreciation_confidence === 'confirmed' && <span style={{ color: '#15803d', fontWeight: '600' }}> — confirmed</span>}
                      </td>
                      <td className="td-value">
                        {result.hdv_origin && result.depreciation_pct ? (result.hdv_origin * result.depreciation_pct / 100).toLocaleString() : '0'} {result.hdv_currency}
                      </td>
                    </tr>
                    <tr>
                      <td className="td-label">Depreciated Car Value</td>
                      <td className="td-value">{(result.depreciated_value_origin ?? 0).toLocaleString()} {result.hdv_currency}</td>
                    </tr>
                    <tr>
                      <td className="td-label">Freight Shipping Fee ({origin})</td>
                      <td className="td-value">{(result.freight_origin ?? 0).toLocaleString()} {result.hdv_currency}</td>
                    </tr>
                    <tr>
                      <td className="td-label">Marine Insurance (~1%)</td>
                      <td className="td-value">{(result.insurance_origin ?? 0).toLocaleString()} {result.hdv_currency}</td>
                    </tr>
                    <tr className="total-row">
                      <td className="td-label">Total Calculated CIF Value</td>
                      <td className="td-value">{(result.cif_origin ?? 0).toLocaleString()} {result.hdv_currency} = {fmtGhs(result.cif_ghs)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="report-section-title">Section 2 — Itemized Port Taxes & Duties (GRA Act 891)</div>
              <div style={{ overflowX: 'auto' }}>
                <table className="report-table">
                  <tbody>
                    {[
                      [`Import Duty Rate${result.import_duty_rate_label ? ` (${result.import_duty_rate_label})` : ''}`, d.import_duty],
                      ['National Health Insurance Levy (NHIL 2.5%)', d.nhil],
                      ['GETFund Levy (2.5%)', d.getfund],
                      ['Import Value Added Tax (VAT 15%)', d.import_vat],
                      ['ECOWAS Community Levy (0.5%)', d.ecowas],
                      ['Vehicle Examination Fee (1%)', d.exam_fee],
                      ['Network & Processing Service Charge (0.4%)', d.network_charges],
                      ['  Network Service NHIL Allocation', d.network_nhil],
                      ['  Network Service GETFund Allocation', d.network_getfund],
                      ['  Network Service Processing VAT', d.network_vat],
                      ['Special Import Levy (2%)', d.special_import_levy],
                      ['EXIM Bank Development Levy (0.75%)', d.exim_levy],
                      ['African Union Levy (0.2%)', d.au_levy],
                      [`1% Withholding Tax on Import${result.withholding_tax_applied === false ? ' (not applied)' : ''}`, d.withholding_tax],
                      ['Vehicle Inspection Certification Fee', d.cert_fee],
                      ['Ghana Shippers Authority Processing Fee', d.shippers_fee],
                      ['Ministry of Trade e-ID Integration Fee', d.moti_fee],
                      ['Port Health & Sanitation Treatment Fee', d.disinfection_fee],
                      [`Over-Age Penalty Charge (${result.overage_rate_label || '0%'})`, d.overage_penalty],
                    ].map(([label, valuation]) => (
                      <tr key={label}>
                        <td className="td-label">{label}</td>
                        <td className="td-value">{fmtGhs(valuation)}</td>
                      </tr>
                    ))}
                    <tr className="total-row">
                      <td className="td-label">Total Port Clearance Duty & Taxes Payable</td>
                      <td className="td-value">{fmtGhs(result.total_duty_ghs)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="report-section-title">Section 3 — Total Estimated Investment</div>
              <div style={{ overflowX: 'auto' }}>
                <table className="report-table">
                  <tbody>
                    {[
                      ['Car Purchase Price (FOB)', fmtUsd(result.purchase_price_usd)],
                      ['Freight & Shipping Fee', fmtUsd(result.freight_usd)],
                      ['Marine Insurance', fmtUsd(result.insurance_usd)],
                      ['Total Port Customs Duty & Taxes', fmtUsd(result.total_duty_usd)],
                    ].map(([label, valuation]) => (
                      <tr key={label}>
                        <td className="td-label">{label}</td>
                        <td className="td-value">{valuation}</td>
                      </tr>
                    ))}
                    <tr className="total-row">
                      <td className="td-label">Estimated Total Landed Cost</td>
                      <td className="td-value">{fmtUsd(result.landed_cost_usd)} / {fmtGhs(result.landed_cost_ghs)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="report-section-title">💼 Need Help Clearing or Shipping Your Car?</div>
              <div className="responsive-two-cols" style={{ marginTop: '12px' }}>
                
                <div className="marketplace-card">
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '10px', fontWeight: '800', background: '#e0f2fe', color: '#0369a1', padding: '2px 6px', borderRadius: '4px' }}>TEMA & TAKORADI</span>
                      <span style={{ fontSize: '11px', color: '#22c55e', fontWeight: '600' }}>● Active</span>
                    </div>
                    <h4 style={{ margin: '8px 0 4px 0', fontSize: '13px', color: '#0f172a', fontWeight: '700' }}>Licensed Clearing Agents</h4>
                    <p style={{ margin: 0, fontSize: '11px', color: '#64748b', lineHeight: '1.4' }}>
                      Get connected with trusted, licensed clearing agents at Tema or Takoradi ports to handle documents.
                    </p>
                  </div>
                  <button 
                    onClick={() => triggerOpenLeadModal('Clearing Agent Support')}
                    disabled={clearingAgentLeadSent}
                    style={{ width: '100%', padding: '10px', borderRadius: '6px', border: 'none', background: clearingAgentLeadSent ? '#e2e8f0' : '#05643c', color: clearingAgentLeadSent ? '#64748b' : '#ffffff', fontWeight: '700', fontSize: '12px', cursor: clearingAgentLeadSent ? 'default' : 'pointer' }}
                  >
                    {clearingAgentLeadSent ? '✓ Request Submitted' : 'Connect with Clearing Agents'}
                  </button>
                </div>
                <div className="marketplace-card">
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '10px', fontWeight: '800', background: '#fef3c7', color: '#b45309', padding: '2px 6px', borderRadius: '4px' }}>SHIPPING</span>
                      <span style={{ fontSize: '11px', color: '#22c55e', fontWeight: '600' }}>● Active</span>
                    </div>
                    <h4 style={{ margin: '8px 0 4px 0', fontSize: '13px', color: '#0f172a', fontWeight: '700' }}>Car Shipping to Tema & Takoradi</h4>
                    <p style={{ margin: 0, fontSize: '11px', color: '#64748b', lineHeight: '1.4' }}>
                      Get shipping quotes from partner logistics companies for RoRo or container shipping to Ghana.
                    </p>
                  </div>
                  <button
                    onClick={() => triggerOpenLeadModal('Shipping Services')}
                    disabled={shippingLeadSent}
                    style={{ width: '100%', padding: '10px', borderRadius: '6px', border: 'none', background: shippingLeadSent ? '#e2e8f0' : '#0f172a', color: shippingLeadSent ? '#64748b' : '#ffffff', fontWeight: '700', fontSize: '12px', cursor: shippingLeadSent ? 'default' : 'pointer' }}
                  >
                    {shippingLeadSent ? '✓ Request Submitted' : 'Get Shipping Quotes'}
                  </button>
                </div>
              </div>
              {cfjLink && (
                <div className="cfj-box">
                  <div className="cfj-box-text">
                  <div style={{ fontSize: '15px', color: '#0b1f5c', marginBottom: '8px', fontWeight: '800', lineHeight: '1.4' }}>
                    Buying from Japan? Get US$100 off your first car.
                  </div>
                  <p style={{ margin: '0 0 12px 0', fontSize: '15px', color: '#1E293B', fontWeight: '500', lineHeight: '1.55' }}>
                    Car From Japan sells used cars to Ghana. Enter this coupon on your 
                    first order and they take US$100 off.
                  </p>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <a
                      href={cfjLink.href}
                      target="_blank"
                      rel="sponsored noopener noreferrer"
                      onClick={() => window.gtag && window.gtag('event', 'cfj_click', { make: fields.make, model: fields.model, year: Number(fields.year) })}
                      style={{ display: 'inline-block', background: '#0b1f5c', color: '#ffffff', padding: '10px 16px', borderRadius: '8px', fontSize: '15px', fontWeight: '800', textDecoration: 'none' }}
                    >
                      {cfjLink.label}
                    </a>
                    <span style={{ fontFamily: 'monospace', fontWeight: '800', fontSize: '15px', letterSpacing: '0.08em', background: '#ffffff', border: '2px dashed #1d4ed8', color: '#0b1f5c', padding: '9px 14px', borderRadius: '8px' }}>
                      {cfjLink.coupon}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        try { navigator.clipboard && navigator.clipboard.writeText(cfjLink.coupon); } catch (e) {}
                        setCfjCopied(true);
                        setTimeout(() => setCfjCopied(false), 2000);
                        window.gtag && window.gtag('event', 'cfj_copy', { make: fields.make, model: fields.model });
                      }}
                      style={{ background: '#ffffff', border: '1px solid #cbd5e1', color: '#0f172a', padding: '10px 14px', borderRadius: '8px', fontSize: '15px', fontWeight: '700', cursor: 'pointer' }}
                    >
                      {cfjCopied ? 'Copied' : 'Copy code'}
                    </button>
                  </div>
                  <div style={{ fontSize: '15px', color: '#1F2937', marginTop: '10px', lineHeight: '1.5' }}>
                    The powerhouse of all DURABLE and AFFORDABLE Japan motors.
                  </div>
                  </div>
                </div>
              )}
              {guaziLink && (
                <div className="guazi-box">
                  <div className="guazi-box-text">
                  {GUAZI_LOGO && (
                    <img src={GUAZI_LOGO} alt="Guazi" style={{ height: '22px', marginBottom: '8px', display: 'block' }} />
                  )}
                  <div style={{ fontSize: '15px', color: '#1F2937', marginBottom: '10px', fontWeight: '700' }}>
                    Want to see what this car costs in China? Use the Promo Code below, & Secure $50 discount on your first purchase. 
                  </div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <a
                      id="guazi-link"
                      href={guaziLink.href}
                      target="_blank"
                      rel="sponsored noopener noreferrer"
                      onClick={() => window.gtag && window.gtag('event', 'guazi_click', { make: fields.make, model: fields.model, year: Number(fields.year) })}
                      style={{ display: 'inline-block', background: '#05643c', color: '#ffffff', padding: '10px 16px', borderRadius: '8px', fontSize: '15px', fontWeight: '800', textDecoration: 'none' }}
                    >
                      {guaziLink.label}
                    </a>
                    <span style={{ fontFamily: 'monospace', fontWeight: '800', fontSize: '15px', letterSpacing: '0.08em', background: '#ffffff', border: '2px dashed #05643c', color: '#05643c', padding: '9px 14px', borderRadius: '8px' }}>
                      {GUAZI_REF}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        try { navigator.clipboard && navigator.clipboard.writeText(GUAZI_REF); } catch (e) {}
                        setGuaziCopied(true);
                        setTimeout(() => setGuaziCopied(false), 2000);
                        window.gtag && window.gtag('event', 'guazi_copy', { make: fields.make, model: fields.model });
                      }}
                      style={{ background: '#ffffff', border: '1px solid #cbd5e1', color: '#0f172a', padding: '10px 14px', borderRadius: '8px', fontSize: '15px', fontWeight: '700', cursor: 'pointer' }}
                    >
                      {guaziCopied ? 'Copied' : 'Copy code'}
                    </button>
                  </div>
                  <div style={{ fontSize: '15px', color: '#1F2937', marginTop: '10px' }}>
                    The powerhouse of all DURABLE and AFFORDABLE Chinese motors.
                  </div>
                  </div>
                </div>
              )}
              <div className="disclaimer-box" style={{ background: '#fafafa', border: '1px solid #e2e8f0', padding: '12px', fontSize: '11px', color: '#64748b', borderRadius: '8px', marginTop: '16px', lineHeight: '1.4' }}>
                <strong>Important Notice:</strong> Calculations are based on the Ghana Revenue Authority Customs Act 2015 (Act 891). Figures shown are estimates for planning purposes.
              </div>
              <div style={{ display: 'flex', gap: '10px', marginTop: '20px', flexWrap: 'wrap' }}>
                <button className="download-btn" style={{ flex: '1 1 180px', background: '#05643c', color: '#ffffff', padding: '10px', borderRadius: '8px', fontSize: '13px', fontWeight: '600', border: 'none', cursor: 'pointer' }} onClick={downloadPdf} disabled={pdfLoading}>
                  {pdfLoading ? 'Preparing PDF Report...' : 'Download Official PDF Report'}
                </button>
                <button className="calc-btn" style={{ flex: '1 1 140px', background: '#64748b', color: '#ffffff', padding: '10px', borderRadius: '8px', fontSize: '13px', fontWeight: '600', border: 'none', cursor: 'pointer' }} onClick={() => setResult(null)}>
                  Calculate Another Car
                </button>
              </div>
            </div>
          )}
        </div>
        {/* SIDEBAR WRAP */}
        <div className="sidebar-wrap">
          {/* QUICK VEHICLE PRESETS */}
          <div className="premium-card-wrapper presets-item" style={{ padding: '16px' }}>
            <h3 style={{ fontSize: '14px', fontWeight: '750', color: '#111827', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              📊 Quick Vehicle Presets
            </h3>
            <PresetSelector onSelectVehicle={handleLoadVehiclePreset} />
          </div>
          {/* HOW IT WORKS */}
          <div className="premium-card-wrapper howitworks-item" style={{ padding: '16px' }}>
            <h3 style={{ fontSize: '14px', fontWeight: '750', color: '#111827', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              ℹ️ How It Works
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '12px', color: '#4b5563', lineHeight: '1.4' }}>
              <div>
                <strong style={{ color: '#05643c', display: 'block', marginBottom: '2px' }}>1. Enter Vehicle Details</strong>
                Enter your car 17-digit Chassis (VIN) number or pick the make, model, and year manually.
              </div>
              <div>
                <strong style={{ color: '#05643c', display: 'block', marginBottom: '2px' }}>2. Select Origin Country</strong>
                Choose your shipping region and country for correct currency exchange rates.
              </div>
              <div>
                <strong style={{ color: '#05643c', display: 'block', marginBottom: '2px' }}>3. Get Instant Duty Report</strong>
                View the exact itemized GRA duty breakdown, port fees, and total clearing costs.
              </div>
              <div>
                <strong style={{ color: '#05643c', display: 'block', marginBottom: '2px' }}>4. Connect with Agents</strong>
                Connect with licensed clearing agents, or get shipping quotes to bring your car to Tema or Takoradi port.
              </div>
              <div>
                <strong style={{ color: '#05643c', display: 'block', marginBottom: '2px' }}>Need Help?</strong>
                If you're having trouble computing your duty or navigating the site, message us directly on WhatsApp at{' '}
                <a 
                  href="https://wa.me/447411545196" 
                  target="_blank" 
                  rel="noopener noreferrer"
                  style={{ color: '#05643c', fontWeight: '700', textDecoration: 'underline' }}
                >
                  +44 7411 545196
                </a>{' '}
                for direct assistance.
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* PRICING MODAL COMPONENT */}
      <PricingModal isOpen={isPricingModalOpen} onClose={() => setIsPricingModalOpen(false)} />
      {/* LEAD GENERATION ASSISTANCE MODAL */}
      {isLeadModalOpen && (
        <div className="modal-overlay-blur">
          <div className="modal-inner-surface">
            <div style={{ backgroundColor: '#05643c', padding: '16px 20px', color: '#ffffff', position: 'relative' }}>
              <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '700', letterSpacing: '0.02em' }}>
                {leadTargetType === 'Shipping Services' ? '🚢 Request Shipping Quotes' : '🚀 Request Port Support'}
              </h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '12px', opacity: 0.9 }}>
                Service Requested: {leadTargetType}
              </p>
              <button 
                onClick={() => setIsLeadModalOpen(false)}
                style={{ position: 'absolute', top: '16px', right: '16px', border: 'none', background: 'transparent', color: '#ffffff', fontSize: '16px', cursor: 'pointer', fontWeight: 'bold' }}
              >
                ✕
              </button>
            </div>
            <form onSubmit={executeLeadFormSubmission} style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Your Full Name *</label>
                <input 
                  type="text" 
                  required
                  placeholder="e.g. Kwame Mensah"
                  value={leadForm.name}
                  onChange={e => setLeadForm(prev => ({ ...prev, name: e.target.value }))}
                  className="premium-input-field"
                  style={{ padding: '10px', fontSize: '13px' }}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Phone Number (WhatsApp Active) *</label>
                <input 
                  type="tel" 
                  required
                  placeholder="e.g. +233 24 XXX XXXX"
                  value={leadForm.phone}
                  onChange={e => setLeadForm(prev => ({ ...prev, phone: e.target.value }))}
                  className="premium-input-field"
                  style={{ padding: '10px', fontSize: '13px' }}
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '13px' }}>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Email Address *</label>
                <input 
                  type="email" 
                  required
                  placeholder="e.g. client@example.com"
                  value={leadForm.email}
                  onChange={e => setLeadForm(prev => ({ ...prev, email: e.target.value }))}
                  className="premium-input-field"
                  style={{ padding: '10px', fontSize: '13px' }}
                />
              </div>
              {leadTargetType === 'Shipping Services' && (
                <>
                  <div style={{ fontSize: '11px', color: '#64748b', lineHeight: '1.4', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px 10px' }}>
                    CediDuty connects you with partner logistics companies, who will send you their quotes directly. Your vehicle and duty details are shared with them to prepare the quote.
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Pickup Location (city, auction yard or port)</label>
                    <input
                      type="text"
                      placeholder="e.g. Baltimore, MD or Copart Dallas"
                      value={leadForm.pickup}
                      onChange={e => setLeadForm(prev => ({ ...prev, pickup: e.target.value }))}
                      className="premium-input-field"
                      style={{ padding: '10px', fontSize: '13px' }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '10px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                      <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Shipping Method</label>
                      <select
                        value={leadForm.method}
                        onChange={e => setLeadForm(prev => ({ ...prev, method: e.target.value }))}
                        className="premium-input-field"
                        style={{ padding: '10px', fontSize: '13px' }}
                      >
                        <option>RoRo</option>
                        <option>Container</option>
                        <option>Not sure</option>
                      </select>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                      <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>When is the car ready?</label>
                      <select
                        value={leadForm.timeline}
                        onChange={e => setLeadForm(prev => ({ ...prev, timeline: e.target.value }))}
                        className="premium-input-field"
                        style={{ padding: '10px', fontSize: '13px' }}
                      >
                        <option>Ready to ship now</option>
                        <option>Within 2 weeks</option>
                        <option>In a month or more</option>
                        <option>Still deciding</option>
                      </select>
                    </div>
                  </div>
                </>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Special Instructions or Questions (Optional)</label>
                <textarea 
                  rows={3}
                  placeholder="Tell us any specific details about your shipment timeline..."
                  value={leadForm.notes}
                  onChange={e => setLeadForm(prev => ({ ...prev, notes: e.target.value }))}
                  className="premium-input-field"
                  style={{ padding: '10px', fontSize: '13px', resize: 'vertical', fontFamily: 'inherit' }}
                />
              </div>
              {leadError && (
                <div style={{ color: '#dc2626', fontSize: '12px', fontWeight: '600', marginTop: '2px' }}>
                  ⚠️ {leadError}
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px', justifyContent: 'flex-end' }}>
                <button 
                  type="button"
                  onClick={() => setIsLeadModalOpen(false)}
                  style={{ padding: '10px 16px', fontSize: '12px', fontWeight: '600', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#ffffff', color: '#475569', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button 
                  type="submit"
                  disabled={leadSubmitting}
                  style={{ padding: '10px 20px', fontSize: '12px', fontWeight: '700', borderRadius: '6px', border: 'none', backgroundColor: '#05643c', color: '#ffffff', cursor: leadSubmitting ? 'default' : 'pointer', opacity: leadSubmitting ? 0.7 : 1 }}
                >
                  {leadSubmitting ? 'Sending Request...' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <footer className="footer" style={{ marginTop: '48px', background: 'rgba(15, 23, 42, 0.95)', padding: '24px 20px', color: '#cbd5e1', textAlign: 'center' }}>
        <p style={{ margin: '0 0 6px 0', fontSize: '13px', fontWeight: '500' }}>© 2026 CEDIDUTY • Ghana Vehicle Import Duty Calculator</p>
        <p style={{ margin: '0', fontSize: '11px', opacity: 0.8, lineHeight: '1.4' }}>Calculations based on Customs Act 2015 (Act 891) • Estimates for planning purposes only</p>
      </footer>
    </div>
  );
}