import { z } from 'zod';
import { label, type Snapshot } from './report.js';
export const policy = z.record(z.string(), z.strictObject({ category: label, group: label })).refine((rows) => {
  const names = Object.values(rows).map((row) => row.category.trim().toLowerCase());
  return new Set(names).size === names.length;
});
interface Entry {
  id?: string;
  amount: number;
  starting_balance_flag?: boolean | number | null;
  category?: string | null;
  transfer_id?: string | null;
  is_parent?: boolean | number;
  subtransactions?: Entry[] | null;
}
interface Bucket {
  sum: number;
  contributions: Map<string | Entry, number>;
}
export function aggregate(
  month: string,
  groups: Record<string, unknown>[],
  entries: Entry[],
  allowed: z.infer<typeof policy>
): Snapshot['months'][number] {
  const income: Bucket = { sum: 0, contributions: new Map() };
  const buckets = new Map<string, Bucket>();
  const categories = [];
  for (const group of groups) {
    if (group.hidden) continue;
    for (const row of z.array(z.record(z.string(), z.unknown())).parse(group.categories)) {
      if (row.hidden || typeof row.id !== 'string' || !Object.hasOwn(allowed, row.id)) continue;
      const bucket = group.is_income ? income : { sum: 0, contributions: new Map() };
      buckets.set(row.id, bucket);
      if (!group.is_income)
        categories.push({
          ...allowed[row.id],
          budgeted: z
            .number()
            .int()
            .parse(row.budgeted ?? 0),
          bucket,
        });
    }
  }
  if (!buckets.size) throw Error('No matching categories');
  for (const tx of entries) {
    if (tx.transfer_id || tx.starting_balance_flag) continue;
    // # Reason: Multiple legs in one purchase still represent one contributor per bucket.
    const key = tx.id ?? tx;
    for (const leg of tx.subtransactions?.length ? tx.subtransactions : tx.is_parent ? [] : [tx]) {
      if (!leg.category || leg.transfer_id || leg.starting_balance_flag) continue;
      const bucket = buckets.get(leg.category);
      if (!bucket) continue;
      const amount = z.number().int().parse(leg.amount);
      bucket.sum += amount;
      bucket.contributions.set(key, (bucket.contributions.get(key) ?? 0) + amount);
    }
  }
  const suppress = (bucket: Bucket): boolean => {
    const count = [...bucket.contributions.values()].filter((amount) => amount !== 0).length;
    return count > 0 && count < 3;
  };
  return {
    month,
    income: suppress(income) ? null : income.sum,
    categories: categories.map(({ bucket, ...row }) => ({ ...row, spent: suppress(bucket) ? null : 0 - bucket.sum })),
  };
}
