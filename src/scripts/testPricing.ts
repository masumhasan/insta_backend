// Run: npx ts-node src/scripts/testPricing.ts   (offline, no database)
import assert from 'node:assert/strict';
import { computeTotals, DEFAULT_PRICING, withExtraCharge } from '../modules/order/order.pricing';
import { customPrintPrice, itemFeeOf, normalizeSize, setupTotal } from '../modules/order/order.postMath';
import { computeSlots, toMinutes } from '../modules/ops/ops.availability';
import { bestDiscount } from '../modules/order/order.discounts';
import { travelFeeFromAreas, NO_TRAVEL_FEE } from '../modules/order/order.travel';
import { payoutLines } from '../modules/invoice/technicianPayout.service';

const cfg = DEFAULT_PRICING; // rush 25, card 3%, tax 8.25%

// Card order, no rush, no discount: taxable 100 -> fee 3.00, tax 8.25, total 111.25
assert.deepEqual(computeTotals({ subtotal: 100, rush: false, creditCard: true, discountAmount: 0 }, cfg), {
  subtotal: 100, discountAmount: 0, rushFee: 0, travelFee: 0, creditCardFee: 3, taxAmount: 8.25, totalAmount: 111.25,
});

// Invoice order has no card fee; rush adds the rush fee before tax: taxable 125 -> tax 10.31
const inv = computeTotals({ subtotal: 100, rush: true, creditCard: false, discountAmount: 0 }, cfg);
assert.equal(inv.rushFee, 25);
assert.equal(inv.creditCardFee, 0);
assert.equal(inv.taxAmount, 10.31);
assert.equal(inv.totalAmount, 135.31);

// Travel fee is its own line, taxed with the rush fee and not discounted: taxable 100 + 12 -> tax 9.24, total 121.24 (invoice).
const trav = computeTotals({ subtotal: 100, rush: false, creditCard: false, discountAmount: 0, travelFee: 12 }, cfg);
assert.equal(trav.travelFee, 12);
assert.equal(trav.taxAmount, 9.24);
assert.equal(trav.totalAmount, 121.24);

// Travel fee from a Service Area: distance bands from the centre pin; outside the radius or past the last band = no fee.
const centre = { lat: 34.7, lng: -86.75 };
const area = { name: 'Metro', ...centre, radiusMiles: 40, charges: [{ toMiles: 20, fee: 0 }, { toMiles: 40, fee: 25 }] };
const north = (miles: number) => ({ lat: centre.lat + miles / 69.1, lng: centre.lng });
assert.deepEqual(travelFeeFromAreas(north(10), [area]), { fee: 0, miles: 10, areaName: 'Metro' });
assert.equal(travelFeeFromAreas(north(30), [area]).fee, 25);
assert.deepEqual(travelFeeFromAreas(north(60), [area]), NO_TRAVEL_FEE);
assert.deepEqual(travelFeeFromAreas(north(5), []), NO_TRAVEL_FEE);
assert.equal(travelFeeFromAreas(north(500), [{ ...area, radiusMiles: 0, charges: [{ toMiles: 0, fee: 9 }] }]).fee, 9); // flat fee, no radius

// A discount can never push the total below zero or exceed the order value.
const free = computeTotals({ subtotal: 20, rush: false, creditCard: true, discountAmount: 500 }, cfg);
assert.equal(free.discountAmount, 20);
assert.equal(free.totalAmount, 0);

// Negative subtotal is clamped to zero (the route rejects it earlier with a 400).
assert.equal(computeTotals({ subtotal: -5, rush: false, creditCard: true, discountAmount: 0 }, cfg).totalAmount, 0);

// Rates come from the config, not from constants in the maths.
assert.equal(computeTotals({ subtotal: 100, rush: false, creditCard: false, discountAmount: 0 }, { rushFee: 0, creditCardFeePct: 0, taxRatePct: 10 }).totalAmount, 110);

// Post setups (New Sign Install, 1–3 posts): each post = its own install fee + the fee of each mounted item.
assert.deepEqual(setupTotal(45, [10, 5, 5]), { itemsFee: 20, total: 65 });
assert.deepEqual(setupTotal(40, []), { itemsFee: 0, total: 40 });
assert.equal(setupTotal(45, [-3, 2.25]).itemsFee, 2.25);
// Item fee: sign-company rental = Rental Price + Install Price; an agent's own item = Unit Price + Install Price.
assert.equal(itemFeeOf({ ownerType: 'Sign company', rentalPrice: '$10.00', unitPrice: '$55.00', installPrice: '' }), 10);
assert.equal(itemFeeOf({ ownerType: 'Agent', assignedAgentId: 'x', rentalPrice: '$10.00', unitPrice: '$60.00', installPrice: '5' }), 5);
assert.equal(itemFeeOf({ ownerType: 'Sign company', rentalPrice: 'n/a' }), 0);
// Two posts at one address are two install fees.
const twoPosts = [setupTotal(45, [10]), setupTotal(40, [10, 5])].reduce((s, x) => s + x.total, 0);
assert.equal(twoPosts, 110);


// Media appointment slots: every 15 minutes, only when the whole shoot ends by close, never over a booked shoot.
const day = { open: toMinutes('11:00 AM - CDT')!, close: toMinutes('6:00 PM')!, capacity: 1 };
const openDay = computeSlots({ ...day, duration: 90, busy: [] });
assert.equal(openDay[0], '11:00 AM');
assert.equal(openDay[openDay.length - 1], '4:30 PM'); // 4:30 + 90 min = 6:00 PM
const booked = computeSlots({ ...day, duration: 60, busy: [{ start: toMinutes('1:00 PM')!, end: toMinutes('2:30 PM')! }] });
assert.ok(booked.includes('12:00 PM') && booked.includes('2:30 PM'));
assert.ok(!booked.includes('12:15 PM') && !booked.includes('2:15 PM') && !booked.includes('1:00 PM'));
// Two photographers can take overlapping shoots; a third overlapping one is refused.
const twoTeam = computeSlots({ ...day, capacity: 2, duration: 60, busy: [{ start: 780, end: 840 }, { start: 780, end: 840 }] });
assert.ok(!twoTeam.includes('1:00 PM') && computeSlots({ ...day, capacity: 2, duration: 60, busy: [{ start: 780, end: 840 }] }).includes('1:00 PM'));
// Today: nothing at or before the current time, aligned to the 15-minute grid.
assert.equal(computeSlots({ ...day, duration: 30, busy: [], notBefore: toMinutes('1:07 PM')! })[0], '1:15 PM');
assert.deepEqual(computeSlots({ ...day, duration: 480, busy: [] }), []);
// Custom (designed / uploaded) pieces: Printing size (rider sizes for riders) + material + option.
const printCat = {
  sizes: [{ name: '24" x 6"', price: 20, category: 'Rider' }, { name: '24x6', price: 50, category: 'Yard Sign' }, { name: '18x24', price: 30, category: 'Yard Sign' }],
  materials: [{ name: 'Reflective ACM', price: 6.5 }],
};
assert.equal(normalizeSize('24 in x 6 in'), '24x6');
assert.equal(customPrintPrice(printCat, { size: '24x6', material: 'reflective acm', optionPrice: 2, rider: true }), 28.5);
assert.equal(customPrintPrice(printCat, { size: '24x6', material: '', rider: false }), 50);
assert.equal(customPrintPrice(printCat, { size: '18 x 24', material: 'Unknown', rider: true }), 30);
assert.equal(customPrintPrice(printCat, { size: '', material: '', rider: true }), 0);
// Standing agent / office discounts: the base is the part of the order the rule's service covers; the best single rule wins.
const aRule = { targetType: 'agent' as const, targets: ['a1'], serviceKey: 'post:Hanging Post', discountType: 'percentage' as const, discountValue: 10, status: 'active' };
const order = { orderType: 'Installation', subtotal: 300, posts: [{ name: 'Hanging Post', total: 200 }, { name: 'Slider Post', total: 100 }] };
assert.equal(bestDiscount([aRule], { id: 'a1', office: '' }, order)?.amount, 20); // 10% of the Hanging Post only
assert.equal(bestDiscount([aRule], { id: 'a2', office: '' }, order), null); // another agent gets nothing
const officeRule = { ...aRule, targetType: 'office' as const, targets: ['Main Office'], serviceKey: 'type:Installation', discountType: 'fixed' as const, discountValue: 500 };
assert.equal(bestDiscount([officeRule], { id: 'a2', office: 'main office' }, order)?.amount, 300); // fixed never exceeds the base
assert.equal(bestDiscount([aRule, officeRule], { id: 'a1', office: 'Main Office' }, order)?.amount, 300); // best rule, not stacked
assert.equal(bestDiscount([{ ...aRule, status: 'inactive' }], { id: 'a1', office: '' }, order), null);
assert.equal(bestDiscount([{ ...aRule, validUntil: new Date('2000-01-01') }], { id: 'a1', office: '' }, order), null);
const media = { orderType: 'Media Services', subtotal: 400, items: [{ kind: 'package' as const, id: 'p1', price: 250 }, { kind: 'service' as const, id: 's1', price: 150 }] };
assert.equal(bestDiscount([{ ...aRule, targetType: 'all' as const, targets: [], serviceKey: 'package:p1' }], { id: 'x', office: '' }, media)?.amount, 25);
assert.equal(bestDiscount([{ ...aRule, targetType: 'all' as const, targets: [], serviceKey: 'service:s2' }], { id: 'x', office: '' }, media), null);
// Technician payouts: one line for the job's rate (x posts for a multi-post install) plus a line per add-on that has a rate.
const rates = [
  { name: 'Sign Install', price: 10, options: { serviceKey: 'type:Installation' } },
  { name: 'Shoe Covers', price: 5, options: { serviceKey: 'addon:64b000000000000000000001' } },
];
const install = payoutLines({ orderNumber: '9001', type: 'Installation', specifications: { postSetups: [{}, {}], addons: [{ id: '64b000000000000000000001' }, { id: '64b000000000000000000002' }] } }, rates);
assert.deepEqual(install.map((l) => [l.name, l.payout]), [['Sign Install', 20], ['Shoe Covers', 5]]);
const noRate = payoutLines({ orderNumber: '9002', type: 'Removal', specifications: {} }, rates);
assert.deepEqual(noRate.map((l) => [l.name, l.payout]), [['Removal', 0]]); // still listed so staff can fill it in
console.log('pricing tests passed');

// Extra charge: flat, added to the total. On a paid order the collected amount is kept and only the extra is outstanding.
assert.deepEqual(withExtraCharge({ totalAmount: 111.25, paymentStatus: 'Paid' }, 20), { totalAmount: 131.25, amountSettled: 111.25, paymentStatus: 'Unpaid' });
assert.deepEqual(withExtraCharge({ totalAmount: 111.25, paymentStatus: 'Unpaid' }, 20.5), { totalAmount: 131.75, amountSettled: 0, paymentStatus: 'Unpaid' });
assert.equal(withExtraCharge({ totalAmount: 100, paymentStatus: 'Unpaid', amountSettled: 40 }, 10).amountSettled, 40);
console.log('extra charge OK');
