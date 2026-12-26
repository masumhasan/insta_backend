import { Model } from 'mongoose';
import { AppError } from '../../utils/apiError';
import { byDisplayOrder } from './catalog.order';

/** Printing lists the admin can put in their own order (Sizes, Sign Types, Options, Delivery/Pickup Methods; Materials have their own model). */
export const SORTABLE_ITEM_TYPES = ['size', 'sign_type', 'option', 'delivery_method'] as const;

/** Rows with a saved `sortOrder` come first (ascending); rows without one keep their default order after them. */
export const bySortOrder = byDisplayOrder((r: any) => r.sortOrder);

const inOrder = async (model: Model<any>, filter: object, defaultSort: Record<string, 1 | -1>) =>
  (await model.find(filter).sort(defaultSort).lean()).sort(bySortOrder) as any[];

const save = (model: Model<any>, rows: any[]) =>
  model.bulkWrite(rows.map((r, i) => ({ updateOne: { filter: { _id: r._id }, update: { $set: { sortOrder: i } } } })));

/** sortOrder for a new row: last. Older rows without a number are numbered first, in the order they show now, so the new one does not jump ahead of them. */
export async function nextSortOrder(model: Model<any>, filter: object, defaultSort: Record<string, 1 | -1>): Promise<number> {
  const rows = await inOrder(model, filter, defaultSort);
  if (rows.some((r) => r.sortOrder === undefined || r.sortOrder === null)) await save(model, rows);
  return rows.length;
}

/** Moves one row a step up or down inside its list and saves the whole list's numbers. */
export async function moveRow(model: Model<any>, filter: object, defaultSort: Record<string, 1 | -1>, id: string, direction: unknown) {
  if (direction !== 'up' && direction !== 'down') throw new AppError('direction must be "up" or "down".', 400);
  const rows = await inOrder(model, filter, defaultSort);
  const from = rows.findIndex((r) => String(r._id) === id);
  if (from < 0) throw new AppError('Item not found.', 404);
  const to = direction === 'up' ? from - 1 : from + 1;
  if (to < 0 || to >= rows.length) return; // already first or last
  [rows[from], rows[to]] = [rows[to], rows[from]];
  await save(model, rows);
}
