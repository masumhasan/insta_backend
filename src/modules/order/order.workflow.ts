import { AppError } from '../../utils/apiError';
import { fieldPhotos } from './order.photos';
import { AFTER_PRINTING, printLeft } from './order.printJob';

/**
 * Field workflow for installers and photographers.
 *
 * An order reaches them as "Scheduled ..." (a technician was selected by the sign company; older orders may still read "Assigned ..."). From there they can only move it
 * forward through the steps below; everything else (payment, scheduling, cancelling) stays with staff.
 */
export const FIELD_ROLES = ['Installer', 'Photographer'];
export const isFieldUser = (user?: { role?: string }) => !!user?.role && FIELD_ROLES.includes(user.role);

type Table = Record<string, string[]>;

// One-visit jobs: scheduled -> completed.
const SINGLE_VISIT: Table = {
  Scheduled: ['Completed', 'On Hold', 'Delayed by Weather'],
  'On Hold': ['Scheduled'],
  'Delayed by Weather': ['Scheduled', 'Completed'],
};
// Directionals and open houses are put up and later taken down.
const PUT_UP_AND_DOWN: Table = {
  Scheduled: ['Installed', 'On Hold', 'Delayed by Weather'],
  Installed: ['Removed', 'Completed'],
  Removed: ['Completed'],
  'On Hold': ['Scheduled'],
  'Delayed by Weather': ['Scheduled'],
};

const TABLES: Record<string, Table> = {
  Installation: { 'Scheduled Up': ['Installed', 'On Hold', 'Delayed by Weather'], 'On Hold': ['Scheduled Up'], 'Delayed by Weather': ['Scheduled Up', 'Installed'] },
  Removal: { 'Scheduled Down': ['Removed', 'On Hold', 'Delayed by Weather'], 'On Hold': ['Scheduled Down'], 'Delayed by Weather': ['Scheduled Down', 'Removed'] },
  'For Sale Directionals': PUT_UP_AND_DOWN,
  'Open House Services': PUT_UP_AND_DOWN,
  'Sign Change': SINGLE_VISIT,
  'Media Services': SINGLE_VISIT,
  'Other Services': SINGLE_VISIT,
  'Sign Printing': { ...SINGLE_VISIT, 'Ready for Install': ['Completed'] },
};

/** A removal has nothing to pull from the warehouse (only a checklist), so it is never gated on Ready for Transit. */
export const needsPullList = (o: { type?: string }) => o.type !== 'Removal';

const NEEDS_PROOF_PHOTO = ['Installed', 'Removed', 'Completed'];
const NEEDS_VERIFIED_PULL = ['Installed', 'Completed'];
const PAUSED = ['On Hold', 'Delayed by Weather'];

/**
 * Queue status of a new or unassigned order, matching the TABLES above: installs go up, removals come down,
 * every other type is a single visit with no direction.
 */
export const pendingStatusFor = (type: string): string =>
  type === 'Installation' ? 'Pending Up' : type === 'Removal' ? 'Pending Down' : 'Pending';

/** Status once a technician is selected ("Scheduled Up" / "Scheduled Down" / "Scheduled"). */
export const scheduledStatusFor = (type: string): string => pendingStatusFor(type).replace('Pending', 'Scheduled');

/** "Assigned ..." is the old name of "Scheduled ..." (orders saved before the status flow was simplified). */
export const normalizeStatus = (status?: string): string => String(status ?? '').replace(/^Assigned/, 'Scheduled');

/**
 * What a technician may do: finish the job (Installed / Removed / Completed). They never pause an order, and a paused
 * one (On Hold / Delayed by Weather) is the sign company's until it is released back into the queue.
 */
const fieldMoves = (order: any): string[] =>
  PAUSED.includes(order?.status) ? [] : (TABLES[order?.type]?.[normalizeStatus(order?.status)] ?? []).filter((s) => !PAUSED.includes(s));

export const nextStatuses = (order: any, user?: { role?: string }): string[] => (isFieldUser(user) ? fieldMoves(order) : []);

/** Custom-print orders (order.designApproval.ts): approved design -> "In Production" -> "Ready to Install" -> dispatch. */
export const IN_PRODUCTION = 'In Production';
export const READY_TO_INSTALL = 'Ready to Install';

/** Why this order may not be dispatched yet ('' when it may). Only orders carrying `designApproval.required`. */
export function designDispatchBlock(order: any): string {
  const ref = order?.orderNumber ? `Order ${order.orderNumber}` : 'This order';
  // A print order goes to a technician (delivery) only once everything is printed and inspected.
  if (order?.type === 'Sign Printing' && printLeft(order)) return `${ref} is still printing. Finish its Print checklist before assigning a technician.`;
  const da = order?.designApproval;
  if (!da?.required || da.productionCompletedAt) return '';
  if (da.status === 'approved') return `${ref} is still In Production. Mark it Ready to Install before assigning an installer.`;
  if (da.status === 'changes_requested') {
    return `The customer asked for changes to the custom design on ${ref.toLowerCase()}. Upload a new proof and wait for approval before assigning an installer.`;
  }
  return `${ref} is waiting for the customer to approve its custom design. An installer can be assigned once it is approved and marked Ready to Install.`;
}

/** Refuses installer assignment / dispatch while the custom design is unapproved or still in production (409). */
export function assertDispatchAllowed(order: any) {
  const reason = designDispatchBlock(order);
  if (reason) throw new AppError(reason, 409);
}

/** Throws when a field user's status change breaks the workflow. Returns the note to append to the order. */
export function assertFieldStatusChange(order: any, payload: { status?: string; statusNote?: string }, onBehalf = false): string {
  const next = normalizeStatus(payload.status);
  const allowed = onBehalf ? TABLES[order.type]?.[normalizeStatus(order.status)] ?? [] : fieldMoves(order);
  if (!allowed.includes(next)) {
    throw new AppError(
      allowed.length
        ? `A ${order.type} order that is "${order.status}" can only move to: ${allowed.join(', ')}.`
        : `This ${order.type} order is "${order.status}", so there is nothing for you to change. Contact the sign company.`,
      403
    );
  }
  if (NEEDS_PROOF_PHOTO.includes(next) && fieldPhotos(order).length === 0) {
    throw new AppError(`Upload at least one photo as proof before marking the order ${next}.`, 400);
  }
  const pull: any[] = (Array.isArray(order.pullList) ? order.pullList : []).filter((i: any) => !isOriginalRow(i));
  if (NEEDS_VERIFIED_PULL.includes(next) && pull.some((i) => !i.checked)) {
    throw new AppError(`Verify every item on the checklist (${pull.filter((i) => !i.checked).length} left) before marking the order ${next}.`, 400);
  }
  return String(payload.statusNote || '').trim();
}

/** Sign Change: the pieces on the property now. They are permanently ticked (the technician only gives each a condition) and are not part of the pull-list check. */
export const ORIGINAL_GROUP = 'Original Install';
export const NEW_GROUP = 'New/Replacement Items';
export const isOriginalRow = (r: any) => /^original install/i.test(String(r?.group || '')); // also matches the older "Original install (being replaced)"
const isNewGroup = (r: any) => /^new ?\/ ?replacement items$/i.test(String(r?.group || ''));
/** Gives a Sign Change line its current card name (no sub-title) and keeps the original pieces ticked; orders saved earlier carry the old names. */
export const tidyChangeRow = <T extends { group?: string; groupNote?: string; checked?: boolean }>(r: T): T =>
  isOriginalRow(r) ? { ...r, group: ORIGINAL_GROUP, groupNote: '', checked: true } : isNewGroup(r) ? { ...r, group: NEW_GROUP, groupNote: '' } : r;

export const WEATHER_DELAY = 'Delayed by Weather';
// Printing orders run their own production pipeline (no automatic steps), so staff keep moving those by hand. Media Services follow the normal flow: only Weather Delay, Cancel and completion.
const MANUAL_PIPELINES = ['Sign Printing'];
const FIELD_DONE = ['Installed', 'Removed', 'Completed'];

/** Status an order returns to when a weather delay is lifted: scheduled if it has a technician, otherwise pending. */
export const resumedStatusFor = (order: any): string =>
  String(order?.installerName || '').trim() ? scheduledStatusFor(order.type) : pendingStatusFor(order.type);

/**
 * Staff (sign company / admin / office manager) do not set statuses by hand: they move on their own as the order is
 * scheduled, assigned and fulfilled. The only manual moves left are Delayed by Weather (and back), cancelling, and
 * completing on the technician's behalf, which needs the same proof photo and verified pull list as in the field.
 * Returns the note to append to the order (completion only).
 */
export function assertStaffStatusChange(order: any, payload: { status?: string; statusNote?: string; installerName?: string }): string {
  const next = normalizeStatus(payload.status);
  // A technician is mandatory for every order type before it can be Scheduled (also for the hand-moved pipelines).
  const technician = String(payload.installerName ?? order.installerName ?? '').trim();
  if (/^scheduled/i.test(next) && next !== normalizeStatus(order.status) && !technician) {
    throw new AppError('Select a technician to schedule this order.', 400);
  }
  if (order.type === 'Sign Printing') {
    const left = printLeft(order);
    const dispatching = /^scheduled/i.test(next) || !!String(payload.installerName ?? '').trim();
    if (left && (AFTER_PRINTING.test(next) || dispatching)) {
      throw new AppError('Finish the Print checklist (printed and inspected) before marking this order Ready, Completed or assigning a technician.', 409);
    }
  }
  if (!next || next === normalizeStatus(order.status) || MANUAL_PIPELINES.includes(order.type)) return '';
  if (/^cancell?ed$/i.test(next) || next === WEATHER_DELAY) return '';
  if (order.status === WEATHER_DELAY && next === resumedStatusFor(order)) return '';
  if (FIELD_DONE.includes(next) && (TABLES[order.type]?.[normalizeStatus(order.status)] ?? []).includes(next)) return assertFieldStatusChange(order, payload, true);
  throw new AppError(
    'Order statuses update automatically. You can only mark an order Delayed by Weather, cancel it, or complete it for the technician once it is scheduled and assigned.',
    403
  );
}
