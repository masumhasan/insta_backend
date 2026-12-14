import assert from 'node:assert/strict';
import { assertStaffStatusChange } from '../modules/order/order.workflow';
const ok = (o: any, p: any) => assert.doesNotThrow(() => assertStaffStatusChange(o, p));
const no = (o: any, p: any) => assert.throws(() => assertStaffStatusChange(o, p), /automatically|photo|checklist/i);
const inst = { type: 'Installation', status: 'Scheduled Up', installerName: 'Al', photos: [], pullList: [] };
ok(inst, { status: 'Delayed by Weather' });
ok(inst, { status: 'Cancelled' });
ok(inst, { status: 'Scheduled Up' });                 // unchanged
no(inst, { status: 'Pending Up' });                  // manual status
no(inst, { status: 'On Hold' });
no(inst, { status: 'Installed' });                   // no proof photo
ok({ ...inst, photos: [{ imageUrl: 'https://a/b.jpg', source: 'field' }] }, { status: 'Installed' });
no({ ...inst, photos: [{ imageUrl: 'https://a/b.jpg', source: 'order' }] }, { status: 'Installed' }); // client photo is not proof
no({ ...inst, photos: [{ imageUrl: 'u' }], pullList: [{ checked: false }] }, { status: 'Installed' });
ok({ ...inst, status: 'Delayed by Weather' }, { status: 'Scheduled Up' });        // resume
no({ ...inst, status: 'Delayed by Weather' }, { status: 'Pending Up' });         // has installer: must resume to Scheduled
ok({ type: 'Removal', status: 'Delayed by Weather', installerName: '' }, { status: 'Pending Down' });
no({ type: 'Installation', status: 'Pending Up' }, { status: 'Installed' });     // not assigned yet
ok({ type: 'Sign Printing', status: 'Pending' }, { status: 'In Production' });   // manual pipeline
no({ type: 'Media Services', status: 'Scheduled', installerName: 'Al' }, { status: 'Editing in Process' }); // media is automatic: no hand-set status
ok({ type: 'Media Services', status: 'Scheduled', installerName: 'Al' }, { status: 'Delayed by Weather' });
// A technician is required before any order type can be Scheduled; legacy "Assigned" still reads as Scheduled.
for (const type of ['Installation', 'Removal', 'Sign Change', 'For Sale Directionals', 'Open House Services', 'Media Services', 'Other Services']) {
  assert.throws(() => assertStaffStatusChange({ type, status: 'Pending', installerName: '' }, { status: 'Scheduled' }), /technician/i);
  assert.doesNotThrow(() => assertStaffStatusChange({ type, status: 'Pending', installerName: '' }, { status: 'Delayed by Weather' }));
}
ok({ ...inst, status: 'Assigned Up' }, { status: 'Delayed by Weather' });
ok({ ...inst, status: 'Assigned Up', photos: [{ imageUrl: 'https://a/b.jpg', source: 'field' }] }, { status: 'Installed' });
console.log('workflow checks passed');
