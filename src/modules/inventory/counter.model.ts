import mongoose, { Schema } from 'mongoose';
import { currentCompany, DEFAULT_COMPANY } from '../tenant/context';

/** Atomic sequence counters (used for short, human-readable inventory item IDs). */
const counterSchema = new Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

export const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);

/** Every sign company counts on its own; the first one keeps the original keys. */
const companyKey = (key: string) => (currentCompany() === DEFAULT_COMPANY ? key : `${currentCompany()}:${key}`);

/** Makes sure the next number handed out is above `min`. */
export const raiseSequence = async (key: string, min: number) => {
  await Counter.updateOne({ _id: companyKey(key) }, { $max: { seq: min } }, { upsert: true });
};

export const nextSequence = async (key: string): Promise<number> => {
  const doc: any = await Counter.findOneAndUpdate(
    { _id: companyKey(key) },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  ).lean();
  return doc.seq as number;
};
