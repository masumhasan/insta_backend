import PDFDocument from 'pdfkit';
import type { InvoiceCompany } from './invoice.company';

export type ClientPdfData = {
  company: InvoiceCompany;
  invoiceNo: string;
  issued: string;
  status: string;
  billTo: string[];
  agent: string;
  orderDate: string;
  dueDate: string;
  type: string;
  code: string;
  address: string;
  services: { label: string; quantity: number; total: number }[];
  fees: { label: string; amount: number }[];
  total: number;
  payments: { label: string; amount: number }[];
  refunds: { label: string; amount: number }[];
  balanceDue: number;
  /** "Net 15 (due 01/08/2027)", extra company info and the memo come from Settings > Invoicing. */
  terms?: string;
  extraInfo?: string;
  memo?: string;
};

const M = 48;
const W = 612 - M * 2;
const COLS = [86, 170, 180, 80]; // Code | Property address | Description | Amount (adds up to W)
const RED = '#dc2626';
const GRAY = '#555555';
const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;

/** Client invoice laid out like the sign company's sample: company block, "Invoice" title, bill to, totals and a bordered table. */
export function buildClientInvoicePdf(d: ClientPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: M });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header: logo + company (left), "Invoice" + number + date (right).
    let x = M;
    if (d.company.logo) {
      try {
        doc.image(d.company.logo, M, 44, { fit: [90, 56] });
        x = M + 102;
      } catch {
        /* unreadable logo: print the invoice without it */
      }
    }
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#1e3a8a').text(d.company.name, x, 44, { width: 270 });
    doc.font('Helvetica').fontSize(10).fillColor('#111111');
    d.company.lines.forEach((l) => doc.text(l, x, doc.y, { width: 270 }));
    if (d.extraInfo) doc.text(d.extraInfo, x, doc.y, { width: 270 });
    doc.font('Helvetica-Bold').fontSize(22).fillColor(GRAY).text('Invoice', M, 44, { width: W, align: 'right' });
    doc.fontSize(11).text(`#${d.invoiceNo}`, M, 72, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor('#111111').text(d.issued, M, 90, { width: W, align: 'right' });
    doc.text(`Status: ${d.status}`, M, 104, { width: W, align: 'right' });

    // Bill to, then the totals and dates.
    let y = Math.max(doc.y, 118) + 24;
    doc.font('Helvetica-Bold').fontSize(10).text('Bill to:', M, y);
    doc.font('Helvetica').text(d.billTo.join('\n') || '-', M + 62, y, { width: 300 });
    y = doc.y + 18;
    doc.font('Helvetica-Bold').fillColor(RED).text('Total:', M, y, { continued: true }).fillColor('#111111').font('Helvetica').text(`  ${money(d.total)}`);
    doc.font('Helvetica-Bold').fillColor(RED).text('Balance due:', M, doc.y + 2, { continued: true }).fillColor('#111111').font('Helvetica').text(`  ${money(d.balanceDue)}`);
    doc.font('Helvetica-Bold').text('Order Date:', M, doc.y + 12, { continued: true }).font('Helvetica').text(`  ${d.orderDate}${d.dueDate ? `     Due: ${d.dueDate}` : ''}`);
    if (d.terms) doc.font('Helvetica-Bold').text('Terms:', M, doc.y + 2, { continued: true }).font('Helvetica').text(`  ${d.terms}`);
    if (d.agent) doc.font('Helvetica-Bold').text('Agent:', M, doc.y + 2, { continued: true }).font('Helvetica').text(`  ${d.agent}`);

    // Table.
    const edges = COLS.reduce<number[]>((a, w) => [...a, a[a.length - 1] + w], [M]);
    let top = doc.y + 20;
    const room = (h: number) => {
      if (top + h > 740) {
        doc.addPage();
        top = M;
      }
    };
    const cells = (texts: string[], opt: { bold?: boolean; fill?: string; color?: string; align?: 'center' } = {}) => {
      doc.font(opt.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      const h = Math.max(...texts.map((t, i) => doc.heightOfString(t, { width: COLS[i] - 12 }))) + 10;
      room(h);
      if (opt.fill) doc.rect(M, top, W, h).fill(opt.fill);
      doc.fillColor(opt.color || '#111111');
      texts.forEach((t, i) => doc.text(t, edges[i] + 6, top + 5, { width: COLS[i] - 12, align: i === 3 ? 'right' : 'left' }));
      doc.lineWidth(0.8).strokeColor('#222222').rect(M, top, W, h).stroke();
      edges.slice(1, -1).forEach((ex) => doc.moveTo(ex, top).lineTo(ex, top + h).stroke());
      top += h;
    };
    room(60);
    doc.font('Helvetica-Bold').fontSize(11);
    doc.rect(M, top, W, 22).stroke();
    doc.fillColor(RED).text(`${d.type} Orders`, M, top + 6, { width: W, align: 'center' });
    top += 22;
    cells(['Code', 'Property address', 'Description', 'Amount'], { bold: true, color: GRAY });
    d.services.forEach((s, i) =>
      cells([i === 0 ? d.code : '', i === 0 ? d.address : '', s.quantity > 1 ? `${s.label} (x${s.quantity})` : s.label, money(s.total)])
    );
    if (d.fees.length) {
      cells(['', '', d.fees.some((f) => /tax/i.test(f.label)) ? 'Fees, taxes & discounts' : 'Fees & discounts', ''], { bold: true, fill: '#f3f4f6' });
      d.fees.forEach((f) => cells(['', '', f.label, money(f.amount)]));
    }

    // Totals under the table (right side).
    const totals: [string, number, boolean?][] = [
      ['Total', d.total, true],
      ...d.payments.map((p): [string, number] => [`Payment: ${p.label}`, p.amount]),
      ...d.refunds.map((r): [string, number] => [`Refund: ${r.label}`, -r.amount]),
      ['Balance due', d.balanceDue, true],
    ];
    top += 12;
    totals.forEach(([label, amount, bold]) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor('#111111');
      const h = doc.heightOfString(label, { width: 270 }) + 6; // long payment / refund notes wrap
      room(h);
      doc.text(label, M + 120, top, { width: 270, align: 'right' });
      doc.text(money(amount), M + 396, top, { width: W - 396, align: 'right' });
      top += h;
    });
    if (d.memo) {
      top += 14;
      doc.font('Helvetica').fontSize(10).fillColor(GRAY);
      room(doc.heightOfString(d.memo, { width: W }) + 4);
      doc.text(d.memo, M, top, { width: W });
    }
    doc.end();
  });
}
