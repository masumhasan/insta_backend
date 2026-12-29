// Run: npx ts-node src/scripts/testRouteChunks.ts  (no network)
import assert from 'node:assert/strict';
import { chunkPoints } from '../modules/geo/google.service';

const pts = (n: number) => Array.from({ length: n }, (_, i) => i);
assert.equal(chunkPoints(pts(1)).length, 0);
assert.deepEqual(chunkPoints(pts(27)).map((c) => c.length), [27]);
assert.deepEqual(chunkPoints(pts(28)).map((c) => c.length), [27, 2]);
const c = chunkPoints(pts(38)); // the 36-stop plan: warehouse + 36 stops + warehouse
assert.deepEqual(c.map((x) => x.length), [27, 12]);
assert.equal(c[0][26], c[1][0], 'chunks share the joining point');
assert.equal(c.flat().filter((v, i, a) => a.indexOf(v) === i).length, 38, 'every point is covered');
console.log('route chunk tests passed');
