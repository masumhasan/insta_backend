import assert from 'node:assert/strict';
import { assertStaffStatusChange } from '../modules/order/order.workflow';
const ok = (o: any, p: any) => assert.doesNotThrow(() => assertStaffStatusChange(o, p));
const no = (o: any, p: any) => assert.throws(() => assertStaffStatusChange(o, p), /automatically|photo|pull list/i);
const inst = { type: 'Installation', status: 'Assigned Up', installerName: 'Al', photos: [], pullList: [] };
ok(inst, { status: 'Delayed by Weather' });
ok(inst, { status: 'Cancelled' });
ok(inst, { status: 'Assigned Up' });                 // unchanged
no(inst, { status: 'Pending Up' });                  // manual status
no(inst, { status: 'On Hold' });
no(inst, { status: 'Installed' });                   // no proof photo
ok({ ...inst, photos: [{ imageUrl: 'https://a/b.jpg', source: 'field' }] }, { status: 'Installed' });
no({ ...inst, photos: [{ imageUrl: 'https://a/b.jpg', source: 'order' }] }, { status: 'Installed' }); // client photo is not proof
no({ ...inst, photos: [{ imageUrl: 'u' }], pullList: [{ checked: false }] }, { status: 'Installed' });
ok({ ...inst, status: 'Delayed by Weather' }, { status: 'Assigned Up' });        // resume
no({ ...inst, status: 'Delayed by Weather' }, { status: 'Pending Up' });         // has installer: must resume to Assigned
ok({ type: 'Removal', status: 'Delayed by Weather', installerName: '' }, { status: 'Pending Down' });
no({ type: 'Installation', status: 'Pending Up' }, { status: 'Installed' });     // not assigned yet
ok({ type: 'Sign Printing', status: 'Pending' }, { status: 'In Production' });   // manual pipeline
console.log('workflow checks passed');
