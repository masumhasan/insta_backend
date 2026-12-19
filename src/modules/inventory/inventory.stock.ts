/**
 * Stock level thresholds, the single source of truth for every portal.
 * Each inventory item in an API response carries `stockLevel`, so portals never compute it themselves.
 */
export const LOW_STOCK_AT = 3;
export const CRITICAL_STOCK_AT = 1;

export const STOCK_LEVELS = ['In Stock', 'Low Stock', 'Critically Low', 'Out of Stock'] as const;
export type StockLevel = (typeof STOCK_LEVELS)[number];

/** Serial-numbered items (lockboxes, or any item with a serial number) are only ever In Stock or Out of Stock. */
export const isSerialised = (item: any): boolean => /lockbox/i.test(String(item?.itemType || '')) || Boolean(String(item?.serialNo || '').trim());

/** In Stock above 3 available, Low Stock at 2–3, Critically Low at 1, Out of Stock at 0 (serial-numbered items: In Stock or Out of Stock only). */
export const stockLevelOf = (available: unknown, serialised = false): StockLevel => {
  const n = Number(available) || 0;
  if (n <= 0) return 'Out of Stock';
  if (serialised) return 'In Stock';
  if (n <= CRITICAL_STOCK_AT) return 'Critically Low';
  if (n <= LOW_STOCK_AT) return 'Low Stock';
  return 'In Stock';
};

const STOCK_STATUS_RE = /^(in stock|low stock|critically low|out of stock)?$/i;

/**
 * Status shown in inventory tables: a workflow status saved on the item (In Field, Damaged, Checked Out, …) wins;
 * a stock status ("In Stock", "Low Stock") or no status is replaced by the live stock level.
 */
export const displayStatusOf = (status: unknown, available: unknown, serialised = false): string => {
  const saved = String(status ?? '').trim();
  return STOCK_STATUS_RE.test(saved) ? stockLevelOf(available, serialised) : saved;
};

/** Default `status` for an item with no status saved (the status options stay In Stock / Low Stock / Checked Out). */
export const defaultStatusOf = (available: unknown, serialised = false): string => {
  const n = Number(available) || 0;
  return n > LOW_STOCK_AT || (serialised && n > 0) ? 'In Stock' : n > 0 ? 'Low Stock' : 'Checked Out';
};
