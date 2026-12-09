import assert from 'node:assert/strict';
import { parseSqFt, priceForSqFt, sqFtTiers } from '../modules/catalog/catalog.mediaPricing';
import { orderSections } from '../modules/catalog/catalog.mediaSections';
import { photographerLines } from '../modules/invoice/technicianPayout.service';

// Offline checks: sq-ft tiers, section order, photographer payout lines.
const opts = {
  serviceRulesTotal: [
    { min: '0', max: '1500', price: '100' },
    { min: '1501', max: 'Infinity', price: '150', individualPrice: '150' },
    { min: '0', max: 'Infinity', price: '' },
  ],
};
const tiers = sqFtTiers(opts, 'serviceRules');
assert.equal(tiers.length, 2, 'rows without a price are ignored');
assert.equal(priceForSqFt(tiers, parseSqFt('1,200'), 90), 100);
assert.equal(priceForSqFt(tiers, parseSqFt('3,000'), 90), 150);
assert.equal(priceForSqFt(tiers, 0, 90), 90, 'no size entered keeps the base price');
assert.equal(priceForSqFt([], 2000, 90), 90, 'no tiers keeps the base price');
assert.equal(priceForSqFt(sqFtTiers({ serviceRulesAbove: [{ min: '0', max: '', price: '70' }] }, 'serviceRules'), 5000, 90), 70, 'falls back to Above Ground rules');

const sec = (key: string) => ({ key, title: key, imageUrl: '', items: [{ price: 1 } as any] });
const keys = (m: unknown) => orderSections([sec('a'), sec('b'), sec('packages')], m).map((s) => s.key).join();
assert.equal(keys(undefined), 'a,b,packages');
assert.equal(keys(['packages', 'b']), 'packages,b,a');
assert.equal(keys('packages_first'), 'packages,a,b');

const lines = photographerLines(
  { orderNumber: 'X1', specifications: { approxSqFt: '2,000', media: { lines: [
    { id: 's1', kind: 'service', name: 'Photos' },
    { id: 's2', kind: 'service', name: 'Unpaid' },
    { id: 's3', kind: 'service', name: 'Variable' },
    { id: 'p1', kind: 'package', name: 'Gold' },
  ] } } },
  [
    { _id: 's1', options: { photographerPaid: 'yes', photographerPaymentOption: 'Fixed', photographerPrice: '40' } },
    { _id: 's2', options: { photographerPaid: 'no', photographerPrice: '99' } },
    { _id: 's3', options: { photographerPaymentOption: 'Variable', photographerPrice: '10', payRulesTotal: [{ min: '1000', max: '3000', price: '55' }] } },
  ]
);
assert.deepEqual(lines.map((l) => [l.name, l.payout]), [['Photos', 40], ['Variable', 55], ['Gold', 0]]);
console.log('testMediaPricing: ok');
