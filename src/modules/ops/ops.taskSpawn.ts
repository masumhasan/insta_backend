import mongoose from 'mongoose';
import { ServiceItem } from '../catalog/service.model';
import { Package } from '../catalog/package.model';
import { MediaTask } from './ops.model';

/**
 * Tasks of a Media Services order come from Settings > Task Builder (`task_builder` catalog items):
 * - a "Job" template is added to every media order;
 * - a "Service" template is added when it is linked to a service the order contains (Items & Pricing > Services
 *   > Task, saved as `options.tasks` on the service). A package counts the services named in its features.
 * Each template makes one task per order. `options.dueOffsetDays` / `options.dueTime` set the task due date.
 */
/** Used only until the Sign Company has built any task templates. */
const DEFAULT_TASKS = ['Edit HDR Photos', 'Quality Control Review'];
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const isId = (v: unknown) => mongoose.isValidObjectId(String(v ?? ''));

function dueFor(order: any, template: any): string {
  const o = template?.options || {};
  const days = Math.max(0, Number(o.dueOffsetDays) || 0);
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(order?.specifications?.appointmentDate || ''))
    ? new Date(`${order.specifications.appointmentDate}T00:00:00`)
    : new Date();
  base.setDate(base.getDate() + days);
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(String(o.dueTime || '').trim());
  if (m) {
    const h12 = Number(m[1]);
    const mer = (m[3] || '').toLowerCase();
    base.setHours(mer === 'pm' ? (h12 % 12) + 12 : mer === 'am' ? h12 % 12 : h12, Number(m[2]), 0, 0);
  } else if (o.dueTime === undefined) {
    return order?.dueDate || 'Standard';
  }
  return base.toISOString();
}

/** Active task templates that apply to this media order. */
export async function templatesForMediaOrder(order: any) {
  const templates = await ServiceItem.find({ type: 'task_builder', 'options.active': { $ne: false } }).sort({ createdAt: 1 }).lean();
  if (!templates.length) return null;

  const lines: any[] = Array.isArray(order?.specifications?.media?.lines) ? order.specifications.media.lines : [];
  const serviceIds = new Set<string>();
  const names = new Set<string>();
  for (const l of lines) {
    if (l?.kind === 'package' && isId(l.id)) {
      const pkg: any = await Package.findById(l.id).select('features').lean();
      for (const f of pkg?.features || []) names.add(norm(typeof f === 'string' ? f : f?.name));
    } else if (isId(l?.id)) serviceIds.add(String(l.id));
  }
  if (names.size) {
    const byName = await ServiceItem.find({ type: 'settings_service' }).select('name').lean();
    for (const s of byName) if (names.has(norm(s.name))) serviceIds.add(String(s._id));
  }
  const linked = new Set<string>();
  if (serviceIds.size) {
    const owners = await ServiceItem.find({ _id: { $in: Array.from(serviceIds) } }).select('options.tasks').lean();
    for (const s of owners) for (const t of (s as any).options?.tasks || []) linked.add(String(t?.id || t));
  }
  return templates.filter((t: any) => (t.options?.taskType === 'Service' ? linked.has(String(t._id)) : true));
}

export async function spawnTemplateTasks(order: any, explicitNames: string[] = []) {
  const templates = explicitNames.length ? null : await templatesForMediaOrder(order);
  const base = {
    orderNumber: order.orderNumber,
    address: order.address,
    client: order.agent,
    shotBy: order.installerName || '',
    listingPrice: order.price || '$0.00',
    status: 'user',
    category: 'photography',
  };
  if (!templates) {
    const names = explicitNames.length ? explicitNames : DEFAULT_TASKS;
    for (const taskName of names) {
      await MediaTask.create({ ...base, taskName, tags: ['Media QC'], dueDate: order.dueDate || 'Standard' });
    }
    return;
  }
  for (const t of templates as any[]) {
    const note = String(t.options?.instructions || '').trim();
    await MediaTask.create({
      ...base,
      taskName: t.name,
      tags: [t.options?.taskType === 'Service' ? 'Service Task' : 'Job Task'],
      editor: t.options?.assigneeName && !/^(photo editors|video editors|qc team)$/i.test(String(t.options.assigneeName)) ? String(t.options.assigneeName) : '',
      dueDate: dueFor(order, t),
      notes: note ? [{ id: `tpl-${Date.now()}`, author: 'Task Builder', createdAt: new Date().toISOString(), text: note }] : [],
    });
  }
}
