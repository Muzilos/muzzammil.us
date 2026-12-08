// USPS Notice 123, effective October 4, 2026. First-Class Package International Service retail rates.
// https://pe.usps.com/text/dmm300/Notice123.htm
const internationalRates = [
  [[1940, 2600, 2905, 3850, 4760], 'CA'],
  [[2015, 2660, 2970, 3900, 5105], 'MX'],
  [[2265, 3735, 4170, 6170, 7435], 'AD AL AM AZ BA BG BY GE LV MD ME MK MT RO RS SK TR UA XK'],
  [[2205, 3835, 4280, 5975, 7830], 'BD BH BN CY FJ ID IQ JO KG KH KW KZ LA LB LK MM MN MO MV NC NP NR OM PF PG PH PK PN QA SA SB TJ TL TO TV UZ VN VU WF WS'],
  [[2195, 3830, 4275, 5730, 7260], 'AC AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RW SH SL SN ST SZ TA TD TG TN TZ UG ZA ZM ZW'],
  [[2140, 3425, 3830, 5695, 6985], 'AG AI AW BB BM BO BQ BS BZ CO CR CW DM DO EC FK GD GT GY HN JM KN KY LC MS NI PA PE PY SR SV SX TC TT UY VC VG'],
  [[2185, 2995, 3345, 4890, 6625], 'CZ GI HU IS LI LT PL PT'],
  [[2350, 3115, 3480, 5010, 6750], 'ES GR HR IL LU SE SI SM'],
  [[2570, 3590, 4020, 5830, 7555], 'AT BE CH DK EE FI FO GL IE IT NL NO VA'],
  [[2225, 3115, 3480, 5015, 6865], 'AE IN MY SG TH TW'],
  [[2660, 4045, 4515, 6315, 8085], 'AR CL VE'],
  [[2480, 4125, 4605, 6525, 7910], 'AU CK NZ'],
  [[2775, 3740, 4175, 5640, 7670], 'BR'],
  [[2240, 3205, 3515, 4880, 6670], 'CN'],
  [[2460, 2940, 3285, 4775, 6505], 'FR GF GP MC MQ PM RE'],
  [[2180, 2995, 3285, 4860, 6625], 'DE'],
  [[2415, 3395, 3790, 5645, 7190], 'JP'],
  [[2305, 3205, 3515, 5165, 6730], 'HK KR'],
  [[2320, 3180, 3550, 5070, 7000], 'RU'],
  [[2305, 3195, 3570, 4925, 6425], 'GB'],
];

const domesticCountries = new Set(['US', 'AS', 'GU', 'MP', 'PR', 'VI']);
const internationalByCountry = new Map();
for (const [rates, countries] of internationalRates) {
  for (const country of countries.split(' ')) internationalByCountry.set(country, rates);
}

export const SHIPPING_COUNTRIES = [...domesticCountries, ...internationalByCountry.keys()];
export const PLANNER_AMOUNT = 1700;
export const PLANNER_MAX_QUANTITY = 24;

export function validPlannerQuantity(quantity) {
  return Number.isInteger(quantity) && quantity >= 1 && quantity <= PLANNER_MAX_QUANTITY;
}

// Budget up to 8 packed ounces per planner. Domestic parcels use the highest
// retail zone for the packed weight. International parcels hold up to 8 copies.
const domesticByPound = [1365, 1980, 2315, 2565, 2745, 2975, 3200, 3455, 3710, 4085, 4605, 4925];
const internationalBands = [1, 2, 4, 6, 8];

export function plannerShippingOptions(country, quantity = 1) {
  if (!validPlannerQuantity(quantity)) return [];
  if (domesticCountries.has(country)) {
    const tracked = {
      id: 'ground-advantage', label: 'Ground Advantage (tracked)',
      amount: quantity === 1 ? 900 : domesticByPound[Math.ceil(quantity / 2) - 1],
      service: 'USPS Ground Advantage (tracked)'
    };
    return quantity === 1 ? [{ id: 'flat-mail', label: 'Flat mail (untracked)', amount: 300, service: 'USPS First-Class flat mail (untracked)' }, tracked] : [tracked];
  }
  const rates = internationalByCountry.get(country);
  if (!rates) return [];
  const parcelSize = internationalBands.at(-1);
  const remainder = quantity % parcelSize;
  const partialRate = remainder ? rates[internationalBands.findIndex(limit => remainder <= limit)] : 0;
  const amount = Math.floor(quantity / parcelSize) * rates.at(-1) + partialRate;
  return [{ id: 'international', label: 'First-Class Package International', amount, service: 'USPS First-Class Package International' }];
}
