/**
 * The print shop's checklist (pure rules, no database), checked by scripts/testPrintJob.ts. A Sign Printing order is one
 * line with its quantity; a sign install lists each custom rider / panel it needs printed. Progress is `order.printProgress`.
 * Nothing printed can be dispatched until every line is printed and inspected.
 */
export const QUALITY_CHECK = 'Quality Check';
export const READY_FOR_DELIVERY = 'Ready for Pickup / Delivery';
export const WAITING_ON_PRINT = 'Waiting on Print Job';
/** Statuses of a Sign Printing order that promise the printing is finished. */
export const AFTER_PRINTING = /^(ready|ready for pickup \/ delivery|completed)$/i;

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const isImage = (url: string) => /^https:\/\/res\.cloudinary\.com\/\S+\/image\/upload\//i.test(url) && !/\.pdf($|\?)/i.test(url);

export type PrintItem = { key: string; name: string; quantity: number; image: string; file: string; details: [string, string][]; printed: number; checked: boolean };

export function printItemsOf(order: any): PrintItem[] {
  const specs = order?.specifications || {};
  const line = (key: string, name: string, quantity: number, image: string[], details: [string, unknown][], file: unknown = '') => {
    const done = order?.printProgress?.[key] || {};
    return {
      key,
      name,
      quantity,
      image: image.find((u) => isImage(u)) || '',
      file: text(file),
      details: details.map(([label, value]) => [label, text(value)]).filter(([, value]) => value) as [string, string][],
      printed: Math.min(quantity, Math.max(0, Number(done.printed) || 0)),
      checked: !!done.checked,
    };
  };
  if (order?.type === 'Sign Printing') {
    const quantity = Math.min(1000, Math.max(1, parseInt(text(specs.quantity), 10) || 1));
    return [
      line(
        'print',
        text(specs.templateName) || text(specs.signType) || 'Print order',
        quantity,
        [text(specs.printFile?.url), text(specs.uploadedImage), text(order?.propertyPhoto?.imageUrl), text(specs.templateImage), text(order?.photos?.[0]?.imageUrl)],
        [
          ['Sign type', specs.signType],
          ['Size', specs.templateSize || specs.size],
          ['Material', specs.material],
          ['Options', specs.option || specs.options],
          ['Text', Array.isArray(specs.lines) ? specs.lines.join(' / ') : ''],
          ['Delivery', specs.deliveryMethod],
        ],
        specs.printFile?.url
      ),
    ];
  }
  return (Array.isArray(specs.customItems) ? specs.customItems : []).map((c: any, i: number) =>
    line(
      `custom-${i}`,
      [text(c.slotName), text(c.name)].filter(Boolean).join(': ') || 'Custom sign',
      1,
      [text(c.imageUrl), text(c.image), text(c.templateImage)],
      [
        ['Size', c.size],
        ['Material', c.material],
        ['Options', c.optionName],
        ['Text', Array.isArray(c.lines) ? c.lines.join(' / ') : ''],
        ['Notes', c.notes],
      ],
      c.fileUrl
    )
  );
}

/** How many lines still have something to print or inspect. */
export const printLeft = (order: any) => printItemsOf(order).filter((i) => i.printed < i.quantity || !i.checked).length;

/** The client's wording for a status, where it differs from the stored one. */
export function printStatusLabel(order: any): string | undefined {
  const status = String(order?.status || '');
  if (order?.type === 'Sign Printing') return /^pending( up| down)?$/i.test(status) ? 'Order Received' : undefined;
  const waiting = order?.designApproval?.required && !order.designApproval.productionCompletedAt;
  return waiting && /^(pending( up| down)?|in production)$/i.test(status) ? WAITING_ON_PRINT : undefined;
}
