import { snapshot } from './report.js';
import { verifyAccess } from './access.js';
import { history, policyId, checkpoint, settledBefore } from './history.js';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { aggregate, policy } from './aggregate.js';
import { publish } from './publish.js';
const file = (path: string): string => readFileSync(path, 'utf8').trim();
export async function refresh(root = ''): Promise<void> {
  const api = await import('@actual-app/api');
  const dataDir = mkdtempSync('/tmp/budget-');
  try {
    const dir = root + '/snapshot';
    const categories = root + '/config/categories.json';
    const expected = process.env.POLICY_SHA256;
    const readPolicy = (): string => {
      try {
        const raw = readFileSync(categories, 'utf8');
        if (policyId(raw) === expected) return raw;
      } catch {
        /* Missing policies also invalidate the last publication. */
      }
      rmSync(dir + '/report.json', { force: true });
      throw Error('Policy unavailable');
    };
    const allowed = policy.parse(JSON.parse(readPolicy()));
    if (!expected) throw Error();
    const { months, through } = history(dir, expected);
    const serverURL = new URL(process.env.ACTUAL_SERVER_URL!);
    const sessionToken = file(root + '/run/secrets/key');
    await verifyAccess(serverURL, sessionToken, process.env.ACTUAL_BUDGET_SYNC_ID!);
    await api.init({ dataDir, serverURL: serverURL.href, sessionToken });
    await api.downloadBudget(
      process.env.ACTUAL_BUDGET_SYNC_ID!,
      process.env.ENCRYPTED === 'true' ? { password: file(root + '/run/secrets/encryption') } : undefined
    );
    const accounts = (await api.getAccounts()).filter((a) => !a.offbudget);
    const current = settledBefore(Date.now());
    for (const month of (await api.getBudgetMonths())
      .filter((m) => m < current && m > through)
      .sort()
      .slice(-12)) {
      const budget = await api.getBudgetMonth(month);
      const last = new Date(Date.parse(month) + 32 * 86400000);
      last.setUTCDate(0);
      const entries = (
        await Promise.all(
          accounts.map((a) => api.getTransactions(a.id, month + '-01', last.toISOString().slice(0, 10)))
        )
      ).flat();
      months.push(aggregate(month, budget.categoryGroups, entries, allowed));
    }
    readPolicy();
    if (!months.length) throw Error();
    const data = snapshot.parse({
      policy: expected,
      months: months.slice(-12),
      currency: process.env.CURRENCY,
      refreshedAt: new Date().toISOString(),
    });
    const latest = data.months[data.months.length - 1].month;
    checkpoint(dir, expected, latest > through ? latest : through);
    publish(dir, data);
  } finally {
    try {
      await api.shutdown();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
}
