import { Request, Response } from 'express';
import { Order } from './order.model';
import { AppSetting } from '../ops/ops.model';
import { fieldPhotos } from './order.photos';
import { AppError } from '../../utils/apiError';
import { ApiResponse } from '../../utils/apiResponse';
import { asyncHandler } from '../../utils/asyncHandler';

/** The photo tags every portal offers; tags people add are stored once in the `photo_tags` setting and shared by everyone. */
export const DEFAULT_PHOTO_TAGS = [
  'Installed Sign',
  'Removal Photo',
  'Condition / Damage',
  'Lockbox / Gate',
  'Property Overview',
  'Sprinkler / Utility',
  'Permit / HOA Notice',
  'Other',
];

const KEY = 'photo_tags';

async function customTags(): Promise<string[]> {
  const doc: any = await AppSetting.findOne({ key: KEY }).lean();
  return Array.isArray(doc?.value?.tags) ? doc.value.tags.map(String) : [];
}

const allTags = (custom: string[]) => [...DEFAULT_PHOTO_TAGS, ...custom];

export const getPhotoTags = asyncHandler(async (_req: Request, res: Response) => {
  return ApiResponse.success(res, 200, 'Photo tags retrieved', { tags: allTags(await customTags()) });
});

export const addPhotoTag = asyncHandler(async (req: Request, res: Response) => {
  const tag = String(req.body?.tag || '').trim().slice(0, 60);
  if (!tag) throw new AppError('Enter a tag name.', 400);
  const custom = await customTags();
  const known = allTags(custom).find((t) => t.toLowerCase() === tag.toLowerCase());
  if (!known) {
    custom.push(tag);
    await AppSetting.findOneAndUpdate(
      { key: KEY },
      { $set: { key: KEY, value: { tags: custom }, updatedBy: (req as any).user?.name || '' } },
      { upsert: true }
    );
  }
  return ApiResponse.success(res, 200, 'Photo tag saved', { tag: known || tag, tags: allTags(custom) });
});

/** Changes the tag of a photo already saved on the order (so the review shows the tag that was chosen). */
export const setPhotoCategory = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const { publicId, imageUrl } = req.body || {};
  const category = String(req.body?.category || '').trim().slice(0, 60);
  if (!category) throw new AppError('Choose a tag.', 400);
  if (!publicId && !imageUrl) throw new AppError('Say which photo to tag.', 400);
  const order = await Order.findOne({ $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }] });
  if (!order) throw new AppError('Order not found.', 404);
  const photo = (order.photos || []).find((p: any) => (publicId && p.publicId === publicId) || (imageUrl && p.imageUrl === imageUrl));
  if (!photo) throw new AppError('Photo not found on this order.', 404);
  photo.category = category;
  order.markModified('photos');
  await order.save();
  return ApiResponse.success(res, 200, 'Photo tag updated', { id: order.orderNumber, photos: fieldPhotos(order) });
});
