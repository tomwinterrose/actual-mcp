import { it, expect, vi, afterEach } from 'vitest';
import { verifyAccess } from './access.js';
import { policy } from './aggregate.js';
import { settledBefore } from './history.js';
afterEach(() => {
  vi.unstubAllGlobals();
});
it.each(['session', 'extra', 'wrong', 'deleted'])('rejects %s before downloading', async (kind) => {
  const file = { groupId: kind === 'wrong' ? 'other' : 'budget', deleted: kind === 'deleted' ? 1 : 0 };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL) =>
      Response.json({
        status: 'ok',
        data:
          url.pathname === '/account/validate'
            ? { validated: true, loginMethod: kind === 'session' ? 'password' : 'api-key' }
            : kind === 'extra'
              ? [file, file]
              : [file],
      })
    )
  );
  await expect(verifyAccess(new URL('https://mock.invalid'), 'synthetic', 'budget')).rejects.toThrow();
});
it('rejects duplicate public names and waits seven full UTC days', () => {
  expect(() =>
    policy.parse({ a: { category: 'Food', group: 'Home' }, b: { category: 'food ', group: 'Home' } })
  ).toThrow();
  expect(settledBefore(Date.parse('2026-01-07T23:59:59Z'))).toBe('2025-12');
  expect(settledBefore(Date.parse('2026-01-08'))).toBe('2026-01');
});
