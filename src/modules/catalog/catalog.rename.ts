import { Inventory } from '../inventory/inventory.model';
import { ServiceItem } from './service.model';
import { Material } from './material.model';

const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Inventory stores the category / post type NAME as text (sizes, delivery methods and materials the sign type name), so renaming one has to
 * carry over to the items that use it (otherwise they keep the old name and drop out of the lists).
 */
export async function cascadeRename(type: string, oldName: string, newName: string) {
  const from = String(oldName || '').trim();
  const to = String(newName || '').trim();
  if (!from || !to || from === to) return;
  const exact = new RegExp(`^${esc(from)}$`, 'i');
  if (type === 'sign_type') {
    // Sizes and delivery methods name their sign type in `category`, materials list it in `signTypes`: without this a renamed sign type loses them all.
    await ServiceItem.updateMany({ type: { $in: ['size', 'delivery_method'] }, category: exact }, { $set: { category: to } });
    // Sizes and print options can belong to several sign types (`options.signTypes`).
    await ServiceItem.updateMany({ type: { $in: ['size', 'option'] }, 'options.signTypes': from }, { $set: { 'options.signTypes.$[t]': to } }, { arrayFilters: [{ t: from }] });
    await Material.updateMany({ signTypes: from }, { $set: { 'signTypes.$[t]': to } }, { arrayFilters: [{ t: from }] });
  } else if (type === 'category') {
    await Inventory.updateMany({ itemType: exact }, { $set: { itemType: to } });
  } else if (type === 'post_type') {
    await Inventory.updateMany({ visualizerLayout: exact }, { $set: { visualizerLayout: to } });
    await Inventory.updateMany({ postType: exact }, { $set: { postType: to } });
    // Panels / riders list the posts they fit by name.
    const fits = await Inventory.find({ compatiblePostTypes: exact }).select('compatiblePostTypes');
    for (const i of fits) {
      const next = (i.compatiblePostTypes || []).map((t: string) => (exact.test(t) ? to : t));
      await Inventory.updateOne({ _id: i._id }, { $set: { compatiblePostTypes: next } });
    }
  }
}
