// Run: npx ts-node src/scripts/testPricing.ts   (offline, no database)
import assert from 'node:assert/strict';
import { computeTotals, DEFAULT_PRICING, withExtraCharge } from '../modules/order/order.pricing';
import { customPrintPrice, itemFeeOf, normalizeSize, setupTotal } from '../modules/order/order.postMath';
import { computeSlots, toMinutes } from '../modules/ops/ops.availability';
import { bestDiscount } from '../modules/order/order.discounts';
import { cityMatches, realAddress, stateFromAddress, taxForAddress, usesTaxRegions } from '../modules/order/order.tax';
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

// Card fee options (fixed, after-tax basis, waive above) and flat-dollar tax
const base = { rushFee: 0, creditCardFeePct: 3, taxRatePct: 10 };
const T = (cfgx: any) => computeTotals({ subtotal: 100, rush: false, creditCard: true, discountAmount: 0 }, { ...base, ...cfgx });
assert.equal(T({}).creditCardFee, 3); // before tax: 3% of 100
assert.equal(T({ ccBasis: 'after_tax' }).creditCardFee, 3.3); // 3% of 110
assert.equal(T({ creditCardFeePct: 0, creditCardFeeFixed: 0.3 }).creditCardFee, 0.3); // flat only
assert.equal(T({ creditCardFeeFixed: 0.3 }).creditCardFee, 3.3); // combined
assert.equal(T({ ccWaiveAbove: 105 }).creditCardFee, 0); // 110 before the fee is above 105
assert.equal(T({ ccWaiveAbove: 150 }).creditCardFee, 3);
assert.equal(T({ taxRatePct: 5, taxFlat: 2 }).taxAmount, 7); // 5% + $2
assert.equal(T({ taxRatePct: 5, taxFlat: 2 }).totalAmount, 110); // 100 + 3 + 7
assert.equal(computeTotals({ subtotal: 0, rush: false, creditCard: true, discountAmount: 0 }, { ...base, taxFlat: 2, creditCardFeeFixed: 0.3 }).totalAmount, 0); // nothing to charge, no flat extras

// Tax regions: state + county + city stack, wrong state / unrelated rows do not apply
const R: any[] = [
  { taxRegion: 'state', state: 'TX', regionName: 'Texas', taxType: 'percentage', taxRate: '6.25', isActive: true },
  { taxRegion: 'city', state: 'TX', regionName: 'Dallas', taxType: 'percentage', taxRate: '1', isActive: true },
  { taxRegion: 'city', state: 'TX', regionName: 'Austin', taxType: 'percentage', taxRate: '1', isActive: true },
  { taxRegion: 'county', state: 'TX', regionName: 'Dallas', taxType: 'percentage', taxRate: '0.5', isActive: false },
  { taxRegion: 'federal', taxType: 'flat_fee', taxRate: '2', isActive: true },
  { taxRegion: 'select', taxType: 'select', taxRate: '', isActive: false },
];
assert.equal(stateFromAddress('118 W Tucker St, Fort Worth, TX 76104, USA'), 'TX');
assert.equal(stateFromAddress('213 Basil Court, Dallas, Texas 75204, United States'), 'TX');
assert.equal(stateFromAddress('5 Main St, Charleston, West Virginia 25301'), 'WV');
assert.equal(usesTaxRegions(undefined), false); // Sales Taxes never saved: legacy flat rate
assert.equal(usesTaxRegions([R[5]]), true); // saved, nothing set up: no tax at all
assert.equal(usesTaxRegions(R), true);
// City names: case and spaces do not matter and the word "City" is optional on either side
assert.ok(cityMatches('Huntsville', '104 Southside Square, Huntsville, AL 35801'));
assert.ok(cityMatches('  HUNTSVILLE ', '104 Southside Square, huntsville, AL 35801'));
assert.ok(cityMatches('Huntsville City', '104 Southside Square, Huntsville, AL 35801'));
assert.ok(cityMatches('Huntsville', '1 Main St, AL', 'Huntsville City'));
assert.ok(cityMatches('Oklahoma City', '1 Main St, Oklahoma City, OK 73102'));
assert.ok(!cityMatches('Oklahoma City', '1 Main St, Tulsa, Oklahoma 74103')); // "City" is kept when what is left is a state name
assert.ok(!cityMatches('Madison', '104 Southside Square, Huntsville, AL 35801'));
(async () => {
  assert.deepEqual(await taxForAddress(R, '213 Basil Court, Dallas, Texas 75204, United States'), { pct: 7.25, flat: 2 });
  assert.deepEqual(await taxForAddress(R, '118 W Tucker St, Fort Worth, TX 76104, USA'), { pct: 6.25, flat: 2 }); // state only, no Dallas city tax
  assert.deepEqual(await taxForAddress(R, '1 Main St, Portland, OR 97201'), { pct: 0, flat: 2 }); // outside every state: federal only
  assert.deepEqual(await taxForAddress(R, ''), { pct: 6.25, flat: 2 }); // estimate with no address: single configured state
  // Alabama case from the client (Huntsville): State row, City row, and a City row left without its name (ignored).
  const addr = '104 Southside Square, Huntsville, AL 35801, USA';
  const AL: any[] = [
    { taxRegion: 'state', state: 'AL', regionName: 'Alabama', taxType: 'percentage', taxRate: '4', isActive: true },
    { taxRegion: 'city', state: 'AL', regionName: 'Huntsville', taxType: 'percentage', taxRate: '2', isActive: true },
    { taxRegion: 'city', state: 'AL', regionName: '', taxType: 'percentage', taxRate: '9', isActive: true },
  ];
  assert.deepEqual(await taxForAddress(AL, addr), { pct: 6, flat: 0 });
  assert.deepEqual(await taxForAddress(AL.slice(0, 1), addr), { pct: 4, flat: 0 }); // State only
  assert.deepEqual(await taxForAddress(AL.slice(1, 2), addr), { pct: 2, flat: 0 }); // City only
  const withCity = (regionName: string) => [AL[0], { ...AL[1], regionName }];
  assert.deepEqual(await taxForAddress(withCity('Huntsville City'), addr), { pct: 6, flat: 0 }); // "City" typed: still matches
  assert.deepEqual(await taxForAddress(withCity(' huntsville '), addr), { pct: 6, flat: 0 }); // case and spaces ignored
  assert.deepEqual(await taxForAddress(AL.slice(2), addr), { pct: 0, flat: 0 }); // City row without a name: not applied
  assert.deepEqual(await taxForAddress([], addr), { pct: 0, flat: 0 }); // no region: no tax
  assert.deepEqual(await taxForAddress(AL, '1 Main St, Dallas, TX 75201'), { pct: 0, flat: 0 }); // other state
  const none = computeTotals({ subtotal: 20, rush: false, creditCard: true, discountAmount: 0 }, { rushFee: 0, creditCardFeePct: 0, taxRatePct: 0 });
  assert.equal(none.taxAmount, 0); // the portals hide the Tax line at 0
  assert.equal(none.creditCardFee, 0); // fee off: card line hidden
  assert.equal(none.totalAmount, 20);
  console.log('tax regions OK');
  assert.equal(realAddress('Add to Inventory (no delivery address)'), '', 'a print order kept in stock has no place to tax or geocode');
  assert.equal(realAddress(' 12 Oak St, Dallas, TX '), '12 Oak St, Dallas, TX');
})();
