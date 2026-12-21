import { CATEGORIES, type CategoryId } from './filterModel';
import type { FilterAction, FilterCriteria } from './gmail';

export function formatSize(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)}M`;
  if (bytes % 1024 === 0) return `${bytes / 1024}K`;
  return String(bytes);
}

/** Gmail-search-like summary, e.g. `from:(a@b.com) subject:(invoice) has:attachment`. */
export function describeCriteria(c: FilterCriteria = {}): string {
  const parts: string[] = [];
  if (c.from) parts.push(`from:(${c.from})`);
  if (c.to) parts.push(`to:(${c.to})`);
  if (c.subject) parts.push(`subject:(${c.subject})`);
  if (c.query) parts.push(c.query);
  if (c.negatedQuery) parts.push(`-{${c.negatedQuery}}`);
  if (c.hasAttachment) parts.push('has:attachment');
  if (c.size && c.sizeComparison && c.sizeComparison !== 'unspecified') {
    parts.push(`${c.sizeComparison}:${formatSize(c.size)}`);
  }
  if (c.excludeChats) parts.push('-in:chats');
  return parts.join(' ');
}

export function describeActions(a: FilterAction = {}, labelName: (id: string) => string): string[] {
  const out: string[] = [];
  const rem = a.removeLabelIds ?? [];
  const add = a.addLabelIds ?? [];
  if (rem.includes('INBOX')) out.push('Skip Inbox');
  if (rem.includes('UNREAD')) out.push('Mark as read');
  if (add.includes('STARRED')) out.push('Star');
  for (const id of add) {
    if (['STARRED', 'TRASH', 'IMPORTANT'].includes(id)) continue;
    if (id in CATEGORIES) out.push(`Category: ${CATEGORIES[id as CategoryId]}`);
    else out.push(`Label: ${labelName(id)}`);
  }
  if (a.forward) out.push(`Forward to ${a.forward}`);
  if (add.includes('TRASH')) out.push('Delete');
  if (rem.includes('SPAM')) out.push('Never send to Spam');
  if (add.includes('IMPORTANT')) out.push('Always important');
  if (rem.includes('IMPORTANT')) out.push('Never important');
  for (const id of rem) {
    if (!['INBOX', 'UNREAD', 'SPAM', 'IMPORTANT'].includes(id)) out.push(`Remove label: ${labelName(id)}`);
  }
  return out;
}
