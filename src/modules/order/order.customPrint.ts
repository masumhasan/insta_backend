import { z } from 'zod';
import { ServiceItem } from '../catalog/service.model';
import { Material } from '../catalog/material.model';
import { listPrintOptions } from '../catalog/catalog.addons';
import { signTypesOf } from '../catalog/catalog.signTypes';
import { AppError } from '../../utils/apiError';
import { assertNoBase64 } from '../../utils/imageGuard';
import { customPrintPrice } from './order.postMath';

/**
 * Custom pieces on a New Sign Install post (Designer tab: template + typed lines; Custom tab: uploaded artwork).
 * They have no inventory row yet: the server checks the design, prices it from the Printing catalog and keeps it on
 * the slot (`custom: true`) and in `specifications.customItems`, where the design-approval step picks it up.
 */
export type CustomDesign = {
  source: 'designer' | 'custom';
  templateId: string;
  templateName: string;
  lines: string[];
  /** Text style (Designer): font, font style (Regular / Bold / Italic / Condensed ...), text colour #rrggbb and size %. Printer files (PDF/PNG/JPG at 300 DPI) are rendered from these + `templateImage`. */
  font: string;
  fontStyle: string;
  fontColor: string;
  fontScale: number;
  /** The template picture the text sits on (Cloudinary). */
  templateImage: string;
  size: string;
  material: string;
  /** Ticked Printing > Options (several allowed); `optionId` = the first, kept for old readers. */
  optionIds: string[];
  optionId: string;
  optionName: string;
  notes: string;
  imageUrl: string;
  /** The uploaded PDF (Custom tab); `imageUrl` is then its page-1 preview. */
  fileUrl: string;
  publicId: string;
};

export type PrintCatalog = {
  sizes: { name: string; price: number; category: string }[];
  materials: { name: string; price: number; category: string; signTypes: string[] }[];
  options: { id: string; name: string; price: number; appliesTo: string[] }[];
};

const FONT_STYLES = ['regular', 'medium', 'bold', 'italic', 'boldItalic'] as const;
/** Old values `robotoMedium` / `robotoBold` are still accepted (old orders and old browser tabs). */
const styleSchema = z.object({
  font: z.enum(['anton', 'roboto', 'robotoCondensed', 'openSans', 'helveticaNeue', 'adobeGaramond', 'robotoMedium', 'robotoBold']).catch('roboto'),
  fontStyle: z.enum(FONT_STYLES).optional().catch(undefined),
  bold: z.union([z.boolean(), z.literal('true')]).optional().catch(undefined),
  fontColor: z.string().trim().regex(/^#[0-9a-f]{6}$/i).transform((c) => c.toLowerCase()).catch('#ffffff'),
  fontScale: z.coerce.number().min(40).max(160).catch(100),
});

/** Validated text style of a designed piece or Template print order; unknown / missing values fall back to the old defaults (Roboto Bold, white, 100%). */
export function designStyleOf(raw: any) {
  const v = styleSchema.parse({ ...(raw || {}), font: raw?.font || 'roboto' });
  const legacy = v.font === 'robotoMedium' ? ['roboto', 'medium'] : v.font === 'robotoBold' ? ['roboto', 'bold'] : [v.font, undefined];
  const font = legacy[0] as string;
  const asked = v.fontStyle || (legacy[1] as (typeof FONT_STYLES)[number] | undefined) || (v.bold === true || v.bold === 'true' || font === 'robotoCondensed' || !raw?.font ? 'bold' : 'regular');
  return { font, fontStyle: font === 'anton' ? 'regular' : asked, fontColor: v.fontColor, fontScale: v.fontScale };
}
const CLOUDINARY = /^https:\/\/res\.cloudinary\.com\/[^\s]+$/i;
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/**
 * A material tied to sign types (Printing > Materials) is offered for a rider only if one of them is a rider type, for a main panel
 * only if one is not. A material with no sign type is an old one: offered for every piece (legacy Sign Post ones never).
 */
export const materialFitsPiece = (m: { category: string; signTypes: string[] }, rider: boolean) =>
  m.signTypes.length ? m.signTypes.some((t) => /rider/i.test(t) === rider) : !/post/i.test(m.category);

export const isCustomSlot = (v: any) => v?.custom === true || v?.custom === 'true';

export async function loadPrintCatalog(): Promise<PrintCatalog> {
  const [sizes, materials, options] = await Promise.all([
    ServiceItem.find({ type: 'size' }).lean(),
    Material.find({}).lean(),
    listPrintOptions(''),
  ]);
  return {
    // A size on several sign types counts once per sign type (the rider / panel price rule reads the sign type name).
    sizes: sizes.flatMap((s: any) => (signTypesOf(s).length ? signTypesOf(s) : ['']).map((category) => ({ name: String(s.name || ''), price: Number(s.price) || 0, category }))),
    materials: materials.map((m: any) => ({ name: String(m.name || ''), price: Number(m.price) || 0, category: String(m.category || ''), signTypes: Array.isArray(m.signTypes) ? m.signTypes.map(String) : [] })),
    options,
  };
}

const cloudinaryUrl = (v: unknown, what: string) => {
  const url = text(v, 1000);
  assertNoBase64(url, what);
  if (!CLOUDINARY.test(url)) throw new AppError(`${what} must be an uploaded image.`, 400);
  return url;
};

/** The file a customer uploaded on a Sign Printing order (specifications.printFile): only a Cloudinary link and a short file name are kept. */
export function cleanPrintFile(raw: any) {
  return { url: cloudinaryUrl(raw?.url, 'The print file'), name: text(raw?.name, 150) || 'print-file', publicId: text(raw?.publicId, 200) };
}

/** Checks one custom slot (`rider` = a rider slot, else the main panel) and prices it on the server. */
export function resolveCustomSlot(v: any, rider: boolean, label: string, catalog: PrintCatalog, template?: any) {
  const d = v?.design || {};
  const source = d.source === 'designer' ? 'designer' : d.source === 'custom' ? 'custom' : '';
  if (!source) throw new AppError(`${label}: the custom design is incomplete.`, 400);
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 2).map((l: unknown) => text(l, 60));
  if (source === 'designer' && !lines[0]) throw new AppError(`${label}: enter the text for the design.`, 400);
  if (source === 'designer' && d.templateId && !template) throw new AppError(`${label}: the design template is not available.`, 400);
  const image = cloudinaryUrl(v?.image || d.imageUrl, `${label} image`);
  const material = text(d.material, 80);
  if (material && !catalog.materials.some((m) => m.name.toLowerCase() === material.toLowerCase() && materialFitsPiece(m, rider))) throw new AppError(`${label}: unknown material "${material}".`, 400);
  const optionIds = [...new Set([...(Array.isArray(d.optionIds) ? d.optionIds : []), d.optionId].map((x) => text(x, 40)).filter(Boolean))].slice(0, 20);
  const picked = optionIds.map((id) => catalog.options.find((o) => o.id === id && o.appliesTo.includes(rider ? 'rider' : 'sign')));
  if (picked.some((o) => !o)) throw new AppError(`${label}: a selected print option is not available.`, 400);
  const chosen = picked as PrintCatalog['options'];
  const size = text(template?.size || d.size, 40);

  const design: CustomDesign = {
    source,
    templateId: template ? String(template._id) : '',
    templateName: template ? String(template.product || '') : '',
    lines: source === 'designer' ? lines.filter(Boolean) : [],
    ...designStyleOf(d),
    templateImage: source === 'designer' && CLOUDINARY.test(String(template?.imageUrl || '')) ? String(template.imageUrl) : '',
    size,
    material,
    optionIds: chosen.map((o) => o.id),
    optionId: chosen[0]?.id || '',
    optionName: chosen.map((o) => o.name).join(', '),
    notes: text(d.notes, 500),
    imageUrl: image,
    fileUrl: d.fileUrl ? cloudinaryUrl(d.fileUrl, `${label} file`) : '',
    publicId: text(d.publicId, 200),
  };
  const noun = rider ? 'rider' : 'panel';
  return {
    id: '',
    custom: true as const,
    name: source === 'designer' ? `Custom ${noun}: ${design.lines.join(' / ')}` : `Custom ${noun} (your artwork)`,
    size,
    image,
    owner: 'Custom print',
    price: customPrintPrice(catalog, { size, material, optionPrice: chosen.reduce((n, o) => n + o.price, 0), rider }),
    design,
  };
}
