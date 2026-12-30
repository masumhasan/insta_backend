import { Lead, LEAD_TYPES } from './lead.model';
import { assertEmailFree } from '../tenant/membership';
import { currentCompany, runForCompany } from '../tenant/context';
import { createSignCompany } from '../tenant/company.service';
import { User } from '../auth/user.model';
import { UserService } from '../user/user.service';
import { AppError } from '../../utils/apiError';
import { extractMentions, notifyMentions } from '../notification/mentions';
import { syncCrmReminders } from './crm.reminders';

const FIELDS = ['name', 'email', 'phone', 'company', 'type', 'leadSource', 'contactNote', 'lastContactDate', 'nextContactDate'] as const;
/** Extra CRM Details a lead can carry (the rest of the agent CRM form). */
const CRM_KEYS = ['contactType', 'agentValue', 'homeAddress', 'birthday', 'facebookLink', 'instagramLink', 'linkedinLink', 'tiktokLink', 'youtubeLink'] as const;
const text = (v: unknown) => String(v ?? '').trim();

const shape = (l: any) => ({ ...l, id: String(l._id) });

/** The CRM a user works in comes from their role, never from the request: Admin has its own list, everyone else shares the sign company one. */
const scopeOf = (actor?: any): 'admin' | 'sign_company' => (actor?.role === 'Admin' ? 'admin' : 'sign_company');
/** Leads saved before scopes existed have no scope and belong to the sign company CRM. */
const inScope = (actor?: any) => (scopeOf(actor) === 'admin' ? { scope: 'admin' } : { scope: { $ne: 'admin' } });

/** Keeps only the editable fields and checks them; the email, when given, must not belong to an existing account. */
async function clean(body: any, partial: boolean, actor?: any, selfId?: string) {
  const out: Record<string, string> = {};
  for (const k of FIELDS) if (!partial || body?.[k] !== undefined) out[k] = text(body?.[k]);
  if (!out.type) delete out.type; // an empty type keeps the default (Agent) or the current one
  if (!partial && !out.name) throw new AppError('Name is required.', 400);
  if (partial && 'name' in out && !out.name) throw new AppError('Name is required.', 400);
  // Admin leads are always sign companies; sign company leads are an Agent or an Office.
  if (scopeOf(actor) === 'admin') out.type = 'Sign Company';
  else if (out.type && !['Agent', 'Office'].includes(out.type)) throw new AppError('Type must be Agent or Office.', 400);
  if (out.email) {
    out.email = out.email.toLowerCase();
    await assertEmailFree(String(out.email));
    const dup = await Lead.findOne({ email: out.email, status: 'open', ...inScope(actor), ...(selfId ? { _id: { $ne: selfId } } : {}) }).select('_id').lean();
    if (dup) throw new AppError('A lead with this email already exists.', 409);
  }
  return out;
}

export class LeadService {
  /** Open leads, newest first. Converted leads live on as Agents / Offices and are not listed. */
  static async list(actor?: any) {
    await syncCrmReminders({ force: true }).catch(() => 0);
    return (await Lead.find({ status: 'open', ...inScope(actor) }).sort({ createdAt: -1 }).limit(1000).lean()).map(shape);
  }

  static async create(body: any, actor?: any) {
    const data = await clean(body, false, actor);
    return shape((await Lead.create({ ...data, scope: scopeOf(actor), createdBy: String(actor?._id || '') })).toObject());
  }

  static async update(id: string, body: any, actor?: any) {
    const lead = await Lead.findOne({ _id: id, status: 'open', ...inScope(actor) });
    if (!lead) throw new AppError('Lead not found.', 404);
    lead.set(await clean(body, true, actor, id));
    if (body?.crm && typeof body.crm === 'object') {
      const crm: Record<string, string> = { ...(lead.crm || {}) };
      for (const k of CRM_KEYS) if (body.crm[k] !== undefined) crm[k] = text(body.crm[k]).slice(0, 300);
      lead.set('crm', crm);
    }
    // Edit or delete existing notes only (new ones come through addNote, which also tags teammates).
    if (Array.isArray(body?.notes)) {
      const byId = new Map((lead.toObject().notes || []).map((n: any) => [n.id, n]));
      lead.notes = body.notes.filter((n: any) => byId.has(n?.id) && text(n?.text)).map((n: any) => ({ ...byId.get(n.id), text: text(n.text) }));
      lead.contactNote = lead.notes[0]?.text || '';
    }
    await lead.save();
    return shape(lead.toObject());
  }

  /** Adds an internal note (type @ to tag a teammate, who gets a notification linking to the lead). */
  static async addNote(id: string, body: any, actor?: any) {
    const lead = await Lead.findOne({ _id: id, status: 'open', ...inScope(actor) });
    if (!lead) throw new AppError('Lead not found.', 404);
    const noteText = text(body?.text);
    if (!noteText) throw new AppError('Note text is required.', 400);
    const mentioned = await extractMentions(noteText, body?.mentions);
    const author = actor?.name || 'Staff';
    const entry = {
      id: `note-${Date.now()}`,
      text: noteText,
      author,
      initials: author.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase() || 'ST',
      createdAt: new Date().toISOString(),
      mentions: mentioned.map((m) => m.id),
    };
    lead.notes = [entry, ...(lead.notes || [])];
    lead.contactNote = noteText;
    await lead.save();
    await notifyMentions({ text: noteText, resolved: mentioned, author: { id: actor?._id ? String(actor._id) : undefined, name: author }, context: `${lead.name}'s CRM notes`, link: `/crm/leads/${lead._id}`, referenceId: String(lead._id) });
    return entry;
  }

  static async remove(id: string, actor?: any) {
    const lead = await Lead.findOneAndDelete({ _id: id, status: 'open', ...inScope(actor) });
    if (!lead) throw new AppError('Lead not found.', 404);
    return { id };
  }

  /**
   * Turns a lead into a real account: an Agent (Agents section) or an Office (Offices section, role Team Lead),
   * (in the Admin CRM: a Sign company login), with the CRM details carried over as a Client. The new login's temporary password is returned once.
   */
  static async convert(id: string, actor?: any) {
    const lead = await Lead.findOne({ _id: id, status: 'open', ...inScope(actor) });
    if (!lead) throw new AppError('Lead not found.', 404);
    if (!lead.email) throw new AppError('Add the lead\'s email before converting. It becomes the login.', 400);

    // An Admin lead is a new sign company with its own data, never a login inside an existing one.
    let companyId = currentCompany();
    let created: any;
    if (lead.scope === 'admin') {
      const company = await createSignCompany({ name: lead.company || lead.name, contactName: lead.name, email: lead.email, phone: lead.phone }, actor?.name);
      companyId = company.id;
      created = { ...company.owner, fullName: company.owner.name, role: 'Sign company', company: company.name, temporaryPassword: company.temporaryPassword };
    } else {
      created = await UserService.createUser(
        { name: lead.name, email: lead.email, phone: lead.phone, brokerage: lead.type === 'Agent' ? lead.company : '', role: lead.type === 'Office' ? 'Team Lead' : 'Agent' },
        actor
      );
    }
    await runForCompany(companyId, () =>
      User.updateOne(
        { _id: created.id },
        { $set: { activityNotes: lead.notes || [], crm: { ...(lead.crm || {}), contactType: 'Client', leadSource: lead.leadSource, lastContactDate: lead.lastContactDate, nextContactDate: lead.nextContactDate, contactNote: lead.contactNote, notes: lead.notes || [] } } }
      )
    );
    lead.status = 'converted';
    lead.convertedUserId = String(created.id);
    lead.convertedAt = new Date();
    await lead.save();
    return created;
  }
}
