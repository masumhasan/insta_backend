// Run: npx ts-node src/scripts/testGeocode.ts  (no network, no database)
import assert from 'node:assert/strict';
import { looserQueries } from '../modules/geo/geocode.service';

// An address Google cannot match as written falls back to its ZIP, then to city/state (never left unmapped).
assert.deepEqual(looserQueries('298 Harbin Road Harvest, AL 35757'), ['35757']);
assert.deepEqual(looserQueries('450 Tech Ridge Rd, Austin, TX'), ['Austin, TX']);
assert.deepEqual(looserQueries('Warehouse'), []);

console.log('geocode tests passed');
