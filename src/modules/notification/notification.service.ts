import { Notification } from './notification.model';
import { notifyMentions } from './mentions';
import { AppError } from '../../utils/apiError';

function buildRecipientFilter(query: { userId?: string; email?: string; role?: string }) {
  const orClauses: any[] = [];
  if (query.userId) orClauses.push({ recipientUserId: query.userId });
  if (query.email) orClauses.push({ recipientEmail: query.email.toLowerCase() });
  if (query.role) {
    const roleLower = query.role.toLowerCase();
    orClauses.push({ recipientRole: { $regex: `^${query.role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
    if (roleLower === 'admin' || roleLower === 'super admin') {
      orClauses.push({ recipientRole: 'Sign company' });
    }
  }
  return orClauses.length > 0 ? { $or: [...orClauses, { recipientRole: 'all' }] } : {};
}

export class NotificationService {
  static async getNotifications(query: { userId?: string; email?: string; role?: string; limit?: any }) {
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const filter = buildRecipientFilter(query);
    const items = await Notification.find(filter).sort({ createdAt: -1 }).limit(limit).lean();

    return items.map((n: any) => ({
      id: n._id.toString(),
      _id: n._id.toString(),
      title: n.title,
      message: n.message,
      type: n.type,
      referenceId: n.referenceId || '',
      link: n.link || '',
      read: Boolean(n.read),
      createdBy: n.createdBy || 'System',
      createdAt: n.createdAt ? new Date(n.createdAt).toISOString() : new Date().toISOString(),
    }));
  }

  static async createNotification(payload: {
    recipientUserId?: string;
    recipientEmail?: string;
    recipientRole?: string;
    title: string;
    message: string;
    type?: 'mention' | 'order' | 'approval' | 'team_lead' | 'due_date' | 'system';
    referenceId?: string;
    createdBy?: string;
  }) {
    const doc = await Notification.create({
      recipientUserId: payload.recipientUserId || '',
      recipientEmail: (payload.recipientEmail || '').toLowerCase(),
      recipientRole: payload.recipientRole || 'all',
      title: payload.title,
      message: payload.message,
      type: payload.type || 'system',
      referenceId: payload.referenceId || '',
      createdBy: payload.createdBy || 'System',
    });
    return {
      id: doc._id.toString(),
      title: doc.title,
      message: doc.message,
      type: doc.type,
      referenceId: doc.referenceId || '',
      read: doc.read,
      createdBy: doc.createdBy || 'System',
      createdAt: doc.createdAt.toISOString(),
    };
  }

  static async safeNotify(payload: Parameters<typeof NotificationService.createNotification>[0]) {
    try {
      await this.createNotification(payload);
    } catch {
      /* do not interrupt core workflow if notification persistence fails */
    }
  }

  /** Older "@handle" mentions (media task notes). New notes use notifyMentions in ./mentions with user ids. */
  static async notifyMentions(text: string, authorName: string, referenceId: string = '', mentions?: unknown) {
    return notifyMentions({ text, mentions, author: { name: authorName }, referenceId });
  }

  /** A notification belongs to a user when it targets their id, email or role (or everyone). Staff may touch any. */
  private static async loadOwned(id: string, user: any) {
    const doc = await Notification.findById(id);
    if (!doc) throw new AppError('Notification not found.', 404);
    const staff = ['Admin', 'Sign company', 'Office Manager'].includes(user?.role);
    const mine =
      staff ||
      (await Notification.exists({
        $and: [{ _id: id }, buildRecipientFilter({ userId: String(user?._id || ''), email: user?.email, role: user?.role })],
      }));
    if (!mine) throw new AppError('Access forbidden for this notification.', 403);
    return doc;
  }

  static async markRead(id: string, user?: any) {
    const doc = await this.loadOwned(id, user);
    doc.read = true;
    await doc.save();
    return { id, read: true };
  }

  static async markAllRead(filterQuery: { userId?: string; email?: string; role?: string }) {
    const filter = buildRecipientFilter(filterQuery);
    await Notification.updateMany(filter, { $set: { read: true } });
    return true;
  }

  static async deleteNotification(id: string, user?: any) {
    await this.loadOwned(id, user);
    await Notification.findByIdAndDelete(id);
    return true;
  }
}
