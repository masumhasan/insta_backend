import { User, USER_ROLES } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { formatUsDate } from '../../utils/formatUsDate';
import { extractImageFields, cleanupReplacedAsset } from '../../utils/imageGuard';
import { CloudinaryService } from '../../utils/cloudinary.service';
import { NotificationService } from '../notification/notification.service';
import { randomBytes } from 'crypto';
import { assertCanList, assertCanManage, isSelf } from './user.policy';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { applyStaffProfileFields } from './user.profile';
import { applyLinks, linkedAgentIds } from './user.links';
import { customerStats, statsOf } from './user.stats';
import { notifyMentions, extractMentions } from '../notification/mentions';
import { accountsOf } from '../tenant/membership';
import { matchesCrm, parseCrmFilter } from './user.crmFilter';
import { isFirstCompany } from '../tenant/brand';

const SEARCH_FIELDS = ['name', 'email', 'phone', 'company', 'office', 'brokerage', 'crm.brokerage'];

export interface IGetUsersQuery {
  role?: string;
  searchQuery?: string;
  status?: string;
  parentAgentId?: string;
  officeId?: string;
  teamLeadStatus?: string;
  page?: string | number;
  limit?: string | number;
  sort?: string;
  /** Comma list narrowing `searchQuery` to some of SEARCH_FIELDS (default: all of them). */
  searchFields?: string;
  /** JSON `{ pre, all, any }` from the CRM grid filters (user.crmFilter.ts). */
  crmFilter?: string;
  /** "1"/"true": skip the order stats and office-name lookup (pickers only need name, role, contact). */
  light?: string;
}

export class UserService {
  static async getUsers(rawQuery: IGetUsersQuery, actor?: any) {
    const query = { ...rawQuery };
    assertCanList(actor, query);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Number(query.limit) || 10);
    const skip = (page - 1) * limit;

    const filter: any = {};

    if (query.role && query.role !== 'all') {
      const roles = String(query.role).split(',').map((r) => r.trim()).filter(Boolean);
      filter.role = {
        $in: roles.map((r) => new RegExp(`^${r}$`, 'i')),
      };
    }

    // An assistant belongs to its main agent/office and to any others staff linked it to.
    if (query.parentAgentId) {
      filter.$and = [{ $or: [{ parentAgentId: query.parentAgentId }, { linkedAgentIds: query.parentAgentId }] }];
    }
    // The agents moved into one office (office profile).
    if (query.officeId) filter.officeId = String(query.officeId);
    // Staff list of agents waiting for Team Lead approval (Approvals screen).
    if (query.teamLeadStatus && isStaff(actor)) filter['teamLeadApplication.status'] = String(query.teamLeadStatus);

    if (query.status === 'pending_approval' || query.status === 'pending') {
      filter.status = { $in: ['pending_approval', 'pending', 'Pending'] };
    } else if (query.status && query.status !== 'all') {
      filter.status = query.status;
    } else if (query.status !== 'all') {
      // Regular user tabs (Agents, Assistants, Installers, etc.) must NEVER show pending applicants
      filter.status = { $nin: ['pending_approval', 'pending', 'Pending', 'rejected'] };
    }

    const searchTerm = String(query.searchQuery ?? '').trim();
    if (searchTerm) {
      // Escaped so typed "(" or "+" match literally; the "Order for Agent or Office" picker searches here.
      const rx = { $regex: searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      const wanted = String(query.searchFields || '').split(',').filter((f) => SEARCH_FIELDS.includes(f));
      filter.$or = (wanted.length ? wanted : SEARCH_FIELDS).map((f) => ({ [f]: rx }));
    }

    // `_id` breaks ties so a row cannot appear on two pages.
    const find = () => (query.sort === 'name'
      ? User.find(filter).sort({ name: 1, _id: 1 }).collation({ locale: 'en' })
      : User.find(filter).sort({ createdAt: -1, _id: -1 }));
    const crm = parseCrmFilter(query.crmFilter);
    let total: number;
    let users: any[];
    if (crm) {
      // shortcut: CRM filters work on derived values, so every matching account is read and filtered here; store those fields and query them if accounts reach thousands.
      const matched = (await find().lean()).filter((u: any) => matchesCrm(u, crm));
      total = matched.length;
      users = matched.slice(skip, skip + limit);
    } else {
      [total, users] = await Promise.all([User.countDocuments(filter), find().skip(skip).limit(limit).lean()]);
    }

    const light = ['1', 'true'].includes(String(query.light));
    const stats = light ? new Map() : await customerStats(users.filter((u: any) => u.role === 'Agent').map((u: any) => String(u._id)));
    // The office shown is always the linked office account's name (what "Office & Who Pays" shows), not older typed text.
    const officeIds = light ? [] : [...new Set(users.map((u: any) => String(u.officeId || '')).filter((id) => /^[0-9a-fA-F]{24}$/.test(id)))];
    const officeNames = new Map((officeIds.length ? await User.find({ _id: { $in: officeIds } }).select('name').lean() : []).map((o: any) => [String(o._id), String(o.name || '')]));
    const formattedUsers = users.map((u: any) => ({
      totalOrders: statsOf(stats, String(u._id)).totalOrders,
      id: u._id.toString(),
      _id: u._id.toString(),
      name: u.name,
      fullName: u.name,
      email: u.email,
      role: u.role,
      phone: u.phone || '',
      address: u.address || u.crm?.address || '',
      joinDate: u.joinDate || formatUsDate(u.createdAt),
      imageUrl: u.imageUrl || u.image || '',
      publicId: u.publicId || '',
      image: u.imageUrl || u.image || '',
      company: u.company || (isFirstCompany() ? 'Instapost' : ''),
      office: officeNames.get(String(u.officeId || '')) || u.office || '',
      officeId: u.officeId || '',
      payer: u.payer || '',
      officePays: !!u.officePays,
      allowSameDayMedia: !!u.allowSameDayMedia,
      doesAllServices: !!u.doesAllServices,
      brokerage: u.brokerage || u.crm?.brokerage || '',
      brokerageId: u.brokerageId || '',
      howDidYouHear: u.howDidYouHear || '',
      staffRole: u.staffRole || '',
      parentAgentId: u.parentAgentId || '',
      agentIds: u.role === 'Assistant' ? linkedAgentIds(u) : [],
      officeServices: u.officeServices || [],
      paymentMethodPreference: u.paymentMethodPreference || '',
      teamLeadApplication: u.teamLeadApplication || { status: 'none' },
      crm: u.crm || {},
      lastContactDate: u.lastContactDate || u.crm?.lastContactDate || '',
      nextContactDate: u.nextContactDate || u.crm?.nextContactDate || '',
      contactNote: u.contactNote || u.crm?.contactNote || (u.activityNotes?.[0]?.text) || (u.crm?.notes?.[0]?.text) || '',
      activityNotes: (u.activityNotes && u.activityNotes.length > 0)
        ? u.activityNotes
        : (u.crm?.notes && u.crm.notes.length > 0)
          ? u.crm.notes.map((n: any) => ({
              id: n.id || String(n._id || Date.now()),
              text: n.text || n.note || '',
              date: n.date || (n.createdAt ? `${formatUsDate(n.createdAt)}, ${new Date(n.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}` : 'Recently'),
              author: n.author || 'Current User',
              initials: n.initials || 'CU',
            }))
          : [],
      status: u.status,
    }));

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      users: formattedUsers,
      meta: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  /** The agents/offices the signed-in assistant may order for (set by the sign company); main one first. */
  static async getLinkedAgents(actor?: any) {
    const ids = actor?.role === 'Assistant' ? linkedAgentIds(actor) : [];
    if (!ids.length) return [];
    const rows: any[] = await User.find({ _id: { $in: ids }, status: { $nin: ['blocked', 'rejected', 'pending_approval', 'pending'] } }).select('name role email phone office brokerage').lean();
    return ids
      .map((id) => rows.find((r) => String(r._id) === id))
      .filter(Boolean)
      .map((u) => ({ id: String(u._id), _id: String(u._id), name: u.name, role: u.role, email: u.email || '', phone: u.phone || '', office: u.office || '', brokerage: u.brokerage || '' }));
  }

  static async createUser(payload: {
    name?: string;
    fullName?: string;
    email: string;
    password?: string;
    role?: any;
    phone?: string;
    address?: string;
    company?: string;
    office?: string;
    brokerage?: string;
    brokerageId?: string;
    officeId?: string;
    staffRole?: string;
    parentAgentId?: string;
    agentIds?: string[];
    paymentMethodPreference?: 'credit_card' | 'invoice_later' | '';
  }, actor?: any) {
    const resolvedName = String(payload.name || payload.fullName || '').trim();
    if (!resolvedName) {
      throw new AppError('Path `name` is required.', 400);
    }
    const resolvedEmail = String(payload.email || '').trim().toLowerCase();
    if (!resolvedEmail) {
      throw new AppError('Path `email` is required.', 400);
    }

    const existing = await User.findOne({ email: resolvedEmail });
    if (existing) {
      throw new AppError('A user with this email already exists.', 409);
    }
    // The person may already have this login at another sign company: they add this one themselves.
    if ((await accountsOf(resolvedEmail)).length) {
      throw new AppError('This email already has an account with another sign company. Ask them to sign in and choose your company.', 409);
    }

    const rawRole = String(payload.role || 'Agent').trim().toLowerCase();
    const canonicalRole = USER_ROLES.find((r) => r.toLowerCase() === rawRole) || 'Agent';
    // Agents can only create their own assistants; everything else follows the policy table.
    const parentAgentId = actor?.role === 'Agent' ? String(actor._id) : payload.parentAgentId || '';
    assertCanManage(actor, canonicalRole, parentAgentId, 'create');

    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    if (payload.password && payload.password.length < 8) throw new AppError('Password must be at least 8 characters long.', 400);
    // A brokerage picked from Settings > Brokerage (validated there) wins over free text.
    const brokerageLink: any = {};
    if (payload.brokerageId) await applyStaffProfileFields(brokerageLink, { brokerageId: payload.brokerageId });
    // Staff can link a new assistant to several agents/offices at once (the first is the main one).
    const links: any = { role: canonicalRole };
    if (isStaff(actor)) await applyLinks(links, payload);
    // Staff can also put a new agent straight into an office (validated; fills the office name too).
    const officeLink: any = { role: canonicalRole };
    if (isStaff(actor) && payload.officeId) await applyStaffProfileFields(officeLink, { officeId: payload.officeId });
    const generated = payload.password ? '' : randomBytes(9).toString('base64url');
    const tempPassword = payload.password || generated;
    const user = await User.create({
      name: resolvedName,
      email: resolvedEmail,
      password: tempPassword,
      role: canonicalRole,
      phone: payload.phone || '',
      address: payload.address || '',
      company: payload.company || (isFirstCompany() ? 'Instapost' : ''),
      office: officeLink.office || payload.office || '',
      officeId: officeLink.officeId || '',
      brokerage: brokerageLink.brokerage || payload.brokerage || '',
      brokerageId: brokerageLink.brokerageId || '',
      staffRole: payload.staffRole || '',
      parentAgentId: links.parentAgentId ?? parentAgentId,
      linkedAgentIds: links.linkedAgentIds || [],
      paymentMethodPreference: payload.paymentMethodPreference || '',
      imageUrl: hasImageUpdate ? imageUrl : '',
      publicId: hasImageUpdate ? publicId : '',
      status: 'active',
      mustChangePassword: true, // the creator chose or generated the password
    });

    return {
      id: user._id.toString(),
      name: user.name,
      fullName: user.name,
      email: user.email,
      role: user.role,
      address: user.address || '',
      company: user.company,
      imageUrl: user.imageUrl || '',
      publicId: user.publicId || '',
      // Shown once so the creator can hand it over (email delivery is deferred).
      ...(generated ? { temporaryPassword: generated } : {}),
    };
  }

  static async updateUser(id: string, rawPayload: any, actor?: any) {
    const user = await User.findById(id);
    if (!user) throw new AppError('User not found.', 404);
    const payload = { ...rawPayload };
    const self = isSelf(actor, id);
    if (!self || isStaff(actor)) assertCanManage(actor, user.role, linkedAgentIds(user), 'edit');
    if (!isStaff(actor)) {
      // Managers and the user themselves cannot change identity, ownership or CRM/approval fields.
      for (const k of ['role', 'parentAgentId', 'company', 'staffRole', 'teamLeadApplication', 'crm', 'paymentMethodPreference', 'email', 'brokerageId', 'officeId', 'payer', 'officePays', 'agentIds', 'officeServices', 'allowSameDayMedia', 'doesAllServices']) delete payload[k];
      if (self || !['active', 'blocked'].includes(payload.status)) delete payload.status;
    }
    if (payload.role) {
      const nextRole = USER_ROLES.find((r) => r === payload.role);
      if (!nextRole) throw new AppError('Unknown role.', 400);
      assertCanManage(actor, nextRole, user.parentAgentId, 'assign');
    }

    if (payload.name || payload.fullName) user.name = String(payload.name || payload.fullName).trim();
    if (payload.phone !== undefined) user.phone = payload.phone;
    if (payload.address !== undefined) user.address = payload.address;
    if (payload.role) user.role = payload.role;
    // A Sign Company's own company name is changed by the Admin only (Company Profile is locked for the sign company).
    if (payload.company && !(user.role === 'Sign company' && actor?.role !== 'Admin')) user.company = payload.company;
    if (payload.status) user.status = payload.status;
    // An agent's office changes only through the move flow (officeId, applyStaffProfileFields), never as typed text.
    if (payload.office !== undefined && user.role !== 'Agent') user.office = payload.office;
    if (payload.brokerage !== undefined) user.brokerage = payload.brokerage;
    await applyStaffProfileFields(user, payload);
    if (payload.doesAllServices !== undefined) user.doesAllServices = payload.doesAllServices === true || payload.doesAllServices === 'true';
    if (payload.allowSameDayMedia !== undefined) user.allowSameDayMedia = payload.allowSameDayMedia === true || payload.allowSameDayMedia === 'true';
    if (payload.staffRole !== undefined) user.staffRole = payload.staffRole;
    if (payload.parentAgentId !== undefined) user.parentAgentId = payload.parentAgentId;
    if (payload.paymentMethodPreference !== undefined) {
      // Older screens sent "Invoice Later" / "Credit Card"; the stored values are invoice_later / credit_card.
      const pref = String(payload.paymentMethodPreference || '').trim().toLowerCase().replace(/\s+/g, '_');
      if (!['credit_card', 'invoice_later', ''].includes(pref)) throw new AppError('Payment preference must be credit_card or invoice_later.', 400);
      user.paymentMethodPreference = pref as 'credit_card' | 'invoice_later' | '';
    }
    if (payload.lastContactDate !== undefined) {
      user.lastContactDate = payload.lastContactDate;
      if (!user.crm) user.crm = {};
      user.crm.lastContactDate = payload.lastContactDate;
    }
    if (payload.nextContactDate !== undefined) {
      user.nextContactDate = payload.nextContactDate;
      if (!user.crm) user.crm = {};
      user.crm.nextContactDate = payload.nextContactDate;
    }
    if (payload.contactNote !== undefined) {
      user.contactNote = payload.contactNote;
      if (!user.crm) user.crm = {};
      user.crm.contactNote = payload.contactNote;
    }
    if (payload.activityNotes !== undefined) {
      user.activityNotes = payload.activityNotes;
      if (!user.crm) user.crm = {};
      user.crm.activityNotes = payload.activityNotes;
    }
    if (payload.notes !== undefined) {
      user.activityNotes = payload.notes;
      if (!user.crm) user.crm = {};
      user.crm.activityNotes = payload.notes;
    }
    if (payload.crm && typeof payload.crm === 'object') {
      user.crm = { ...(user.crm || {}), ...payload.crm };
    }
    if (payload.teamLeadApplication && typeof payload.teamLeadApplication === 'object') {
      user.teamLeadApplication = { ...(user.teamLeadApplication || {}), ...payload.teamLeadApplication };
    }

    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    if (hasImageUpdate) {
      const oldPublicId = user.publicId;
      user.imageUrl = imageUrl;
      user.publicId = publicId;
      await cleanupReplacedAsset(oldPublicId, publicId);
    }

    await user.save();

    return {
      id: user._id.toString(),
      _id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone || '',
      address: user.address || '',
      office: user.office || '',
      officeId: user.officeId || '',
      payer: user.payer || '',
      officePays: !!user.officePays,
      allowSameDayMedia: !!user.allowSameDayMedia,
      doesAllServices: !!user.doesAllServices,
      officeServices: user.officeServices || [],
      agentIds: user.role === 'Assistant' ? linkedAgentIds(user) : [],
      brokerage: user.brokerage || '',
      brokerageId: user.brokerageId || '',
      lastContactDate: user.lastContactDate || '',
      nextContactDate: user.nextContactDate || '',
      contactNote: user.contactNote || '',
      activityNotes: user.activityNotes || [],
      status: user.status,
      imageUrl: user.imageUrl || '',
      publicId: user.publicId || '',
    };
  }

  static async deleteUser(id: string, actor?: any) {
    const user = await User.findById(id);
    if (!user) throw new AppError('User not found.', 404);
    if (isSelf(actor, id)) throw new AppError('You cannot delete your own account.', 400);
    assertCanManage(actor, user.role, user.parentAgentId, 'delete');
    if (user.publicId) {
      await CloudinaryService.deleteAsset(user.publicId);
    }
    await User.findByIdAndDelete(id);
    return { success: true };
  }

  static async approveUser(
    id: string,
    payload: { approved: boolean; paymentMethodPreference?: 'credit_card' | 'invoice_later'; reason?: string },
    actor: any
  ) {
    const user = await User.findById(id);
    if (!user) throw new AppError('User not found.', 404);
    assertCanManage(actor, user.role, user.parentAgentId, 'approve'); // only an Admin may touch an Admin

    user.status = payload.approved ? 'active' : 'rejected';
    // The Approve dialog used to send "Credit Card" / "Invoice Later"; stored values are credit_card / invoice_later.
    const pref = String(payload.paymentMethodPreference || '').trim().toLowerCase().replace(/\s+/g, '_');
    if (!['credit_card', 'invoice_later', ''].includes(pref)) throw new AppError('Payment preference must be credit_card or invoice_later.', 400);
    payload.paymentMethodPreference = (pref || undefined) as 'credit_card' | 'invoice_later' | undefined;
    if (payload.approved && payload.paymentMethodPreference) {
      user.paymentMethodPreference = payload.paymentMethodPreference;
    }
    await user.save();

    await NotificationService.createNotification({
      recipientUserId: user._id.toString(),
      recipientEmail: user.email,
      recipientRole: user.role,
      title: payload.approved ? 'Account Approved' : 'Registration Rejected',
      message: payload.approved
        ? `Your registration has been approved${payload.paymentMethodPreference ? ` (${payload.paymentMethodPreference.replace('_', ' ')})` : ''}.`
        : payload.reason || 'Your registration request was declined.',
      type: 'approval',
      referenceId: user._id.toString(),
    });

    return {
      id: user._id.toString(),
      status: user.status,
      paymentMethodPreference: user.paymentMethodPreference || '',
    };
  }

  static async requestTeamLead(id: string, payload: any) {
    const user = await User.findById(id);
    if (!user) throw new AppError('User not found.', 404);
    if (user.role !== 'Agent') throw new AppError('Only agents can apply to become a Team Lead.', 400);
    if (user.teamLeadApplication?.status === 'pending') throw new AppError('Your application is already waiting for review.', 409);

    user.teamLeadApplication = {
      status: 'pending',
      companyOffice: payload.companyOffice || '',
      title: payload.title || '',
      streetAddress: payload.streetAddress || '',
      city: payload.city || '',
      state: payload.state || '',
      zipCode: payload.zipCode || '',
      submittedAt: new Date().toISOString(),
    };
    await user.save();

    await NotificationService.createNotification({
      recipientRole: 'Sign company',
      title: 'Team Lead Application',
      message: `${user.name} applied to become a Team Leader (${payload.companyOffice || user.company || 'Office'}).`,
      type: 'team_lead',
      referenceId: user._id.toString(),
      createdBy: user.name,
    });

    return user.teamLeadApplication;
  }

  /**
   * Staff approve or reject an agent's Team Lead application. Approving only changes the role: the account, its orders,
   * assistants, prepaid balance and notes stay as they are. The applicant is notified either way.
   */
  static async decideTeamLead(id: string, payload: { approved?: boolean; reason?: string }, actor?: any) {
    const user = await User.findById(id);
    if (!user) throw new AppError('User not found.', 404);
    if (user.teamLeadApplication?.status !== 'pending') throw new AppError('This person has no pending Team Lead application.', 400);
    const approved = payload.approved === true || String(payload.approved) === 'true';
    const reason = String(payload.reason || '').trim().slice(0, 300);
    user.teamLeadApplication = {
      ...user.teamLeadApplication,
      status: approved ? 'approved' : 'rejected',
      decidedAt: new Date().toISOString(),
      decidedBy: actor?.name || 'Staff',
      ...(reason && !approved ? { reason } : {}),
    };
    if (approved) user.role = 'Team Lead';
    user.markModified('teamLeadApplication');
    await user.save();

    await NotificationService.createNotification({
      recipientUserId: user._id.toString(),
      recipientEmail: user.email,
      recipientRole: approved ? 'Team Lead' : user.role,
      title: approved ? 'Team Lead Application Approved' : 'Team Lead Application Declined',
      message: approved
        ? 'Your Team Lead application was approved. Sign in to the Team Lead portal to continue.'
        : `Your Team Lead application was declined.${reason ? ` ${reason}` : ''}`,
      type: 'team_lead',
      referenceId: user._id.toString(),
    });
    return { id: user._id.toString(), role: user.role, teamLeadApplication: user.teamLeadApplication };
  }

  static async addCrmNote(id: string, payload: { text: string; author?: string; initials?: string; mentions?: string[] }, actor?: any) {
    const user = await User.findById(id);
    if (!user) throw new AppError('User not found.', 404);
    const text = String(payload.text || '').trim();
    if (!text) throw new AppError('Note text is required.', 400);
    const mentioned = await extractMentions(text, payload.mentions);

    const now = new Date();
    const formattedDate = `${formatUsDate(now)}, ${now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
    const author = actor?.name || payload.author || 'Current User';
    const initials = payload.initials || author.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase() || 'CU';

    const entry = {
      id: `note-${Date.now()}`,
      text,
      author,
      initials,
      date: formattedDate,
      createdAt: now.toISOString(),
      mentions: mentioned.map((m) => m.id),
    };

    if (!user.activityNotes) user.activityNotes = [];
    user.activityNotes.unshift(entry as any);

    const existingCrm = user.crm || {};
    const notes = Array.isArray(existingCrm.notes) ? [...existingCrm.notes] : [];
    notes.unshift(entry);
    user.crm = { ...existingCrm, notes };
    user.contactNote = text;

    const todayDateStr = formatUsDate(now);
    if (!user.lastContactDate) {
      user.lastContactDate = todayDateStr;
      user.crm.lastContactDate = todayDateStr;
    }

    await user.save();

    await notifyMentions({
      text,
      resolved: mentioned,
      author: { id: actor?._id ? String(actor._id) : undefined, name: entry.author },
      context: `${user.name}'s CRM notes`,
      link: user.role === 'Agent' ? `/users/agents/${user._id}` : '/users/offices',
      referenceId: user._id.toString(),
    });
    return entry;
  }
}

