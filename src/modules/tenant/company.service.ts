import { randomBytes } from 'crypto';
import { User } from '../auth/user.model';
import { Order } from '../order/order.model';
import { AppSetting } from '../ops/ops.model';
import { AppError } from '../../utils/apiError';
import { DEFAULT_COMPANY, runAsPlatform, runForCompany } from './context';
import { allCompanies, companyById } from './companies';
import { assertEmailFree } from './membership';
import { SignCompany } from './signCompany.model';
import { assertStripeConfigured, getStripe } from '../payment/stripe.client';
import { orderFeeCents } from './platformFee';

/** The Platform Admin's management of sign companies: add, rename, switch off, set platform fees. */

export const FEE_ORDER_TYPES = [
  'Installation', 'Removal', 'Sign Change', 'Sign Printing', 'For Sale Directionals', 'Open House Services', 'Media Services', 'Other Services',
];

const text = (v: unknown) => String(v ?? '').trim();

/** The Stripe connected account a company's card payments go to. It must be finished onboarding and linked to the platform. */
async function cleanStripeAccount(input: unknown): Promise<string> {
  const id = text(input);
  if (!id) return '';
  if (!/^acct_[A-Za-z0-9]+$/.test(id)) throw new AppError('A Stripe account id starts with acct_.', 400);
  assertStripeConfigured();
  // Asked with the platform's own key: this only succeeds for an account connected to the platform.
  const account = await (await runForCompany(DEFAULT_COMPANY, getStripe)).accounts.retrieve(id).catch(() => null);
  if (!account) throw new AppError('This account is not connected to the platform\'s Stripe account.', 400);
  if (!account.charges_enabled) throw new AppError('This Stripe account cannot take payments yet. Finish its setup in Stripe first.', 400);
  return id;
}

/** Before the data move the old "unique across the platform" indexes would break a second company. */
async function assertDataMoved() {
  const indexes = await User.collection.indexes();
  if (indexes.some((i) => i.unique && i.name === 'email_1')) {
    throw new AppError('Run the sign company data move (migrateSignCompanies) before adding or changing sign companies.', 409);
  }
}

async function assertNameFree(name: string, exceptId?: string) {
  const clash = (await allCompanies()).some((c) => c._id !== exceptId && c.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new AppError('A sign company with this name already exists.', 409);
}

export function cleanFees(input: unknown): Record<string, { type: 'flat' | 'percent'; value: number }> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('Fees must be a list by order type.', 400);
  const fees: Record<string, { type: 'flat' | 'percent'; value: number }> = {};
  for (const [orderType, fee] of Object.entries<any>(input as object)) {
    if (!FEE_ORDER_TYPES.includes(orderType)) throw new AppError(`Unknown order type "${orderType}".`, 400);
    const value = Number(fee?.value);
    if (!['flat', 'percent'].includes(fee?.type) || !Number.isFinite(value) || value < 0 || (fee.type === 'percent' && value > 100)) {
      throw new AppError(`Enter a flat amount or a percentage (0 to 100) for ${orderType}.`, 400);
    }
    if (value > 0) fees[orderType] = { type: fee.type, value };
  }
  return fees;
}

export async function listSignCompanies() {
  const companies = await allCompanies();
  const companyKey = { $ifNull: ['$signCompanyId', DEFAULT_COMPANY] };
  const [users, orders, owners] = await runAsPlatform(() =>
    Promise.all([
      User.aggregate([{ $group: { _id: companyKey, n: { $sum: 1 } } }]),
      Order.aggregate([{ $group: { _id: companyKey, n: { $sum: 1 } } }]),
      User.aggregate([{ $match: { role: 'Sign company' } }, { $sort: { createdAt: 1 } }, { $group: { _id: companyKey, id: { $first: '$_id' }, name: { $first: '$name' }, email: { $first: '$email' } } }]),
    ])
  );
  return companies.map((c) => {
    const owner = owners.find((o) => o._id === c._id);
    return {
      id: c._id,
      name: c.name,
      status: c.status,
      isFirst: c._id === DEFAULT_COMPANY,
      fees: c.fees || {},
      stripeAccountId: c.stripeAccountId || '',
      users: users.find((u) => u._id === c._id)?.n || 0,
      orders: orders.find((o) => o._id === c._id)?.n || 0,
      owner: owner ? { id: String(owner.id), name: owner.name, email: owner.email } : null,
      createdAt: c.createdAt,
    };
  });
}

export async function createSignCompany(
  input: { name?: string; contactName?: string; email?: string; password?: string; phone?: string; address?: string },
  createdBy = ''
) {
  await assertDataMoved();
  const name = text(input.name);
  const email = text(input.email).toLowerCase();
  const password = text(input.password);
  if (!name) throw new AppError('Company name is required.', 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('Enter a valid email for the company\'s first login.', 400);
  if (password && password.length < 8) throw new AppError('Password must be at least 8 characters long.', 400);
  await assertNameFree(name);
  await assertEmailFree(email);

  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'company';
  let id = slug;
  for (let n = 2; id === DEFAULT_COMPANY || (await SignCompany.exists({ _id: id })); n++) id = `${slug}-${n}`;

  const generated = password ? '' : randomBytes(9).toString('base64url');
  const profile = { phone: text(input.phone), address: text(input.address) };
  await SignCompany.create({ _id: id, name, createdBy });
  try {
    const owner = await runForCompany(id, async () => {
      await AppSetting.create({ key: 'company_info', value: { name, email, ...profile } });
      return User.create({
        name: text(input.contactName) || name,
        email,
        password: password || generated,
        role: 'Sign company',
        company: name,
        ...profile,
        status: 'active',
        mustChangePassword: true,
      });
    });
    return { id, name, owner: { id: String(owner._id), name: owner.name, email }, ...(generated ? { temporaryPassword: generated } : {}) };
  } catch (error) {
    // Half a company is worse than none: nobody could sign in to it.
    await runForCompany(id, () => AppSetting.deleteMany({}));
    await SignCompany.deleteOne({ _id: id });
    throw error;
  }
}

export async function updateSignCompany(id: string, input: { name?: string; status?: string; fees?: unknown; stripeAccountId?: unknown }) {
  await assertDataMoved();
  if (!(await companyById(id))) throw new AppError('Sign company not found.', 404);
  const set: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = text(input.name);
    if (!name) throw new AppError('Company name is required.', 400);
    await assertNameFree(name, id);
    set.name = name;
  }
  if (input.status !== undefined) {
    if (!['active', 'disabled'].includes(input.status)) throw new AppError('Status must be active or disabled.', 400);
    if (id === DEFAULT_COMPANY && input.status !== 'active') throw new AppError('The first sign company cannot be switched off.', 400);
    set.status = input.status;
  }
  if (input.fees !== undefined) set.fees = cleanFees(input.fees);
  if (input.stripeAccountId !== undefined) set.stripeAccountId = await cleanStripeAccount(input.stripeAccountId);

  const saved = await SignCompany.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
  if (!saved) throw new AppError('Sign company not found.', 404);
  if (set.name) await runForCompany(id, () => AppSetting.updateOne({ key: 'company_info' }, { $set: { 'value.name': set.name } }, { upsert: true }));
  return (await listSignCompanies()).find((c) => c.id === id);
}

/**
 * What a sign company owes the platform for one month's orders (UTC, by the day they were placed). Card charges on a
 * connected account already paid their fee; the rest is billed to the company.
 */
export async function platformFeeReport(id: string, month: string) {
  const company = await companyById(id);
  if (!company) throw new AppError('Sign company not found.', 404);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new AppError('Month must look like 2027-01.', 400);
  const from = new Date(`${month}-01T00:00:00Z`);
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1);

  const orders: any[] = await runForCompany(id, () =>
    Order.find({ createdAt: { $gte: from, $lt: to }, status: { $not: /^cancell?ed$/i }, platformFeeRule: { $ne: null } })
      .select('orderNumber type createdAt platformFeeRule platformFeeCents subtotal rushFee travelFee discountAmount taxAmount totalAmount')
      .sort({ createdAt: 1 })
      .lean()
  );
  const rows = orders.map((o) => {
    const fee = orderFeeCents(o);
    const collected = Math.min(fee, Number(o.platformFeeCents) || 0);
    return { orderNumber: o.orderNumber, type: o.type, date: o.createdAt, fee: fee / 100, collected: collected / 100, owed: (fee - collected) / 100 };
  });
  const total = (key: 'fee' | 'collected' | 'owed') => rows.reduce((sum, r) => sum + Math.round(r[key] * 100), 0) / 100;
  return { company: { id: company._id, name: company.name }, month, rows, totals: { fee: total('fee'), collected: total('collected'), owed: total('owed') } };
}
