import { resolveMediaSelection } from '../catalog/catalog.media';
import { parseSqFt } from '../catalog/catalog.mediaPricing';
import { assertMediaSlotFree, canBookSameDayMedia, tomorrowClosedFor } from '../ops/ops.availability';
import { AppError } from '../../utils/apiError';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A Media Services order from the order form carries `specifications.media` (`packageId`, `serviceIds`,
 * `extraServiceIds`, `addOnIds`) and the chosen `appointmentDate` / `appointmentSlot`.
 * The selection is priced and timed from the catalog, and the time is checked again against live availability
 * so two orders cannot take the same appointment. Returns the server subtotal (used for non-staff orders).
 */
export async function prepareMediaOrder(payload: any, currentUser: any): Promise<number> {
  const specs = payload.specifications || {};
  const media = await resolveMediaSelection(specs.media, currentUser, parseSqFt(specs.approxSqFt));
  const date = String(specs.appointmentDate || '').trim();
  if (!ISO_DATE.test(date)) throw new AppError('Choose an appointment date for the media shoot.', 400);
  const slot = await assertMediaSlotFree(date, String(specs.appointmentSlot || ''), media.durationMinutes, undefined, !(await canBookSameDayMedia(currentUser)), await tomorrowClosedFor(currentUser));

  payload.appointmentTime = `${date} ${slot}`;
  payload.onsiteDuration = media.durationMinutes;
  payload.specifications = {
    ...specs,
    appointmentDate: date,
    appointmentSlot: slot,
    onsiteDuration: media.durationMinutes,
    media: {
      packageId: media.packageId,
      serviceIds: media.serviceIds,
      extraServiceIds: media.extraServiceIds,
      addOnIds: media.addOnIds,
      lines: media.lines,
      durationMinutes: media.durationMinutes,
    },
  };
  return media.subtotal;
}

/**
 * Staff move a Media Services appointment (`specifications.appointmentDate` + `appointmentSlot`): the new time is
 * re-checked against live availability (the order's own slot does not block itself) and the order's date fields follow.
 * A Rush / ASAP due date stays as it is. Mutates and returns `payload`; a payload without a new appointment is untouched.
 */
export async function applyMediaReschedule(order: any, payload: any): Promise<void> {
  const specs = payload.specifications || {};
  if (order.type !== 'Media Services' || !specs.appointmentDate || !specs.appointmentSlot) return;
  const date = String(specs.appointmentDate).trim();
  if (!ISO_DATE.test(date)) throw new AppError('Choose an appointment date for the media shoot.', 400);
  const slot = await assertMediaSlotFree(date, String(specs.appointmentSlot), Number(order.onsiteDuration) || 60, String(order._id));
  payload.appointmentTime = `${date} ${slot}`;
  payload.specifications = { ...specs, appointmentDate: date, appointmentSlot: slot };
  if (!/^(rush|asap)$/i.test(String(order.dueDate || ''))) payload.dueDate = date;
}
