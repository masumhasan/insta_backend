import { User } from '../auth/user.model';
import { AppSetting } from '../ops/ops.model';

/** Stored text on items owned by the sign company itself; the name people see comes from the Company Profile instead. */
export const SIGN_COMPANY_MARKER = 'Instapost LLC';
export const SIGN_COMPANY_NAME = /^(instapost|sign\s*company)/i;

/**
 * Current owner names for `items`, read live: a person's present profile name (so renaming someone or moving an item
 * to them never leaves the old name behind) and the sign company's name from Settings > Company Profile.
 */
export const ownerNameLookup = async (items: any[]) => {
  const ids = [...new Set(items.map((i) => String(i.ownerId || i.assignedAgentId || '')).filter((id) => /^[0-9a-fA-F]{24}$/.test(id)))];
  const [users, setting] = await Promise.all([
    ids.length ? User.find({ _id: { $in: ids } }).select('name imageUrl').lean() : [],
    AppSetting.findOne({ key: 'company_info' }).lean(),
  ]);
  const names = new Map(users.map((u: any) => [String(u._id), String(u.name || '')]));
  const images = new Map(users.map((u: any) => [String(u._id), String(u.imageUrl || '')]));
  const company = String((setting?.value as any)?.name || '').trim();
  const nameOf = (item: any): string => {
    const live = names.get(String(item.ownerId || item.assignedAgentId || ''));
    if (live) return live;
    const stored = String(item.assignedAgent || item.owner || '').trim();
    const isCompany = (item.ownerType || 'Sign company') === 'Sign company' && (!stored || SIGN_COMPANY_NAME.test(stored));
    return (isCompany && company) || stored || 'Sign company';
  };
  // The owner's profile photo ('' when they have none, so portals show initials).
  return Object.assign(nameOf, { imageOf: (item: any): string => images.get(String(item.ownerId || item.assignedAgentId || '')) || '' });
};

/** The sign company's name from Settings > Company Profile, printed as "Property of ..." on item labels. */
export const companyName = async (): Promise<string> => {
  const setting: any = await AppSetting.findOne({ key: 'company_info' }).lean();
  return String(setting?.value?.name || '').trim();
};
