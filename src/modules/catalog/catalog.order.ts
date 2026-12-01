/**
 * Optional "Display Order" of packages and services (lower shows first). Rows without one keep the list's
 * existing order (packages: newest first, media services and packages: lowest price first) and come after the numbered ones.
 */
const rank = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return Infinity;
  const n = Number(v);
  return Number.isFinite(n) ? n : Infinity;
};

/** Stable sort comparator: rows with a Display Order first (ascending); ties and unnumbered rows are left as they were. */
export const byDisplayOrder = <T>(get: (row: T) => unknown) => (a: T, b: T): number => {
  const ra = rank(get(a));
  const rb = rank(get(b));
  return ra === rb ? 0 : ra < rb ? -1 : 1;
};

/** Clean value for saving: a whole number >= 0, or null to clear it. */
export const cleanDisplayOrder = (v: unknown): number | null => {
  const n = rank(v);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
};
