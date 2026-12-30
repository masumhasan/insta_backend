import { Order } from './order.model';
import { Warehouse } from '../catalog/warehouse.model';
import { User } from '../auth/user.model';
import { assertNotOnPaymentHold } from './order.lock';
import { optimizeRouteWaypoints, attachRoadGeometry } from './route.helper';
import { geocodeAddress, mapWithConcurrency } from '../geo/geocode.service';
import { AppError } from '../../utils/apiError';
import { assertNoBase64 } from '../../utils/imageGuard';
import { CloudinaryService } from '../../utils/cloudinary.service';
import { fieldPhotos, normalizePhotos } from './order.photos';
import { fieldLastDay, fieldDayStart, inFieldWindow } from './order.query';
import { getReschedulePolicy } from './order.reschedulePolicy';
import { withChecklists } from './order.checklist';
import { isFieldUser, needsPullList, nextStatuses } from './order.workflow';

export { normalizePhotos };

// Orders on a route. Orders finished today stay on it (shown green) so the day's progress is visible; Cancelled never. An older
// Installed / Removed one is history, and an install that is "... Down" only waits for its removal order (that order is the stop).
async function routeOrderFilter(installer: string, fieldUser?: any) {
  const { timezone } = await getReschedulePolicy();
  const filter: any = {
    $and: [
      { $or: [{ status: { $nin: ['Installed', 'Removed', 'Completed', 'Cancelled'] } }, { status: { $in: ['Installed', 'Removed', 'Completed'] }, updatedAt: { $gte: fieldDayStart(timezone) } }] },
      { $nor: [{ type: { $in: ['Installation', 'For Sale Directionals', 'Open House Services'] }, status: /^(pending|scheduled|assigned) down$/i }] },
    ],
  };
  if (fieldUser) {
    filter.$and.push({ $or: [{ installerEmail: fieldUser.email?.toLowerCase() }, { installerId: fieldUser._id?.toString() }] });
  } else if (installer && installer !== 'all') {
    filter.$and.push({ $or: [{ installerEmail: installer.toLowerCase() }, { installerName: { $regex: installer, $options: 'i' } }] });
  }
  return { filter, timezone };
}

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

  /**
   * Order numbers in the order the route plan visits them, so the Dispatch Board can be paged in the database.
   * shortcut: no geocoding or road lookups here; an order without saved coordinates is placed by area until the Routing page has pinned it.
   */
  static async routeSequence(installer = 'all'): Promise<string[]> {
    const { filter } = await routeOrderFilter(installer.trim());
    const [orders, warehouses] = await Promise.all([
      Order.find(filter).sort({ createdAt: 1 }).select('orderNumber address dueDate specifications').lean(),
      Warehouse.find().sort({ createdAt: 1 }).lean(),
    ]);
    const { waypoints } = optimizeRouteWaypoints({ warehouses, orders, mode: 'optimize' });
    const last = new Map<string, number>(); // a directional order has several stops: its last one places it
    waypoints.forEach((w, i) => w.type === 'stop' && last.set(String(w.orderNumber), i));
    return [...last.keys()].sort((a, b) => last.get(a)! - last.get(b)!);
  }

  static async getRoutePlan(query: { installer?: string; mode?: string; warehouseId?: string }, currentUser?: any) {
    const mode = query.mode || 'optimize';
    const installer = (query.installer || 'all').trim();
    const isField = currentUser?.role === 'Installer' || currentUser?.role === 'Photographer';

    const [installers, warehouses] = await Promise.all([
      User.find({ role: /installer|photographer/i, status: { $ne: 'inactive' } })
        .select('name email company status role')
        .sort({ name: 1 })
        .lean(),
      Warehouse.find().sort({ createdAt: 1 }).lean(),
    ]);

    const { filter: orderFilter, timezone } = await routeOrderFilter(installer, isField ? currentUser : undefined);

    let orders = await Order.find(orderFilter).sort({ createdAt: 1 }).lean();
    if (isField) {
      const lastDay = fieldLastDay(timezone);
      const dayStart = fieldDayStart(timezone);
      orders = orders.filter((o: any) => inFieldWindow(o, lastDay, dayStart));
      // The day starts with the pull list: every order still to do has to be Ready for Transit before the route opens.
      const open = (await withChecklists(orders as any[])).filter((o: any) => needsPullList(o) && o.pullList?.length && !o.pullReadyAt && !['Installed', 'Removed', 'Completed', 'On Hold', 'Delayed by Weather'].includes(o.status));
      if (open.length) throw new AppError(`Finish the pull list and mark it Ready for Transit before viewing your route (${open.map((o: any) => o.orderNumber).join(', ')}).`, 409);
    }
    const orderedWarehouses = query.warehouseId
      ? [
          ...warehouses.filter((w: any) => w._id.toString() === query.warehouseId),
          ...warehouses.filter((w: any) => w._id.toString() !== query.warehouseId),
        ]
      : warehouses;

    // Pin every stop at its real location: geocode addresses that have no saved coordinates (once, then stored).
    const needsGeo = orders.filter((o: any) => {
      const sp = o.specifications || {};
      const hasCoords = typeof sp.lat === 'number' && typeof sp.lng === 'number';
      // geoFor === address means "already looked up" (even when nothing was found), so bad addresses are not retried on every load.
      return o.address && sp.geoFor !== o.address && !(hasCoords && !sp.geoFor);
    });
    await mapWithConcurrency(needsGeo.slice(0, 10), 3, async (o: any) => {
      let g;
      try {
        g = await geocodeAddress(o.address);
      } catch {
        return; // provider down: leave unmarked so the next load retries
      }
      const { lat: _lat, lng: _lng, geoPrecision: _gp, ...rest } = o.specifications || {};
      if (g) {
        o.specifications = { ...rest, lat: g.lat, lng: g.lng, geoPrecision: g.precision, geoFor: o.address };
        await Order.updateOne({ _id: o._id }, { $set: { 'specifications.lat': g.lat, 'specifications.lng': g.lng, 'specifications.geoPrecision': g.precision, 'specifications.geoFor': o.address } });
      } else {
        // Genuine miss: mark it and drop any stale pin so the route falls back to the area estimate.
        o.specifications = { ...rest, geoFor: o.address };
        await Order.updateOne({ _id: o._id }, { $set: { 'specifications.geoFor': o.address }, $unset: { 'specifications.lat': '', 'specifications.lng': '', 'specifications.geoPrecision': '' } });
      }
    });
    await mapWithConcurrency(
      // A warehouse with no pin is retried on every load (the geocoder caches a miss for a day): a wrong address must not stay unmapped.
      warehouses.filter((w: any) => w.location && (w.geoFor !== w.location || typeof w.lat !== 'number' || typeof w.lng !== 'number')).slice(0, 5),
      2,
      async (w: any) => {
        let g;
        try {
          g = await geocodeAddress(w.location);
        } catch {
          return;
        }
        w.lat = g?.lat;
        w.lng = g?.lng;
        w.geoPrecision = g?.precision;
        w.geoFor = w.location;
        await Warehouse.updateOne(
          { _id: w._id },
          g ? { $set: { lat: g.lat, lng: g.lng, geoPrecision: g.precision, geoFor: w.location } } : { $set: { geoFor: w.location }, $unset: { lat: '', lng: '', geoPrecision: '' } }
        );
      }
    );

    const basePlan = optimizeRouteWaypoints({
      warehouses: orderedWarehouses,
      orders,
      mode,
    });
    const optimized = await attachRoadGeometry(basePlan);

    return {
      installers: installers
        .filter((i: any) => !isField || i._id.toString() === currentUser._id?.toString())
        .map((i: any) => ({
          id: i._id.toString(),
          name: i.name,
          email: i.email,
        })),
      warehouses: warehouses.map((w: any) => ({
        id: w._id.toString(),
        name: w.name,
        location: w.location,
      })),
      ...optimized,
    };
  }
}

