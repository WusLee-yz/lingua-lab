import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('previews, verifies and safely retries sample operations with a fake MoEngine CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sample-test-'));
  try {
    const db = join(dir, 'data.json');
    writeFileSync(db, '{}');
    const data = () => JSON.parse(readFileSync(db, 'utf8'));
    writeFileSync(join(dir, 'moe'), `#!/usr/bin/env node
const fs = require('node:fs');
const [kind, action, flag, app, ...args] = process.argv.slice(2);
const key = args.at(action === 'set' ? -2 : -1);
const db = process.env.TEST_DB;
const data = JSON.parse(fs.readFileSync(db, 'utf8'));
if (kind !== 'kv' || flag !== '--app' || app !== 'demo' ||
    (key.startsWith('state/') && (args[0] !== '--user' || args[1] !== 'demo-user'))) process.exit(2);
if (action === 'get') {
  if (!(key in data)) { console.error('moe: not_found'); process.exit(1); }
  console.log(JSON.stringify(data[key]));
} else {
  if (process.env.STOP_AT === key) process.exit(1);
  if (action === 'rm') delete data[key];
  else data[key] = JSON.parse(fs.readFileSync(0, 'utf8'));
  fs.writeFileSync(db, JSON.stringify(data));
}
`, { mode: 0o700 });
    const run = (op, apply = false, stop = '') => execFileSync(
      process.execPath,
      ['--experimental-strip-types', 'scripts/example-kv.mjs', op, '--app', 'demo', '--user', 'demo-user', ...(apply ? ['--apply'] : [])],
      { encoding: 'utf8', stdio: 'pipe', env: {
        TEST_DB: db, TMPDIR: dir, STOP_AT: stop, PATH: dir + ':' + process.env.PATH,
      } },
    );
    expect(run('seed')).toContain('Preview only');
    expect(data()).toEqual({});
    expect(() => run('seed', true, 'content/grammar-rules')).toThrow();
    expect(data()['content/index']).toBeUndefined();
    const result = run('seed', true);
    const snapshot = result.split('Private backup: ')[1].trim();
    expect(statSync(snapshot).mode & 0o777).toEqual(0o600);
    const complete = data();
    expect(complete['content/index'].lessons).toHaveLength(2);
    expect(run('clear')).toContain('Preview only');
    expect(data()).toEqual(complete);
    const mixed = { ...complete, 'state/vocab': { items: { personal: {} } } };
    writeFileSync(db, JSON.stringify(mixed));
    expect(() => run('clear', true)).toThrow();
    expect(() => run('seed', true)).toThrow();
    expect(data()).toEqual(mixed);
    writeFileSync(db, JSON.stringify(complete));
    run('clear', true);
    expect(data()).toEqual({});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
