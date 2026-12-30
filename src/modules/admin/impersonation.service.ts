import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'crypto';
import { User } from '../auth/user.model';
import { config } from '../../config/env';
import { AppError } from '../../utils/apiError';
import { ImpersonationCode, ImpersonationLog } from './impersonation.model';
import { runAsPlatform } from '../tenant/context';

/** An Admin acts across companies, so these lookups are not limited to one. */
const accountById = (id: unknown, fields = '') => runAsPlatform(() => User.findById(id).select(fields));

/** Accounts of a sign company an Admin may act as. */
export const IMPERSONABLE_ROLES = ['Sign company', 'Office Manager'];
const CODE_TTL_MS = 60_000;
/** Acting sessions are short and cannot be refreshed: the Admin re-opens the company to continue. */
export const IMPERSONATION_TOKEN_TTL = '2h';

const hash = (code: string) => createHash('sha256').update(code).digest('hex');

export class ImpersonationService {
  /** Admin picks a Sign Company user; returns a one-time code (valid 60 seconds). */
  static async start(adminId: string, targetId: string, ip = '') {
    const [admin, target] = await Promise.all([accountById(adminId), accountById(targetId)]);
    if (!admin || admin.role !== 'Admin') throw new AppError('Only a Platform Admin can act as a Sign Company.', 403);
    if (!target || !IMPERSONABLE_ROLES.includes(target.role)) throw new AppError('Sign Company account not found.', 404);
    if (target.status !== 'active') throw new AppError('That account is not active.', 400);

    const code = randomBytes(32).toString('hex');
    await ImpersonationCode.create({
      codeHash: hash(code),
      adminId: admin._id,
      targetId: target._id,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    });
    await ImpersonationLog.create({
      adminId: admin._id, adminName: admin.name, targetId: target._id, targetName: target.name, event: 'start', ip,
    });
    return { code, expiresInSeconds: CODE_TTL_MS / 1000, target: { id: String(target._id), name: target.name, company: target.company || '' } };
  }

  /** Sign Company portal swaps the one-time code for a short-lived session that records the real admin id. */
  static async exchange(code: string, ip = '') {
    if (!code || typeof code !== 'string') throw new AppError('Handoff code is required.', 400);
    const doc = await ImpersonationCode.findOneAndUpdate(
      { codeHash: hash(code), usedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } }
    );
    if (!doc) throw new AppError('This link has expired. Open the company again from the Admin portal.', 401);

    const [admin, target] = await Promise.all([accountById(doc.adminId), accountById(doc.targetId)]);
    if (!admin || admin.role !== 'Admin' || admin.status === 'blocked') throw new AppError('Admin account is no longer valid.', 403);
    if (!target || target.status !== 'active' || !IMPERSONABLE_ROLES.includes(target.role)) throw new AppError('That account is not available.', 403);

    const accessToken = jwt.sign(
      { id: target._id, email: target.email, role: target.role, name: target.name, company: target.company, imp: String(admin._id) },
      config.jwt.secret,
      { expiresIn: IMPERSONATION_TOKEN_TTL as any }
    );
    await ImpersonationLog.create({
      adminId: admin._id, adminName: admin.name, targetId: target._id, targetName: target.name, event: 'exchange', ip,
    });
    const user = target.toObject() as any;
    delete user.password;
    delete user.refreshToken;
    return { user, accessToken, impersonatedBy: { id: String(admin._id), name: admin.name } };
  }

  static async record(entry: {
    adminId: string; targetId: string; event: 'action' | 'end'; method?: string; path?: string; statusCode?: number; ip?: string;
  }) {
    const [admin, target] = await Promise.all([
      accountById(entry.adminId, 'name'),
      accountById(entry.targetId, 'name'),
    ]);
    await ImpersonationLog.create({ ...entry, adminName: admin?.name || '', targetName: target?.name || '' });
  }

  static async list(query: { targetId?: string; page?: unknown; limit?: unknown }) {
    const filter: Record<string, any> = {};
    if (query.targetId) filter.targetId = query.targetId;
    const page = Math.max(1, Math.floor(Number(query.page)) || 1);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit)) || 10));
    const [rows, total] = await Promise.all([
      ImpersonationLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      ImpersonationLog.countDocuments(filter),
    ]);
    return { rows, meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 } };
  }
}
