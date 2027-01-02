import { routeStatusOf } from './route.status';
import { assertSignCompanyCanEdit, requirePaymentOrInvoiceLater } from './order.lock';
import { assertTechnicianFits } from './order.technician';
import { Order } from './order.model';
import { geocodeAddress } from '../geo/geocode.service';
import { OrderMediaService } from './order.media.service';
import { fieldPhotos, normalizePhotos, propertyPhotoOf } from './order.photos';
import { User } from '../auth/user.model';
import { AppError } from '../../utils/apiError';
import { formatUsDate } from '../../utils/formatUsDate';
import { assertNoBase64 } from '../../utils/imageGuard';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { priceCustomerOrder } from './order.pricing';
import { legacyPostKeys, priceInstallExtras, resolvePostSetups } from './order.postSetups';
import { assertFieldStatusChange, assertStaffStatusChange, WEATHER_DELAY, scheduledStatusFor, normalizeStatus, isFieldUser, nextStatuses, pendingStatusFor, assertDispatchAllowed } from './order.workflow';
import { printItemsOf, printLeft, printStatusLabel, READY_FOR_DELIVERY } from './order.printJob';
import { assertDesignOrderEdit, formatDesignApproval, hasCustomItems, newDesignApproval, notifyDesignRequested } from './order.designApproval';
import { Coupon } from '../catalog/coupon.model';
import { assertDueDate, canRescheduleFor, completedAtOf, computeDaysInField } from './order.dates';
import { getReschedulePolicy } from './order.reschedulePolicy';
import { chargePhotographerFee } from '../invoice/photographerFee';
import { photographerView } from './order.photographerView';
import { assertBusinessDay, assertPrintLeadTime, assertPrintTurnaround } from './order.businessDays';
import { assertPackageQuantity } from '../catalog/catalog.packageQuantity';
import { renewalsForOrder } from './order.renewal';
import { OrderRouteService } from './order.route.service';
import { listOrders, fieldVisibleClause, fieldLastDay, fieldDayStart, WAITING_FOR_REMOVAL } from './order.query';
import { isStripeConfigured } from '../payment/stripe.client';
import { applyMediaReschedule, prepareMediaOrder } from './order.mediaBooking';
import { refundOnCancel, recordCancel, syncCancelInvoice } from './order.cancel';
import { priceOtherServices } from './order.otherServices';
import { assertBillingAllowed } from './order.billing';
import { withPullBarcodes } from './order.pullBarcodes';
import { lockStaffNotes, withChecklists } from './order.checklist';
import { notifyCustomers } from './order.designApproval';
import { withLatestChange } from './order.installs';
import { linkedAgentIds } from '../user/user.links';
import { deductPrepaid, recordOrderDeduction, returnPrepaid } from '../payment/prepaid.service';
import { assertStockAvailable, logOrderMove } from '../inventory/inventory.reserve';
import { runStockCycle } from '../inventory/inventory.cycle';
import { cleanPrintFile, designStyleOf } from './order.customPrint';

/** Money and payment fields: only staff may set or change them after an order exists. */
const MONEY_FIELDS = ['totalAmount', 'price', 'subtotal', 'discountAmount', 'rushFee', 'travelFee', 'taxAmount', 'paymentStatus', 'paymentMethod'];
const REQUESTER_ROLES = ['Agent', 'Assistant', 'Team Lead'];

export interface IGetOrdersQuery {
  type?: string;
  status?: string;
  installerEmail?: string;
  installerName?: string;
  agent?: string;
  /** One account id: that person's orders only (staff profile "View Orders"). */
  agentId?: string;
  address?: string;
  parentAgentId?: string;
  searchQuery?: string;
  date?: string;
  startDate?: string;
  endDate?: string;
  /** order (default) | due | completed: which date startDate/endDate filter on. */
  dateField?: string;
  /** Exact status names, comma separated (dashboard counts). Replaces `status`. */
  statusIn?: string;
  /** orderDate (default) | dueDate | completedDate | route (staff only) */
  sortBy?: string;
  sortDir?: string;
  page?: string | number;
  limit?: string | number;
  /** "1": add the newest change request to each row (`latestChange`), see order.installs.ts. */
  latestChange?: string;
}

/**
 * Grouped status filters (the order list shows these instead of every single status):
 * - open:      everything still to be done (all groups below except completed and cancelled); the list opens on this.
 * - pending:   new orders with no technician yet (Pending / Pending Up / Pending Down, plus print and production steps).
 * - scheduled: a technician is selected and the job is not done yet (Scheduled / Scheduled Up / Scheduled Down).
 * - on_hold:   paused: On Hold, Waiting on Payment, Delayed by Weather.
 * - completed: field work finished (Installed, Removed, Completed) or delivered.
 * - cancelled.
 * "Assigned ..." is the old name of "Scheduled ..." and is still matched for orders saved before the rename.
 */
const DONE = 'installed|removed|completed|delivered|added to inventory';
const STATUS_GROUPS: Record<string, string> = {
  open: `^(?!(${DONE}|cancell?ed)$)`,
  pending: '^(pending( up| down)?|ready to install|in production|quality check|processing|ready|ready for pickup / delivery)$',
  scheduled: '^(scheduled|assigned)( up| down)?$',
  on_hold: '^(on hold|waiting on payment|delayed by weather)$',
  completed: `^(${DONE})$`,
  cancelled: '^cancell?ed$',
  canceled: '^cancell?ed$',
};

const STATUS_FILTER_MAP: Record<string, string> = {
  waiting_payment: 'Waiting on Payment',
  on_hold: 'On Hold',
  pending_up: 'Pending Up',
  scheduled_up: 'Scheduled Up',
  assigned_up: 'Assigned Up',
  installed: 'Installed',
  cancelled: 'Cancelled',
  canceled: 'Canceled',
  pending_down: 'Pending Down',
  scheduled_down: 'Scheduled Down',
  assigned_down: 'Assigned Down',
  removed: 'Removed',
  in_production: 'In Production',
  ready_to_install: 'Ready to Install',
  added_inventory: 'Added to Inventory',
  out_for_delivery: 'Out for Delivery',
  pending: 'Pending',
  scheduled: 'Scheduled',
  assigned: 'Assigned',
  completed: 'Completed',
  processing: 'Processing',
  ready: 'Ready',
  quality_check: 'Quality Check',
  delivered: 'Delivered',
};

const TYPE_ALIASES: Record<string, string> = {
  Change: 'Sign Change',
  change: 'Sign Change',
  'new-sign-install': 'Installation',
  'custom-print-order': 'Sign Printing',
  'custom-order': 'Sign Printing',
  'template-place-order': 'Sign Printing',
  'for-sale-directionals': 'For Sale Directionals',
  Directionals: 'For Sale Directionals',
  'open-house-services': 'Open House Services',
  'Open House': 'Open House Services',
  'sign-removal': 'Removal',
  'order-sign-removal': 'Removal',
  'change-panel-rider': 'Sign Change',
  'other-order-service': 'Other Services',
  media: 'Media Services',
};

/**
 * Who an order belongs to. Agents, assistants and team leads cannot pick another person: the order is theirs.
 * The exceptions: a Team Lead ordering for an active agent (the "Order For Agent" action), and an Assistant ordering
 * for one of the agents/offices the sign company linked them to (an assistant may work for several).
 * Staff and warehouse managers keep choosing the agent on the form.
 */
const enforceOrderOwner = async (payload: any, currentUser?: any) => {
  if (!currentUser || !REQUESTER_ROLES.includes(currentUser.role)) return payload;
  const self = String(currentUser._id);
  const forOther = ['Team Lead', 'Assistant'].includes(currentUser.role) && payload.agentId && String(payload.agentId) !== self;
  if (!forOther) {
    return { ...payload, agentId: self, agent: currentUser.name, parentAgentId: currentUser.parentAgentId || '' };
  }
  if (!/^[0-9a-fA-F]{24}$/.test(String(payload.agentId))) throw new AppError('Choose a valid agent.', 400);
  const target: any = await User.findById(payload.agentId).select('name role status parentAgentId').lean();
  const inactive = !target || ['blocked', 'rejected', 'pending_approval', 'pending'].includes(target.status);
  if (currentUser.role === 'Assistant') {
    // The picker only lists the linked accounts; the server holds the same line.
    if (inactive || !linkedAgentIds(currentUser).includes(String(target._id))) throw new AppError('You can only order for the agents or offices you are linked to.', 403);
    return { ...payload, agentId: String(target._id), agent: target.name, parentAgentId: String(target._id) };
  }
  if (inactive || target.role !== 'Agent') {
    throw new AppError('Team leads can only place orders for an active agent.', 403);
  }
  return { ...payload, agentId: String(target._id), agent: target.name, parentAgentId: target.parentAgentId || '' };
};

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A removal order moves the install it removes along automatically: placing the removal puts an "Installed" sign
 * into "Pending Down", and marking the removal "Removed" (or "Completed") marks the install "Removed".
 */
export const syncInstallFromRemoval = async (removal: any, deleted = false) => {
  if (removal?.type !== 'Removal') return;
  const ref = String(removal.specifications?.existingOrderId || removal.specifications?.existingOrderNumber || '');
  if (!ref) return;
  const install = await Order.findOne({
    type: { $in: ['Installation', 'For Sale Directionals', 'Open House Services'] },
    $or: [{ _id: /^[0-9a-fA-F]{24}$/.test(ref) ? ref : null }, { orderNumber: ref }],
  });
  if (!install) return;
  // A cancelled (or deleted) removal puts the sign back to Installed, unless another removal for it is still open.
  if (deleted || /^cancell?ed$/i.test(removal.status)) {
    if (!/^(Pending|Scheduled|Assigned) Down$/.test(install.status)) return;
    const refs = [String(install._id), String(install.orderNumber || '')].filter(Boolean);
    const open = await Order.exists({
      type: 'Removal',
      _id: { $ne: removal._id },
      status: { $nin: ['Cancelled', 'Canceled', 'cancelled', 'Removed', 'Completed'] },
      $or: [{ 'specifications.existingOrderId': { $in: refs } }, { 'specifications.existingOrderNumber': { $in: refs } }],
    });
    if (!open) { install.status = 'Installed'; await install.save(); }
    return;
  }
  const next = ['Removed', 'Completed'].includes(removal.status) ? 'Removed' : install.status === 'Installed' ? 'Pending Down' : '';
  if (next && install.status !== next) {
    install.status = next;
    await install.save();
  }
};

const formatCurrencyPrice = (rawPrice: any, totalAmount?: any): string => {
  const numericFromPrice = Number(String(rawPrice ?? '').replace(/[^0-9.-]/g, ''));
  if (typeof rawPrice === 'string' && rawPrice.trim().startsWith('$') && Number.isFinite(numericFromPrice)) {
    return `$${numericFromPrice.toFixed(2)}`;
  }
  if (Number.isFinite(numericFromPrice) && String(rawPrice ?? '').trim() !== '') {
    return `$${numericFromPrice.toFixed(2)}`;
  }
  const n = Number(totalAmount);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : '$0.00';
};

const formatOrder = (o: any) => ({
  id: o.orderNumber || o._id.toString(),
  _id: o._id.toString(),
  type: o.type || 'Installation',
  address: o.address || '',
  agent: o.agent || '',
  agentId: o.agentId || '',
  orderDate: o.orderDate || '',
  dueDate: o.dueDate || 'Standard',
  daysInField: computeDaysInField(o),
  price: formatCurrencyPrice(o.price, o.totalAmount),
  subtotal: Number(o.subtotal) || 0,
  discountAmount: Number(o.discountAmount) || 0,
  rushFee: Number(o.rushFee) || 0,
  travelFee: Number(o.travelFee) || 0,
  taxAmount: Number(o.taxAmount) || 0,
  totalAmount: Number(o.totalAmount) || Number(String(o.price || '').replace(/[^0-9.-]/g, '')) || 0,
  paymentMethod: o.paymentMethod || 'credit_card',
  paymentStatus: o.paymentStatus || 'Paid',
  poNumber: o.poNumber || '',
  appointmentTime: o.appointmentTime || '',
  onsiteDuration: o.onsiteDuration || 60,
  notes: o.notes || '',
  status: normalizeStatus(o.status) || 'Pending Up', // legacy "Assigned ..." reads as Scheduled
  installerName: o.installerName || '',
  installerEmail: o.installerEmail || '',
  routeStatus: routeStatusOf(o),
  installerId: o.installerId || '',
  // Proof photos only; the customer's property overview photo is sent separately for the Order Info tab.
  photos: fieldPhotos(o),
  propertyPhoto: propertyPhotoOf(o),
  pullList: Array.isArray(o.pullList) ? o.pullList : [],
  readyForInstall: !!o.pullReadyAt,
  readyForInstallAt: o.pullReadyAt ? new Date(o.pullReadyAt).toISOString() : '',
  readyForInstallBy: o.pullReadyBy || '',
  installedAt: o.installedAt ? new Date(o.installedAt).toISOString() : '',
  removedAt: o.removedAt ? new Date(o.removedAt).toISOString() : '',
  completedAt: completedAtOf(o)?.toISOString() || '',
  missingItems: Array.isArray(o.missingItems) ? o.missingItems : [],
  dueDateRequest: o.dueDateRequest || { status: 'none' },
  cancelRequest: o.cancelRequest?.status === 'requested' ? o.cancelRequest : null,
  cancelFee: o.cancelFee || null,
  paymentOverride: o.paymentOverride ? { ...o.paymentOverride, at: new Date(o.paymentOverride.at).toISOString() } : null,
  specifications: o.specifications || {},
  refunds: Array.isArray(o.refunds) ? o.refunds : [],
  extraCharges: Array.isArray(o.extraCharges) ? o.extraCharges : [],
  amountSettled: Number(o.amountSettled) || 0,
  designApproval: formatDesignApproval(o.designApproval),
  printItems: printItemsOf(o),
  statusLabel: printStatusLabel(o),
  createdAt: o.createdAt ? new Date(o.createdAt).toISOString() : undefined,
});

const resolveLinkedAgentNames = async (ids: string[]): Promise<string[]> =>
  ids.length ? ((await User.find({ _id: { $in: ids } }).select('name').lean()) as any[]).map((u) => u.name).filter(Boolean) : [];

// Profile pictures of the agents on a page of orders, one query. Orders without a valid agentId keep the placeholder.
const agentImageMap = async (orders: any[]) => {
  const ids = [...new Set(orders.map((o) => String(o.agentId || '')).filter((id) => /^[0-9a-fA-F]{24}$/.test(id)))];
  const users: any[] = ids.length ? await User.find({ _id: { $in: ids } }).select('imageUrl').lean() : [];
  return new Map(users.map((u) => [String(u._id), u.imageUrl || '']));
};

export const buildScopeClause = async (currentUser?: any) => {
  if (!currentUser?.role) return null;
  if (['Installer', 'Photographer'].includes(currentUser.role)) {
    return {
      $or: [
        { installerEmail: currentUser.email?.toLowerCase() },
        { installerId: currentUser._id?.toString() },
      ],
    };
  }
  if (currentUser.role === 'Agent' || currentUser.role === 'Team Lead') {
    return { $or: [{ agentId: currentUser._id?.toString() }, { agent: currentUser.name }] };
  }
  if (currentUser.role === 'Assistant') {
    const ids = linkedAgentIds(currentUser);
    const targetAgents = ids.length ? ids : [currentUser._id?.toString()];
    const names = await resolveLinkedAgentNames(ids);
    return {
      $or: [
        { agentId: { $in: targetAgents } },
        { parentAgentId: { $in: targetAgents } },
        ...(names.length ? [{ agent: { $in: names } }] : []),
      ],
    };
  }
  return null;
};

export const isOrderVisibleToUser = async (order: any, currentUser?: any): Promise<boolean> => {
  if (!currentUser?.role) return true;
  if (['Admin', 'Sign company', 'Warehouse manager', 'Office Manager'].includes(currentUser.role)) {
    return true;
  }
  if (['Installer', 'Photographer'].includes(currentUser.role)) {
    return (
      order.installerEmail?.toLowerCase() === currentUser.email?.toLowerCase() ||
      (order.installerId && order.installerId === currentUser._id?.toString())
    );
  }
  if (currentUser.role === 'Agent' || currentUser.role === 'Team Lead') {
    return (
      order.agentId === currentUser._id?.toString() ||
      order.agent?.toLowerCase() === currentUser.name?.toLowerCase()
    );
  }
  if (currentUser.role === 'Assistant') {
    const ids = linkedAgentIds(currentUser);
    const targetAgents = ids.length ? ids : [currentUser._id?.toString()];
    const names = (await resolveLinkedAgentNames(ids)).map((n) => n.toLowerCase());
    return (
      targetAgents.includes(order.agentId) ||
      targetAgents.includes(order.parentAgentId) ||
      Boolean(order.agent && names.includes(order.agent.toLowerCase()))
    );
  }
  return false;
};

export class OrderService {
  static async getOrders(query: IGetOrdersQuery, currentUser?: any) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const filter: any = {};
    const andClauses: any[] = [];

    if (query.type && query.type !== 'all' && query.type !== 'All') {
      const canonicalType = TYPE_ALIASES[query.type] || query.type;
      filter.type = { $regex: `^${escapeRegex(canonicalType)}$`, $options: 'i' };
    }

    if (query.status && query.status !== 'all') {
      const key = String(query.status).trim().toLowerCase();
      const canonical = STATUS_FILTER_MAP[key] || String(query.status).replace(/_/g, ' ').trim();
      filter.status = { $regex: STATUS_GROUPS[key] || `^${escapeRegex(canonical)}$`, $options: 'i' };
    }

    if (query.statusIn) {
      filter.status = { $regex: `^(${String(query.statusIn).split(',').map((s) => escapeRegex(s.trim())).join('|')})$`, $options: 'i' };
    }

    if (query.installerEmail === 'unassigned') {
      filter.installerName = { $in: ['', null] };
    } else if (query.installerEmail) {
      filter.installerEmail = String(query.installerEmail).toLowerCase();
    }

    if (query.installerName && query.installerName !== 'all') {
      filter.installerName = { $regex: escapeRegex(query.installerName.trim()), $options: 'i' };
    }

    if (query.agent) {
      filter.agent = { $regex: escapeRegex(query.agent.trim()), $options: 'i' };
    }

    // One person's orders only (profile "View Orders"): by account id, plus older rows that only stored the exact name.
    if (query.agentId && /^[0-9a-fA-F]{24}$/.test(String(query.agentId))) {
      const owner: any = await User.findById(query.agentId).select('name').lean();
      andClauses.push({
        $or: [
          { agentId: String(query.agentId) },
          ...(owner?.name ? [{ agentId: { $in: ['', null] }, agent: { $regex: `^${escapeRegex(owner.name.trim())}$`, $options: 'i' } }] : []),
        ],
      });
    }

    if (query.address && String(query.address).trim()) {
      filter.address = { $regex: escapeRegex(String(query.address).trim()), $options: 'i' };
    }

    const scopeClause = await buildScopeClause(currentUser);
    if (scopeClause) andClauses.push(scopeClause);

    if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(query.date.trim())) {
      const [y, m, d] = query.date.trim().split('-');
      const dmy = `${d}/${m}/${y}`;
      const mdy = `${m}/${d}/${y}`;
      const dayStart = new Date(`${query.date.trim()}T00:00:00.000Z`);
      const dayEnd = new Date(`${query.date.trim()}T23:59:59.999Z`);
      andClauses.push({
        $or: [
          { orderDate: { $in: [dmy, mdy, query.date.trim()] } },
          { dueDate: { $in: [dmy, mdy, query.date.trim()] } },
          { createdAt: { $gte: dayStart, $lte: dayEnd } },
        ],
      });
    }

    if (query.searchQuery && query.searchQuery.trim() !== '') {
      const term = escapeRegex(query.searchQuery.trim());
      andClauses.push({
        $or: [
          { orderNumber: { $regex: term, $options: 'i' } },
          { address: { $regex: term, $options: 'i' } },
          { agent: { $regex: term, $options: 'i' } },
          { installerName: { $regex: term, $options: 'i' } },
        ],
      });
    }

    if (andClauses.length > 0) {
      filter.$and = andClauses;
    }

    // Sorting and the startDate/endDate range (on the order, due or completed date) live in order.query.ts.
    const reschedulePolicy = await getReschedulePolicy();
    const fieldWindow = ['Installer', 'Photographer'].includes(currentUser?.role) ? fieldVisibleClause(fieldLastDay(reschedulePolicy.timezone), fieldDayStart(reschedulePolicy.timezone)) : null;
    let sequence = query.sortBy === 'route' && isStaff(currentUser) ? await OrderRouteService.routeSequence(query.installerName || 'all') : null;
    // A technician's own list follows the route the Sign Company saved for them; orders not on it come after, newest first.
    if (fieldWindow && !query.sortBy) sequence = await OrderRouteService.savedSequence(currentUser.email);
    // The dispatch board (sorted by route) is a technician work list too, so it drops installs waiting for their removal.
    const workList = fieldWindow || (sequence ? { $nor: [WAITING_FOR_REMOVAL] } : null);
    const { orders, total } = await listOrders(filter, query.date ? { ...query, startDate: '', endDate: '' } : query, skip, limit, workList, sequence);

    const formatted = await withPullBarcodes(await withChecklists(orders.map((o: any) => formatOrder(o))));
    const agentImages = await agentImageMap(orders);
    const rows: any[] = await photographerView(orders.map((o: any, i: number) => ({ ...formatted[i], agentImage: agentImages.get(String(o.agentId)) || '', nextStatuses: nextStatuses(o, currentUser), canReschedule: canRescheduleFor(o, currentUser, reschedulePolicy) })), currentUser);
    return {
      orders: query.latestChange === '1' ? await withLatestChange(rows) : rows,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  static async getOrderById(id: string, currentUser?: any) {
    const order = await Order.findOne({
      $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }],
    }).lean();

    if (!order) throw new AppError('Order not found.', 404);
    if (!(await isOrderVisibleToUser(order, currentUser))) {
      throw new AppError('Access forbidden for this order.', 403);
    }
    const [one] = await photographerView([{
      ...(await withPullBarcodes(await withChecklists([formatOrder(order)])))[0],
      nextStatuses: nextStatuses(order, currentUser),
      canReschedule: canRescheduleFor(order, currentUser, await getReschedulePolicy()),
      renewals: await renewalsForOrder(order),
      ...(isStaff(currentUser) ? { renewalCharges: (order as any).renewalCharges || [] } : {}),
    }], currentUser);
    return one;
  }

  static async createOrder(rawPayload: any, currentUser?: any) {
    const payload = await enforceOrderOwner(rawPayload, currentUser);
    // Admin and Sign company place orders on behalf of a customer, so the agent or office is never optional.
    if (['Admin', 'Sign company'].includes(currentUser?.role) && !String(payload.agentId || '').trim()) throw new AppError('Choose the agent or office this order is for.', 400);
    assertDueDate(rawPayload?.dueDate);
    if (!isStaff(currentUser)) await assertBusinessDay(payload.dueDate);
    let orderNumber = payload.orderNumber || payload.id;
    if (!orderNumber || !String(orderNumber).startsWith('#')) {
      let isUnique = false;
      let candidate = '';
      const latestOrder = await Order.findOne({ orderNumber: /^#\d+$/ }).sort({ createdAt: -1 }).lean();
      let nextNum = 8000;
      if (latestOrder && latestOrder.orderNumber) {
        const numPart = parseInt(latestOrder.orderNumber.replace('#', ''), 10);
        if (!isNaN(numPart)) nextNum = Math.max(nextNum, numPart);
      }
      const count = await Order.countDocuments();
      nextNum = Math.max(nextNum, 8000 + count) + 1;
      while (!isUnique) {
        candidate = `#${nextNum}`;
        const existing = await Order.findOne({ orderNumber: candidate }).lean();
        if (!existing) {
          isUnique = true;
        } else {
          nextNum++;
        }
      }
      orderNumber = candidate;
    }

    const pullList = Array.isArray(payload.pullList)
      ? payload.pullList.map((item: any) => {
          assertNoBase64(item?.imageUrl || item?.image, 'pullList.imageUrl');
          return isStaff(currentUser) ? item : { ...item, staffNote: '' };
        })
      : [];

    const hasExplicitTotal =
      payload.totalAmount !== undefined && payload.totalAmount !== '' && Number.isFinite(Number(payload.totalAmount));
    const parsedFromPrice = Number(String(payload.price || '').replace(/[^0-9.-]/g, ''));
    const hasPrice = Number.isFinite(parsedFromPrice) && String(payload.price || '').trim() !== '';
    const paymentMethod = payload.paymentMethod === 'invoice' ? 'invoice' : payload.paymentMethod || 'credit_card';
    const staffOrder = isStaff(currentUser);
    // New Sign Install with 1–3 post setups: each post is checked against inventory and priced here (its own
    // install fee + its panel/riders). For customers the subtotal is rebuilt from the setups, lockbox and add-ons.
    const specsIn = payload.specifications && typeof payload.specifications === 'object' ? payload.specifications : {};
    if (specsIn.templateImage && Array.isArray(specsIn.lines)) Object.assign(specsIn, designStyleOf(specsIn)); // Template print: validate font / style / colour
    if (specsIn.printFile) specsIn.printFile = cleanPrintFile(specsIn.printFile); // the customer's uploaded print file: Cloudinary link only
    if (specsIn.postSetups !== undefined) {
      // Only a new install is priced from its posts; a Removal just carries the layout of the sign being taken down.
      const installing = (TYPE_ALIASES[payload.type] || payload.type || 'Installation') === 'Installation';
      const { setups, subtotal: postsSubtotal } = await resolvePostSetups(specsIn.postSetups, currentUser, installing);
      payload.specifications = { ...specsIn, postSetups: setups, ...legacyPostKeys(setups) };
      if (installing && !staffOrder) payload.subtotal = Number((postsSubtotal + (await priceInstallExtras(specsIn, currentUser))).toFixed(2));
    }
    // Media Services from the order form: priced and timed from the catalog, appointment re-checked (no double booking).
    if ((TYPE_ALIASES[payload.type] || payload.type) === 'Media Services' && specsIn.media) {
      const mediaSubtotal = await prepareMediaOrder(payload, currentUser);
      if (!staffOrder) payload.subtotal = mediaSubtotal;
    }
    // Other Services from the order form: each ticked service is an "Other Services" add-on, priced from the catalog.
    if ((TYPE_ALIASES[payload.type] || payload.type) === 'Other Services' && Array.isArray(specsIn.services) && specsIn.services.length) {
      const other = await priceOtherServices(specsIn.services, currentUser);
      payload.specifications = { ...(payload.specifications || specsIn), services: other.services };
      if (!staffOrder) payload.subtotal = other.subtotal;
    }
    // Printed pieces take the sign company's print lead time: no due date inside it (customers only).
    const printJob = (TYPE_ALIASES[payload.type] || payload.type) === 'Sign Printing';
    if (!staffOrder && (printJob || hasCustomItems(payload.specifications))) {
      await assertPrintLeadTime(payload.dueDate);
      await assertPrintTurnaround(payload, printJob);
    }
    // Customer orders are priced on the server (fees, tax and coupon come from settings and the coupon table).
    // Staff may enter a custom total, but it must still be present and valid.
    const priced = staffOrder ? null : await priceCustomerOrder(payload, paymentMethod, TYPE_ALIASES[payload.type] || payload.type || 'Installation', { user: currentUser, specs: payload.specifications });
    if (staffOrder && !hasExplicitTotal && !hasPrice) throw new AppError('Order total is required.', 400);
    const numericTotal = priced ? priced.totalAmount : hasExplicitTotal ? Number(payload.totalAmount) : parsedFromPrice;
    if (!(numericTotal >= 0)) throw new AppError('Order total must be zero or more.', 400);
    if (!String(payload.address || '').trim()) throw new AppError('Address is required.', 400);
    // Prepaid / Invoice Later are only for customers the sign company activated (see order.billing.ts).
    const prepaidAccountId = await assertBillingAllowed(paymentMethod, payload, currentUser, TYPE_ALIASES[payload.type] || payload.type);

    let resolvedParentAgentId = payload.parentAgentId || currentUser?.parentAgentId || '';
    if (payload.agentId && !resolvedParentAgentId && /^[0-9a-fA-F]{24}$/.test(String(payload.agentId))) {
      const targetUser = await User.findById(payload.agentId).select('parentAgentId').lean();
      if (targetUser?.parentAgentId) {
        resolvedParentAgentId = targetUser.parentAgentId.toString();
      }
    }

    let resolvedAgentName = payload.agent || currentUser?.name || 'Agent';
    if (
      payload.agentId &&
      (!payload.agent || ['Agent', 'Admin Order', 'Sign Company Order'].includes(payload.agent)) &&
      /^[0-9a-fA-F]{24}$/.test(String(payload.agentId))
    ) {
      const targetUser = await User.findById(payload.agentId).select('name').lean();
      if (targetUser?.name) {
        resolvedAgentName = targetUser.name;
      }
    }

    // A technician is required before an order can be Scheduled (any order type).
    if (/^(scheduled|assigned)/i.test(String(payload.status || '')) && !String(payload.installerName || '').trim()) {
      throw new AppError('Select a technician to schedule this order.', 400);
    }

    // Custom printed pieces wait for the customer's design approval (order.designApproval.ts); no dispatch before that.
    const designApproval = hasCustomItems(payload.specifications) ? newDesignApproval(currentUser) : undefined;
    if (designApproval && (String(payload.installerName || '').trim() || /^(assigned|scheduled)/i.test(String(payload.status || '')))) {
      throw new AppError('An order with custom pieces cannot get an installer until its design is approved and it is Ready to Install.', 409);
    }

    // Open orders already hold their stock, so back-to-back orders cannot ask for more than is left (inventory.reserve.ts).
    await assertStockAvailable({ type: TYPE_ALIASES[payload.type] || payload.type || 'Installation', specifications: payload.specifications });
    if (['For Sale Directionals', 'Open House Services'].includes(TYPE_ALIASES[payload.type] || payload.type)) await assertPackageQuantity(payload.specifications);

    // Geocode the address up front (best effort, short timeout) so the stop can be pinned on the routing map.
    let geoSpecs: Record<string, any> = {};
    const incomingSpecs = payload.specifications || {};
    if (typeof incomingSpecs.lat !== 'number' && (payload.address || '').trim()) {
      const g = await Promise.race([
        geocodeAddress(String(payload.address)),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]).catch(() => null);
      if (g) geoSpecs = { lat: g.lat, lng: g.lng, geoPrecision: g.precision, geoFor: String(payload.address) };
    }

    // Prepaid: the total is taken from the balance in one atomic step right before the order is saved (not for a hold).
    const paidFromBalance = prepaidAccountId && !/^on hold$/i.test(String(payload.status || ''));
    const balanceAfterCents = paidFromBalance ? await deductPrepaid(prepaidAccountId, numericTotal) : 0;
    const order = await Order.create({
      orderNumber,
      type: TYPE_ALIASES[payload.type] || payload.type || 'Installation',
      address: String(payload.address).trim(),
      agent: resolvedAgentName,
      agentId: payload.agentId || currentUser?._id?.toString(),
      parentAgentId: resolvedParentAgentId,
      orderDate: payload.orderDate || new Date().toLocaleDateString('en-GB'),
      dueDate: payload.dueDate || 'Standard',
      price: formatCurrencyPrice(priced ? undefined : payload.price, numericTotal),
      totalAmount: numericTotal,
      subtotal: priced ? priced.subtotal : payload.subtotal !== undefined ? Number(payload.subtotal) : numericTotal,
      discountAmount: priced ? priced.discountAmount : Number(payload.discountAmount) || 0,
      rushFee: priced ? priced.rushFee : Number(payload.rushFee) || 0,
      travelFee: priced ? priced.travelFee : Number(payload.travelFee) || 0,
      taxAmount: priced ? priced.taxAmount : Number(payload.taxAmount) || 0,
      paymentMethod,
      // Customers cannot mark their own order paid. With Stripe on, card orders stay Unpaid until POST /payments/orders/:id/charge succeeds;
      // without Stripe keys the old behaviour stays (card orders recorded as Paid). Invoice orders stay Unpaid.
      // A $0.00 order (for example a removal with no fee) has nothing to collect.
      paymentStatus: (numericTotal <= 0 && 'Paid') || (paymentMethod === 'prepaid' && (paidFromBalance ? 'Paid' : 'Unpaid')) || (staffOrder && payload.paymentStatus) || (paymentMethod === 'invoice' || isStripeConfigured() ? 'Unpaid' : 'Paid'),
      poNumber: payload.poNumber || '',
      appointmentTime: payload.appointmentTime || '',
      onsiteDuration: Number(payload.onsiteDuration) || 60,
      notes: String(payload.notes || '').trim(),
      // A plain "pending" from the order forms becomes the queue status for this type (see order.workflow.ts).
      status:
        !payload.status || /^pending( up| down)?$/i.test(String(payload.status))
          ? pendingStatusFor(TYPE_ALIASES[payload.type] || payload.type || 'Installation')
          : payload.status,
      installerName: payload.installerName || '',
      installerEmail: payload.installerEmail || '',
      installerId: payload.installerId || '',
      photos: normalizePhotos(payload.photos || (payload.imageUrl ? [{ imageUrl: payload.imageUrl, publicId: payload.publicId || '' }] : [])).map((p) => ({ ...p, source: 'order' as const })),
      // The Checklist tab is built from what was ordered (order.checklist.ts), so every duty is on the order from the start.
      pullList: (await withChecklists([{ type: TYPE_ALIASES[payload.type] || payload.type || 'Installation', specifications: payload.specifications, pullList }]))[0].pullList as any,
      specifications: { ...(payload.specifications || {}), ...geoSpecs, ...(priced?.autoDiscount ? { autoDiscount: priced.autoDiscount } : {}) },
      // The customer who placed it pays for it with their saved cards (see modules/payment).
      ...(staffOrder || !currentUser?._id ? {} : { payment: { payerId: String(currentUser._id) } }),
      ...(paidFromBalance ? { payment: { ...(staffOrder || !currentUser?._id ? {} : { payerId: String(currentUser._id) }), prepaid: { accountId: prepaidAccountId, amount: numericTotal, balanceAfter: balanceAfterCents / 100 }, paidAt: new Date() } } : {}),
      ...(designApproval ? { designApproval } : {}),
    }).catch(async (err) => {
      if (paidFromBalance) await returnPrepaid(prepaidAccountId, numericTotal);
      throw err;
    });
    if (paidFromBalance) await recordOrderDeduction(prepaidAccountId, numericTotal, balanceAfterCents, order.orderNumber, currentUser?.name || 'Customer').catch(() => undefined);

    await logOrderMove(order, 'Reserved', 'reserved for this order');
    await syncInstallFromRemoval(order);
    if (designApproval) await notifyDesignRequested(order, currentUser?.name);

    if (priced && priced.discountAmount > 0 && payload.couponCode) {
      await Coupon.updateOne({ code: String(payload.couponCode).trim().toUpperCase() }, { $inc: { usageCount: 1 } });
    }

    if (order.type === 'Media Services' || payload.qcTasks?.length) {
      const { OpsService } = await import('../ops/ops.service');
      await OpsService.spawnTasksForMediaOrder(order, payload.qcTasks);
    }

    const { ClientInvoiceService } = await import('../invoice/clientInvoice.service');
    await ClientInvoiceService.syncFromOrder(order);

    const { NotificationService } = await import('../notification/notification.service');
    await NotificationService.safeNotify({
      recipientRole: 'Sign company',
      title: `New Order Placed (${order.orderNumber})`,
      message: `${order.type} at ${order.address} for ${order.agent} (${order.price}).`,
      type: 'order',
      referenceId: order.orderNumber,
      createdBy: order.agent || 'Agent',
    });

    return { id: order.orderNumber, _id: order._id.toString(), status: order.status };
  }

  static async updateOrder(id: string, payload: any, currentUser?: any, viaAdmin?: unknown) {
    const order = await Order.findOne({
      $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }],
    });
    if (!order) throw new AppError('Order not found.', 404);
    if (!(await isOrderVisibleToUser(order, currentUser))) {
      throw new AppError('Access forbidden for updating this order.', 403);
    }

    if (isFieldUser(currentUser)) {
      // Installers and photographers only move an order along its field workflow (see order.workflow.ts).
      const note = assertFieldStatusChange(order, payload);
      const stamp = formatUsDate(new Date());
      if (note) order.notes = [order.notes, `[${stamp}] ${payload.status}: ${note}`].filter(Boolean).join('\n');
      payload = { status: payload.status };
    } else if (currentUser?.role === 'Warehouse manager') {
      throw new AppError('The warehouse can view orders but not change them.', 403);
    } else if (isStaff(currentUser)) {
      const note = assertStaffStatusChange(order, payload);
      if (note) order.notes = [order.notes, `[${formatUsDate(new Date())}] Completed by ${currentUser?.name || 'staff'}: ${note}`].filter(Boolean).join('\n');
      await applyMediaReschedule(order, payload);
    } else {
      payload = { ...payload };
      // Ignored (not rejected) so full-object edit forms keep working.
      for (const k of [...MONEY_FIELDS, 'installerName', 'installerEmail', 'installerId']) delete payload[k];
      if (REQUESTER_ROLES.includes(currentUser?.role) && payload.status) {
        throw new AppError('You cannot cancel or change the status of an order yourself. Use Request Cancellation and the sign company will take care of it.', 403);
      }
    }

    // Installed / Completed: the Sign Company can no longer change the address, technician or due date.
    if (payload.address && payload.address !== order.address) assertSignCompanyCanEdit(order, currentUser, viaAdmin, 'address');
    if ((payload.installerName !== undefined && payload.installerName !== order.installerName) || (payload.installerId !== undefined && payload.installerId !== order.installerId)) assertSignCompanyCanEdit(order, currentUser, viaAdmin, 'technician');
    if (payload.dueDate && payload.dueDate !== order.dueDate) assertSignCompanyCanEdit(order, currentUser, viaAdmin, 'due date');
    assertDesignOrderEdit(order, payload);
    if (payload.installerId || payload.installerEmail) await assertTechnicianFits(order.type, { id: payload.installerId, email: payload.installerEmail });
    const prevStatus = order.status;
    if (payload.status) order.status = payload.status;
    if (payload.installerName !== undefined) order.installerName = payload.installerName;
    if (payload.installerEmail !== undefined) order.installerEmail = payload.installerEmail;
    if (payload.installerId !== undefined) order.installerId = payload.installerId;
    if (payload.dueDate) order.dueDate = payload.dueDate;
    if (payload.totalAmount !== undefined && Number.isFinite(Number(payload.totalAmount))) {
      order.totalAmount = Number(payload.totalAmount);
      if (!payload.price) order.price = formatCurrencyPrice(undefined, order.totalAmount);
    }
    if (payload.price) order.price = formatCurrencyPrice(payload.price, order.totalAmount);
    if (payload.address) {
      if (payload.address !== order.address && order.specifications) {
        // The old pin no longer matches: drop coordinates so the next route plan re-geocodes the new address.
        const { lat: _lat, lng: _lng, geoPrecision: _gp, geoFor: _gf, ...rest } = order.specifications as any;
        order.specifications = rest;
      }
      order.address = payload.address;
    }
    if (payload.agent) order.agent = payload.agent;
    if (payload.paymentStatus) order.paymentStatus = payload.paymentStatus;
    if (payload.paymentMethod) order.paymentMethod = payload.paymentMethod;
    if (payload.appointmentTime !== undefined) order.appointmentTime = payload.appointmentTime;
    if (payload.onsiteDuration !== undefined && Number.isFinite(Number(payload.onsiteDuration))) {
      order.onsiteDuration = Number(payload.onsiteDuration);
    }
    if (payload.notes !== undefined) order.notes = String(payload.notes || '').trim();
    if (Array.isArray(payload.pullList)) order.pullList = isStaff(currentUser) ? payload.pullList : lockStaffNotes(payload.pullList, order.pullList as any[]);
    if (Array.isArray(payload.missingItems)) order.missingItems = payload.missingItems;
    if (payload.specifications && typeof payload.specifications === 'object') {
      order.specifications = { ...(order.specifications || {}), ...payload.specifications };
    }

    // Staff cancelling a paid order refund the customer (minus an optional cancellation fee) before the cancel is saved (order.cancel.ts).
    const cancelling = isStaff(currentUser) && /^cancell?ed$/i.test(String(payload.status || '')) && !/^cancell?ed$/i.test(String(prevStatus || ''));
    if (cancelling) await chargePhotographerFee(order, 'cancel');
    const cancellation = cancelling ? await refundOnCancel(order, { type: payload.cancellationFeeType, value: payload.cancellationFee }, currentUser?.name || 'Staff') : undefined;
    if (cancellation) recordCancel(order, cancellation, currentUser?.name || 'staff', formatUsDate(new Date()));
    await order.save();
    if (cancellation) await syncCancelInvoice(order);
    if (payload.status && payload.status !== prevStatus) await syncInstallFromRemoval(order);
    if (payload.status && payload.status !== prevStatus) {
      if (/^cancell?ed$/i.test(order.status)) { if (!/^(installed|removed|completed)$/i.test(String(prevStatus))) await logOrderMove(order, 'Released', 'order cancelled, back in available stock'); }
      else await runStockCycle(order); // stock leaves / returns to the warehouse as the order moves (inventory.cycle.ts)
    }
    // A finished field step earns the installer their per-service payout (Settings > Installer Charge).
    if (payload.status && payload.status !== prevStatus && ['Installed', 'Removed', 'Completed'].includes(order.status)) {
      const { recordTechnicianPayout } = await import('../invoice/technicianPayout.service');
      await recordTechnicianPayout(order.toObject());
    }
    if (payload.status && payload.status !== prevStatus) {
      const { NotificationService } = await import('../notification/notification.service');
      await NotificationService.safeNotify({
        recipientRole: 'Sign company',
        title: `Order Status Updated (${order.orderNumber})`,
        message: `${order.type} at ${order.address} changed from ${prevStatus} to ${order.status}.`,
        type: 'order',
        referenceId: order.orderNumber,
      });
      // The customer hears about their own order; a technician hears when their job is called off.
      if (order.status !== WEATHER_DELAY) await notifyCustomers(order, `Order ${order.status} (${order.orderNumber})`, `${order.type} at ${order.address} is now ${order.status}.`, currentUser?.name, 'order');
      if (/^cancell?ed$/i.test(order.status) && order.installerEmail) {
        await NotificationService.safeNotify({ recipientUserId: order.installerId || '', recipientEmail: order.installerEmail, recipientRole: 'Installer', title: `Job Cancelled (${order.orderNumber})`, message: `${order.type} at ${order.address} was cancelled.`, type: 'order', referenceId: order.orderNumber });
      }
      if (order.status === WEATHER_DELAY && order.agentId) {
        await NotificationService.safeNotify({
          recipientUserId: String(order.agentId),
          title: `Weather Delay (${order.orderNumber})`,
          message: `${order.type} at ${order.address} could not be completed today because of the weather. It stays on the schedule and we will update you.`,
          type: 'order',
          referenceId: order.orderNumber,
        });
      }
    }
    return { ...formatOrder(order.toObject()), nextStatuses: nextStatuses(order, currentUser), canReschedule: canRescheduleFor(order, currentUser, await getReschedulePolicy()), ...(cancellation ? { cancellation } : {}) };
  }

  static async assignInstaller(
    id: string,
    installer: { name: string; email: string; id?: string; unassign?: boolean; invoiceLater?: boolean },
    currentUser?: any,
    viaAdmin?: unknown
  ) {
    const order = await Order.findOne({
      $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }],
    });
    if (!order) throw new AppError('Order not found.', 404);
    assertSignCompanyCanEdit(order, currentUser, viaAdmin, 'technician');

    // Unassign: clear the technician and put the job back in the pending queue to be worked later.
    if (installer.unassign || !String(installer.name || '').trim()) {
      if (order.installerEmail) {
        const { NotificationService } = await import('../notification/notification.service');
        await NotificationService.safeNotify({ recipientUserId: order.installerId || '', recipientEmail: order.installerEmail, recipientRole: 'Installer', title: `Job Removed (${order.orderNumber})`, message: `${order.type} at ${order.address} is no longer assigned to you.`, type: 'order', referenceId: order.orderNumber });
      }
      order.installerName = '';
      order.installerEmail = '';
      order.installerId = '';
      if (/^(assigned|scheduled)/i.test(order.status)) order.status = order.type === 'Sign Printing' && !printLeft(order) ? READY_FOR_DELIVERY : pendingStatusFor(order.type);
      await order.save();
      return { id: order.orderNumber, status: order.status, installerName: '' };
    }
    // Custom-print orders are dispatched only once the design is approved and production is done (409 otherwise).
    assertDispatchAllowed(order);
    await assertTechnicianFits(order.type, { id: installer.id, email: installer.email });
    requirePaymentOrInvoiceLater(order, installer.invoiceLater, currentUser);

    order.installerName = installer.name;
    order.installerEmail = String(installer.email || '').toLowerCase();
    order.installerId = installer.id || '';

    // By type, not by the old status text, so orders created with the wrong direction still reach the field workflow.
    order.status = scheduledStatusFor(order.type);

    await order.save();
    const { NotificationService } = await import('../notification/notification.service');
    await NotificationService.safeNotify({
      recipientUserId: installer.id || '',
      recipientEmail: installer.email,
      recipientRole: 'Installer',
      title: `Job Assigned (${order.orderNumber})`,
      message: `${order.type} at ${order.address} (Due: ${formatUsDate(order.dueDate) || 'Standard'}).`,
      type: 'order',
      referenceId: order.orderNumber,
    });
    await notifyCustomers(order, `Order Scheduled (${order.orderNumber})`, `${order.type} at ${order.address} is scheduled with a technician.`, currentUser?.name, 'order');
    return { id: order.orderNumber, status: order.status, installerName: order.installerName };
  }

  static addPhoto = (
    id: string,
    input: { fileBuffer?: Buffer; imageUrl?: string; photoUrl?: string; publicId?: string; category?: string; name?: string; uploadedBy?: string }
  ) => OrderMediaService.addPhoto(id, input);

  static removePhoto = (id: string, target: { publicId?: string; imageUrl?: string }, currentUser?: any) =>
    OrderMediaService.removePhoto(id, target, currentUser);

  static getRoutePlan = (query: { installer?: string; mode?: string; warehouseId?: string }, currentUser?: any) =>
    OrderRouteService.getRoutePlan(query, currentUser);
  static saveRoute = (body: { installer?: unknown; orderNumbers?: unknown }, currentUser?: any) => OrderRouteService.saveRoute(body || {}, currentUser);
}

