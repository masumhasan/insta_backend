import { User } from '../auth/user.model';
import { Order } from '../order/order.model';
import { AppSetting } from '../ops/ops.model';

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

/** Settings > Invoicing: what the PDF prints (business address / phone / email, extra company info, memo) and the payment terms. */
export type InvoiceOptions = { address: boolean; phone: boolean; email: boolean; extraInfo: string; memo: string; termsDays: number | null; taxLabel: string; ccLabel: string };

export async function loadInvoiceOptions(): Promise<InvoiceOptions> {
  const doc: any = await AppSetting.findOne({ key: 'invoicing_settings' }).lean();
  const v = doc?.value || {};
  const m = String(v.invoiceTerms || '').match(/^net_(\d+)$|^(\d+)_days$/);
  return {
    address: v.includeBusinessAddress !== false,
    phone: v.includeBusinessPhone !== false,
    email: v.includeBusinessEmail !== false,
    extraInfo: clean(v.additionalCompanyInfo),
    memo: clean(v.memoNote),
    termsDays: m ? Number(m[1] ?? m[2]) : null,
    taxLabel: clean(v.taxLabelPreference),
    ccLabel: clean(v.ccFeeLabel).replace(/\s*\([^)]*%[^)]*\)\s*$/, ''), // the saved label quotes a rate that may have changed since
  };
}

/**
 * The issuing company on every client invoice: Settings > Company Profile (`company_info`: name, address, phone, email, logo).
 * Anything the profile leaves empty falls back to the active Sign company account, so the header is never blank.
 */
export async function loadInvoiceCompany(opt?: Pick<InvoiceOptions, 'address' | 'phone' | 'email'>): Promise<InvoiceCompany> {
  const [setting, u]: any[] = await Promise.all([
    AppSetting.findOne({ key: 'company_info' }).lean(),
    User.findOne({ role: 'Sign company', status: 'active' }).sort({ createdAt: 1 }).select('name company address phone email imageUrl').lean(),
  ]);
  const info = setting?.value || {};
  const logoUrl = clean(info.logo) || clean(u?.imageUrl);
  return {
    name: clean(info.name) || clean(u?.company) || clean(u?.name) || 'Instapost',
    lines: [
      opt?.address === false ? '' : clean(info.address) || clean(u?.address),
      opt?.phone === false ? '' : clean(info.phone) || clean(u?.phone),
      opt?.email === false ? '' : clean(info.email) || clean(u?.email),
    ].filter(Boolean),
    logo: logoUrl ? await fetchLogo(logoUrl) : null,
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
