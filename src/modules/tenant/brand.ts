import { AppSetting } from '../ops/ops.model';
import { DEFAULT_COMPANY, tenant } from './context';

/** Instapost, the first company, keeps the wording it always had. */
export const isFirstCompany = () => (tenant()?.companyId || DEFAULT_COMPANY) === DEFAULT_COMPANY;

/** The name customers see on invoices, emails and card charges: the company's own, from Settings > Company Profile. */
export const brandName = async (): Promise<string> => {
  if (isFirstCompany()) return 'Instapost';
  const setting: any = await AppSetting.findOne({ key: 'company_info' }).lean();
  return String(setting?.value?.name || '').trim() || 'Sign company';
};
