import { z } from 'zod';
import { label, type Snapshot } from './report.js';
export const policy = z.record(z.string(), z.strictObject({ category: label, group: label }));
interface Entry {
  amount: number;
  starting_balance_flag?: boolean | number | null;
  category?: string | null;
  transfer_id?: string | null;
  is_parent?: boolean | number;
  subtransactions?: Entry[] | null;
}
interface Bucket {
  sum: number;
  count: number;
}
export function aggregate(
  month: string,
  groups: Record<string, unknown>[],
  entries: Entry[],
  allowed: z.infer<typeof policy>
): Snapshot['months'][number] {
  const income = { sum: 0, count: 0 };
  const buckets = new Map<string, Bucket>();
  const categories = [];
  for (const group of groups) {
    if (group.hidden) continue;
    for (const row of z.array(z.record(z.string(), z.unknown())).parse(group.categories)) {
      if (row.hidden || typeof row.id !== 'string' || !Object.hasOwn(allowed, row.id)) continue;
      const bucket = group.is_income ? income : { sum: 0, count: 0 };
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
    const touched = new Set<Bucket>();
    for (const leg of tx.subtransactions?.length ? tx.subtransactions : tx.is_parent ? [] : [tx]) {
      if (!leg.category || leg.transfer_id || leg.starting_balance_flag) continue;
      const bucket = buckets.get(leg.category);
      if (!bucket) continue;
      bucket.sum += z.number().int().parse(leg.amount);
      touched.add(bucket);
    }
    for (const b of touched) b.count++;
  }
  return {
    month,
    income: income.count === 1 ? null : income.sum,
    categories: categories.map(({ bucket, ...row }) => ({ ...row, spent: bucket.count === 1 ? null : 0 - bucket.sum })),
  };
}
