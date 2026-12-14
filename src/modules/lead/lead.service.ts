import { Lead, LEAD_TYPES } from './lead.model';
import { User } from '../auth/user.model';
import { UserService } from '../user/user.service';
import { AppError } from '../../utils/apiError';

const FIELDS = ['name', 'email', 'phone', 'company', 'type', 'leadSource', 'contactNote', 'lastContactDate', 'nextContactDate'] as const;
const text = (v: unknown) => String(v ?? '').trim();

const shape = (l: any) => ({ ...l, id: String(l._id) });

/** Keeps only the editable fields and checks them; the email, when given, must not belong to an existing account. */
async function clean(body: any, partial: boolean, selfId?: string) {
  const out: Record<string, string> = {};
  for (const k of FIELDS) if (!partial || body?.[k] !== undefined) out[k] = text(body?.[k]);
  if (!out.type) delete out.type; // an empty type keeps the default (Agent) or the current one
  if (!partial && !out.name) throw new AppError('Name is required.', 400);
  if (partial && 'name' in out && !out.name) throw new AppError('Name is required.', 400);
  if (out.type && !(LEAD_TYPES as readonly string[]).includes(out.type)) throw new AppError('Type must be Agent or Office.', 400);
  if (out.email) {
    out.email = out.email.toLowerCase();
    if (await User.exists({ email: out.email })) throw new AppError('An account with this email already exists.', 409);
    const dup = await Lead.findOne({ email: out.email, status: 'open', ...(selfId ? { _id: { $ne: selfId } } : {}) }).select('_id').lean();
    if (dup) throw new AppError('A lead with this email already exists.', 409);
  }
  return out;
}

export class LeadService {
  /** Open leads, newest first. Converted leads live on as Agents / Offices and are not listed. */
  static async list() {
    return (await Lead.find({ status: 'open' }).sort({ createdAt: -1 }).limit(1000).lean()).map(shape);
  }

  static async create(body: any, actor?: any) {
    const data = await clean(body, false);
    return shape((await Lead.create({ ...data, createdBy: String(actor?._id || '') })).toObject());
  }

  static async update(id: string, body: any) {
    const lead = await Lead.findOne({ _id: id, status: 'open' });
    if (!lead) throw new AppError('Lead not found.', 404);
    lead.set(await clean(body, true, id));
    await lead.save();
    return shape(lead.toObject());
  }

  static async remove(id: string) {
    const lead = await Lead.findOneAndDelete({ _id: id, status: 'open' });
    if (!lead) throw new AppError('Lead not found.', 404);
    return { id };
  }

  /**
   * Turns a lead into a real account: an Agent (Agents section) or an Office (Offices section, role Team Lead),
   * with the CRM details carried over as a Client. The new login's temporary password is returned once.
   */
  static async convert(id: string, actor?: any) {
    const lead = await Lead.findOne({ _id: id, status: 'open' });
    if (!lead) throw new AppError('Lead not found.', 404);
    if (!lead.email) throw new AppError('Add the lead\'s email before converting. It becomes the login.', 400);

    const created: any = await UserService.createUser(
      { name: lead.name, email: lead.email, phone: lead.phone, brokerage: lead.type === 'Agent' ? lead.company : '', role: lead.type === 'Office' ? 'Team Lead' : 'Agent' },
      actor
    );
    await User.updateOne(
      { _id: created.id },
      { $set: { crm: { contactType: 'Client', leadSource: lead.leadSource, lastContactDate: lead.lastContactDate, nextContactDate: lead.nextContactDate, contactNote: lead.contactNote } } }
    );
    lead.status = 'converted';
    lead.convertedUserId = String(created.id);
    lead.convertedAt = new Date();
    await lead.save();
    return created;
  }
}
