import { z } from 'zod';
import { AppError } from '../../utils/apiError';

/** Manual payment methods staff can record. Card payments stay on the Stripe flow (`/payments/*`). */
export const MANUAL_PAYMENT_METHODS = ['ACH', 'Check', 'Cash', 'Other'] as const;

const round2 = (n: number) => Number(n.toFixed(2));

const recordPaymentSchema = z
  .object({
    amount: z.coerce.number({ invalid_type_error: 'Payment amount must be a number.' }).positive('Payment amount must be greater than zero.').max(10_000_000),
    method: z
      .string()
      .trim()
      .transform((v) => MANUAL_PAYMENT_METHODS.find((m) => m.toLowerCase() === v.toLowerCase()) as (typeof MANUAL_PAYMENT_METHODS)[number])
      .refine((v) => !!v, `Payment method must be one of ${MANUAL_PAYMENT_METHODS.join(', ')}.`),
    reference: z.string().trim().max(200).default(''),
    date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Payment date must be YYYY-MM-DD.')
      .optional(),
  })
  .refine((v) => !['ACH', 'Check'].includes(v.method) || v.reference.length > 0, {
    path: ['reference'],
    message: 'Enter the check number or ACH reference.',
  });

export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

/** Accepts the body of `POST /invoices/client/:id/pay` (old `paymentAmount` / `paymentMethod` names still work). */
export const parseRecordPayment = (body: any): RecordPaymentInput => {
  const parsed = recordPaymentSchema.safeParse({
    amount: body?.amount ?? String(body?.paymentAmount ?? '').replace(/[^0-9.-]/g, ''),
    method: body?.method ?? body?.paymentMethod ?? '',
    reference: body?.reference ?? body?.notation ?? '',
    date: body?.date || body?.paymentDate || undefined,
  });
  if (!parsed.success) throw new AppError(parsed.error.issues[0]?.message || 'Invalid payment.', 400);
  return parsed.data;
};

/** What has been collected and what is still owed. Invoices paid before payments were tracked count as fully paid. */
export const invoiceBalance = (doc: { price?: number; payment?: string; payments?: { amount: number }[] }) => {
  const price = Number(doc.price) || 0;
  const list = Array.isArray(doc.payments) ? doc.payments : [];
  const settled = ['Paid', 'Refunded', 'Partially Refunded'].includes(String(doc.payment));
  const amountPaid = round2(list.length ? list.reduce((s, p) => s + (Number(p.amount) || 0), 0) : settled ? price : 0);
  const balanceDue = ['Unpaid', 'Failed'].includes(String(doc.payment)) ? round2(Math.max(0, price - amountPaid)) : 0;
  return { amountPaid, balanceDue };
};
