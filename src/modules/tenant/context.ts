import { AsyncLocalStorage, AsyncResource } from 'async_hooks';
import type { Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * Which sign company the current work belongs to. The database filter (tenant/plugin.ts) reads this, and refuses
 * to run a query when it is not set, so a forgotten context fails loudly instead of showing another company's data.
 */

/** The first sign company. Records saved before there were several have no `signCompanyId` and are its own. */
export const DEFAULT_COMPANY = 'instapost';

export interface TenantStore {
  companyId: string;
  /** Every company at once: only for sign-in, the daily jobs and the platform's own screens. */
  platform: boolean;
  /** The signed-in user: their own user record stays reachable while an Admin looks at another company. */
  actorId?: string;
}

const storage = new AsyncLocalStorage<TenantStore>();
let scriptStore: TenantStore | undefined;

/** Command-line scripts (seeds, tests) have no request: they work on one company. The server never calls this. */
export const setScriptCompany = (companyId: string) => {
  scriptStore = { companyId, platform: false };
};

export const tenant = (): TenantStore | undefined => storage.getStore() || scriptStore;

export const currentCompany = (): string => {
  const store = tenant();
  if (!store) throw new Error('No sign company context.');
  return store.companyId;
};

/** `fn` is awaited inside the context: a mongoose query only runs when awaited. */
export const runForCompany = <T>(companyId: string, fn: () => PromiseLike<T> | T): Promise<T> =>
  storage.run({ companyId, platform: false, actorId: tenant()?.actorId }, async () => await fn());

export const runAsPlatform = <T>(fn: () => PromiseLike<T> | T): Promise<T> =>
  storage.run({ companyId: tenant()?.companyId || DEFAULT_COMPANY, platform: true, actorId: tenant()?.actorId }, async () => await fn());

/** First middleware of every request: a fresh context, the default company until sign-in says otherwise. */
export const tenantContext = (_req: Request, _res: Response, next: NextFunction) => {
  storage.run({ companyId: DEFAULT_COMPANY, platform: false }, next);
};

export const setRequestCompany = (companyId: string, actorId?: string) => {
  const store = storage.getStore();
  if (!store) throw new Error('No request context.');
  store.companyId = companyId;
  store.actorId = actorId;
};

/** Multer finishes on a stream event, which loses the request's context: bind `next` to it. */
export const keepContext = (middleware: RequestHandler): RequestHandler => (req, res, next) =>
  middleware(req, res, AsyncResource.bind(next));
