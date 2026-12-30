import { Request, Response } from 'express';
import { timingSafeEqual } from 'crypto';
import { AppError } from '../../utils/apiError';
import { runRenewals } from './renewal.service';
import { forEachCompany } from '../tenant/companies';
import { asyncHandler } from '../../utils/asyncHandler';
import { ApiResponse } from '../../utils/apiResponse';
import { config } from '../../config/env';
import { assertStripeConfigured, companyStripeAccount, getStripe, isStripeConfigured } from './stripe.client';
import { createSetupIntent, getCustomerId, listCards, removeCard, resolveCardOwner, setDefaultCard } from './card.service';
import { cardsForOrder, chargeOrder, officeCardInfo } from './charge.service';
import { isStaff } from '../../middlewares/roleGuard.middleware';
import { billingAccountId, billingOptions, invoiceLaterAllowed, officeCoverage, prepaidHistory, prepaidSource, removePrepaidEntry, topUpPrepaid, updateBillingAccount, withdrawPrepaid } from './prepaid.service';

const user = (req: Request) => (req as any).user;

/** Daily renewal job. Not a user route: guarded by CRON_SECRET (Vercel cron sends "Authorization: Bearer <CRON_SECRET>"). */
export const runRenewalJob = asyncHandler(async (req: Request, res: Response) => {
  assertStripeConfigured(); // 503 without Stripe keys: nothing is charged
  if (!config.cronSecret) throw new AppError('Renewals not configured. Set CRON_SECRET on the server.', 503);
  const given = Buffer.from(String(req.headers.authorization || ''));
  const want = Buffer.from(`Bearer ${config.cronSecret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) throw new AppError('Unauthorized.', 401);
  return ApiResponse.success(res, 200, 'Renewals processed', await forEachCompany(() => runRenewals()));
});

/** Whether card payments are on, and the publishable key the portals can fall back to. */
export const getPaymentConfig = asyncHandler(async (_req: Request, res: Response) => {
  const account = isStripeConfigured() ? await companyStripeAccount() : null;
  const configured = account !== null;
  return ApiResponse.success(res, 200, 'Payment configuration', {
    configured,
    publishableKey: configured ? config.stripe.publishableKey : '',
    stripeAccount: account || '',
  });
});

export const getCards = asyncHandler(async (req: Request, res: Response) => {
  await getStripe();
  const ownerId = resolveCardOwner(user(req), req.query.userId);
  const cards = await listCards(await getCustomerId(ownerId));
  return ApiResponse.success(res, 200, 'Saved cards retrieved', cards);
});

export const postSetupIntent = asyncHandler(async (req: Request, res: Response) => {
  await getStripe();
  const data = await createSetupIntent(String(user(req)._id));
  return ApiResponse.success(res, 201, 'Card setup started', data);
});

export const patchDefaultCard = asyncHandler(async (req: Request, res: Response) => {
  await getStripe();
  const cards = await setDefaultCard(String(user(req)._id), String(req.params.paymentMethodId));
  return ApiResponse.success(res, 200, 'Default card updated', cards);
});

export const deleteCard = asyncHandler(async (req: Request, res: Response) => {
  await getStripe();
  const cards = await removeCard(String(user(req)._id), String(req.params.paymentMethodId));
  return ApiResponse.success(res, 200, 'Card removed', cards);
});

export const getOrderCards = asyncHandler(async (req: Request, res: Response) => {
  await getStripe();
  const data = await cardsForOrder(String(req.params.id), user(req));
  return ApiResponse.success(res, 200, 'Cards for order retrieved', data);
});

export const postChargeOrder = asyncHandler(async (req: Request, res: Response) => {
  await getStripe();
  const data = await chargeOrder(String(req.params.id), String(req.body?.paymentMethodId || ''), user(req));
  return ApiResponse.success(res, 200, 'Payment processed', data);
});

/** What the checkout may offer: Prepaid (with balance) and Invoice Later. Staff pass ?userId= for the customer they order for. */
export const getBilling = asyncHandler(async (req: Request, res: Response) => {
  const accountId = await billingAccountId(user(req), req.query.userId);
  // Prepaid shows the balance the order would really use: the customer's own, else their office's.
  const type = String(req.query.type || '') || undefined;
  const { prepaidEnabled, prepaidBalance, viaOffice, accountName } = await prepaidSource(accountId, type);
  const own = await billingOptions(accountId);
  const cov = await officeCoverage(accountId, type);
  // The office's balance is never shown to the agent: they only learn the order is paid under the office prepaid account.
  const hideBalance = viaOffice && !isStaff(user(req));
  // A card order for a service the office covers is charged to the office's default card (never the agent's).
  const office = await officeCardInfo(accountId, type);
  return ApiResponse.success(res, 200, 'Billing options retrieved', {
    officeCard: office.card ? { brand: office.card.brand, last4: office.card.last4 } : null,
    officeCardMissing: !!office.via && isStripeConfigured() && !office.card,
    ...own,
    invoiceLater: await invoiceLaterAllowed(accountId, type),
    prepaidEnabled,
    prepaidBalance: hideBalance ? 0 : prepaidBalance,
    balanceHidden: hideBalance,
    prepaidFrom: viaOffice ? accountName : '',
    // The checkout warns when the agent's office pays for some services but not this one.
    officeNotCovered: !!cov?.notCovered,
    officeName: cov?.office.name || '',
  });
});

export const getAccount = asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.userId);
  return ApiResponse.success(res, 200, 'Billing account retrieved', { ...(await billingOptions(id)), history: await prepaidHistory(id) });
});

export const patchAccount = asyncHandler(async (req: Request, res: Response) => {
  const data = await updateBillingAccount(String(req.params.userId), req.body || {});
  return ApiResponse.success(res, 200, 'Billing account updated', data);
});

export const postTopUp = asyncHandler(async (req: Request, res: Response) => {
  const data = await topUpPrepaid(String(req.params.userId), req.body?.amount, req.body?.note, user(req));
  return ApiResponse.success(res, 201, 'Prepaid balance updated', data);
});

export const postWithdraw = asyncHandler(async (req: Request, res: Response) => {
  const data = await withdrawPrepaid(String(req.params.userId), req.body?.amount, req.body?.reason, user(req));
  return ApiResponse.success(res, 200, 'Balance refunded', data);
});

export const deleteTopUp = asyncHandler(async (req: Request, res: Response) => {
  const data = await removePrepaidEntry(String(req.params.userId), String(req.params.entryId));
  return ApiResponse.success(res, 200, 'Balance record removed', data);
});
