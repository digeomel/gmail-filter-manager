import { describeCriteria } from './describe';
import type { FilterAction, FilterCriteria, GmailClient } from './gmail';

/** Pseudo label for "everywhere except Spam and Trash" (what Gmail's own "also apply" covers). */
export const ALL_MAIL = '__ALL__';

/** The search Gmail runs for a filter's criteria. */
export function searchQuery(criteria: FilterCriteria): string {
  return describeCriteria(criteria);
}

/** The label changes of an action that can be applied to existing mail (forwarding can't). */
export function retroactiveChanges(action: FilterAction): { add: string[]; remove: string[] } {
  return { add: [...(action.addLabelIds ?? [])], remove: [...(action.removeLabelIds ?? [])] };
}

/** Messages matching the criteria in any of the given labels (or ALL_MAIL), without duplicates. */
export async function findMatches(
  gmail: Pick<GmailClient, 'listMessageIds'>,
  criteria: FilterCriteria,
  scope: string[],
  onProgress?: (found: number) => void,
): Promise<string[]> {
  const q = searchQuery(criteria);
  if (!q) return [];
  const labels = scope.includes(ALL_MAIL) ? [undefined] : scope;
  const ids = new Set<string>();
  for (const label of labels) {
    const before = ids.size;
    for (const id of await gmail.listMessageIds(q, label, (n) => onProgress?.(before + n))) ids.add(id);
    onProgress?.(ids.size);
  }
  return [...ids];
}
