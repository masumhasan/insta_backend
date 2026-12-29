/** Offline checks (no database): multi sign type links of sizes / options and the package min / max signs. Run: npx ts-node src/scripts/testSignTypeLinks.ts */
import assert from 'assert';
import { signTypesOf } from '../modules/catalog/catalog.signTypes';
import { cleanPackageQuantity } from '../modules/catalog/catalog.packageQuantity';

// A size saved before multi sign types only has its single category; a new one lists them all.
assert.deepStrictEqual(signTypesOf({ type: 'size', category: 'Rider (Single Ply)' }), ['Rider (Single Ply)']);
assert.deepStrictEqual(signTypesOf({ type: 'size', category: 'A', options: { signTypes: ['A', 'B'] } }), ['A', 'B']);
// An old option has no sign types: it stays offered for every sign type.
assert.deepStrictEqual(signTypesOf({ type: 'option', options: { appliesTo: ['sign'] } }), []);

// Package min / max.
const d: any = { minQuantity: '2', maxQuantity: 5 };
cleanPackageQuantity(d);
assert.deepStrictEqual([d.minQuantity, d.maxQuantity], [2, 5]);
const e: any = { maxQuantity: 3 };
cleanPackageQuantity(e, { minQuantity: 1, maxQuantity: 9 });
assert.deepStrictEqual([e.minQuantity, e.maxQuantity], [1, 3]);
assert.throws(() => cleanPackageQuantity({ minQuantity: 6, maxQuantity: 5 }), /cannot be lower/);
const none: any = { title: 'x' };
cleanPackageQuantity(none);
assert.strictEqual(none.minQuantity, undefined);
console.log('sign type links + package quantity OK');
