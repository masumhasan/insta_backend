import { isStaff } from '../../middlewares/roleGuard.middleware';
import { WarehouseService } from './warehouse.service';
import { Material } from './material.model';
import { Package } from './package.model';
import { Coupon } from './coupon.model';
import { pageMeta, pageParams } from '../../utils/paginate';
import { ServiceItem } from './service.model';
import { AppError } from '../../utils/apiError';
import { extractImageFields, cleanupReplacedAsset } from '../../utils/imageGuard';
import { CloudinaryService } from '../../utils/cloudinary.service';
import { normaliseItemOptions } from './catalog.addons';
import { shapeAcademyTopics } from './catalog.academy';
import { byDisplayOrder, cleanDisplayOrder } from './catalog.order';
import { assertInstallerRate } from './catalog.installerRates';
import { cascadeRename } from './catalog.rename';
import { applySignTypes, signTypesOf } from './catalog.signTypes';
import { cleanPackageQuantity } from './catalog.packageQuantity';
import { assertPrintTemplate } from './catalog.printTemplates';
import { assertPostType } from '../inventory/inventory.postTypes';
import { bySortOrder, moveRow, nextSortOrder, SORTABLE_ITEM_TYPES } from './catalog.sort';
import { packServiceArea, serviceAreaFields } from './catalog.serviceAreas';

const MATERIAL_DEFAULT_SORT = { createdAt: -1, _id: -1 } as const;
// Sign types read in the order they were added (the newest is the last number); everything else is newest first.
export const itemDefaultSort = (type: string) => ({ createdAt: type === 'sign_type' ? 1 : -1 }) as Record<string, 1 | -1>;
const isSortable = (type: unknown): boolean => (SORTABLE_ITEM_TYPES as readonly string[]).includes(String(type));

export class CatalogService {
  // Warehouses
  static getWarehouses = (query: any = {}) => WarehouseService.getWarehouses(query);
  static createWarehouse = (payload: { name: string; location: string; assignedStaff?: any[] }) =>
    WarehouseService.createWarehouse(payload);
  static updateWarehouse = (id: string, payload: any = {}) => WarehouseService.updateWarehouse(id, payload);
  static deleteWarehouse = (id: string) => WarehouseService.deleteWarehouse(id);

  // Materials
  static async getMaterials(query: any = {}) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Number(query.limit) || 10);
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};
    const category = typeof query.category === 'string' ? query.category.trim() : '';
    if (category && category.toLowerCase() !== 'all') {
      const escapedCategory = category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.category = new RegExp(`^${escapedCategory}$`, 'i');
    }

    const signType = typeof query.signType === 'string' ? query.signType.trim() : '';
    if (signType && signType.toLowerCase() !== 'all') filter.signTypes = signType; // materials ticked for this sign type

    const rawSearch = typeof query.search === 'string'
      ? query.search
      : typeof query.searchTerm === 'string'
        ? query.searchTerm
        : '';
    const search = rawSearch.trim();
    if (search) {
      const searchRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { name: searchRegex },
        { category: searchRegex },
        { vendorName: searchRegex },
      ];
    }

    // The list is short: sort it in the admin's own order (see catalog.sort.ts), then cut the page.
    const all = (await Material.find(filter).sort(MATERIAL_DEFAULT_SORT).lean()).sort(bySortOrder);
    const total = all.length;
    const materials = all.slice(skip, skip + limit);

    const formatted = materials.map((m: any) => ({
      id: m._id.toString(),
      name: m.name,
      price: m.price,
      category: m.category || '',
      signTypes: Array.isArray(m.signTypes) ? m.signTypes : [],
      vendorName: m.vendorName || '',
      purchaseDate: m.purchaseDate || '',
      receivedDate: m.receivedDate || '',
      unitCost: m.unitCost || 0,
    }));

    return { materials: formatted, meta: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 } };
  }

  /** Sign types of a material: trimmed, unique, and each must be an existing Sign Type (Printing > Sign Type). */
  private static async cleanSignTypes(raw: unknown): Promise<string[]> {
    const names = [...new Set((Array.isArray(raw) ? raw : []).map((x) => String(x ?? '').trim()).filter(Boolean))];
    if (!names.length) return [];
    const known = new Set((await ServiceItem.find({ type: 'sign_type' }).select('name').lean()).map((t: any) => String(t.name)));
    const bad = names.find((n) => !known.has(n));
    if (bad) throw new AppError(`Unknown sign type "${bad}".`, 400);
    return names;
  }

  private static materialOut(m: any) {
    return { id: m._id.toString(), name: m.name, price: m.price, category: m.category || '', signTypes: m.signTypes || [] };
  }

  static async createMaterial(payload: any) {
    const data = { ...payload, sortOrder: await nextSortOrder(Material, {}, MATERIAL_DEFAULT_SORT) };
    if (data.signTypes !== undefined) data.signTypes = await CatalogService.cleanSignTypes(data.signTypes);
    return CatalogService.materialOut(await Material.create(data));
  }

  static async updateMaterial(id: string, payload: any) {
    const data = { ...payload };
    delete data.sortOrder; // only the move arrows change the order
    if (data.signTypes !== undefined) data.signTypes = await CatalogService.cleanSignTypes(data.signTypes);
    const m = await Material.findByIdAndUpdate(id, data, { new: true });
    if (!m) throw new AppError('Material not found.', 404);
    return CatalogService.materialOut(m);
  }

  static async deleteMaterial(id: string) {
    await Material.findByIdAndDelete(id);
    return true;
  }

  // Packages
  /** Packages saved before categories existed are filed by their title, the way the old tabs did. */
  private static packageCategory(p: any): string {
    if (p.category) return p.category;
    const t = String(p.title || '').toLowerCase();
    if (t.includes('open house')) return 'open_house';
    if (t.includes('for sale') || t.includes('directional')) return 'for_sale';
    return 'media';
  }

  static async getPackages(staff = false) {
    // Order: Display Order (lower first) when set, otherwise newest first.
    const packages = (await Package.find().sort({ createdAt: -1 }).lean()).sort(byDisplayOrder((p: any) => p.displayOrder));
    return packages.map((p: any) => ({
      displayOrder: p.displayOrder ?? null,
      id: p._id.toString(),
      title: p.title,
      price: p.price,
      ...(staff ? { cost: Number(p.cost) || 0 } : {}),
      imageUrl: p.imageUrl || p.image || '',
      publicId: p.publicId || '',
      image: p.imageUrl || p.image || '',
      description: p.description || '',
      category: CatalogService.packageCategory(p),
      visibility: p.visibility,
      agents: p.agents || [],
      offices: p.offices || [],
      features: p.features || [],
      linkedServices: p.linkedServices || [],
      durationMinutes: Number(p.durationMinutes) || 0,
      minQuantity: Number(p.minQuantity) || 0,
      maxQuantity: Number(p.maxQuantity) || 0,
    }));
  }

  static async createPackage(payload: any) {
    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    const data = { ...payload };
    delete data.image;
    if ('displayOrder' in data) data.displayOrder = cleanDisplayOrder(data.displayOrder);
    cleanPackageQuantity(data);
    // Older portal builds send "everyone"; the stored value is "all".
    if (data.visibility === 'everyone') data.visibility = 'all';
    if (hasImageUpdate) {
      data.imageUrl = imageUrl;
      data.publicId = publicId;
    }
    const p = await Package.create(data);
    return {
      id: p._id.toString(),
      title: p.title,
      price: p.price,
      imageUrl: p.imageUrl || '',
      publicId: p.publicId || '',
    };
  }

  static async updatePackage(id: string, payload: any) {
    const existing = await Package.findById(id);
    if (!existing) throw new AppError('Package not found.', 404);

    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    const data = { ...payload };
    delete data.image;
    if ('displayOrder' in data) data.displayOrder = cleanDisplayOrder(data.displayOrder);
    cleanPackageQuantity(data, existing);
    if (data.visibility === 'everyone') data.visibility = 'all';
    if (hasImageUpdate) {
      data.imageUrl = imageUrl;
      data.publicId = publicId;
      await cleanupReplacedAsset(existing.publicId, publicId);
    }

    const p = await Package.findByIdAndUpdate(id, data, { new: true });
    return {
      id: p!._id.toString(),
      title: p!.title,
      price: p!.price,
      imageUrl: p!.imageUrl || '',
      publicId: p!.publicId || '',
    };
  }

  static async deletePackage(id: string) {
    const existing = await Package.findById(id);
    // Keep the picture when another package still uses the same Cloudinary asset (old duplicates share one).
    if (existing?.publicId && !(await Package.exists({ publicId: existing.publicId, _id: { $ne: id } }))) {
      await CloudinaryService.deleteAsset(existing.publicId);
    }
    await Package.findByIdAndDelete(id);
    return true;
  }

  // Coupons
  static async getCoupons(query: any = {}) {
    const paging = pageParams(query);
    const term = String(query.search || '').trim();
    const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const filter = term ? { $or: [{ code: rx }, { description: rx }] } : {};
    const find = Coupon.find(filter).sort({ createdAt: -1, _id: -1 });
    if (paging) find.skip(paging.skip).limit(paging.limit);
    const [coupons, total] = await Promise.all([find.lean(), paging ? Coupon.countDocuments(filter) : 0]);
    const now = new Date();
    const data = coupons.map((c: any) => {
      const rawDate = c.validUntil || (c as any).endDate;
      let expiryDate = '12/31/2026';
      let rawExpiry = '';
      if (rawDate) {
        const d = new Date(rawDate);
        if (!isNaN(d.getTime())) {
          const month = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          const year = d.getFullYear();
          expiryDate = `${month}/${day}/${year}`;
          rawExpiry = `${year}-${month}-${day}`;
        }
      }

      // Determine active status: if expired by date and currently active, return expired
      let status = c.status || 'active';
      if (rawDate && new Date(rawDate) < now && status === 'active') {
        status = 'expired';
      }

      return {
        id: c._id.toString(),
        _id: c._id.toString(),
        code: c.code,
        discount: c.discountValue || 10,
        discountType: c.discountType || 'percentage',
        discountValue: c.discountValue || 10,
        expiryDate,
        rawExpiry,
        validUntil: rawDate ? new Date(rawDate).toISOString() : undefined,
        usageLimit: c.usageLimit || 100,
        usageCount: c.usageCount || 0,
        status,
        description: c.description || 'Promotional Discount Coupon',
      };
    });
    return { data, meta: paging ? pageMeta(total, paging) : undefined };
  }

  static async createCoupon(payload: any) {
    const existing = await Coupon.findOne({ code: payload.code.toUpperCase() });
    if (existing) throw new AppError('Coupon code already exists.', 409);

    const validUntil = payload.validUntil
      ? new Date(payload.validUntil)
      : payload.expiryDate
      ? new Date(payload.expiryDate)
      : payload.endDate
      ? new Date(payload.endDate)
      : undefined;

    const discountValue = Number(payload.discountValue ?? payload.discount ?? 0);

    const c = await Coupon.create({
      code: payload.code.toUpperCase(),
      discountType: payload.discountType || 'percentage',
      discountValue,
      minOrderAmount: Number(payload.minOrderAmount || 0),
      validUntil,
      status: payload.status || 'active',
      usageLimit: Number(payload.usageLimit || 100),
      usageCount: Number(payload.usageCount || 0),
      description: payload.description || 'Promotional Discount Coupon',
    });
    return {
      id: c._id.toString(),
      code: c.code,
      discountValue: c.discountValue,
      status: c.status,
      validUntil: c.validUntil,
    };
  }

  static async updateCoupon(id: string, payload: any) {
    const updateData: any = {};
    if (payload.code) updateData.code = payload.code.toUpperCase();
    if (payload.discountType) updateData.discountType = payload.discountType;
    if (payload.discountValue !== undefined || payload.discount !== undefined) {
      updateData.discountValue = Number(payload.discountValue ?? payload.discount);
    }
    if (payload.minOrderAmount !== undefined) {
      updateData.minOrderAmount = Number(payload.minOrderAmount);
    }
    if (payload.validUntil !== undefined || payload.expiryDate !== undefined || payload.endDate !== undefined) {
      const dateStr = payload.validUntil ?? payload.expiryDate ?? payload.endDate;
      if (dateStr) {
        const d = new Date(dateStr);
        if (!isNaN(d.getTime())) {
          updateData.validUntil = d;
        }
      } else {
        updateData.validUntil = null;
      }
    }
    if (payload.status) {
      updateData.status = payload.status;
    }
    if (payload.usageLimit !== undefined) {
      updateData.usageLimit = Number(payload.usageLimit);
    }
    if (payload.description) {
      updateData.description = payload.description;
    }

    const c = await Coupon.findByIdAndUpdate(id, updateData, { new: true });
    if (!c) throw new AppError('Coupon not found.', 404);
    return {
      id: c._id.toString(),
      code: c.code,
      discountValue: c.discountValue,
      status: c.status,
      validUntil: c.validUntil,
    };
  }

  static async deleteCoupon(id: string) {
    await Coupon.findByIdAndDelete(id);
    return true;
  }

  // Service Items (Services, Sign Types, Sizes, Delivery Methods, Installer Charges, Trip Charges)
  static async getServiceItems(type: string, viewer?: { role?: string }) {
    const staffViewer = isStaff(viewer as any);
    // Sign types read in the order they were added (the newest is the last number); everything else is newest first.
    const found = await ServiceItem.find({ type }).sort(itemDefaultSort(type)).lean();
    // Services follow their Display Order (lower first) when set, otherwise newest first.
    const items = type === 'settings_service'
      ? found.sort(byDisplayOrder((i: any) => i.options?.displayOrder))
      : isSortable(type) ? found.sort(bySortOrder) : found;
    const rows = items.map((i: any) => ({
      ...(type === 'trip_charge' ? serviceAreaFields(i.options) : {}),
      createdAt: i.createdAt,
      id: i._id.toString(),
      type: i.type,
      name: i.name,
      category: i.category || '',
      ...(type === 'size' || type === 'option' ? { signTypes: signTypesOf(i) } : {}),
      price: i.price,
      description: i.description || '',
      vendorName: i.options?.vendorName || '',
      purchaseDate: i.options?.purchaseDate || '',
      receivedDate: i.options?.receivedDate || '',
      unitCost: i.options?.unitCost ?? 0,
      imageUrl: i.imageUrl || i.options?.imageUrl || i.options?.image || '',
      publicId: i.publicId || i.options?.publicId || '',
      image: i.imageUrl || i.options?.imageUrl || i.options?.image || '',
      // `cost` is what the service costs the business: staff only.
      options: staffViewer || i.options?.cost === undefined ? i.options || {} : (({ cost: _cost, ...rest }) => rest)(i.options),
    }));
    return type === 'academy' ? shapeAcademyTopics(rows, viewer?.role === 'Admin') : rows;
  }

  // Live announcements for the dashboards: see catalog.announcements.ts (filtered by role and date window).

  static async createServiceItem(payload: any) {
    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    const data = { ...payload };
    if (data.options && typeof data.options === 'object') {
      data.options = { ...data.options };
      delete data.options.image;
      delete data.options.imageUrl;
      delete data.options.publicId;
      data.options = normaliseItemOptions(String(data.type || ''), data.options);
      await applySignTypes(String(data.type || ''), data);
    }
    delete data.image;
    if (data.type === 'trip_charge') packServiceArea(data);
    if (hasImageUpdate) {
      data.imageUrl = imageUrl;
      data.publicId = publicId || payload?.options?.publicId || '';
    }
    if (data.type === 'installer_charge') await assertInstallerRate(data);
    if (data.type === 'print_template') assertPrintTemplate(data);
    if (data.type === 'post_type') assertPostType(data);
    delete data.sortOrder;
    if (isSortable(data.type)) data.sortOrder = await nextSortOrder(ServiceItem, { type: data.type }, itemDefaultSort(data.type));
    const item = await ServiceItem.create(data);
    // Renaming a built-in post type: `options.replaces` is the built-in drawing name it takes over, so items using the old name follow.
    if (data.type === 'post_type' && data.options?.replaces) await cascadeRename('post_type', String(data.options.replaces), String(data.name));
    return {
      id: item._id.toString(),
      name: item.name,
      price: item.price,
      type: item.type,
      imageUrl: item.imageUrl || '',
      publicId: item.publicId || '',
    };
  }

  static async updateServiceItem(id: string, payload: any) {
    const existing = await ServiceItem.findById(id);
    if (!existing) throw new AppError('Item not found.', 404);

    const { hasImageUpdate, imageUrl, publicId } = extractImageFields(payload);
    const data = { ...payload };
    delete data.sortOrder; // only the move arrows change the order
    if (existing.type === 'post_type') assertPostType({ name: data.name ?? existing.name, options: data.options ?? existing.options });
    if (existing.type === 'print_template') {
      assertPrintTemplate({ category: data.category ?? existing.category, imageUrl: hasImageUpdate ? imageUrl : existing.imageUrl, options: data.options ?? existing.options });
    }
    if (data.options && typeof data.options === 'object') {
      data.options = { ...data.options };
      delete data.options.image;
      delete data.options.imageUrl;
      delete data.options.publicId;
      data.options = normaliseItemOptions(String(data.type || existing.type), data.options);
      await applySignTypes(existing.type, data);
    }
    delete data.image;
    if (existing.type === 'trip_charge') packServiceArea(data, existing.options as any);
    if (hasImageUpdate) {
      const nextPublicId = publicId || payload?.options?.publicId || '';
      data.imageUrl = imageUrl;
      data.publicId = nextPublicId;
      await cleanupReplacedAsset(existing.publicId, nextPublicId);
    }

    if (existing.type === 'installer_charge' && (data.options !== undefined || data.price !== undefined)) {
      await assertInstallerRate({ options: data.options ?? existing.options, price: data.price ?? existing.price }, id);
    }
    const item = await ServiceItem.findByIdAndUpdate(id, data, { new: true });
    if (typeof data.name === 'string') await cascadeRename(existing.type, existing.name, data.name);
    return {
      id: item!._id.toString(),
      name: item!.name,
      price: item!.price,
      type: item!.type,
      imageUrl: item!.imageUrl || '',
      publicId: item!.publicId || '',
    };
  }

  /** Move one Printing list row up or down (Sizes, Sign Types, Options, Delivery/Pickup Methods). */
  static async moveServiceItem(type: string, id: string, direction: unknown) {
    if (!isSortable(type)) throw new AppError(`Items of type "${type}" cannot be reordered.`, 400);
    await moveRow(ServiceItem, { type }, itemDefaultSort(type), id, direction);
  }

  static moveMaterial = (id: string, direction: unknown) => moveRow(Material, {}, MATERIAL_DEFAULT_SORT, id, direction);

  static async deleteServiceItem(id: string) {
    const existing = await ServiceItem.findById(id);
    if (existing?.publicId) {
      await CloudinaryService.deleteAsset(existing.publicId);
    }
    await ServiceItem.findByIdAndDelete(id);
    return true;
  }
}

