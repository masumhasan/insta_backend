import Stripe from 'stripe';
import { config } from '../../config/env';
import { AppError } from '../../utils/apiError';
import { currentCompany, DEFAULT_COMPANY } from '../tenant/context';
import { SignCompany } from '../tenant/signCompany.model';

const clients = new Map<string, Stripe>();

/** True when STRIPE_SECRET_KEY is set. The server boots without it; payment routes then answer 503. */
export const isStripeConfigured = (): boolean => !!config.stripe.secretKey;

export const assertStripeConfigured = (): void => {
  if (!isStripeConfigured()) throw new AppError('Payments not configured. Set STRIPE_SECRET_KEY on the server.', 503);
};

/**
 * The Stripe account the current sign company's money goes to: its connected account id, '' for the platform's own
 * account (the first company until it connects one), or null when the company cannot take card payments yet.
 */
export const companyStripeAccount = async (): Promise<string | null> => {
  const id = currentCompany();
  const row = await SignCompany.findById(id).select('stripeAccountId').lean<{ stripeAccountId?: string }>();
  return row?.stripeAccountId || (id === DEFAULT_COMPANY ? '' : null);
};

/** A Stripe client for the current company (its customers, cards and charges live on its own account). */
export const getStripe = async (): Promise<Stripe> => {
  assertStripeConfigured();
  const account = await companyStripeAccount();
  if (account === null) throw new AppError('Card payments are not set up for this sign company yet.', 503);
  let client = clients.get(account);
  if (!client) {
    client = new Stripe(config.stripe.secretKey, { maxNetworkRetries: 1, appInfo: { name: 'Instapost' }, ...(account ? { stripeAccount: account } : {}) });
    clients.set(account, client);
  }
  return client;
};

export const isStripeError = (err: unknown): err is { type: string; code?: string; message: string; decline_code?: string } =>
  !!err && typeof err === 'object' && typeof (err as any).type === 'string' && String((err as any).type).startsWith('Stripe');
