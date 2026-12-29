// Car From Japan (CFJ) referral box for results calculated with Japan as the origin.
//
// CFJ model pages look like:
//   https://carfromjapan.com/cheap-used-toyota-voxy-for-sale?sort=priceUSD
// and with a single model year:
//   https://carfromjapan.com/cheap-used-toyota-voxy-for-sale-year2015?sort=priceUSD
// so the link is built from the make and model slug, the same words as our data file names
// (toyota_voxy.json -> toyota-voxy), plus -year<YYYY> when the year is known.
//
// Referral coupon: the customer must enter the coupon on their first order. CFJ gives the buyer
// US$100 off and pays the introducer US$100 after a successful first purchase.

export const CFJ_COUPON = 'CPG685W';
export const CFJ_REFERRAL_PAGE = 'https://carfromjapan.com/campaigns/referral-program?referralCode=CPG685W';
export const CFJ_ORIGIN = 'Japan'; // must match the origin value used in page.js

// Only makes CFJ is likely to stock. A model that CFJ has no stock for will show an empty page,
// so spot check the links now and then.
const CFJ_MAKES = new Set(['toyota', 'honda', 'nissan', 'mazda', 'mitsubishi', 'suzuki', 'lexus']);

// Models in our data that are not Japan-market cars (China, SE Asia, US or Europe only).
// Add more here when you find a link that opens an empty page.
const CFJ_EXCLUDE = new Set([
  'toyota_frontlander', 'toyota_vios', 'toyota_vios_fs', 'toyota_avanza', 'toyota_fortuner',
  'toyota_tacoma', 'toyota_tundra', 'toyota_sienna', 'toyota_venza', 'toyota_avalon',
  'toyota_4_runner', 'toyota_grand_highlander', 'toyota_matrix', 'toyota_verso',
  'toyota_avensis', 'toyota_pickup',
  'honda_crider', 'honda_city', 'honda_passport', 'honda_pilot', 'honda_ridgeline',
  'nissan_altima', 'nissan_frontier', 'nissan_maxima', 'nissan_quest', 'nissan_rogue',
  'nissan_sentra', 'nissan_versa', 'nissan_np300', 'nissan_pathfinder',
  'mazda_mazda3', 'mitsubishi_colt', 'mitsubishi_eclipse', 'mitsubishi_l200',
]);

// Where CFJ spells a model differently from our key. Format: ourKey: 'cfj-slug'.
export const CFJ_SLUG_OVERRIDES = {
  // mazda_3: 'mazda-3',
};

export function cfjSlug(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function getCfjLink(origin, make, model, year) {
  if (origin !== CFJ_ORIGIN) return null;
  const mk = cfjSlug(make);
  const md = cfjSlug(model);
  if (!mk || !md || !CFJ_MAKES.has(mk)) return null;
  const key = `${mk}_${md.replace(/-/g, '_')}`;
  if (CFJ_EXCLUDE.has(key)) return null;
  const slug = CFJ_SLUG_OVERRIDES[key] || `${mk}-${md}`;
  const y = parseInt(year, 10);
  const validYear = y >= 1990 && y <= new Date().getFullYear() + 1;
  return {
    href: `https://carfromjapan.com/cheap-used-${slug}-for-sale${validYear ? `-year${y}` : ''}?sort=priceUSD`,
    label: `Browse used ${validYear ? y + ' ' : ''}${make} ${model} on Car From Japan`,
    coupon: CFJ_COUPON,
    referralPage: CFJ_REFERRAL_PAGE,
  };
}
