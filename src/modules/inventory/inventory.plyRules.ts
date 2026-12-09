import { AppSetting } from '../ops/ops.model';
import { AppError } from '../../utils/apiError';
import { PLY_OPTIONS } from './inventory.postTypes';

/**
 * Which rider ply (thickness) each rider slot accepts, per Sign Visualizer drawing. Stored in the `ply_rules` app setting
 * (editable by staff in Items & Pricing > Categories > Rider Ply Rules) as `{ "Hanging Post": { top1: ["Single Ply", "Double Ply"], ... } }`.
 * A slot with no rule, or a rider with no ply written, is unrestricted.
 */
export type PlyRules = Record<string, Partial<Record<string, string[]>>>;

export const PLY_RULES_KEY = 'ply_rules';

/** The client's answer (tracker row 31): the starting rules the seed script writes when none exist yet. */
export const DEFAULT_PLY_RULES: PlyRules = {
  'Hanging Post': { top1: [...PLY_OPTIONS], top2: ['Double Ply'], bottom: ['Double Ply'], bottom2: ['Double Ply'] },
  'Slider Post': { top1: ['Double Ply'] },
  'Metal Frame': { bottom: ['Single Ply'] },
};

export async function loadPlyRules(): Promise<PlyRules> {
  const doc: any = await AppSetting.findOne({ key: PLY_RULES_KEY }).lean();
  return doc?.value && typeof doc.value === 'object' ? doc.value : {};
}

/** The drawing a post item uses ('' when its Sign Visualizer Layout was never set: no ply rule then, like the order form's guess aside). */
export function layoutOfPost(post: any, layouts: Map<string, string>): string {
  return layouts.get(String(post?.visualizerLayout || '').trim().toLowerCase()) || '';
}

/** Throws a 400 when this rider's ply is not accepted in `slot` of a post drawn as `layout`. */
export function assertPlyFits(rules: PlyRules, layout: string, slot: string, item: any, label: string) {
  const allowed = rules[layout]?.[slot];
  const ply = String(item?.ply || '').trim().toLowerCase();
  if (!allowed?.length || !ply || allowed.some((p) => p.toLowerCase() === ply)) return;
  throw new AppError(`${label}: "${item.product}" is ${item.ply}; this position takes ${allowed.join(' or ')} riders.`, 400);
}
