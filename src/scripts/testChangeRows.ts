import assert from 'node:assert/strict';
import { isOriginalRow, tidyChangeRow, ORIGINAL_GROUP, NEW_GROUP } from '../modules/order/order.workflow';

// Offline check: Sign Change cards use the new names, old saved names are upgraded, original pieces are always ticked. Run: npx ts-node src/scripts/testChangeRows.ts
const old = tidyChangeRow({ group: 'Original install (being replaced)', groupNote: 'What is on the property now', checked: false });
assert.deepEqual(old, { group: ORIGINAL_GROUP, groupNote: '', checked: true });
assert.deepEqual(tidyChangeRow({ group: 'New / replacement items', groupNote: 'What the installer brings', checked: false }), { group: NEW_GROUP, groupNote: '', checked: false });
assert.equal(isOriginalRow({ group: 'Original install (being replaced)' }), true);
assert.equal(isOriginalRow({ group: ORIGINAL_GROUP }), true);
assert.equal(isOriginalRow({ group: 'Add-On Services' }), false);
const other = { group: 'Add-On Services', groupNote: 'Selected by Agent', checked: false };
assert.equal(tidyChangeRow(other), other);
console.log('change row tests passed');
