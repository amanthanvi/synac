import assert from 'node:assert/strict';
import test from 'node:test';

import { canonicalJson, hashCanonical } from './canonical.ts';

test('canonical hashes ignore object insertion order', () => {
  assert.equal(
    canonicalJson({ z: 1, a: { y: 2, x: 3 } }),
    canonicalJson({ a: { x: 3, y: 2 }, z: 1 }),
  );
  assert.equal(hashCanonical({ z: 1, a: 2 }), hashCanonical({ a: 2, z: 1 }));
});
