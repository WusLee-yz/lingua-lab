import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserMoeAdapter } from '../src/lib/moe-client';

const { me, kv, app, user } = vi.hoisted(() => {
  const scope = () => ({ getEntry: vi.fn(), set: vi.fn(), delete: vi.fn() });
  const app = scope();
  const user = scope();
  return { me: vi.fn(), kv: vi.fn((name: 'app' | 'user') => ({ app, user })[name]), app, user };
});
vi.mock('/_moe/client.mjs', () => ({ createClient: () => ({ me, kv }) }));

const loginUrl = '/_moe/auth/login?return_to=%2Freading%3Fid%3DR-001%23notes';
beforeEach(() => {
  vi.stubGlobal('window', { location: { pathname: '/reading', search: '?id=R-001', hash: '#notes' } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('MoEngine auth', () => {
  it.each(['owner', 'member', 'user'])('authenticates a signed-in %s for private writes', async role => {
    me.mockResolvedValue({ role, user: { id: 42, username: 'Ada' } });
    expect(await createBrowserMoeAdapter().getAuthState()).toMatchObject({
      checked: true, role, authStatus: 'authenticated', canWrite: true, userId: 42, username: 'Ada', loginUrl,
    });
  });

  it('keeps a confirmed guest anonymous and read-only', async () => {
    me.mockResolvedValue({ role: 'guest', user: null });
    expect(await createBrowserMoeAdapter().getAuthState()).toMatchObject({
      checked: true, role: 'guest', authStatus: 'guest', canWrite: false, userId: null, username: null, loginUrl,
    });
  });

  it('distinguishes offline authentication from a confirmed guest', async () => {
    me.mockRejectedValue(new Error('offline'));
    expect(await createBrowserMoeAdapter().getAuthState()).toMatchObject({
      checked: true, authStatus: 'unknown', unavailable: true, canWrite: false, userId: null, username: null, loginUrl,
    });
  });
});

describe('MoEngine KV scopes', () => {
  it.each([
    ['appKv', 'app', app, 'content/index'],
    ['userKv', 'user', user, 'state/progress'],
  ] as const)('delegates %s operations to the SDK %s scope', async (property, scope, sdk, key) => {
    me.mockResolvedValue({ role: 'user', user: { id: 1, username: 'Ada' } });
    const adapter = createBrowserMoeAdapter();
    await adapter.getAuthState();
    const client = adapter[property];
    const value = { schemaVersion: 1 };
    const opts = { ifVersion: 'v1' };
    sdk.getEntry.mockResolvedValue({ key, value, version: 'v1' });
    sdk.set.mockResolvedValue({ key, version: 'v2' });

    await expect(client.getEntry(key)).resolves.toEqual({ key, value, version: 'v1' });
    await expect(client.set(key, value, opts)).resolves.toEqual({ key, version: 'v2' });
    await client.delete(key, { ifVersion: 'v2' });
    expect(kv.mock.calls).toEqual([[scope], [scope], [scope]]);
    expect(sdk.getEntry).toHaveBeenCalledExactlyOnceWith(key);
    expect(sdk.set).toHaveBeenCalledExactlyOnceWith(key, value, opts);
    expect(sdk.delete).toHaveBeenCalledExactlyOnceWith(key, { ifVersion: 'v2' });
  });

  it('blocks a queued private write if another tab has switched accounts', async () => {
    me.mockResolvedValueOnce({ role: 'user', user: { id: 1, username: 'Ada' } })
      .mockResolvedValue({ role: 'user', user: { id: 2, username: 'Ben' } });
    const adapter = createBrowserMoeAdapter();
    await adapter.getAuthState();
    await expect(adapter.userKv.set('state/vocab', {}, { ifVersion: 'v1' })).rejects.toMatchObject({ status: 401 });
    expect(kv).not.toHaveBeenCalled();
    expect(user.set).not.toHaveBeenCalled();
  });
});
