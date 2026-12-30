import { SignCompany } from '../tenant/signCompany.model';
import { currentCompany } from '../tenant/context';
import { assertNotOnPaymentHold, assertSignCompanyCanEdit, paymentPostedNote } from './order.lock';
import { Order } from './order.model';
import { Inventory } from '../inventory/inventory.model';
import { codeLookupFilter } from '../inventory/inventory.codes';
import { NotificationService } from '../notification/notification.service';
import { AppError } from '../../utils/apiError';
import { formatUsDate } from '../../utils/formatUsDate';
import { isOrderVisibleToUser } from './order.service';
import { withPullBarcodes } from './order.pullBarcodes';
import { withChecklists } from './order.checklist';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { isFieldUser, isOriginalRow, needsPullList, tidyChangeRow } from './order.workflow';
import { notifyCustomers } from './order.designApproval';
import { buildRevenueBreakdown, isReceived } from './order.revenueBreakdown';
import { pageMeta, pageParams } from '../../utils/paginate';

const findOrderOrThrow = async (id: string) => {
  const order = await Order.findOne({
    $or: [{ _id: id.match(/^[0-9a-fA-F]{24}$/) ? id : null }, { orderNumber: id }],
  });
  if (!order) throw new AppError('Order not found.', 404);
  return order;
};

/** Pull-list tick of a row. `checked` is the on-site checklist; older rows have no `pulled` and count as pulled when checked. */
const isPulled = (i: any) => isOriginalRow(i) || (i.pulled ?? !!i.checked); // a Sign Change's original pieces are for reference only
/** Items flagged missing on the pull list. The checklist's own "Hardware: ..." / "Unit: ..." entries are about the job site and do not undo the pull. */
const pullMissing = (items: unknown) => (Array.isArray(items) ? items : []).filter((m) => !/^(Hardware|Unit): /.test(String(m)));
/** The checklist ticks of a row (itself and its hardware), to see whether a save touches the checklist. A row that is not saved yet counts as unticked. */
const checklistSig = (i: any) => `${!!i?.checked}/${(i?.hardware || []).filter((h: any) => h.checked || h.missing).length}`;

const parseMoney = (val: any): number => {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const num = Number(String(val || '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(num) ? num : 0;
};

/**
 * Handles secondary order workflows: refunds, due-date requests, pull-list intake, CSV migration, and revenue.
 */
export class OrderLifecycleService {
  /**
   * Reprocess a failed/unpaid order (or release an order on HOLD) by charging the card on file.
   * NOTE: live card charging (Stripe) is intentionally deferred — this records the payment as successful.
   * Plug the payment gateway in at the marked line when it is integrated.
   */
  static async processPayment(id: string, currentUser?: any) {
    const order = await findOrderOrThrow(id);
    const unpaid = ['Unpaid', 'Failed', 'Pending'].includes(String(order.paymentStatus || ''));
    const onHold = /^(on hold|waiting on payment)$/i.test(order.status);
    if (!unpaid && !onHold) throw new AppError('This order has no outstanding payment to process.', 400);

    // TODO(payments): charge the stored card here and throw AppError on a declined charge.
    order.paymentStatus = 'Paid';
    order.paymentMethod = 'credit_card';
    order.specifications = {
      ...(order.specifications || {}),
      paymentProcessedAt: new Date().toISOString(),
      paymentProcessedBy: currentUser?.name || 'Staff',
    };
    paymentPostedNote(order, 'payment processed by staff', currentUser);
    // Releasing a hold is handled by the Order pre-save hook (paymentStatus → Paid).
    if (onHold && !unpaid) order.markModified('paymentStatus');
    await order.save();

    const { ClientInvoice } = await import('../invoice/invoice.model');
    await ClientInvoice.updateOne({ orderId: order.orderNumber }, { $set: { payment: 'Paid' } }).catch(() => {});

    await NotificationService.safeNotify({
      recipientRole: 'Sign company',
      title: `Payment Processed (${order.orderNumber})`,
      message: [`Order: ${order.type} at ${order.address}`, 'Payment: processed', `Order status: ${order.status}`].join('\n'),
      type: 'order',
      referenceId: order.orderNumber,
    });

    return {
      id: order.orderNumber,
      _id: order._id.toString(),
      paymentStatus: order.paymentStatus,
      status: order.status,
    };
  }

  static async addRefund(
    id: string,
    payload: { type: 'full' | 'partial'; amount: number; reason?: string }
  ) {
    const order = await findOrderOrThrow(id);
    const total = order.totalAmount || parseMoney(order.price);
    const amount = payload.type === 'full' ? total : Math.min(total || payload.amount, Number(payload.amount) || 0);
    if (amount <= 0) throw new AppError('Refund amount must be positive.', 400);

    const existing = Array.isArray(order.refunds) ? [...order.refunds] : [];
    const refundEntry = {
      id: `ref-${Date.now()}`,
      type: payload.type || 'partial',
      amount,
      reason: String(payload.reason || 'Admin refund').trim(),
      createdAt: new Date().toISOString(),
    };
    existing.push(refundEntry as any);
    order.refunds = existing as any;

    const totalRefunded = existing.reduce((s, r: any) => s + (Number(r.amount) || 0), 0);
    order.paymentStatus = totalRefunded >= total && total > 0 ? 'Refunded' : 'Partially Refunded';
    await order.save();

    const { ClientInvoice } = await import('../invoice/invoice.model');
    await ClientInvoice.updateOne(
      { orderId: order.orderNumber },
      { $set: { payment: order.paymentStatus, refunds: order.refunds } }
    ).catch(() => {});

    await NotificationService.safeNotify({
      recipientRole: 'Sign company',
      title: `Refund Issued (${order.orderNumber})`,
      message: `${order.paymentStatus} refund of $${amount.toFixed(2)} — ${refundEntry.reason}`,
      type: 'order',
      referenceId: order.orderNumber,
    });

    return {
      id: order.orderNumber,
      _id: order._id.toString(),
      paymentStatus: order.paymentStatus,
      refunds: order.refunds,
    };
  }

  static async handleDueDateRequest(
    id: string,
    payload: { requestedDate?: string; reason?: string; action?: 'request' | 'approve' | 'reject'; requestedBy?: string },
    currentUser?: any,
    viaAdmin?: unknown
  ) {
    const order = await findOrderOrThrow(id);
    if (currentUser && !(await isOrderVisibleToUser(order, currentUser))) throw new AppError('Access forbidden for this order.', 403);
    const action = payload.action || 'request';
    if (currentUser?.role === 'Warehouse manager') throw new AppError('The warehouse can view orders but not change them.', 403);

    if (action === 'approve' || action === 'reject') {
      if (currentUser?.role && !['Admin', 'Sign company', 'Office Manager'].includes(currentUser.role)) {
        throw new AppError('Only dispatcher/admin roles can approve or reject due date requests.', 403);
      }
    }

    if (action === 'approve') {
      assertSignCompanyCanEdit(order, currentUser, viaAdmin, 'due date');
      const nextDate = payload.requestedDate || order.dueDateRequest?.requestedDate || order.dueDate;
      order.dueDate = nextDate;
      order.dueDateRequest = { ...(order.dueDateRequest || {}), status: 'approved', requestedDate: nextDate };
      await NotificationService.safeNotify({
        recipientRole: 'Warehouse manager',
        title: `Due Date Approved (${order.orderNumber})`,
        message: `Due date updated to ${formatUsDate(nextDate)}.`,
        type: 'due_date',
        referenceId: order.orderNumber,
      });
      await notifyCustomers(order, `Due Date Approved (${order.orderNumber})`, `The due date for ${order.type} at ${order.address} is now ${formatUsDate(nextDate)}.`, currentUser?.name, 'due_date');
    } else if (action === 'reject') {
      order.dueDateRequest = { ...(order.dueDateRequest || {}), status: 'rejected' };
      await NotificationService.safeNotify({
        recipientRole: 'Warehouse manager',
        title: `Due Date Request Declined (${order.orderNumber})`,
        message: `Reschedule request for ${order.orderNumber} was declined.`,
        type: 'due_date',
        referenceId: order.orderNumber,
      });
      await notifyCustomers(order, `Due Date Request Declined (${order.orderNumber})`, `The new due date you asked for on ${order.type} at ${order.address} was declined.`, currentUser?.name, 'due_date');
    } else {
      if (!payload.requestedDate) throw new AppError('Requested due date is required.', 400);
      order.dueDateRequest = {
        requestedDate: payload.requestedDate,
        reason: payload.reason || '',
        status: 'pending',
        requestedBy: payload.requestedBy || currentUser?.name || order.agent,
      };
      await NotificationService.safeNotify({
        recipientRole: 'Sign company',
        title: `Due Date Change Request (${order.orderNumber})`,
        message: `${order.dueDateRequest.requestedBy} requested moving due date to ${formatUsDate(payload.requestedDate)}.`,
        type: 'due_date',
        referenceId: order.orderNumber,
      });
    }

    await order.save();
    return {
      id: order.orderNumber,
      _id: order._id.toString(),
      dueDate: order.dueDate,
      dueDateRequest: order.dueDateRequest,
    };
  }

  /**
   * Pull list: the installer verifies (`pulled`) every item for an order, then marks it Ready for Transit (the `readyForInstall` flag).
   * Readiness is its own flag (it never overwrites the order status) and is cleared again if an item is un-verified.
   * The on-site checklist (`checked`) is separate: a technician can only start it once the pull list is ready.
   */
  static async updatePullList(id: string, payload: { pullList?: any[]; readyForInstall?: boolean; missingItems?: string[] }, user?: any) {
    // Ticking saves the whole checklist, so two quick ticks can collide on the document version: retry on the fresh copy instead of failing.
    for (let attempt = 1; ; attempt++) {
      try {
        return await OrderLifecycleService.applyPullList(id, payload, user);
      } catch (e: any) {
        if (e?.name !== 'VersionError' || attempt >= 3) throw e?.name === 'VersionError' ? new AppError('The checklist was changed at the same time. Please tick the item again.', 409) : e;
      }
    }
  }

  private static async applyPullList(id: string, payload: { pullList?: any[]; readyForInstall?: boolean; missingItems?: string[] }, user?: any) {
    const order = await findOrderOrThrow(id);
    if (user && !(await isOrderVisibleToUser(order, user))) throw new AppError('Access forbidden for this order.', 403);
    assertNotOnPaymentHold(order);

    if (Array.isArray(payload.pullList)) {
      const before = new Map((order.pullList || []).map((i: any) => [i.id, i]));
      const now = new Date().toISOString();
      order.pullList = payload.pullList.map((raw: any) => {
        const prev: any = before.get(raw.id);
        // An item the technician added on site is a New Item until the warehouse approves it: its line can never be changed to another condition.
        const returnId = String(raw.returnId ?? prev?.returnId ?? '').slice(0, 40);
        const newItem = !!returnId || /^new-\d+$/.test(String(raw.id));
        const checked = !!raw.checked;
        const justChecked = checked && !prev?.checked;
        const pulled = raw.pulled !== undefined ? !!raw.pulled : prev ? isPulled(prev) : newItem;
        const justPulled = pulled && !(prev && isPulled(prev));
        return tidyChangeRow({
          id: raw.id,
          product: raw.product,
          itemId: raw.itemId ?? prev?.itemId ?? '',
          barcode: raw.barcode ?? prev?.barcode ?? '',
          quantity: raw.quantity ?? prev?.quantity ?? 1,
          owner: raw.owner ?? prev?.owner ?? '',
          location: raw.location ?? prev?.location ?? '',
          instruction: raw.instruction ?? prev?.instruction ?? '',
          hardware: Array.isArray(raw.hardware)
            ? raw.hardware.slice(0, 20).map((h: any) => ({
                name: String(h?.name || '').slice(0, 60),
                qty: Math.max(1, Number(h?.qty) || 1),
                checked: !!h?.checked && !h?.missing,
                missing: !!h?.missing,
                cost: Math.max(0, Number(h?.cost) || 0),
                reason: String(h?.reason || '').slice(0, 200),
                condition: String(h?.condition || '').slice(0, 20),
              }))
            : prev?.hardware ?? [],
          imageUrl: raw.imageUrl ?? prev?.imageUrl ?? '',
          publicId: raw.publicId ?? prev?.publicId ?? '',
          // Checklist layout (order.checklist.ts)
          kind: String(raw.kind ?? prev?.kind ?? '').slice(0, 20),
          group: String(raw.group ?? prev?.group ?? '').slice(0, 120),
          groupImage: raw.groupImage ?? prev?.groupImage ?? '',
          groupNote: String(raw.groupNote ?? prev?.groupNote ?? '').slice(0, 300),
          note: String(raw.note ?? prev?.note ?? '').slice(0, 300),
          staffNote: String(isStaff(user) ? raw.staffNote ?? prev?.staffNote ?? '' : prev?.staffNote ?? '').slice(0, 300),
          condition: newItem ? 'new_item' : String(raw.condition ?? prev?.condition ?? '').slice(0, 20),
          returnId,
          cost: Math.max(0, Number(raw.cost ?? prev?.cost) || 0),
          // A unit barcode is only what was scanned (a manual tick leaves it empty); removals list the installed units to take down.
          unitCode: order.type === 'Removal' ? String(raw.unitCode ?? prev?.unitCode ?? '').slice(0, 60) : prev?.unitScanned ? String(prev.unitCode || '').slice(0, 60) : '',
          unitScanned: !!prev?.unitScanned,
          checked,
          checkedAt: checked ? (justChecked ? now : prev?.checkedAt || now) : '',
          checkedBy: checked ? (justChecked ? user?.name || '' : prev?.checkedBy || '') : '',
          pulled,
          pulledAt: pulled ? (justPulled ? now : prev?.pulledAt || prev?.checkedAt || now) : '',
          pulledBy: pulled ? (justPulled ? user?.name || '' : prev?.pulledBy || prev?.checkedBy || '') : '',
        });
      }) as any;
      if (isFieldUser(user) && needsPullList(order) && !order.pullReadyAt && (order.pullList as any[]).some((i) => !isOriginalRow(i) && checklistSig(i) !== checklistSig(before.get(i.id)))) {
        throw new AppError('Mark the pull list Ready for Transit before starting the checklist.', 409);
      }
    }
    if (Array.isArray(payload.missingItems)) order.missingItems = payload.missingItems;

    const list: any[] = order.pullList || [];
    const unverified = list.filter((i) => !isPulled(i)).length;
    const missing = pullMissing(order.missingItems).length;

    if (payload.readyForInstall === true) {
      if (list.length === 0) throw new AppError('This order has no pull list items.', 400);
      if (unverified > 0) throw new AppError(`Verify every item first (${unverified} still to verify).`, 400);
      if (missing > 0) throw new AppError('Resolve the items flagged missing before marking the order ready.', 400);
      order.pullReadyAt = new Date();
      order.pullReadyBy = user?.name || '';
      if (order.type === 'Sign Printing' && order.status === 'In Production') order.status = 'Ready for Install';
    } else if (payload.readyForInstall === false || unverified > 0 || missing > 0) {
      order.pullReadyAt = undefined;
      order.pullReadyBy = '';
    }
    await order.save();

    if (Array.isArray(payload.missingItems) && payload.missingItems.length > 0) {
      await NotificationService.safeNotify({
        recipientRole: 'Sign company',
        title: `Missing Items Flagged (${order.orderNumber})`,
        message: `Missing hardware reported: ${payload.missingItems.join(', ')}`,
        type: 'order',
        referenceId: order.orderNumber,
      });
    } else if (payload.readyForInstall === true) {
      await NotificationService.safeNotify({
        recipientRole: 'Sign company',
        title: `Pull Ready for Transit (${order.orderNumber})`,
        message: `${order.type} at ${order.address} has every pull item verified and is ready for the field.`,
        type: 'order',
        referenceId: order.orderNumber,
      });
    }

    return {
      id: order.orderNumber,
      _id: order._id.toString(),
      status: order.status,
      pullList: (await withPullBarcodes([{ type: order.type, pullList: (order.toObject() as any).pullList }]))[0].pullList,
      missingItems: order.missingItems || [],
      readyForInstall: !!order.pullReadyAt,
      readyForInstallAt: order.pullReadyAt ? order.pullReadyAt.toISOString() : '',
      readyForInstallBy: order.pullReadyBy || '',
    };
  }

  /**
   * Verifies one pull item by scanning a barcode: an item barcode, a unit barcode or an item id from inventory.
   * `stage: 'checklist'` is the technician on site: the scan ticks the checklist row (`checked`) instead of the pull-list verification.
   */
  static async scanPullItem(id: string, code: string, user?: any, stage?: string) {
    const onSite = stage === 'checklist';
    const done = (i: any) => (onSite ? isOriginalRow(i) || !!i.checked : isPulled(i));
    const order = await findOrderOrThrow(id);
    if (user && !(await isOrderVisibleToUser(order, user))) throw new AppError('Access forbidden for this order.', 403);
    assertNotOnPaymentHold(order);
    const clean = String(code || '').trim();
    if (!clean) throw new AppError('Scan or type a barcode.', 400);

    // Matches current, custom and legacy codes (PST-0042, PST-0042-07, the sign company's own number, BAR-123456 …).
    const inv: any = await Inventory.findOne(codeLookupFilter(clean)).lean();
    if (!inv) throw new AppError(`No inventory item has the barcode "${clean}".`, 404);

    const invIds = [inv.itemId, ...(inv.legacyCodes || [])].filter(Boolean).map((c: string) => String(c).toLowerCase());
    // Order-form lines are named by their label, so also match the inventory id inside the line id (`post1-<id>`, `rm-sign-<id>-2` ...).
    const same = (i: any) =>
      (i.itemId && invIds.includes(String(i.itemId).toLowerCase())) ||
      new RegExp(`(?:^|-)${String(inv._id)}(?:-\\d+)?$`, 'i').test(String(i.id || '')) ||
      String(i.product || '').trim().toLowerCase() === String(inv.product || '').trim().toLowerCase();
    // A checklist that is only derived (removals, directionals) is saved on the first scan so the scan can tick its line.
    if (!(order.pullList || []).some((r: any) => r.kind)) {
      const [derived] = await withChecklists([order.toObject() as any]);
      if (derived.pullList?.length) order.pullList = derived.pullList as any;
    }
    const list: any[] = order.pullList || [];
    // The scanned code may be one specific unit (DIR-0010-07): that exact unit becomes the one attached to the order.
    const low = clean.toLowerCase();
    const lower = (c: any) => String(c || '').toLowerCase();
    const codesOf = (u: any) => [u.customBarcode, u.barcode, u.unitId, ...(u.legacyCodes || [])].filter(Boolean).map(lower);
    const unit = (inv.units || []).find((u: any) => codesOf(u).includes(low));
    const unitCode = unit ? String(unit.customBarcode || unit.barcode || unit.unitId || clean) : '';
    const isRemoval = order.type === 'Removal';
    if (!onSite && unit && !isRemoval && unit.status && unit.status !== 'Available') throw new AppError(`Unit ${unitCode} is ${unit.status}, not on the shelf. Scan an available unit of "${inv.product}".`, 409);
    let target: any;
    if (onSite) {
      // On site a line that names a unit answers only to that unit's label, and a unit is counted once.
      const itemCodes = [inv.itemId, inv.barcode, inv.customBarcode, ...(inv.legacyCodes || [])].filter(Boolean).map(lower);
      const namesUnit = (i: any) => !!i.unitCode && !itemCodes.includes(lower(i.unitCode));
      const held = unit && list.find((i) => codesOf(unit).includes(lower(i.unitCode)));
      if (held && done(held)) throw new AppError(`Unit ${unitCode} was already scanned.`, 409);
      target = held || list.find((i) => !done(i) && same(i) && !namesUnit(i));
      if (!target && list.some((i) => !done(i) && same(i))) {
        throw new AppError(unit ? `Unit ${unitCode} is not one of the units on this order.` : `This order lists specific units of "${inv.product}". Scan the unit's own label, or tick the box by hand.`, 409);
      }
    } else {
      target = (unitCode && list.find((i) => !done(i) && same(i) && lower(i.unitCode) === lower(unitCode))) || list.find((i) => !done(i) && same(i));
    }
    if (!onSite && target && unitCode && !isRemoval) {
      // A unit goes on one line only.
      if (list.some((i) => i !== target && i.unitScanned && String(i.unitCode || '').toLowerCase() === unitCode.toLowerCase())) throw new AppError(`Unit ${unitCode} is already scanned on another line of this order.`, 409);
      target.unitCode = unitCode;
      target.unitScanned = true;
    }
    if (!target) {
      throw new AppError(
        list.some(same) ? `"${inv.product}" is already ${onSite ? 'ticked on the checklist' : 'verified on this order'}.` : `"${inv.product}" is not on this order's pull list.`,
        list.some(same) ? 409 : 404
      );
    }
    if (onSite) {
      // A post's hardware parts are ticked with it (unless flagged missing).
      target.checked = true;
      if (isRemoval && target.condition === 'missing') target.condition = 'reusable';
      // Remember which unit was scanned so the same label is refused next time.
      if (unitCode && (Number(target.quantity) || 1) === 1) {
        target.unitCode = unitCode;
        target.unitScanned = true;
      }
      if (Array.isArray(target.hardware)) target.hardware = target.hardware.map((h: any) => (h.missing ? h : { ...h, checked: true }));
    } else {
      target.pulled = true;
      target.barcode = clean;
      target.pulledAt = new Date().toISOString();
      target.pulledBy = user?.name || '';
    }
    order.markModified('pullList');
    if (!onSite && list.some((i) => !isPulled(i))) {
      order.pullReadyAt = undefined;
      order.pullReadyBy = '';
    }
    await order.save();
    return { _id: order._id.toString(), verified: inv.product, pullList: (await withPullBarcodes([{ type: order.type, pullList: (order.toObject() as any).pullList }]))[0].pullList, remaining: list.filter((i) => !done(i)).length };
  }

  static async importCsvRows(rows: any[]) {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new AppError('CSV rows array is required.', 400);
    }
    if (rows.length > 2000) {
      throw new AppError('Maximum 2,000 rows per import batch.', 400);
    }

    const baseCount = await Order.countDocuments();
    const batch = rows
      .filter((r) => r && (r.address || r.Address || r.propertyAddress))
      .map((r, idx) => {
        const rawPrice = parseMoney(r.price ?? r.Price ?? r.totalAmount ?? 150);
        const rawType = String(r.type || r.Type || r.orderType || 'Installation').trim();
        return {
          orderNumber: r.orderNumber || `#IMP-${8000 + baseCount + idx + 1}`,
          type: rawType.toLowerCase() === 'change' ? 'Sign Change' : rawType,
          address: String(r.address || r.Address || r.propertyAddress).trim(),
          agent: String(r.agent || r.Agent || r.agentName || 'Imported Agent').trim(),
          orderDate: String(r.orderDate || r.OrderDate || new Date().toLocaleDateString('en-GB')),
          dueDate: String(r.dueDate || r.DueDate || 'Standard'),
          price: `$${rawPrice.toFixed(2)}`,
          totalAmount: rawPrice,
          notes: String(r.notes || r.Notes || '').trim(),
          status: String(r.status || r.Status || 'Installed'),
          installerName: String(r.installerName || r.Installer || '').trim(),
          paymentStatus: String(r.paymentStatus || 'Paid'),
          specifications: { importedFrom: r.source || 'UpSignDown CSV' },
        };
      });

    if (batch.length === 0) {
      throw new AppError('No valid rows with property address found in CSV.', 400);
    }

    // insertMany skips the save hook: open work pays the platform fee like any order, finished history does not.
    const company: any = await SignCompany.findById(currentCompany()).select('fees').lean();
    const priced = batch.map((o) => ({
      ...o,
      platformFeeRule: /^(installed|completed|removed|cancell?ed)$/i.test(o.status) ? undefined : company?.fees?.[o.type],
      platformFeeCents: 0,
    }));
    const inserted = await Order.insertMany(priced, { ordered: false });
    const { ClientInvoiceService } = await import('../invoice/clientInvoice.service');
    await Promise.allSettled(inserted.map((ord) => ClientInvoiceService.syncFromOrder(ord)));
    return { importedCount: inserted.length };
  }

  static async getRevenueSummary(query: { search?: string; startDate?: string; endDate?: string; service?: string; page?: string; limit?: string }) {
    const filter: any = { status: { $nin: ['Cancelled', 'cancelled', 'Canceled'] } };
    if (query.service && query.service !== 'all') {
      filter.type = { $regex: query.service, $options: 'i' };
    }

    // With `page` (the Revenue list): one page of rows, totals over every match. Without it (the reports): every row and the breakdowns.
    const paging = pageParams(query);
    const fields = paging ? 'orderNumber totalAmount price refunds createdAt type agent address paymentStatus' : '';
    const orders = await Order.find(filter).select(fields).sort({ createdAt: -1, _id: -1 }).lean();
    const mapped = orders
      .map((o: any) => {
        const gross = o.totalAmount || parseMoney(o.price);
        const refunded = Array.isArray(o.refunds)
          ? o.refunds.reduce((s: number, r: any) => s + (Number(r.amount) || 0), 0)
          : 0;
        const net = Math.max(0, gross - refunded);
        const isoDate = o.createdAt ? new Date(o.createdAt).toISOString().split('T')[0] : '';
        return {
          id: o._id.toString(),
          orderId: o.orderNumber || o._id.toString(),
          serviceName: o.type || 'Installation',
          agent: o.agent || 'Agent',
          address: o.address || '',
          date: isoDate,
          grossAmount: gross,
          refundedAmount: refunded,
          amount: net,
          paymentStatus: o.paymentStatus || 'Paid',
        };
      })
      .filter((r) => {
        const matchSearch =
          !query.search ||
          r.serviceName.toLowerCase().includes(query.search.toLowerCase()) ||
          r.agent.toLowerCase().includes(query.search.toLowerCase()) ||
          r.orderId.toLowerCase().includes(query.search.toLowerCase());
        const matchStart = !query.startDate || (r.date && r.date >= query.startDate);
        const matchEnd = !query.endDate || (r.date && r.date <= query.endDate);
        return matchSearch && matchStart && matchEnd;
      });

    const totalRevenue = mapped.reduce((s, r) => s + r.amount, 0);
    if (paging) {
      // Same estimated card fee per row as the Revenue page shows.
      const net = (amt: number) => Number(Math.max(0, amt - Number((amt * 0.029 + 0.3).toFixed(2))).toFixed(2));
      return {
        records: mapped.slice(paging.skip, paging.skip + paging.limit),
        totalRevenue,
        totalNet: mapped.reduce((s, r) => s + net(r.amount), 0),
        meta: pageMeta(mapped.length, paging),
      };
    }

    const orderById = new Map(orders.map((o: any) => [String(o._id), o]));
    const breakdown = await buildRevenueBreakdown(
      mapped.map((r) => {
        const order: any = orderById.get(r.id) || {};
        return { type: r.serviceName, agent: r.agent, agentId: String(order.agentId || ''), billed: r.amount, received: isReceived(r.paymentStatus), order };
      })
    );

    return {
      records: mapped,
      totalRevenue,
      ...breakdown,
    };
  }
}

