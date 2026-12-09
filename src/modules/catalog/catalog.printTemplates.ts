import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { ServiceItem } from './service.model';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';

/**
 * Printing > Templates: the digital images the Designer tab (New Sign Install) and Order Sign Printing build on.
 * A template is a `print_template` catalog item: `category` is `rider` or `main_panel`, `imageUrl` is on Cloudinary,
 * and `options` holds `size` (e.g. 24" x 6"), `lines` (1 or 2 text lines; 0 = the customer chooses) and `active`.
 */
export const PRINT_TEMPLATE_KINDS = ['rider', 'main_panel'] as const;

/** Checks a template before it is saved (create, or a change to its type, image or options). */
export function assertPrintTemplate(data: { category?: unknown; imageUrl?: unknown; options?: any }) {
  if (!(PRINT_TEMPLATE_KINDS as readonly string[]).includes(String(data.category || ''))) {
    throw new AppError('Choose whether the template is for a rider or a main panel.', 400);
  }
  if (!/^https:\/\/res\.cloudinary\.com\//i.test(String(data.imageUrl || ''))) {
    throw new AppError('Upload the template image first.', 400);
  }
  const lines = Number(data.options?.lines ?? 0);
  if (![0, 1, 2].includes(lines)) throw new AppError('Lines must be 1, 2 or either.', 400);
}

const view = (t: any) => ({
  id: String(t._id),
  name: t.name,
  kind: t.category as (typeof PRINT_TEMPLATE_KINDS)[number],
  imageUrl: t.imageUrl || '',
  size: String(t.options?.size || ''),
  lines: [1, 2].includes(Number(t.options?.lines)) ? (Number(t.options.lines) as 1 | 2) : null,
});

/** Active templates, optionally one kind (`rider` | `main_panel`). */
export async function listPrintTemplates(kind?: unknown) {
  const k = String(kind || '');
  if (k && !(PRINT_TEMPLATE_KINDS as readonly string[]).includes(k)) throw new AppError('kind must be rider or main_panel.', 400);
  const rows = await ServiceItem.find({ type: 'print_template', 'options.active': { $ne: false }, ...(k ? { category: k } : {}) }).sort({ name: 1 }).lean();
  return rows.filter((r: any) => r.imageUrl).map(view);
}

/** Templates by id for order validation, shaped like the inventory rows the order code expects (`product`, `itemType`, `size`). */
export async function loadPrintTemplatesById(ids: string[]) {
  const clean = Array.from(new Set(ids.filter((id) => mongoose.isValidObjectId(id))));
  if (!clean.length) return new Map<string, any>();
  const rows = await ServiceItem.find({ _id: { $in: clean }, type: 'print_template', 'options.active': { $ne: false } }).lean();
  return new Map(rows.map((r: any) => [String(r._id), { _id: r._id, product: r.name, size: String(r.options?.size || ''), imageUrl: String(r.imageUrl || ''), itemType: r.category === 'rider' ? 'Rider' : 'Main Panel' }]));
}

export const getPrintTemplates = asyncHandler(async (req: Request, res: Response) =>
  ApiResponse.success(res, 200, 'Print templates retrieved successfully', await listPrintTemplates(req.query.kind))
);
