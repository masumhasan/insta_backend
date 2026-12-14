import { User } from '../auth/user.model';
import { Order } from '../order/order.model';

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;
const clean = (v: unknown) => String(v ?? '').trim();

/** Logos live on Cloudinary only. Fetched as a 400px PNG (pdfkit reads PNG/JPEG); any failure just means no logo. */
async function fetchLogo(url: string): Promise<Buffer | null> {
  if (!/^https:\/\/res\.cloudinary\.com\//.test(url) || !url.includes('/upload/')) return null;
  try {
    const res = await fetch(url.replace('/upload/', '/upload/f_png,w_400/'), { signal: AbortSignal.timeout(4000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export type InvoiceCompany = { name: string; lines: string[]; logo: Buffer | null };

/** The issuing company on every client invoice: the active Sign company account's profile (company, address, phone, email, logo). */
export async function loadInvoiceCompany(): Promise<InvoiceCompany> {
  const u: any = await User.findOne({ role: 'Sign company', status: 'active' }).sort({ createdAt: 1 }).select('name company address phone email imageUrl').lean();
  if (!u) return { name: 'Instapost', lines: [], logo: null };
  return {
    name: clean(u.company) || clean(u.name) || 'Instapost',
    lines: [clean(u.address), clean(u.phone), clean(u.email)].filter(Boolean),
    logo: u.imageUrl ? await fetchLogo(String(u.imageUrl)) : null,
  };
}

/** "Bill to" lines: the agent who placed the order (name, company, address, phone, email), else the name and email on the invoice. */
export async function loadBillTo(inv: { orderId?: string; clientName?: string; clientEmail?: string }): Promise<{ agent: string; lines: string[] }> {
  const order: any = inv.orderId ? await Order.findOne({ orderNumber: inv.orderId }).select('agentId agent').lean() : null;
  const agentId = clean(order?.agentId);
  const u: any = OBJECT_ID_RE.test(agentId) ? await User.findById(agentId).select('name company address phone email').lean() : null;
  const name = clean(u?.name) || clean(order?.agent) || clean(inv.clientName);
  const lines = [[name, clean(u?.company)].filter(Boolean).join(' - '), clean(u?.address), clean(u?.phone), clean(u?.email) || clean(inv.clientEmail)].filter(Boolean);
  return { agent: name, lines };
}
