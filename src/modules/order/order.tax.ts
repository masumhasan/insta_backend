import { geocodeAddress } from '../geo/geocode.service';

/** One row of Settings > Invoicing > Sales Taxes (saved in `invoicing_settings.taxRegions`). `state` is the 2-letter code and is set on every state / county / city row. */
export type TaxRegion = { taxRegion: string; state?: string; regionName?: string; taxType: string; taxRate: string | number; isActive: boolean };
export type TaxRate = { pct: number; flat: number };

/** The address as a place: empty for the "... (no delivery address)" note that pickup / inventory print orders carry. */
export const realAddress = (address: unknown) => String(address || '').trim().replace(/^.*\(no delivery address\)$/, '');

export const US_STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska',
  NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
  VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

const norm = (s: unknown) => ` ${String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
const stripCounty = (s: string) => norm(s).replace(/ county | parish /g, ' ').trim();
const stripCity = (s: string) => norm(s).replace(/ city $/, ' ').trim();
const toCode = (s: unknown): string => {
  const v = String(s || '').trim();
  if (US_STATES[v.toUpperCase()]) return v.toUpperCase();
  return Object.keys(US_STATES).find((k) => US_STATES[k].toLowerCase() === v.toLowerCase()) || '';
};

/**
 * Does a City row named `name` cover this address? Case-insensitive; the word "City" is optional ("Huntsville" and "Huntsville City" both match
 * Huntsville). shortcut: the word is only dropped when what is left is not a US state name, so "Oklahoma City" never matches "Tulsa, Oklahoma".
 */
export function cityMatches(name: string, text: string, geoCity = ''): boolean {
  const n = norm(name);
  const bare = ` ${stripCity(name)} `;
  const names = bare !== n && bare.trim() && !toCode(bare) ? [n, bare] : [n];
  return names.some((v) => norm(text).includes(v) || (!!geoCity && (norm(geoCity) === v || ` ${stripCity(geoCity)} ` === v)));
}

/** State code written in the address text: "..., TX 75201" first, then a full state name ("Texas"). Empty when neither is there. */
export function stateFromAddress(address: string): string {
  const zipForm = address.match(/\b([A-Za-z]{2})\.?,?\s+\d{5}\b/);
  if (zipForm && toCode(zipForm[1])) return toCode(zipForm[1]);
  const text = norm(address);
  // Longest names first so "West Virginia" is not read as "Virginia".
  const name = Object.keys(US_STATES).sort((a, b) => US_STATES[b].length - US_STATES[a].length).find((k) => text.includes(norm(US_STATES[k])));
  if (name) return name;
  const tail = address.split(',').map((p) => p.trim()).filter(Boolean).find((p) => /^[A-Za-z]{2}$/.test(p) && toCode(p));
  return tail ? toCode(tail) : '';
}

// A County / City row without its name can never match an address, so it counts as not set up (the Settings page flags it as incomplete).
const isConfigured = (r: TaxRegion) =>
  r && r.taxRegion && r.taxRegion !== 'select' && r.taxType && r.taxType !== 'select' && (!['county', 'city'].includes(r.taxRegion) || String(r.regionName || '').trim() !== '');
/**
 * True once the Sign Company has saved the Sales Taxes section (even with no region in it): the regions are then the only source of tax, so an empty
 * list means no tax. Only before the section was ever saved does the old flat `pricing.taxRatePct` apply.
 */
export const usesTaxRegions = (regions: unknown): regions is TaxRegion[] => Array.isArray(regions);

/**
 * Sales tax for a property address: every active region that covers it is added up (state + county + city stack, federal always).
 * The county is not written in most addresses, so it comes from the geocoder (only asked when a county row is active).
 * shortcut: with no address (an estimate before the address is typed) only federal rows and, when all active rows are in one state, that state's rows apply.
 */
export async function taxForAddress(regions: TaxRegion[], address: unknown): Promise<TaxRate> {
  const active = regions.filter((r) => isConfigured(r) && r.isActive && Number.isFinite(Number(r.taxRate)) && Number(r.taxRate) > 0);
  const text = realAddress(address);
  let state = text ? stateFromAddress(text) : '';
  let county = '';
  let city = '';
  const needsGeo = text.length >= 5 && (active.some((r) => r.taxRegion === 'county') || (!state && active.some((r) => r.taxRegion !== 'federal')));
  if (needsGeo) {
    const g = await Promise.race([geocodeAddress(text), new Promise<null>((r) => setTimeout(() => r(null), 3500))]).catch(() => null);
    if (g) {
      state = state || toCode(g.state);
      county = g.county || '';
      city = g.city || '';
    }
  }
  const onlyState = new Set(active.filter((r) => r.taxRegion !== 'federal').map((r) => toCode(r.state) || toCode(r.regionName))).size === 1;
  const out: TaxRate = { pct: 0, flat: 0 };
  for (const r of active) {
    const rowState = toCode(r.state) || (r.taxRegion === 'state' ? toCode(r.regionName) : '');
    let hit = false;
    if (r.taxRegion === 'federal') hit = true;
    else if (!text) hit = r.taxRegion === 'state' && onlyState;
    else if (r.taxRegion === 'state') hit = !!state && state === rowState;
    else if (!rowState || !state || rowState === state) {
      const name = String(r.regionName || '');
      if (r.taxRegion === 'city') hit = !!name.trim() && cityMatches(name, text, city);
      if (r.taxRegion === 'county') hit = !!name && (norm(text).includes(` ${stripCounty(name)} county `) || (!!county && stripCounty(county) === stripCounty(name)));
    }
    if (!hit) continue;
    if (r.taxType === 'flat_fee') out.flat += Number(r.taxRate);
    else out.pct += Number(r.taxRate);
  }
  return { pct: Number(out.pct.toFixed(4)), flat: Number(out.flat.toFixed(2)) };
}
