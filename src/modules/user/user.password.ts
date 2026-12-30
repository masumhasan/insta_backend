import { randomBytes } from 'crypto';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { assertCanManage, isSelf } from './user.policy';
import { linkedAgentIds } from './user.links';
import { sendTempPasswordEmail } from '../../config/mailer';
import { assertOwnLogin } from '../tenant/membership';

/**
 * A manager sets a new password for someone they may manage (user.policy.ts). With no `password` a temporary one is
 * generated; it is returned once so it can be handed over (email delivery is deferred). Existing sessions are signed out.
 */
export async function resetUserPassword(id: string, password: string | undefined, actor: any) {
  const user = await User.findById(id);
  if (!user) throw new AppError('User not found.', 404);
  if (isSelf(actor, id)) throw new AppError('Use Settings > Password to change your own password.', 400);
  assertCanManage(actor, user.role, linkedAgentIds(user), 'reset the password of');
  const chosen = String(password || '').trim();
  if (chosen && chosen.length < 8) throw new AppError('Password must be at least 8 characters long.', 400);
  await assertOwnLogin(user, 'password');
  const next = chosen || randomBytes(9).toString('base64url');
  user.password = next;
  user.mustChangePassword = true;
  user.refreshToken = undefined;
  await user.save();
  return { id: String(user._id), name: user.name, email: user.email, temporaryPassword: chosen ? undefined : next };
}

/**
 * "Send reset": sets a new temporary password, signs the user out everywhere and emails it to them. If the email cannot be
 * sent (mail not configured) the temporary password comes back once, so the manager can hand it over instead.
 * `viaAdminRoute` skips user.policy for the staff screen, whose route already guards Admin/Sign company access.
 */
export async function sendUserReset(id: string, actor: any, viaAdminRoute = false) {
  const user = await User.findById(id);
  if (!user) throw new AppError('User not found.', 404);
  if (isSelf(actor, id)) throw new AppError('Use Settings > Password to change your own password.', 400);
  if (viaAdminRoute && user.role !== 'Admin') throw new AppError('Admin user not found.', 404);
  if (!viaAdminRoute) assertCanManage(actor, user.role, linkedAgentIds(user), 'reset the password of');
  await assertOwnLogin(user, 'password');
  const next = randomBytes(9).toString('base64url');
  user.password = next;
  user.mustChangePassword = true;
  user.refreshToken = undefined;
  await user.save();
  const emailed = await sendTempPasswordEmail(user.email, user.name, next);
  return { id: String(user._id), name: user.name, email: user.email, emailed, temporaryPassword: emailed ? undefined : next };
}
