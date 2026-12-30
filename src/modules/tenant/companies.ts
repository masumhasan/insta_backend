import { AppError } from '../../utils/apiError';
import { DEFAULT_COMPANY, runForCompany } from './context';
import { SignCompany } from './signCompany.model';

export interface CompanyRow {
  _id: string;
  name: string;
  status: string;
  fees?: Record<string, { type: 'flat' | 'percent'; value: number }>;
  stripeAccountId?: string;
  createdAt?: Date;
}

/** Every sign company, the first one always first (it exists even before its row is saved). */
export async function allCompanies(): Promise<CompanyRow[]> {
  const rows = (await SignCompany.find().sort({ createdAt: 1 }).lean()) as unknown as CompanyRow[];
  const first = rows.find((r) => r._id === DEFAULT_COMPANY) || { _id: DEFAULT_COMPANY, name: 'Instapost', status: 'active' };
  return [first, ...rows.filter((r) => r._id !== DEFAULT_COMPANY)];
}

export const companyById = async (id: string) => (await allCompanies()).find((c) => c._id === id);

/**
 * For the daily jobs: runs once inside every active company, one after another. A failure in one company does not
 * stop the others. With a single company the job's own result is returned unchanged.
 */
export async function forEachCompany(job: () => Promise<unknown>): Promise<unknown> {
  const active = (await allCompanies()).filter((c) => c.status === 'active');
  if (active.length === 1) return runForCompany(active[0]._id, job);
  const results: Array<{ company: string; result?: unknown; error?: string }> = [];
  for (const c of active) {
    try {
      results.push({ company: c._id, result: await runForCompany(c._id, job) });
    } catch (error: any) {
      console.error(`Daily job failed for ${c._id}:`, error);
      results.push({ company: c._id, error: String(error?.message || error) });
    }
  }
  return { companies: results };
}

/**
 * The company a signed-in request works on: the user's own. Only an Admin may choose another (`chosen`, the
 * X-Sign-Company header); an unknown choice is refused rather than quietly falling back to the first company.
 */
export async function companyOfRequest(user: { role?: string; signCompanyId?: string }, chosen?: string): Promise<string> {
  const isAdmin = user.role === 'Admin';
  const id = (isAdmin && chosen) || user.signCompanyId || DEFAULT_COMPANY;
  if (id === DEFAULT_COMPANY) return id;
  const company = await SignCompany.findById(id).select('status').lean<{ status?: string }>();
  if (!company) throw new AppError('Sign company not found.', 404);
  if (company.status !== 'active' && !isAdmin) throw new AppError('This sign company is not active.', 403);
  return id;
}
