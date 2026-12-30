/** Whether an account may be signed in to. A new applicant waits for approval. */
export function signInState(status?: string): 'active' | 'pending' | 'rejected' | 'blocked' {
  const s = String(status || 'active').toLowerCase();
  if (s === 'blocked' || s === 'rejected') return s;
  return s === 'pending' || s === 'pending_approval' ? 'pending' : 'active';
}

/** A token issued before the last password change (`iat` is in whole seconds). */
export const issuedBeforePasswordChange = (user: { passwordChangedAt?: Date }, iat?: number) =>
  !!user.passwordChangedAt && (iat || 0) < Math.floor(user.passwordChangedAt.getTime() / 1000);

export const SIGN_IN_REFUSED = {
  pending: 'Your account is waiting for approval. You can sign in once it has been approved.',
  rejected: 'Your registration was not approved. Please contact the sign company.',
  blocked: 'Account is suspended. Please contact administrator.',
};
