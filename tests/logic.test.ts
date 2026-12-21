// Pure-logic tests (no Thunderbird needed). Run: npm test
import assert from 'node:assert/strict';
import { describeActions, describeCriteria } from '../src/lib/describe';
import { emptyForm, filterKey, formFromFilter, formToFilter } from '../src/lib/filterModel';
import { exportXml, propsToImported, type Props } from '../src/lib/filterXml';
import type { GmailFilter } from '../src/lib/gmail';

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

console.log('All logic tests passed.');
