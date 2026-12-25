import { policyId } from './history.js';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { it, vi, expect } from 'vitest';
import * as api from '@actual-app/api';
import { refresh } from './refresh.js';
vi.mock('@actual-app/api', () => ({
  init: vi.fn(),
  shutdown: vi.fn(),
  downloadBudget: vi.fn(),
  getAccounts: async () => [{ id: 'private-account' }, { id: 'other', offbudget: true }],
  getBudgetMonths: async () => ['2024-02', '2099-01'],
  getBudgetMonth: async () => ({ categoryGroups: [{ categories: [{ id: 'private-id', name: 'raw-name' }] }] }),
  getTransactions: vi.fn(async () =>
    [-123, -400, -56, 99999].map((amount) => ({
      amount,
      category: 'private-id',
      starting_balance_flag: amount === 99999,
      notes: 'raw-notes',
    }))
  ),
}));
it('uses only the mounted token and scoped budget, omits opening balances and off-budget accounts', async () => {
  const root = mkdtempSync(tmpdir() + '/mock-');
  try {
    for (const dir of ['run/secrets', 'config', 'snapshot']) mkdirSync(root + '/' + dir, { recursive: true });
    writeFileSync(root + '/run/secrets/key', 'private-key');
    writeFileSync(
      root + '/config/categories.json',
      JSON.stringify({ 'private-id': { category: 'Food', group: 'Home' } })
    );
    vi.stubEnv('ACTUAL_SERVER_URL', 'https://mock.invalid');
    vi.stubEnv('ACTUAL_BUDGET_SYNC_ID', 'private-sync');
    vi.stubEnv('CURRENCY', 'USD');
    vi.stubEnv('ENCRYPTED', 'false');
    vi.stubEnv('POLICY_SHA256', policyId(readFileSync(root + '/config/categories.json', 'utf8')));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL) =>
        Response.json({
          status: 'ok',
          data:
            url.pathname === '/account/validate'
              ? { validated: true, loginMethod: 'api-key' }
              : [{ groupId: 'private-sync', deleted: 0 }],
        })
      )
    );
    await refresh(root);
    expect(api.init).toHaveBeenCalledWith({
      dataDir: expect.any(String),
      sessionToken: 'private-key',
      serverURL: 'https://mock.invalid/',
    });
    expect(api.downloadBudget).toHaveBeenCalledWith('private-sync', undefined);
    expect(api.getTransactions).toHaveBeenCalledExactlyOnceWith('private-account', '2024-02-01', '2024-02-29');
    const file = readFileSync(root + '/snapshot/report.json', 'utf8');
    expect(file).toContain('"spent":579');
    expect(file).not.toMatch(/private|raw-|99999|2099-01/);
    vi.mocked(api.getTransactions).mockRejectedValueOnce(Error('must never refetch a released month'));
    await refresh(root);
    expect(api.getTransactions).toHaveBeenCalledTimes(1);
    const frozen = readFileSync(root + '/snapshot/report.json', 'utf8');
    expect(JSON.parse(frozen).months).toEqual(JSON.parse(file).months);
    vi.mocked(api.downloadBudget).mockRejectedValueOnce(Error('private-key'));
    await expect(refresh(root)).rejects.toThrow();
    expect(readFileSync(root + '/snapshot/report.json', 'utf8')).toBe(frozen);
    expect(api.shutdown).toHaveBeenCalledTimes(3);
    writeFileSync(root + '/config/categories.json', '{}');
    await expect(refresh(root)).rejects.toThrow();
    expect(() => readFileSync(root + '/snapshot/report.json')).toThrow();
    expect(readFileSync(root + '/snapshot/history.json', 'utf8')).toContain('2024-02');
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true });
  }
});
