import { ServiceItem } from './service.model';
import { AppError } from '../../utils/apiError';

/**
 * Sizes and print options can belong to MORE THAN ONE sign type: `options.signTypes` holds the sign type names. Rows saved before
 * that only have a size's single `category` (the sign type) or, for an option, `options.appliesTo` (sign / rider): those still read as before.
 */
export const signTypesOf = (item: any): string[] => {
  const own = Array.isArray(item?.options?.signTypes) ? item.options.signTypes.map(String).filter(Boolean) : [];
  return own.length ? own : item?.type === 'size' && item?.category ? [String(item.category)] : [];
};

/** Validates `options.signTypes` of a size / option before it is saved (each must be an existing Sign Type) and keeps the old fields in step. */
export async function applySignTypes(type: string, data: any) {
  if ((type !== 'size' && type !== 'option') || !data.options || data.options.signTypes === undefined) return;
  const names = [...new Set((Array.isArray(data.options.signTypes) ? data.options.signTypes : []).map((x: unknown) => String(x ?? '').trim()).filter(Boolean))] as string[];
  const known = new Set((await ServiceItem.find({ type: 'sign_type' }).select('name').lean()).map((t: any) => String(t.name)));
  const bad = names.find((n) => !known.has(n));
  if (bad) throw new AppError(`Unknown sign type "${bad}".`, 400);
  data.options.signTypes = names;
  if (!names.length) return;
  if (type === 'size') data.category = names[0]; // old readers still see one sign type
  else data.options.appliesTo = [...(names.some((n) => !/rider/i.test(n)) ? ['sign'] : []), ...(names.some((n) => /rider/i.test(n)) ? ['rider'] : [])];
}
