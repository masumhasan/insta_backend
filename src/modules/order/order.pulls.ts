import { asyncHandler } from '../../utils/asyncHandler';
import { ApiResponse } from '../../utils/apiResponse';
import { pageMeta, pageParams } from '../../utils/paginate';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { OrderService } from './order.service';
import { isWaitingForRemoval } from './order.query';

// A Removal has nothing to pull; finished and weather-delayed jobs leave the list.
const OFF_LIST = ['Installed', 'Removed', 'Completed', 'Cancelled', 'Delayed by Weather'];
const CODE_FIELDS = ['itemBarcode', 'barcode', 'itemId', 'serialNo', 'unitCode'] as const;

const searchText = (o: any) =>
  [o.id, o.address, o.agent, ...o.pullList.flatMap((i: any) => [i.product, i.owner, i.warehouse, i.location, i.shelfLocation, ...CODE_FIELDS.map((f) => i[f])])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

/**
 * GET /orders/pulls?tab=to-pull|ready|all&search=&page=&limit= : one page of the caller's open pull lists.
 * Staff may send `installerEmail` to watch one technician: every open order of theirs that has a pull list.
 * The tab counts cover the whole list, and `scanOrders` (order + item codes only) lets a scan find an order that is on another page.
 */
export const getPulls = asyncHandler(async (req, res) => {
  const user = (req as any).user;
  // Checklists are built on read, so "has a pull list" and the search are applied to the formatted orders, not in the database.
  const rows: any[] = [];
  // Staff only: an installer is already limited to their own orders and must not pick someone else.
  const technician = isStaff(user) ? String(req.query.installerEmail || '') : '';
  const scope = technician ? { installerEmail: technician, status: 'open' } : {};
  for (let page = 1, pages = 1; page <= pages; page++) {
    const result = await OrderService.getOrders({ ...scope, page, limit: 200 }, user);
    rows.push(...result.orders);
    pages = result.meta.totalPages;
  }

  const active = rows.filter((o) => o.pullList?.length && !isWaitingForRemoval(o) && (technician || (o.type !== 'Removal' && !OFF_LIST.includes(o.status))));
  const toPull = active.filter((o) => !o.readyForInstall);
  const ready = active.filter((o) => o.readyForInstall);
  const tab = req.query.tab === 'ready' ? ready : req.query.tab === 'all' ? active : toPull;
  const term = String(req.query.search || '').trim().toLowerCase();
  const visible = term ? tab.filter((o) => searchText(o).includes(term)) : tab;

  const paging = pageParams({ page: req.query.page ?? 1, limit: req.query.limit })!;
  return ApiResponse.success(
    res,
    200,
    'Pull lists retrieved successfully',
    {
      orders: visible.slice(paging.skip, paging.skip + paging.limit),
      counts: { 'to-pull': toPull.length, ready: ready.length, all: active.length },
      scanOrders: visible.map((o) => ({
        _id: o._id,
        id: o.id,
        address: o.address,
        pullList: o.pullList.map((i: any) => Object.fromEntries(CODE_FIELDS.map((f) => [f, i[f]]))),
      })),
    },
    pageMeta(visible.length, paging)
  );
});
