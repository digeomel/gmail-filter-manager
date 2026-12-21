import { CATEGORIES, type CategoryId } from './filterModel';
import type { FilterAction, FilterCriteria, GmailFilter } from './gmail';

/**
 * Import/export in the format of Gmail's own "Export" (mailFilters.xml),
 * so files move freely between this add-on and Gmail's web settings.
 */

const ATOM_NS = 'http://www.w3.org/2005/Atom';
const APPS_NS = 'http://schemas.google.com/apps/2006';

const SMART_LABELS: Record<CategoryId, string> = {
  CATEGORY_PERSONAL: '^smartlabel_personal',
  CATEGORY_SOCIAL: '^smartlabel_social',
  CATEGORY_UPDATES: '^smartlabel_notification',
  CATEGORY_FORUMS: '^smartlabel_group',
  CATEGORY_PROMOTIONS: '^smartlabel_promo',
};

export type Props = [name: string, value: string][];

export interface ImportedFilter {
  /** Filter with system label IDs filled in; user labels still to be resolved. */
  filter: GmailFilter;
  /** User label names to apply (resolve to IDs, creating labels if missing). */
  labelNames: string[];
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function filterToProps(f: GmailFilter, labelName: (id: string) => string | undefined): Props {
  const c = f.criteria ?? {};
  const a = f.action ?? {};
  const p: Props = [];
  if (c.from) p.push(['from', c.from]);
  if (c.to) p.push(['to', c.to]);
  if (c.subject) p.push(['subject', c.subject]);
  if (c.query) p.push(['hasTheWord', c.query]);
  if (c.negatedQuery) p.push(['doesNotHaveTheWord', c.negatedQuery]);
  if (c.hasAttachment) p.push(['hasAttachment', 'true']);
  if (c.excludeChats) p.push(['excludeChats', 'true']);
  if (c.size && c.sizeComparison && c.sizeComparison !== 'unspecified') {
    const [value, unit] =
      c.size % (1024 * 1024) === 0 ? [c.size / (1024 * 1024), 's_smb']
      : c.size % 1024 === 0 ? [c.size / 1024, 's_skb']
      : [c.size, 's_sb'];
    p.push(['size', String(value)], ['sizeOperator', c.sizeComparison === 'larger' ? 's_sl' : 's_ss'], ['sizeUnit', unit]);
  }
  for (const id of a.addLabelIds ?? []) {
    if (id === 'STARRED') p.push(['shouldStar', 'true']);
    else if (id === 'TRASH') p.push(['shouldTrash', 'true']);
    else if (id === 'IMPORTANT') p.push(['shouldAlwaysMarkAsImportant', 'true']);
    else if (id in SMART_LABELS) p.push(['smartLabelToApply', SMART_LABELS[id as CategoryId]]);
    else {
      const name = labelName(id);
      if (name) p.push(['label', name]);
    }
  }
  for (const id of a.removeLabelIds ?? []) {
    if (id === 'INBOX') p.push(['shouldArchive', 'true']);
    else if (id === 'UNREAD') p.push(['shouldMarkAsRead', 'true']);
    else if (id === 'SPAM') p.push(['shouldNeverSpam', 'true']);
    else if (id === 'IMPORTANT') p.push(['shouldNeverMarkAsImportant', 'true']);
  }
  if (a.forward) p.push(['forwardTo', a.forward]);
  return p;
}

export function exportXml(
  filters: GmailFilter[],
  labelName: (id: string) => string | undefined,
  email = '',
  now = new Date(),
): string {
  const stamp = now.toISOString().replace(/\.\d+Z$/, 'Z');
  const entries = filters.map((f, i) => {
    const props = filterToProps(f, labelName)
      .map(([n, v]) => `\t\t<apps:property name='${esc(n)}' value='${esc(v)}'/>`)
      .join('\n');
    return [
      '\t<entry>',
      "\t\t<category term='filter'></category>",
      '\t\t<title>Mail Filter</title>',
      `\t\t<id>tag:mail.google.com,2008:filter:${esc(f.id ?? String(i))}</id>`,
      `\t\t<updated>${stamp}</updated>`,
      '\t\t<content></content>',
      props,
      '\t</entry>',
    ].join('\n');
  });
  return [
    "<?xml version='1.0' encoding='UTF-8'?>",
    `<feed xmlns='${ATOM_NS}' xmlns:apps='${APPS_NS}'>`,
    '\t<title>Mail Filters</title>',
    `\t<id>tag:mail.google.com,2008:filters:${filters.map((f) => esc(f.id ?? '')).join(',')}</id>`,
    `\t<updated>${stamp}</updated>`,
    `\t<author>\n\t\t<name></name>\n\t\t<email>${esc(email)}</email>\n\t</author>`,
    ...entries,
    '</feed>',
    '',
  ].join('\n');
}

const UNIT_MULTIPLIER: Record<string, number> = { s_smb: 1024 * 1024, s_skb: 1024, s_sb: 1 };

export function propsToImported(props: Props): ImportedFilter {
  const c: FilterCriteria = {};
  const add: string[] = [];
  const rem: string[] = [];
  const labelNames: string[] = [];
  let forward: string | undefined;
  let size: number | undefined;
  let sizeOp: string | undefined;
  let sizeUnit = 's_smb';

  for (const [name, value] of props) {
    const yes = value === 'true';
    switch (name) {
      case 'from': c.from = value; break;
      case 'to': c.to = value; break;
      case 'subject': c.subject = value; break;
      case 'hasTheWord': c.query = value; break;
      case 'doesNotHaveTheWord': c.negatedQuery = value; break;
      case 'hasAttachment': if (yes) c.hasAttachment = true; break;
      case 'excludeChats': if (yes) c.excludeChats = true; break;
      case 'size': size = Number(value); break;
      case 'sizeOperator': sizeOp = value; break;
      case 'sizeUnit': sizeUnit = value; break;
      case 'label': labelNames.push(value); break;
      case 'shouldArchive': if (yes) rem.push('INBOX'); break;
      case 'shouldMarkAsRead': if (yes) rem.push('UNREAD'); break;
      case 'shouldNeverSpam': if (yes) rem.push('SPAM'); break;
      case 'shouldNeverMarkAsImportant': if (yes) rem.push('IMPORTANT'); break;
      case 'shouldStar': if (yes) add.push('STARRED'); break;
      case 'shouldTrash': if (yes) add.push('TRASH'); break;
      case 'shouldAlwaysMarkAsImportant': if (yes) add.push('IMPORTANT'); break;
      case 'smartLabelToApply': {
        const cat = (Object.keys(SMART_LABELS) as CategoryId[]).find((k) => SMART_LABELS[k] === value);
        if (cat) add.push(cat);
        break;
      }
      case 'forwardTo': forward = value; break;
      default: break; // unknown/unsupported properties are ignored
    }
  }

  if (size && size > 0 && (sizeOp === 's_sl' || sizeOp === 's_ss')) {
    c.size = Math.round(size * (UNIT_MULTIPLIER[sizeUnit] ?? 1));
    c.sizeComparison = sizeOp === 's_sl' ? 'larger' : 'smaller';
  }

  const a: FilterAction = {};
  if (add.length) a.addLabelIds = add;
  if (rem.length) a.removeLabelIds = rem;
  if (forward) a.forward = forward;
  return { filter: { criteria: c, action: a }, labelNames };
}

/** Parses a mailFilters.xml string (needs DOMParser, i.e. runs in the extension page). */
export function parseXml(xml: string): ImportedFilter[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This is not a valid XML file.');
  const entries = Array.from(doc.getElementsByTagNameNS(ATOM_NS, 'entry'));
  if (!entries.length) throw new Error('No filters found. Is this a Gmail filter export (mailFilters.xml)?');
  return entries.map((entry) =>
    propsToImported(
      Array.from(entry.getElementsByTagNameNS(APPS_NS, 'property')).map(
        (p) => [p.getAttribute('name') ?? '', p.getAttribute('value') ?? ''] as [string, string],
      ),
    ),
  );
}
