// The legacy CLI has no cross-key transactions. Refuse writes to mixed collections.
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_KV_ENTRIES } from '../seed/example-data.ts';

const [operation, ...args] = process.argv.slice(2);
const { values: { app, user, apply } } = parseArgs({
  args, options: { app: { type: 'string' }, user: { type: 'string' }, apply: { type: 'boolean' } },
});
if (!['seed', 'clear'].includes(operation) || ![app, user].every(v => v && !/^-|\s/.test(v))) {
  throw new Error('Specify --app <disposable-app> --user <test-account>. Preview is the default.');
}

function kv(action, key, input) {
  const scope = key.startsWith('state/') ? ['--user', user] : [];
  return execFileSync('moe', ['kv', action, '--app', app, ...scope, key, ...(input ? ['-'] : [])],
    { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 2 ** 21 });
}

function read(key) {
  try {
    const value = JSON.parse(kv('get', key));
    if (value === null) throw new Error('An explicit null is not a missing key.');
    return value;
  } catch (error) {
    if (/moe:\s*not_found\b|\(http 404\)|(?:key|kv entry)[^\n]*(?:not found|does not exist)/i.test(error.stderr ?? '')) return null;
    throw new Error('Cannot verify ' + key + '. No further changes made.');
  }
}

const entries = Object.entries(EXAMPLE_KV_ENTRIES);
const snapshot = {};
const planned = [];
for (const [key, example] of entries) {
  const current = read(key);
  if (current !== null && !isDeepStrictEqual(current, example)) {
    throw new Error('Refusing to modify non-example or edited data at ' + key);
  }
  snapshot[key] = current;
  if ((operation === 'seed') === (current === null)) planned.push(key);
}

console.log(operation, app, user, planned.length ? planned.join(', ') : 'No changes');
if (!apply) console.log('Preview only. Pause other writers before using --apply.');
if (apply && planned.length) {
  // Publish the index last. When clearing, stop advertising the lessons first.
  planned.sort((a, b) => (Number(a === 'content/index') - Number(b === 'content/index')) * (operation === 'seed' ? 1 : -1));
  const backup = join(mkdtempSync(join(tmpdir(), 'lingualab-')), 'before.json');
  writeFileSync(backup, JSON.stringify({ app, user, snapshot }), { mode: 0o600, flag: 'wx' });
  console.log('Private backup:', backup);
  for (const key of planned) {
    if (!isDeepStrictEqual(read(key), snapshot[key])) throw new Error('Concurrent edit. Stopped at ' + key);
    try {
      if (operation === 'seed') kv('set', key, JSON.stringify(EXAMPLE_KV_ENTRIES[key]));
      else kv('rm', key);
      const expected = operation === 'seed' ? EXAMPLE_KV_ENTRIES[key] : null;
      if (!isDeepStrictEqual(read(key), expected)) throw new Error('Verification failed');
    } catch {
      throw new Error('Write failed at ' + key + '. Check the backup before continuing.');
    }
  }
}
