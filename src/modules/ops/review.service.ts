import { isValidObjectId } from 'mongoose';
import { Review, REVIEWER_TYPES } from './review.model';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { pageMeta, pageParams } from '../../utils/paginate';
import { extractImageFields, cleanupReplacedAsset } from '../../utils/imageGuard';

// Only public-safe fields of the tagged user ever leave the server (no email/phone).
const TAGGED_FIELDS = 'name role imageUrl company brokerage';

const format = (r: any) => {
  const u = r.taggedUser && typeof r.taggedUser === 'object' && r.taggedUser.name ? r.taggedUser : null;
  return {
    id: r._id.toString(),
    reviewerName: r.reviewerName,
    reviewerTitle: r.reviewerTitle || '',
    reviewerType: r.reviewerType || 'agent',
    city: r.city || '',
    state: r.state || '',
    imageUrl: r.imageUrl || '',
    publicId: r.publicId || '',
    rating: r.rating,
    text: r.text,
    displayOrder: r.displayOrder ?? 0,
    published: !!r.published,
    taggedUser: u
      ? { id: u._id.toString(), name: u.name, role: u.role, imageUrl: u.imageUrl || '', company: u.brokerage || u.company || '' }
      : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Validates and whitelists review fields. `partial` allows PATCH bodies that omit required fields. */
async function clean(payload: any, partial: boolean) {
  const out: Record<string, any> = {};

  if (!partial || payload.reviewerName !== undefined) {
    out.reviewerName = str(payload.reviewerName);
    if (!out.reviewerName) throw new AppError('Reviewer name is required', 400);
  }
  if (!partial || payload.text !== undefined) {
    out.text = str(payload.text);
    if (!out.text) throw new AppError('Review text is required', 400);
  }
  if (!partial || payload.rating !== undefined) {
    const rating = Number(payload.rating ?? 5);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new AppError('Rating must be a whole number from 1 to 5', 400);
    }
    out.rating = rating;
  }
  if (payload.reviewerTitle !== undefined) out.reviewerTitle = str(payload.reviewerTitle);
  if (payload.city !== undefined) out.city = str(payload.city).slice(0, 80);
  if (payload.state !== undefined) out.state = str(payload.state).slice(0, 40);
  if (payload.reviewerType !== undefined) {
    if (!(REVIEWER_TYPES as readonly string[]).includes(payload.reviewerType)) {
      throw new AppError('Reviewer type must be agent, sign_company or office', 400);
    }
    out.reviewerType = payload.reviewerType;
  }
  if (payload.displayOrder !== undefined) out.displayOrder = Number(payload.displayOrder) || 0;
  if (payload.published !== undefined) out.published = payload.published === true || payload.published === 'true';

  const img = extractImageFields(payload);
  if (img.hasImageUpdate) {
    out.imageUrl = img.imageUrl;
    out.publicId = img.imageUrl ? img.publicId : '';
  }

  if (payload.taggedUserId !== undefined) {
    const id = payload.taggedUserId;
    if (!id) out.taggedUser = null;
    else {
      if (!isValidObjectId(id) || !(await User.exists({ _id: id }))) throw new AppError('Tagged user not found', 400);
      out.taggedUser = id;
    }
  }
  return out;
}

export class ReviewService {
  /** Public: published reviews only, for the landing page. */
  static async listPublished() {
    const items = await Review.find({ published: true })
      .sort({ displayOrder: 1, createdAt: -1 })
      .limit(50)
      .populate('taggedUser', TAGGED_FIELDS)
      .lean();
    return items.map(format);
  }

  static async listAll(query: { search?: string; published?: string; page?: unknown; limit?: unknown } = {}) {
    const filter: any = {};
    if (query.published === 'true' || query.published === 'false') filter.published = query.published === 'true';
    const term = str(query.search);
    if (term) {
      const rx = { $regex: escapeRegex(term), $options: 'i' };
      filter.$or = [{ reviewerName: rx }, { text: rx }];
    }
    const paging = pageParams(query);
    const find = Review.find(filter).sort({ displayOrder: 1, createdAt: -1, _id: -1 }).populate('taggedUser', TAGGED_FIELDS);
    if (paging) find.skip(paging.skip).limit(paging.limit);
    const [items, total] = await Promise.all([find.lean(), paging ? Review.countDocuments(filter) : 0]);
    return { data: items.map(format), meta: paging ? pageMeta(total, paging) : undefined };
  }

  static async create(payload: any, createdBy = '') {
    const data = await clean(payload || {}, false);
    const doc = await Review.create({ ...data, createdBy });
    await doc.populate('taggedUser', TAGGED_FIELDS);
    return format(doc.toObject());
  }

  /** The review this Agent submitted from their own portal (null if none yet). */
  static async getMine(userId: string) {
    const doc = await Review.findOne({ submittedBy: userId }).sort({ createdAt: -1 }).lean();
    return doc ? format(doc) : null;
  }

  /** Agent / Office self-service: one review per user. Saving always sends it back to "Hidden" until staff publish it. */
  static async saveMine(user: { _id: any; name?: string; role?: string }, payload: any) {
    const p = payload || {};
    // Offices (Team Lead / Office Manager) show their full logo; Agents keep the round photo.
    const reviewerType = user.role === 'Team Lead' || user.role === 'Office Manager' ? 'office' : 'agent';
    const data = await clean(
      {
        reviewerName: p.reviewerName,
        reviewerTitle: p.reviewerTitle,
        city: p.city,
        state: p.state,
        rating: p.rating,
        text: p.text,
        imageUrl: p.imageUrl,
        publicId: p.publicId,
        image: p.image,
      },
      false
    );
    const existing = await Review.findOne({ submittedBy: user._id });
    if (existing) {
      const previousPublicId = existing.publicId;
      existing.set({ ...data, reviewerType, published: false });
      await existing.save();
      if (data.publicId !== undefined) await cleanupReplacedAsset(previousPublicId, data.publicId);
      return format(existing.toObject());
    }
    const doc = await Review.create({
      ...data,
      reviewerType,
      published: false,
      taggedUser: user._id,
      submittedBy: user._id,
      createdBy: user.name || '',
    });
    return format(doc.toObject());
  }

  static async update(id: string, payload: any) {
    if (!isValidObjectId(id)) throw new AppError('Review not found', 404);
    const existing = await Review.findById(id);
    if (!existing) throw new AppError('Review not found', 404);
    const data = await clean(payload || {}, true);
    const previousPublicId = existing.publicId;
    existing.set(data);
    await existing.save();
    if (data.publicId !== undefined) await cleanupReplacedAsset(previousPublicId, data.publicId);
    await existing.populate('taggedUser', TAGGED_FIELDS);
    return format(existing.toObject());
  }

  static async remove(id: string) {
    if (!isValidObjectId(id)) throw new AppError('Review not found', 404);
    const doc = await Review.findByIdAndDelete(id);
    if (!doc) throw new AppError('Review not found', 404);
    await cleanupReplacedAsset(doc.publicId, null);
  }
}
