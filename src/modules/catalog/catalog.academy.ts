import { ServiceItem } from './service.model';

/**
 * Academy topics: only Admin sees drafts. Topics saved before the publish switch existed have no
 * `options.published`, so they stay visible. `category` holds an academy_category id; `categoryName` is its label.
 */
export async function shapeAcademyTopics<T extends { category: string; options: any }>(rows: T[], isAdmin: boolean) {
  const cats = await ServiceItem.find({ type: 'academy_category' }).select('name').lean();
  const names = new Map(cats.map((c: any) => [String(c._id), c.name as string]));
  return rows
    .map((r) => ({ ...r, published: r.options?.published !== false, categoryName: names.get(r.category) || '' }))
    .filter((r) => isAdmin || r.published);
}
