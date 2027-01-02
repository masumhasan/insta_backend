import assert from 'node:assert';
import { optimizeRouteWaypoints } from '../modules/order/route.helper';
import { applySaved, groupBySavedRoute, markEnRoute } from '../modules/order/route.saved';
import { routeStatusOf, stopStamp } from '../modules/order/route.status';
import { isWaitingForRemoval, inFieldWindow } from '../modules/order/order.query';

// Saved routes and technician work lists (offline).
const order = (n: string, lat: number, installerEmail = 'a@x.com', status = 'Scheduled Up') => ({ _id: n, orderNumber: n, installerEmail, status, address: n, specifications: { lat, lng: -96.8 } });
const orders = [order('#1', 32.79), order('#2', 32.9), order('#3', 32.81), order('#4', 32.85, 'b@x.com')];

const saved = applySaved(orders.slice(0, 3), ['#2', '#9', '#1']);
assert.deepEqual(saved.sorted.map((o) => o.orderNumber), ['#2', '#1', '#3'], 'saved order first, new orders last, gone ones ignored');
assert.deepEqual([...saved.added], ['#3']);
assert.equal(saved.routed, true);
assert.equal(applySaved(orders, []).routed, false, 'no saved route: nothing is generated');

const split = groupBySavedRoute(orders, [{ installerEmail: 'a@x.com', orderNumbers: ['#3', '#1'] }, { installerEmail: 'b@x.com', orderNumbers: ['#gone'] }]);
assert.deepEqual(split.groups.map((g) => g.email), ['a@x.com']);
assert.deepEqual(split.rest.map((o) => o.orderNumber), ['#4'], 'a route with none of its orders left does not count');

const wh = [{ _id: 'w', name: 'WH', location: 'Dallas', lat: 32.78, lng: -96.8 }];
const stopsOf = (list: any[], mode: string) => optimizeRouteWaypoints({ warehouses: wh, orders: list, mode }).waypoints.filter((w) => w.type === 'stop');
assert.deepEqual(stopsOf(saved.sorted, 'manual').map((w) => w.orderNumber), ['#2', '#1', '#3'], 'manual keeps the saved order');
assert.deepEqual(stopsOf(orders.slice(0, 3), 'optimize').map((w) => w.orderNumber), ['#1', '#3', '#2'], 'shortest is nearest first');
assert.equal(stopsOf([orders[0], { ...orders[1], dueDate: 'Rush' }], 'fastest')[0].orderNumber, '#2', 'rush first');

const driven = stopsOf([{ ...orders[0], status: 'Installed' }, { ...orders[1], status: 'On Hold' }, orders[2]], 'manual');
assert.deepEqual(markEnRoute(driven).map((w) => !!w.enRoute), [false, false, true], 'en route moves past finished and held stops');

const stop = (o: any, status: string) => ({ ...o, routeStop: stopStamp(o, status) });
const marked = (list: any[]) => markEnRoute(stopsOf(list, 'manual')).map((w) => !!w.enRoute);
assert.deepEqual(marked([stop(orders[0], 'Rescheduled'), orders[1], orders[2]]), [false, true, false], 'a called off stop is skipped');
assert.deepEqual(marked([orders[0], stop(orders[1], 'In Progress'), orders[2]]), [false, true, false], 'the stop being worked on is the current one');
assert.equal(routeStatusOf(orders[0]), 'Upcoming');
assert.equal(routeStatusOf({ ...stop(orders[0], 'Canceled'), dueDate: '2027-02-01' }), 'Upcoming', 'a new date is a new visit');
assert.equal(routeStatusOf({ ...stop(orders[0], 'Arrived'), status: 'Installed' }), 'Completed');

assert.equal(isWaitingForRemoval({ type: 'Installation', status: 'Pending Down' }), true);
assert.equal(isWaitingForRemoval({ type: 'Removal', status: 'Scheduled Down' }), false, 'the removal itself stays');
assert.equal(inFieldWindow({ type: 'Installation', status: 'Pending Down', dueDate: 'Rush' }, new Date()), false);
console.log('route rules ok');
