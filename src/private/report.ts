import { z } from 'zod';
import { GroupAggregator } from '../core/aggregation/group-by.js';
const month = z.string().regex(/^20\d\d-(0[1-9]|1[012])$/);
export const label = z
  .string()
  .regex(/^[A-Za-z][A-Za-z 0-9-]{0,39}$/)
  .refine((v) => !Object.hasOwn(Object.prototype, v));
const cents = z.number().int();
export const snapshot = z.strictObject({
  policy: z.string().regex(/^[a-f0-9]{64}$/),
  refreshedAt: z.iso.datetime(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  months: z
    .array(
      z.strictObject({
        month,
        income: cents.nullable(),
        categories: z
          .array(z.strictObject({ category: label, group: label, budgeted: cents, spent: cents.nullable() }))
          .max(200),
      })
    )
    .min(1)
    .max(12),
});
export type Snapshot = z.infer<typeof snapshot>;
export const names = ['monthly_summary', 'monthly_spending', 'monthly_budget', 'category_trends'];
const single = z.strictObject({ month });
const range = z.strictObject({ start: month, end: month });
export function schema(name: string): typeof single | typeof range {
  return name === 'category_trends' ? range : single;
}
export function report(name: string, args: unknown, read: () => unknown): Record<string, unknown> {
  if (!names.includes(name)) throw Error('Disabled');
  const input = schema(name).parse(args);
  const start = 'month' in input ? input.month : input.start;
  const end = 'month' in input ? input.month : input.end;
  const index = (v: string): number => Number(v.slice(0, 4)) * 12 + Number(v.slice(5));
  const distance = index(end) - index(start);
  if (distance < 0 || distance > 11) throw Error('Invalid range');
  const data = snapshot.parse(read());
  if (data.policy !== process.env.POLICY_SHA256) throw Error('Policy mismatch');
  const age = Date.now() - Date.parse(data.refreshedAt);
  if (age < 0) throw Error('Unavailable');
  const meta = { currency: data.currency, unit: 'cents', refreshedAt: data.refreshedAt };
  if (age > 86400000) return { ...meta, status: 'stale' };
  const rows = data.months.filter((m) => m.month >= start && m.month <= end);
  if (new Set(rows.map((r) => r.month)).size !== distance + 1 || rows.length !== distance + 1)
    return { ...meta, status: 'unavailable' };
  return {
    ...meta,
    status: 'ok',
    months: rows.map(({ month, income, categories }) => {
      const visible = categories.filter((c) => c.spent !== null);
      const expenses = cents.parse(visible.reduce((s, c) => s + (c.spent ?? 0), 0));
      const suppressed = visible.length !== categories.length;
      if (name === 'monthly_summary') {
        const net = income === null || suppressed ? null : cents.parse(income - expenses);
        return {
          month,
          income,
          expenses: suppressed ? null : expenses,
          net,
          savingsRate: income !== null && income > 0 && net !== null ? net / income : null,
        };
      }
      if (name === 'monthly_budget')
        return {
          month,
          categories: categories.map((c) => ({
            ...c,
            remaining: c.spent === null ? null : cents.parse(c.budgeted - c.spent),
          })),
        };
      const spending = categories.map(({ category, group, spent }) => ({ category, group, spent }));
      if (name === 'category_trends') return { month, categories: spending };
      const groups = new GroupAggregator().aggregateAndSort(
        visible
          .map((c, i) => ({
            id: String(i),
            name: c.category,
            group: c.group,
            total: c.spent ?? 0,
            transactions: 0,
            isIncome: false,
          }))
          .reduce<Record<string, import('../core/types/domain.js').CategorySpending>>((map, c) => {
            map[c.id] = c;
            return map;
          }, {})
      );
      return {
        month,
        categories: spending,
        groups: [...new Set(categories.map((c) => c.group))].map((group) => ({
          group,
          spent: categories.some((c) => c.group === group && c.spent === null)
            ? null
            : cents.parse(groups.find((g) => g.name === group)?.total),
        })),
      };
    }),
  };
}
