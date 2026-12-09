import { AppError } from '../../utils/apiError';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { billingAccountId, invoiceLaterAllowed, prepaidSource } from '../payment/prepaid.service';

/**
 * Checks that the chosen payment method is allowed for this customer:
 * - Invoice Later only for customers the sign company approved, or whose office pays for this service and has it
 *   (staff placing an order for themselves, and the
 *   Warehouse manager portal, are not tied to a customer account).
 * - Prepaid only for customers with prepaid activated, or whose office has it (all agents of an office share the
 *   office balance, see prepaidSource).
 * Returns the account whose balance pays a prepaid order (empty for the other methods).
 */
export async function assertBillingAllowed(paymentMethod: string, payload: any, currentUser: any, orderType?: string): Promise<string> {
  if (paymentMethod !== 'invoice' && paymentMethod !== 'prepaid') return '';
  if (paymentMethod === 'invoice' && currentUser?.role === 'Warehouse manager') return '';
  const accountId = await billingAccountId(currentUser, payload.agentId);
  if (paymentMethod === 'invoice') {
    if (!accountId && isStaff(currentUser)) return '';
    if (!(await invoiceLaterAllowed(accountId, orderType))) throw new AppError('Invoice Later is not approved for this customer. Choose another payment method.', 403);
    return '';
  }
  if (!accountId) throw new AppError('Prepaid needs a customer account. Choose the agent or office the order is for.', 400);
  const source = await prepaidSource(accountId, orderType);
  if (!source.prepaidEnabled) throw new AppError('Prepaid is not active for this customer.', 403);
  return source.accountId;
}
