import { User, IUserDocument } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { signInState, issuedBeforePasswordChange } from '../auth/account.status';
import { currentCompany, DEFAULT_COMPANY, runAsPlatform, runForCompany } from './context';
import { allCompanies, companyById } from './companies';

/**
 * One login, one account per sign company. A customer (Agent, Assistant, Team Lead) may hold an account at several
 * companies with the same email and password; balances, cards, orders and approval are per account.
 */

export const CUSTOMER_ROLES = ['Agent', 'Assistant', 'Team Lead'];

export const companyOf = (account: { signCompanyId?: string }) => account.signCompanyId || DEFAULT_COMPANY;

/** Every account behind this login, oldest first. */
export const accountsOf = (email: string) =>
  runAsPlatform(() => User.find({ email: String(email).trim().toLowerCase() }).select('+password').sort({ createdAt: 1, _id: 1 }));

const hasOtherAccount = (email: string, exceptId?: unknown) =>
  runAsPlatform(() => User.exists({ email: String(email).trim().toLowerCase(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }));

/** A new login or a changed email must not already exist at any company. */
export async function assertEmailFree(email: string, exceptId?: unknown) {
  if (await hasOtherAccount(email, exceptId)) throw new AppError('An account with this email already exists.', 409);
}

/** Staff of one company must never take over a login that also opens another company's account. */
export async function assertOwnLogin(user: { email: string; _id: unknown }, what: 'password' | 'email') {
  if (await hasOtherAccount(user.email, user._id)) {
    throw new AppError(`This person also signs in to another sign company, so only they can change their ${what}. Ask them to use "Forgot password".`, 409);
  }
}

/**
 * After the owner changed their password, the same hash goes to their accounts at the other companies.
 * With `previousHash` only accounts that still had that password follow: knowing one account's password never
 * takes over another that no longer shared it.
 */
export const syncPassword = (user: Pick<IUserDocument, '_id' | 'email' | 'password'>, previousHash?: string) =>
  runAsPlatform(() =>
    User.updateMany(
      { email: user.email, _id: { $ne: user._id }, ...(previousHash ? { password: previousHash } : {}) },
      { $set: { password: user.password, passwordChangedAt: new Date(), mustChangePassword: false } }
    )
  );

/** The companies a signed-in person can see: all active ones for a customer, their own for everyone else. */
export async function listCompaniesFor(user: IUserDocument) {
  const [companies, accounts] = await Promise.all([allCompanies(), accountsOf(user.email)]);
  const current = currentCompany();
  return companies
    .filter((c) => c.status === 'active' && (CUSTOMER_ROLES.includes(user.role) || c._id === current))
    .map((c) => {
      const account = accounts.find((a) => companyOf(a) === c._id);
      return { id: c._id, name: c.name, current: c._id === current, membership: account ? signInState(account.status) : ('none' as const) };
    });
}

/** Asks a company for an account: it stays pending until that company approves it. */
export async function joinCompany(user: IUserDocument, companyId: string) {
  if (!CUSTOMER_ROLES.includes(user.role)) throw new AppError('Only agents, assistants and offices can use more than one sign company.', 403);
  const company = await companyById(companyId);
  if (!company || company.status !== 'active') throw new AppError('Sign company not found.', 404);
  const accounts = await accountsOf(user.email);
  if (accounts.some((a) => companyOf(a) === companyId)) throw new AppError('You already have an account or a request with this sign company.', 409);
  const login = accounts.find((a) => String(a._id) === String(user._id));
  if (!login?.password) throw new AppError('User not found.', 404);

  await runForCompany(companyId, async () => {
    // insertMany skips the save hook, so the password hash is copied as it is.
    const [created] = await User.insertMany([
      { name: user.name, email: user.email, password: login.password, role: user.role, phone: user.phone, address: user.address, company: user.company, status: 'pending_approval' },
    ]);
    const { NotificationService } = await import('../notification/notification.service');
    await NotificationService.safeNotify({
      recipientRole: 'Sign company',
      title: `New User Registered: ${user.name}`,
      message: `${user.email} (${user.role}) asked to order from your company.`,
      type: 'approval',
      referenceId: String(created._id),
      createdBy: user.name,
    });
  });
  return { id: company._id, name: company.name, membership: 'pending' as const };
}

/** The account the person uses at `companyId`, when it may be signed in to. */
export async function accountAt(user: IUserDocument, companyId: string, sessionIat?: number) {
  const company = await companyById(companyId);
  if (!company || company.status !== 'active') throw new AppError('Sign company not found.', 404);
  const accounts = await accountsOf(user.email);
  const account = accounts.find((a) => companyOf(a) === companyId);
  if (!account) throw new AppError('You do not have an account with this sign company yet.', 404);
  // Switching needs no password, so the two accounts must still share one.
  const current = accounts.find((a) => String(a._id) === String(user._id));
  if (!current || current.password !== account.password || issuedBeforePasswordChange(current, sessionIat)) throw new AppError(`Sign out and sign in again to open ${company.name}.`, 403);
  const state = signInState(account.status);
  if (state === 'pending') throw new AppError(`${company.name} has not approved your request yet.`, 403);
  if (state !== 'active') throw new AppError(`Your account with ${company.name} is not available.`, 403);
  return account;
}
