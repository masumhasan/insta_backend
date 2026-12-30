import type { Schema } from 'mongoose';
import { AppError } from '../../utils/apiError';
import { DEFAULT_COMPANY, tenant, TenantStore } from './context';

/** Makes a model belong to a sign company: every read and write is filtered to the current one. */

const QUERIES = [
  'countDocuments', 'deleteMany', 'deleteOne', 'distinct', 'find', 'findOne', 'findOneAndDelete',
  'findOneAndReplace', 'findOneAndUpdate', 'replaceOne', 'updateMany', 'updateOne',
] as const;

/** Records with no company (saved before there were several) belong to the first one. */
export const companyFilter = (companyId: string) => (companyId === DEFAULT_COMPANY ? { $in: [DEFAULT_COMPANY, null] } : companyId);

const need = (model: string): TenantStore => {
  const store = tenant();
  if (!store) throw new Error(`No sign company context for a ${model} query.`);
  return store;
};

/** `selfAccess` (users only): a query for the signed-in user's own id is never filtered. */
export function tenantScoped(schema: Schema, options: { selfAccess?: boolean } = {}) {
  schema.add({ signCompanyId: { type: String } });
  const isSelf = (store: TenantStore, id: unknown) => !!options.selfAccess && !!store.actorId && String(id) === store.actorId;

  schema.pre(QUERIES as any, { document: false, query: true }, function (this: any) {
    const store = need(this.model.modelName);
    if (store.platform) return;
    const filter = this.getFilter();
    if (isSelf(store, filter._id)) return;
    this.setQuery({ ...filter, signCompanyId: companyFilter(store.companyId) });

    const update = this.getUpdate?.();
    if (!update) return;
    // A record never moves to another company through an update: not through a pipeline, a rename or any operator.
    if (Array.isArray(update)) throw new AppError('Unsupported update.', 400);
    if (Object.values(update.$rename || {}).includes('signCompanyId')) throw new AppError('The sign company cannot be changed.', 400);
    for (const part of [update, ...Object.values<any>(update)]) if (part && typeof part === 'object') delete part.signCompanyId;
    if (/replace/i.test(this.op)) {
      update.signCompanyId = store.companyId; // a replacement is the whole record
      return;
    }
    // An upsert copies a plain filter value into the new record, but not the default company's `$in`.
    if (this.getOptions().upsert && store.companyId === DEFAULT_COMPANY) update.$setOnInsert = { ...update.$setOnInsert, signCompanyId: DEFAULT_COMPANY };
  });

  schema.pre('aggregate', function (this: any) {
    const store = need(this.model().modelName);
    if (!store.platform) this.pipeline().unshift({ $match: { signCompanyId: companyFilter(store.companyId) } });
  });

  schema.pre('save', function (this: any) {
    const store = need(this.constructor.modelName || 'embedded');
    if (this.isNew) {
      if (!store.platform) this.signCompanyId = store.companyId;
      else if (!this.signCompanyId) throw new Error('A new record needs a sign company.');
      return;
    }
    if (store.platform || isSelf(store, this._id)) return;
    if (!this.isSelected('signCompanyId')) return; // loaded through a filtered query without this field
    if (this.isModified('signCompanyId') || (this.signCompanyId || DEFAULT_COMPANY) !== store.companyId) {
      throw new AppError('This record belongs to another sign company.', 404);
    }
  });

  schema.pre('insertMany', function (this: any, next: (err?: Error) => void, docs: any) {
    const store = need(this.modelName);
    for (const doc of [docs].flat()) {
      if (!store.platform) doc.signCompanyId = store.companyId;
      else if (!doc.signCompanyId) return next(new Error('A new record needs a sign company.'));
    }
    next();
  });

  schema.pre('bulkWrite' as any, function (this: any, next: (err?: Error) => void, ops: any[]) {
    const store = need(this.modelName);
    if (store.platform) return next();
    for (const op of ops) {
      const [kind, body] = Object.entries<any>(op)[0];
      if (kind === 'insertOne') body.document.signCompanyId = store.companyId;
      else {
        body.filter = { ...body.filter, signCompanyId: companyFilter(store.companyId) };
        for (const part of [body.update, body.update?.$set, body.replacement]) if (part) delete part.signCompanyId;
        if (kind === 'replaceOne') body.replacement.signCompanyId = store.companyId;
        if (body.upsert && body.update && store.companyId === DEFAULT_COMPANY) body.update.$setOnInsert = { ...body.update.$setOnInsert, signCompanyId: DEFAULT_COMPANY };
      }
    }
    next();
  });
}
