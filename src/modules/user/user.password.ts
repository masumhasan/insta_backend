import { randomBytes } from 'crypto';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { assertCanManage, isSelf } from './user.policy';
import { linkedAgentIds } from './user.links';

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
  const next = chosen || randomBytes(9).toString('base64url');
  user.password = next;
  user.refreshToken = undefined;
  await user.save();
  return { id: String(user._id), name: user.name, email: user.email, temporaryPassword: chosen ? undefined : next };
}
