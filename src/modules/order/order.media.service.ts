import { Order } from './order.model';
import { assertNotOnPaymentHold } from './order.lock';
import { AppError } from '../../utils/apiError';
import { assertNoBase64 } from '../../utils/imageGuard';
import { CloudinaryService } from '../../utils/cloudinary.service';
import { fieldPhotos, normalizePhotos } from './order.photos';
import { isFieldUser, nextStatuses } from './order.workflow';

export { normalizePhotos };

export class OrderMediaService {
  static async addPhoto(
    id: string,
    input: { fileBuffer?: Buffer; imageUrl?: string; photoUrl?: string; publicId?: string; category?: string; name?: string; uploadedBy?: string }
  ) {
    const order = await Order.findOne({
      $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }],
    });
    if (!order) throw new AppError('Order not found.', 404);
    assertNotOnPaymentHold(order);

    let imageUrl = input.imageUrl || input.photoUrl || '';
    let publicId = input.publicId || '';

    if (input.fileBuffer) {
      const uploaded = await CloudinaryService.uploadBuffer(input.fileBuffer, 'orders');
      imageUrl = uploaded.imageUrl;
      publicId = uploaded.publicId;
    } else {
      assertNoBase64(imageUrl, 'photoUrl');
      if (!imageUrl || imageUrl.startsWith('blob:')) {
        throw new AppError('Valid Cloudinary imageUrl or image file is required.', 400);
      }
    }

    if (!order.photos) order.photos = [];
    order.photos.push({
      imageUrl,
      publicId,
      source: 'field',
      category: String(input.category || '').trim().slice(0, 60),
      name: String(input.name || '').trim().slice(0, 120),
      uploadedBy: input.uploadedBy || '',
      uploadedAt: new Date().toISOString(),
    });
    await order.save();

    return { id: order.orderNumber, _id: order._id.toString(), photos: fieldPhotos(order) };
  }

  static async removePhoto(id: string, target: { publicId?: string; imageUrl?: string }, currentUser?: any) {
    const order = await Order.findOne({
      $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }],
    });
    if (!order) throw new AppError('Order not found.', 404);

    const existingPhotos = normalizePhotos(order.photos);
    const removed = existingPhotos.find(
      (p) => (target.publicId && p.publicId === target.publicId) || (target.imageUrl && p.imageUrl === target.imageUrl)
    );

    // A technician can only take back their own photo, and only while the order is still open to them (not on finished orders).
    if (isFieldUser(currentUser)) {
      if (!nextStatuses(order, currentUser).length) throw new AppError('Photos on a finished order cannot be deleted.', 403);
      if (!removed || (removed as any).source === 'order' || String((removed as any).uploadedBy || '').trim() !== String(currentUser?.name || '').trim()) {
        throw new AppError('You can only delete photos you uploaded yourself.', 403);
      }
    }

    if (removed?.publicId) {
      await CloudinaryService.deleteAsset(removed.publicId);
    }

    order.photos = existingPhotos.filter(
      (p) => !((target.publicId && p.publicId === target.publicId) || (target.imageUrl && p.imageUrl === target.imageUrl))
    ) as any;

    await order.save();
    return { id: order.orderNumber, photos: fieldPhotos(order) };
  }
}

