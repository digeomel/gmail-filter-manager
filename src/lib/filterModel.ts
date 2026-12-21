import type { FilterAction, FilterCriteria, GmailFilter } from './gmail';

export const CATEGORIES = {
  CATEGORY_PERSONAL: 'Primary',
  CATEGORY_SOCIAL: 'Social',
  CATEGORY_UPDATES: 'Updates',
  CATEGORY_FORUMS: 'Forums',
  CATEGORY_PROMOTIONS: 'Promotions',
} as const;
export type CategoryId = keyof typeof CATEGORIES;

export type SizeUnit = 'MB' | 'KB' | 'B';
export const UNIT_BYTES: Record<SizeUnit, number> = { MB: 1024 * 1024, KB: 1024, B: 1 };

/** Flat, UI-friendly representation of a filter. */
export interface FilterForm {
  from: string;
  to: string;
  subject: string;
  query: string;
  negatedQuery: string;
  hasAttachment: boolean;
  excludeChats: boolean;
  sizeComparison: '' | 'larger' | 'smaller';
  sizeValue: string;
  sizeUnit: SizeUnit;
  skipInbox: boolean;
  markRead: boolean;
  star: boolean;
  trash: boolean;
  neverSpam: boolean;
  important: '' | 'always' | 'never';
  labelId: string;
  category: '' | CategoryId;
  forward: string;
  /** Label changes the form has no control for; preserved untouched on save. */
  otherAdd: string[];
  otherRemove: string[];
}

const KNOWN_ADD = new Set<string>(['STARRED', 'TRASH', 'IMPORTANT', ...Object.keys(CATEGORIES)]);
const KNOWN_REMOVE = new Set<string>(['INBOX', 'UNREAD', 'SPAM', 'IMPORTANT']);

export function emptyForm(): FilterForm {
  return {
    from: '', to: '', subject: '', query: '', negatedQuery: '',
    hasAttachment: false, excludeChats: false,
    sizeComparison: '', sizeValue: '', sizeUnit: 'MB',
    skipInbox: false, markRead: false, star: false, trash: false, neverSpam: false,
    important: '', labelId: '', category: '', forward: '',
    otherAdd: [], otherRemove: [],
  };
}

export function formFromFilter(filter: GmailFilter): FilterForm {
  const c = filter.criteria ?? {};
  const a = filter.action ?? {};
  const add = a.addLabelIds ?? [];
  const rem = a.removeLabelIds ?? [];
  const form = emptyForm();

  form.from = c.from ?? '';
  form.to = c.to ?? '';
  form.subject = c.subject ?? '';
  form.query = c.query ?? '';
  form.negatedQuery = c.negatedQuery ?? '';
  form.hasAttachment = !!c.hasAttachment;
  form.excludeChats = !!c.excludeChats;
  if (c.size && c.sizeComparison && c.sizeComparison !== 'unspecified') {
    const unit = (['MB', 'KB'] as SizeUnit[]).find((u) => c.size! % UNIT_BYTES[u] === 0) ?? 'B';
    form.sizeComparison = c.sizeComparison;
    form.sizeUnit = unit;
    form.sizeValue = String(c.size / UNIT_BYTES[unit]);
  }

  form.skipInbox = rem.includes('INBOX');
  form.markRead = rem.includes('UNREAD');
  form.neverSpam = rem.includes('SPAM');
  form.star = add.includes('STARRED');
  form.trash = add.includes('TRASH');
  form.important = add.includes('IMPORTANT') ? 'always' : rem.includes('IMPORTANT') ? 'never' : '';
  form.category = (add.find((id) => id in CATEGORIES) as CategoryId | undefined) ?? '';

  const userAdds = add.filter((id) => !KNOWN_ADD.has(id));
  form.labelId = userAdds[0] ?? '';
  form.otherAdd = userAdds.slice(1);
  form.otherRemove = rem.filter((id) => !KNOWN_REMOVE.has(id));
  form.forward = a.forward ?? '';
  return form;
}

export function formToFilter(form: FilterForm): { filter: GmailFilter; errors: string[] } {
  const errors: string[] = [];
  const t = (s: string) => s.trim();
  const c: FilterCriteria = {};
  if (t(form.from)) c.from = t(form.from);
  if (t(form.to)) c.to = t(form.to);
  if (t(form.subject)) c.subject = t(form.subject);
  if (t(form.query)) c.query = t(form.query);
  if (t(form.negatedQuery)) c.negatedQuery = t(form.negatedQuery);
  if (form.hasAttachment) c.hasAttachment = true;
  if (form.excludeChats) c.excludeChats = true;
  if (form.sizeComparison) {
    const n = Number(form.sizeValue);
    if (!(n > 0)) errors.push('Size must be a positive number.');
    else {
      c.size = Math.round(n * UNIT_BYTES[form.sizeUnit]);
      c.sizeComparison = form.sizeComparison;
    }
  }

  const add: string[] = [];
  const rem: string[] = [];
  if (form.skipInbox) rem.push('INBOX');
  if (form.markRead) rem.push('UNREAD');
  if (form.neverSpam) rem.push('SPAM');
  if (form.important === 'never') rem.push('IMPORTANT');
  if (form.star) add.push('STARRED');
  if (form.trash) add.push('TRASH');
  if (form.important === 'always') add.push('IMPORTANT');
  if (form.category) add.push(form.category);
  if (form.labelId) add.push(form.labelId);
  add.push(...form.otherAdd);
  rem.push(...form.otherRemove);

  const a: FilterAction = {};
  if (add.length) a.addLabelIds = add;
  if (rem.length) a.removeLabelIds = rem;
  if (t(form.forward)) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t(form.forward))) errors.push('The forwarding address is not a valid email address.');
    a.forward = t(form.forward);
  }

  if (!Object.keys(c).some((k) => k !== 'excludeChats')) errors.push('Add at least one search criterion.');
  if (!Object.keys(a).length) errors.push('Choose at least one action.');
  return { filter: { criteria: c, action: a }, errors };
}

function canonical(obj: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(obj)
      .sort()
      .map((k) => [k, Array.isArray(obj[k]) ? [...(obj[k] as string[])].sort() : obj[k]]),
  );
}

/** Same criteria → Gmail would run both filters on the same messages. */
export function criteriaKey(f: GmailFilter): string {
  return canonical({ ...(f.criteria ?? {}) });
}

/** Same criteria and same actions → an exact duplicate. */
export function filterKey(f: GmailFilter): string {
  return criteriaKey(f) + '|' + canonical({ ...(f.action ?? {}) });
}
