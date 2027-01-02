const LEGACY_KEYS: Record<string, string> = { 'settings.technician-charge': 'items-pricing.installer-charge', 'settings.make-admin': 'make-admin' };

/**
 * Per-admin permissions are stored on the user as `{ [key]: boolean }`, where a key is a section
 * (e.g. "users") or a subsection ("users.agents"). Rules:
 *  - no permissions saved (legacy / primary admins) → full access
 *  - a key set to `false` denies it, and a section set to `false` denies all of its subsections
 */
export const hasPermission = (permissions: unknown, key: string): boolean => {
  if (!permissions || typeof permissions !== 'object') return true;
  const perms = permissions as Record<string, boolean>;
  if (Object.keys(perms).length === 0) return true;
  if (perms[key] === false) return false;
  // A renamed subsection keeps the answer saved under its old key until it is saved again.
  if (perms[key] === undefined && perms[LEGACY_KEYS[key]] === false) return false;
  const section = key.split('.')[0];
  return perms[section] !== false;
};
