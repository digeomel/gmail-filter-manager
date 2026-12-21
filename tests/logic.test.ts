// Pure-logic tests (no Thunderbird needed). Run: npm test
import assert from 'node:assert/strict';
import { describeActions, describeCriteria } from '../src/lib/describe';
import { emptyForm, filterKey, formFromFilter, formToFilter } from '../src/lib/filterModel';
import { exportXml, propsToImported, type Props } from '../src/lib/filterXml';
import type { GmailFilter, GmailLabel } from '../src/lib/gmail';
import { importFilters } from '../src/lib/importFilters';
import { ALL_MAIL, findMatches, searchQuery } from '../src/lib/applyFilter';
import { joinOrTerms, normalizeTerm, parseInput, splitOrTerms } from '../src/lib/terms';

const labels: Record<string, string> = { Label_1: 'Receipts', Label_2: 'Lists/News' };
const nameOf = (id: string) => labels[id];

const sample: GmailFilter = {
  id: 'ANe1Bmj',
  criteria: { from: 'shop@example.com', subject: 'Your order', hasAttachment: true, size: 5 * 1024 * 1024, sizeComparison: 'larger' },
  action: { addLabelIds: ['Label_1', 'STARRED', 'CATEGORY_UPDATES'], removeLabelIds: ['INBOX', 'UNREAD'] },
};

// form round trip
{
  const form = formFromFilter(sample);
  assert.equal(form.labelId, 'Label_1');
  assert.equal(form.sizeUnit, 'MB');
  assert.equal(form.sizeValue, '5');
  assert.equal(form.category, 'CATEGORY_UPDATES');
  const { filter, errors } = formToFilter(form);
  assert.deepEqual(errors, []);
  assert.equal(filterKey(filter), filterKey(sample));
}

// validation
{
  const { errors } = formToFilter(emptyForm());
  assert.equal(errors.length, 2);
  const f = { ...emptyForm(), from: 'a@b.com', forward: 'nope' };
  assert.ok(formToFilter(f).errors.some((e) => e.includes('forwarding')));
}

// descriptions
assert.equal(describeCriteria(sample.criteria), 'from:(shop@example.com) subject:(Your order) has:attachment larger:5M');
assert.deepEqual(describeActions(sample.action, (id) => labels[id] ?? id), [
  'Skip Inbox', 'Mark as read', 'Star', 'Label: Receipts', 'Category: Updates',
]);

// XML export → props → import round trip
{
  const xml = exportXml([sample], nameOf, 'me@example.com', new Date('2026-12-21T12:00:00Z'));
  assert.ok(xml.startsWith("<?xml version='1.0' encoding='UTF-8'?>"));
  const props: Props = [...xml.matchAll(/<apps:property name='([^']*)' value='([^']*)'\/>/g)].map((m) => [m[1], m[2]]);
  const imported = propsToImported(props);
  assert.deepEqual(imported.labelNames, ['Receipts']);
  imported.filter.action.addLabelIds = [...(imported.filter.action.addLabelIds ?? []), 'Label_1'];
  assert.equal(filterKey(imported.filter), filterKey(sample));
}

// escaping
{
  const xml = exportXml([{ criteria: { query: `"a & b" <x>'` }, action: { removeLabelIds: ['INBOX'] } }], nameOf);
  assert.ok(xml.includes("value='&quot;a &amp; b&quot; &lt;x&gt;&apos;'"));
}

// import into another account: label resolution, creation, duplicate skipping
{
  const created: GmailFilter[] = [];
  const newLabels: string[] = [];
  const target = {
    createFilter: async (f: GmailFilter) => (created.push(f), { ...f, id: `n${created.length}` }),
    createLabel: async (name: string): Promise<GmailLabel> => (newLabels.push(name), { id: `L_${name}`, name, type: 'user' }),
  };
  const existingLabels: GmailLabel[] = [{ id: 'X1', name: 'receipts', type: 'user' }];
  const item = propsToImported([['from', 'a@b.com'], ['label', 'Receipts'], ['label', 'New/Sub'], ['shouldArchive', 'true']]);
  const dupe = propsToImported([['from', 'old@b.com'], ['shouldStar', 'true']]);
  const existing: GmailFilter[] = [{ id: 'e1', criteria: { from: 'old@b.com' }, action: { addLabelIds: ['STARRED'] } }];
  const r = await importFilters(target, existingLabels, existing, [item, dupe, item]);
  assert.equal(r.created, 1);
  assert.equal(r.skipped, 2); // dupe of existing + second copy of item
  assert.deepEqual(newLabels, ['New/Sub']);
  assert.deepEqual(created[0].action.addLabelIds, ['X1', 'L_New/Sub']);
  assert.deepEqual(item.filter.action.addLabelIds, undefined, 'input not mutated');
  assert.equal(r.labels.length, 2);
}

// OR-list terms
{
  const long = 'dzone.com OR quastor@substack.com OR stackoverflow OR "Ruben Hassid" OR "Anton from Manager.dev"';
  const terms = splitOrTerms(long)!;
  assert.deepEqual(terms, ['dzone.com', 'quastor@substack.com', 'stackoverflow', '"Ruben Hassid"', '"Anton from Manager.dev"']);
  assert.equal(joinOrTerms(terms), long);
  assert.deepEqual(splitOrTerms('(a.com OR b.com)'), ['a.com', 'b.com']);
  assert.deepEqual(splitOrTerms('{a.com b.com "c d"}'), ['a.com', 'b.com', '"c d"']);
  assert.deepEqual(splitOrTerms('single@x.com'), ['single@x.com']);
  assert.deepEqual(splitOrTerms('  '), []);
  for (const complex of ['a b', 'a OR', 'a AND b', 'a OR -b', '(a OR b) c', 'a OR (b OR c)', '"open', 'list:(x)']) {
    assert.equal(splitOrTerms(complex), null, complex);
  }
  assert.equal(normalizeTerm('  Ruben   Hassid '), '"Ruben Hassid"');
  assert.equal(normalizeTerm('"x@y.com"'), 'x@y.com');
  assert.equal(normalizeTerm('OR'), '"OR"');
  assert.deepEqual(parseInput('a.com OR "B C"'), ['a.com', '"B C"']);
  assert.deepEqual(parseInput('a.com, b.com\nc.com'), ['a.com', 'b.com', 'c.com']);
  assert.deepEqual(parseInput('Ruben Hassid'), ['"Ruben Hassid"']);
}

// apply to existing messages: one search per place, merged without duplicates
{
  const calls: [string, string | undefined][] = [];
  const gmail = {
    listMessageIds: async (q: string, label?: string) => {
      calls.push([q, label]);
      return label === 'INBOX' ? ['m1', 'm2'] : label === 'Label_9' ? ['m2', 'm3'] : ['m1', 'm2', 'm3', 'm4'];
    },
  };
  const criteria = { from: 'a.com OR "Some Name"', hasAttachment: true };
  assert.equal(searchQuery(criteria), 'from:(a.com OR "Some Name") has:attachment');
  assert.deepEqual(await findMatches(gmail, criteria, ['INBOX', 'Label_9']), ['m1', 'm2', 'm3']);
  assert.deepEqual(calls.map((c) => c[1]), ['INBOX', 'Label_9']);
  assert.deepEqual(await findMatches(gmail, criteria, [ALL_MAIL, 'INBOX']), ['m1', 'm2', 'm3', 'm4']);
  assert.equal(calls[calls.length - 1][1], undefined);
}

console.log('All logic tests passed.');
