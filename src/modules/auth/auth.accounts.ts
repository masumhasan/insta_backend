import { User, IUserDocument } from './user.model';
import { AppError } from '../../utils/apiError';
import { runAsPlatform } from '../tenant/context';
import { allCompanies } from '../tenant/companies';
import { accountsOf, companyOf } from '../tenant/membership';
import { signInState, SIGN_IN_REFUSED } from './account.status';

export const PORTAL_ALLOWED_ROLES: Record<string, string[]> = {
  admin: ['Admin'],
  agent: ['Agent', 'Admin', 'Sign company'],
  assistant: ['Assistant', 'Admin', 'Sign company'],
  teamlead: ['Team Lead', 'Admin', 'Sign company'],
  sign_company: ['Sign company', 'Office Manager', 'Team Lead'],
  installer: ['Installer', 'Photographer'],
  warehouse: ['Warehouse manager', 'Agent', 'Assistant', 'Team Lead', 'Office Manager'],
};

export const portalAllows = (portal: string | undefined, role: string) => !portal || !PORTAL_ALLOWED_ROLES[portal] || PORTAL_ALLOWED_ROLES[portal].includes(role);

export const portalRefusal = (role: string) => new AppError(`Access denied: '${role}' accounts are not authorized to sign in to this portal.`, 403);

/**
 * Which of the person's accounts (one per sign company) this password signs in to. Failed attempts and the lock
 * apply to the login as a whole, so having several companies does not give more password guesses.
 */
export async function accountToSignIn(email: string, password: string, portal?: string): Promise<IUserDocument> {
  const invalid = () => new AppError('Invalid email or password.', 401);
  const accounts = await accountsOf(email);
  if (!accounts.length) throw invalid();
  const login = { email: accounts[0].email };

  const locked = accounts.find((a) => a.isLocked());
  if (locked) {
    const waitMinutes = Math.ceil(((locked.lockUntil?.getTime() || 0) - Date.now()) / (1000 * 60));
    throw new AppError(`Account is temporarily locked due to failed attempts. Try again in ${waitMinutes} minute(s).`, 429);
  }

  const matches: IUserDocument[] = [];
  for (const account of accounts) if (await account.comparePassword(password)) matches.push(account);

  if (!matches.length) {
    const failedLoginAttempts = Math.max(...accounts.map((a) => a.failedLoginAttempts || 0)) + 1;
    const lock = failedLoginAttempts >= 5 ? { lockUntil: new Date(Date.now() + 15 * 60 * 1000) } : {};
    await runAsPlatform(() => User.updateMany(login, { $set: { failedLoginAttempts, ...lock } }));
    throw invalid();
  }

  // The account's state is checked after the password, so only its owner learns it.
  const open = new Set((await allCompanies()).filter((c) => c.status === 'active').map((c) => c._id));
  const ready = matches.filter((a) => signInState(a.status) === 'active' && (a.role === 'Admin' || open.has(companyOf(a))));
  if (!ready.length) {
    const state = signInState(matches[0].status);
    throw new AppError(state === 'active' ? 'This sign company is not active.' : SIGN_IN_REFUSED[state], 403);
  }
  const user = ready.find((a) => portalAllows(portal, a.role));
  if (!user) throw portalRefusal(ready[0].role);

  if (accounts.some((a) => a.failedLoginAttempts || a.lockUntil)) {
    await runAsPlatform(() => User.updateMany(login, { $set: { failedLoginAttempts: 0 }, $unset: { lockUntil: 1 } }));
  }
  user.failedLoginAttempts = 0;
  user.lockUntil = undefined;
  return user;
}

/** Signs the account in: new tokens, the refresh token remembered on it. */
export async function startSession(user: IUserDocument) {
  const accessToken = user.generateAccessToken();
  const refreshToken = user.generateRefreshToken();
  user.refreshToken = refreshToken;
  await runAsPlatform(() => user.save());

  const sanitized = user.toObject();
  delete sanitized.password;
  delete sanitized.refreshToken;
  return { user: sanitized, accessToken, refreshToken };
}

/** The one account that holds the login's one-time codes: always the oldest. */
export const primaryAccount = (email: string, select = '') =>
  runAsPlatform(() => User.findOne({ email: email.toLowerCase().trim() }).sort({ createdAt: 1, _id: 1 }).select(select));
