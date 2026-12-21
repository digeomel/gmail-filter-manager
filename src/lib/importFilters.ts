import { describeCriteria } from './describe';
import { filterKey } from './filterModel';
import type { ImportedFilter } from './filterXml';
import type { GmailFilter, GmailLabel } from './gmail';

/** The subset of GmailClient that importing needs (keeps this testable). */
export interface ImportTarget {
  createFilter(filter: GmailFilter): Promise<GmailFilter>;
  createLabel(name: string): Promise<GmailLabel>;
}

export interface ImportResult {
  created: number;
  skipped: number;
  failures: string[];
  /** Labels including any created during the import. */
  labels: GmailLabel[];
}

/**
 * Creates the given filters in an account: resolves label names to IDs (creating missing
 * labels) and skips filters identical to ones that already exist.
 */
export async function importFilters(
  target: ImportTarget,
  labels: GmailLabel[],
  existing: GmailFilter[],
  items: ImportedFilter[],
  onProgress?: (done: number, total: number) => void,
): Promise<ImportResult> {
  const allLabels = [...labels];
  const byName = new Map(allLabels.map((l) => [l.name.toLowerCase(), l.id]));
  const seen = new Set(existing.map(filterKey));
  const result: ImportResult = { created: 0, skipped: 0, failures: [], labels: allLabels };

  for (const [i, item] of items.entries()) {
    onProgress?.(i + 1, items.length);
    const filter: GmailFilter = {
      criteria: { ...item.filter.criteria },
      action: {
        ...item.filter.action,
        addLabelIds: [...(item.filter.action.addLabelIds ?? [])],
      },
    };
    try {
      for (const name of item.labelNames) {
        let id = byName.get(name.toLowerCase());
        if (!id) {
          const label = await target.createLabel(name);
          allLabels.push({ ...label, type: 'user' });
          byName.set(name.toLowerCase(), (id = label.id));
        }
        filter.action.addLabelIds!.push(id);
      }
      if (!filter.action.addLabelIds!.length) delete filter.action.addLabelIds;
      if (seen.has(filterKey(filter))) {
        result.skipped++;
        continue;
      }
      await target.createFilter(filter);
      seen.add(filterKey(filter));
      result.created++;
    } catch (e) {
      result.failures.push(`${describeCriteria(filter.criteria)}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return result;
}
