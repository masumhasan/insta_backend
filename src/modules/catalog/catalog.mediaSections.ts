import type { MediaOffering } from './catalog.media';

/**
 * Setting `media_section_order` (Service Categories page): how the media order form lists its sections.
 * Either a list of section keys (the lower-cased category names and `packages`) in the order wanted, or one of the older
 * preset names in `MEDIA_ORDERS`.
 */
export const MEDIA_ORDER_KEY = 'media_section_order';
export const MEDIA_ORDERS = ['services_first', 'packages_first', 'big_to_small', 'small_to_big'] as const;

export type MediaSection = { key: string; title: string; imageUrl: string; items: MediaOffering[] };

const top = (s: MediaSection) => Math.max(...s.items.map((o) => o.price));

/**
 * One section per Service Category that has active services, in the order the categories were created, plus
 * "Media Packages". A saved key list puts those sections first in that order (new ones keep the default order after
 * them); `big_to_small` / `small_to_big` order the sections by their dearest item.
 */
export function orderSections(sections: MediaSection[], mode: unknown): MediaSection[] {
  const live = sections.filter((s) => s.items.length > 0);
  const pkg = live.filter((s) => s.key === 'packages');
  const rest = live.filter((s) => s.key !== 'packages');
  const dflt = [...rest, ...pkg];
  if (Array.isArray(mode)) {
    const rank = (s: MediaSection) => {
      const i = mode.indexOf(s.key);
      return i < 0 ? Infinity : i;
    };
    return [...dflt].sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1));
  }
  if (mode === 'packages_first') return [...pkg, ...rest];
  if (mode === 'big_to_small') return [...live].sort((a, b) => top(b) - top(a));
  if (mode === 'small_to_big') return [...live].sort((a, b) => top(a) - top(b));
  return dflt;
}
