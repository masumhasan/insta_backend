/**
 * Inventory item types ("categories"). They are managed in Items & Pricing > Categories (service items of type
 * `category`); the names below are the built-ins that list always carries (see scripts/seedInventoryCategories.ts).
 */
export const BUILT_IN_CATEGORIES = [
  'Sign Post',
  'Main Panel',
  'Rider',
  'Lockbox',
  'Brochure Box',
  'Directional',
  'Hardware',
] as const;

/** Older spellings that are now the same category. Matched case-insensitively. */
const RENAMED: Record<string, string> = {
  'sign post': 'Sign Post',
  'hardware / stakes': 'Hardware',
  'hardware/stakes': 'Hardware',
  hardware: 'Hardware',
};

/** The current name of an item type: "Sign post" becomes "Sign Post", "Hardware / Stakes" becomes "Hardware". */
export const canonicalItemType = (raw: unknown): string => {
  const name = String(raw ?? '').trim();
  return RENAMED[name.toLowerCase()] || name;
};
