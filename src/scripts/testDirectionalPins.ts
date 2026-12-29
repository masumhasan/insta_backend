import assert from 'node:assert';
import { optimizeRouteWaypoints } from '../modules/order/route.helper';

const wh = [{ _id: 'w', name: 'WH', location: 'Dallas', lat: 32.78, lng: -96.8 }];
const order = (spec: any) => ({ _id: 'o1', orderNumber: 'ORD-1', address: '1 Main St, Dallas', type: 'Other Services', specifications: spec });
const stops = (spec: any) => optimizeRouteWaypoints({ warehouses: wh, orders: [order(spec)], mode: 'manual' }).waypoints.filter((w: any) => w.type === 'stop');

assert.equal(stops({ lat: 32.8, lng: -96.8 }).length, 1, 'no pins: one stop');
const pins = [{ lat: 32.81, lng: -96.81, label: 'Main & 5th' }, { lat: 32.82, lng: -96.82, label: '' }, { lat: 'x', lng: 1 }];
const s = stops({ lat: 32.8, lng: -96.8, directionalPins: pins });
assert.equal(s.length, 2, 'bad pin dropped');
assert.deepEqual(s.map((x: any) => x.id), ['ORD-1-P1', 'ORD-1-P2']);
assert.equal(s[1].lat, 32.82);
assert.equal(stops({ directionalPins: Array.from({ length: 30 }, (_, i) => ({ lat: 32 + i / 100, lng: -96 })) }).length, 20, 'capped at 20');
console.log('directional pins ok');
