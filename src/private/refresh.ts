import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { aggregate, policy } from './aggregate.js';
import { publish } from './publish.js';
const file = (path: string): string => readFileSync(path, 'utf8').trim();
export async function refresh(root = ''): Promise<void> {
  const api = await import('@actual-app/api');
  const dataDir = mkdtempSync('/tmp/budget-');
  try {
    const serverURL = new URL(process.env.ACTUAL_SERVER_URL!);
    const sessionToken = file(root + '/run/secrets/key');
    if (!sessionToken || serverURL.protocol !== 'https:') throw Error();
    const allowed = policy.parse(JSON.parse(file(root + '/config/categories.json')));
    await api.init({ dataDir, serverURL: serverURL.href, sessionToken });
    await api.downloadBudget(
      process.env.ACTUAL_BUDGET_SYNC_ID!,
      process.env.ENCRYPTED === 'true' ? { password: file(root + '/run/secrets/encryption') } : undefined
    );
    const accounts = (await api.getAccounts()).filter((a) => !a.offbudget);
    const months = [];
    const current = new Date().toISOString().slice(0, 7);
    for (const month of (await api.getBudgetMonths())
      .filter((m) => m < current)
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
    publish(root + '/snapshot', { months, currency: process.env.CURRENCY, refreshedAt: new Date().toISOString() });
  } finally {
    try {
      await api.shutdown();
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  }
}
