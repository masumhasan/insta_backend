import { Warehouse } from './warehouse.model';
import { AppError } from '../../utils/apiError';

// Until someone ticks "Default warehouse", Madison is the default (the client's main warehouse).
const MADISON = /madison/i;

const formatWarehouse = (w: any, defaultId = '') => ({
  id: w._id.toString(),
  name: w.name,
  location: w.location,
  isDefault: w._id.toString() === defaultId,
  assignedStaff: w.assignedStaff || [],
});

/**
 * Handles warehouse CRUD queries, filtering, and persistence.
 */
export class WarehouseService {
  /** The default warehouse: the flagged one, else the one called Madison, else none. */
  static async getDefaultWarehouse() {
    return (
      (await Warehouse.findOne({ isDefault: true }).lean()) ||
      (await Warehouse.findOne({ name: MADISON }).sort({ createdAt: 1 }).lean())
    );
  }

  /** Name new inventory items are stored under when none is given. */
  static async defaultWarehouseName() {
    return (await this.getDefaultWarehouse())?.name || 'Warehouse-1';
  }

  private static async makeOnlyDefault(id: string) {
    await Warehouse.updateMany({ _id: { $ne: id }, isDefault: true }, { $set: { isDefault: false } });
  }

  static async getWarehouses(query: any = {}) {
    const rawSearch = typeof query.search === 'string'
      ? query.search
      : typeof query.searchTerm === 'string'
        ? query.searchTerm
        : '';
    const search = rawSearch.trim();
    const filter: Record<string, any> = {};
    if (search) {
      const searchRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: searchRegex }, { location: searchRegex }];
    }

    const hasPagination = query.page !== undefined || query.limit !== undefined;
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Number(query.limit) || 10);
    const skip = (page - 1) * limit;

    const dbQuery = Warehouse.find(filter).sort({ createdAt: -1 });
    if (hasPagination) {
      dbQuery.skip(skip).limit(limit);
    }

    const [total, warehouses, def] = await Promise.all([
      Warehouse.countDocuments(filter),
      dbQuery.lean(),
      this.getDefaultWarehouse(),
    ]);
    const defaultId = def?._id.toString() || '';
    // The default warehouse is listed first.
    warehouses.sort((a: any, b: any) => Number(b._id.toString() === defaultId) - Number(a._id.toString() === defaultId));

    return {
      warehouses: warehouses.map((w: any) => formatWarehouse(w, defaultId)),
      meta: {
        page: hasPagination ? page : 1,
        limit: hasPagination ? limit : total || 10,
        total,
        totalPages: hasPagination ? Math.ceil(total / limit) || 1 : 1,
      },
    };
  }

  static async createWarehouse(payload: { name: string; location: string; assignedStaff?: any[]; isDefault?: boolean }) {
    const warehouse = await Warehouse.create({ ...payload, isDefault: payload.isDefault === true });
    if (warehouse.isDefault) await this.makeOnlyDefault(warehouse._id.toString());
    return formatWarehouse(warehouse, warehouse.isDefault ? warehouse._id.toString() : '');
  }

  static async updateWarehouse(id: string, payload: any = {}) {
    const updateData: Record<string, any> = {};
    if (payload.name !== undefined) {
      const name = String(payload.name).trim();
      if (!name) throw new AppError('Warehouse name is required.', 400);
      updateData.name = name;
    }
    if (payload.location !== undefined) {
      const location = String(payload.location).trim();
      if (!location) throw new AppError('Warehouse location is required.', 400);
      updateData.location = location;
    }
    if (Array.isArray(payload.assignedStaff)) {
      updateData.assignedStaff = payload.assignedStaff;
    }

    if (typeof payload.isDefault === 'boolean') updateData.isDefault = payload.isDefault;

    const warehouse = await Warehouse.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true, runValidators: true }
    );
    if (!warehouse) throw new AppError('Warehouse not found.', 404);
    if (warehouse.isDefault) await this.makeOnlyDefault(id);
    return formatWarehouse(warehouse, (await this.getDefaultWarehouse())?._id.toString());
  }

  static async deleteWarehouse(id: string) {
    await Warehouse.findByIdAndDelete(id);
    return true;
  }
}

