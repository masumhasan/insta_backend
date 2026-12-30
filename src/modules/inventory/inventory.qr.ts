import QRCode from 'qrcode';
import { code128Bars } from './inventory.codes';

const escapeXml = (s: string) =>
  String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const escapePdf = (s: string) =>
  String(s || '').replace(/[^\x20-\x7E]/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

export async function generateQrDataUrl(value: string): Promise<string> {
  return QRCode.toDataURL(String(value || 'BAR-000000'), { width: 220, margin: 1 });
}

export async function generateQrPngBuffer(value: string): Promise<Buffer> {
  return QRCode.toBuffer(String(value || 'BAR-000000'), { type: 'png', width: 320, margin: 2 });
}

export async function buildInventoryQrSvg(item: {
  name: string;
  type: string;
  barcode: string;
  serialNo?: string;
  location?: string;
  owner?: string;
  company?: string;
}): Promise<string> {
  const qrSvg = await QRCode.toString(item.barcode, { type: 'svg', margin: 1, width: 170 });
  const innerQr = qrSvg.replace(/^<\?xml[^>]*>\s*/i, '');
  const code128 = code128Bars(item.barcode);
  const scaleX = Math.min(3, 290 / Math.max(code128.totalWidth, 1));
  const barRects = code128.bars
    .map((b) => `<rect x="${(b.x * scaleX).toFixed(2)}" y="0" width="${(b.width * scaleX).toFixed(2)}" height="62" fill="#111827" />`)
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="1in" viewBox="0 0 600 300">
  <rect width="600" height="300" rx="16" fill="#ffffff" stroke="#e5e7eb" stroke-width="2"/>
  <rect x="0" y="0" width="600" height="44" rx="16" fill="#0f172a"/>
  <rect x="0" y="28" width="600" height="16" fill="#0f172a"/>
  <text x="20" y="28" font-family="Arial, sans-serif" font-size="14" font-weight="700" fill="#ffffff">${escapeXml(item.company ? `PROPERTY OF ${item.company.toUpperCase()}`.slice(0, 44) : 'ASSET TAG')}</text>
  <text x="580" y="28" text-anchor="end" font-family="monospace" font-size="12" font-weight="700" fill="#93c5fd">${escapeXml(item.barcode)}</text>
  <g transform="translate(20, 62)">${innerQr}</g>
  <g transform="translate(215, 76)">
    <text x="0" y="0" font-family="Arial, sans-serif" font-size="17" font-weight="700" fill="#111827">${escapeXml(item.name.slice(0, 34))}</text>
    <text x="0" y="22" font-family="Arial, sans-serif" font-size="12" fill="#4b5563">Type: ${escapeXml(item.type)} | Location: ${escapeXml((item.location || 'Main Warehouse').slice(0, 24))}</text>
    <text x="0" y="40" font-family="Arial, sans-serif" font-size="12" fill="#4b5563">Agent: ${escapeXml(item.owner || 'Instapost LLC')}${item.serialNo ? ` | Serial: ${escapeXml(item.serialNo)}` : ''}</text>
    <g transform="translate(0, 56)">${barRects}</g>
    <text x="0" y="138" font-family="monospace" font-size="13" font-weight="700" fill="#111827">${escapeXml(item.barcode)}</text>
  </g>
</svg>`;
}

export function buildInventoryLabelPdf(item: {
  name: string;
  type: string;
  barcode: string;
  serialNo?: string;
  location?: string;
  owner?: string;
  qty?: number;
  company?: string;
}): Buffer {
  // Page is one 2" x 1" Rollo label (144 x 72 pt): QR on the left, name, Code-128 bars and code on the right.
  const qr = QRCode.create(item.barcode, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const modPt = Math.min(2.2, 58 / Math.max(size, 1));
  const qrOriginX = 6;
  const qrOriginY = 7;
  const textX = 68;

  const ops: string[] = [
    '0 0 0 rg',
    'BT /F2 6.5 Tf 1 0 0 1 ' + textX + ' 61 Tm (' + escapePdf(item.name.slice(0, 20)) + ') Tj ET',
    'BT /F1 5 Tf 1 0 0 1 ' + textX + ' 53 Tm (' + escapePdf(item.type.slice(0, 26)) + ') Tj ET',
  ];

  // Draw crisp vector QR code modules
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (qr.modules.get(row, col)) {
        const x = qrOriginX + col * modPt;
        const y = qrOriginY + (size - 1 - row) * modPt;
        ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${modPt.toFixed(2)} ${modPt.toFixed(2)} re f`);
      }
    }
  }

  // Draw crisp vector Code-128 barcode
  const code128 = code128Bars(item.barcode);
  const scaleX = Math.min(1.5, 70 / Math.max(code128.totalWidth, 1));
  for (const b of code128.bars) {
    ops.push(`${(textX + b.x * scaleX).toFixed(2)} 20 ${(b.width * scaleX).toFixed(2)} 28 re f`);
  }
  ops.push(`BT /F2 6 Tf 1 0 0 1 ${textX} 11 Tm (${escapePdf(item.barcode)}) Tj ET`);

  if (item.company) ops.push(`BT /F1 4.5 Tf 1 0 0 1 ${textX} 4 Tm (${escapePdf(`Property of ${item.company}`.slice(0, 32))}) Tj ET`);

  const stream = ops.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 144 72] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

