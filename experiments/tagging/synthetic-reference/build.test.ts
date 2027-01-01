import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { parseBuildOptions } from './build.ts';

test('build CLI accepts the package-manager argument separator', () => {
  assert.deepEqual(
    parseBuildOptions([
      '--',
      '--models',
      'models.json',
      '--runtime',
      'runtime.json',
      '--output',
      'run',
    ]),
    {
      models: path.resolve('models.json'),
      runtime: path.resolve('runtime.json'),
      output: path.resolve('run'),
    },
  );
});
