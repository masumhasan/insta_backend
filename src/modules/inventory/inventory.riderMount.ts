import { AppError } from '../../utils/apiError';

/**
 * How a rider is mounted decides which visualizer slots it can go in (slot keys as in order.postSetups.ts):
 * - No Grommets          → Top Rider 1 only            (top1)
 * - Top Grommets Only    → Bottom Rider 1 or 2         (bottom, bottom2)
 * - Top/Bottom Grommets  → Top Rider 2 or Bottom Rider 1 (top2, bottom)
 * - Center Top/Bottom Grommets → Top Rider 1 only (top1)
 * Riders without a mount type saved are not restricted. Mirrored in the portals' `helpers/riderMount.ts`.
 */
export const RIDER_MOUNT_TYPES = ['No Grommets', 'Top Grommets Only', 'Top/Bottom Grommets', 'Center Top/Bottom Grommets'] as const;
export type RiderMountType = (typeof RIDER_MOUNT_TYPES)[number];
export type RiderSlotKey = 'top1' | 'top2' | 'main' | 'bottom' | 'bottom2';

export const RIDER_MOUNT_SLOTS: Record<RiderMountType, RiderSlotKey[]> = {
  'No Grommets': ['top1'],
  'Top Grommets Only': ['bottom', 'bottom2'],
  'Top/Bottom Grommets': ['top2', 'bottom'],
  'Center Top/Bottom Grommets': ['top1'],
};

const ALL_RIDER_SLOTS: RiderSlotKey[] = ['top1', 'top2', 'bottom', 'bottom2'];

const matchMount = (v: unknown): RiderMountType | undefined => {
  const s = String(v ?? '').trim().toLowerCase();
  return RIDER_MOUNT_TYPES.find((m) => m.toLowerCase() === s);
};

/** Slots a rider with this mount type may fill; an empty or unknown value allows every rider slot. */
export function riderSlotsFor(mountType: unknown): RiderSlotKey[] {
  const hit = matchMount(mountType);
  return hit ? RIDER_MOUNT_SLOTS[hit] : ALL_RIDER_SLOTS;
}

export const isRider = (itemType: unknown) => /^rider$/i.test(String(itemType ?? '').trim());

/** Slots staff can tick on a rider (`riderSlots`): Top Rider 1/2 and Bottom Rider 1/2. */
export const RIDER_SLOT_KEYS: RiderSlotKey[] = ['top1', 'top2', 'bottom', 'bottom2'];
const RIDER_SLOT_LABELS: Record<string, RiderSlotKey> = {
  'top rider 1': 'top1', 'top rider 2': 'top2', 'bottom rider 1': 'bottom', 'bottom rider 2': 'bottom2',
};

/** Cleans a client `riderSlots` value (array or "a|b" text, keys or labels) into an ordered list of slot keys. */
export function cleanRiderSlots(raw: unknown): RiderSlotKey[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[|,]/);
  const keys = list.map((v) => {
    const s = String(v ?? '').trim().toLowerCase();
    return RIDER_SLOT_KEYS.find((k) => k.toLowerCase() === s) ?? RIDER_SLOT_LABELS[s];
  });
  if (list.some((v, i) => String(v ?? '').trim() && !keys[i])) {
    throw new AppError('Rider slots must be Top Rider 1, Top Rider 2, Bottom Rider 1 or Bottom Rider 2.', 400);
  }
  return RIDER_SLOT_KEYS.filter((k) => keys.includes(k));
}

/** Slots one rider may fill: the ones staff ticked on the item, else the Mount Type default. */
export function riderSlotsOf(item: { mountType?: unknown; riderSlots?: unknown } | null | undefined): RiderSlotKey[] {
  const own = Array.isArray(item?.riderSlots) ? RIDER_SLOT_KEYS.filter((k) => (item!.riderSlots as unknown[]).includes(k)) : [];
  return own.length ? own : riderSlotsFor(item?.mountType);
}

/**
 * For riders, `mountType` must be one of RIDER_MOUNT_TYPES (or '' to clear it); other item types keep free text
 * (e.g. a post's "Top Mount"). An older rider's unchanged free-text value (`current`) is let through so other
 * edits still save. `riderSlots` is cleaned for riders and dropped for other item types. Returns the cleaned payload.
 */
export function cleanRiderMount<T extends Record<string, any>>(payload: T, itemType: unknown, current = ''): T {
  if (payload?.riderSlots !== undefined) {
    payload = { ...payload, riderSlots: isRider(itemType) ? cleanRiderSlots(payload.riderSlots) : undefined };
  }
  if (!isRider(itemType) || payload?.mountType === undefined) return payload;
  const raw = String(payload.mountType ?? '').trim();
  if (!raw) return { ...payload, mountType: '' };
  if (current && raw === String(current).trim()) return payload;
  const hit = matchMount(raw);
  if (!hit) throw new AppError(`Rider mount type must be one of: ${RIDER_MOUNT_TYPES.join(', ')}.`, 400);
  return { ...payload, mountType: hit };
}
