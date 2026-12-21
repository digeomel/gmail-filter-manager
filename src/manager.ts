import {
  currentAccount,
  extensionRedirectUrl,
  forgetTokens,
  NotSignedInError,
  signIn,
  signOut,
} from './lib/auth';
import { describeActions, describeCriteria } from './lib/describe';
import {
  CATEGORIES,
  criteriaKey,
  emptyForm,
  filterKey,
  formFromFilter,
  formToFilter,
  type CategoryId,
  type FilterForm,
  type SizeUnit,
} from './lib/filterModel';
import { exportXml, parseXml } from './lib/filterXml';
import {
  createFilter,
  createLabel,
  deleteFilter,
  listFilters,
  listLabels,
  replaceFilter,
  type GmailFilter,
  type GmailLabel,
} from './lib/gmail';
import { getSettings, saveSettings, type ClientType, type Settings } from './lib/settings';

const PREFILL_KEY = 'pendingPrefill';

// ---------- tiny DOM helper ----------

type Child = Node | string | number | null | undefined | false | Child[];

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const add = (c: Child): void => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : String(c));
  };
  children.forEach(add);
  // Props after children so <select>.value can pick an existing option.
  for (const [k, v] of Object.entries(props)) {
    if (v == null || (v === false && !(k in el))) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k in el) (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  return el;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function openExternal(url: string) {
  return (e: Event) => {
    e.preventDefault();
    void browser.windows.openDefaultBrowser(url);
  };
}

// ---------- state ----------

interface State {
  settings: Settings | null;
  account: { email: string } | null;
  filters: GmailFilter[];
  labels: GmailLabel[];
  search: string;
  busy: string;
  error: string;
  notice: string;
  showSetup: boolean;
}

const state: State = {
  settings: null,
  account: null,
  filters: [],
  labels: [],
  search: '',
  busy: '',
  error: '',
  notice: '',
  showSetup: false,
};

const userLabels = () =>
  state.labels.filter((l) => l.type === 'user').sort((a, b) => a.name.localeCompare(b.name));
const labelName = (id: string) => state.labels.find((l) => l.id === id)?.name ?? id;

async function run(busy: string, task: () => Promise<void>): Promise<void> {
  state.busy = busy;
  state.error = '';
  state.notice = '';
  render();
  try {
    await task();
  } catch (e) {
    if (e instanceof NotSignedInError) state.account = null;
    state.error = e instanceof Error ? e.message : String(e);
  } finally {
    state.busy = '';
    render();
  }
}

async function loadData(): Promise<void> {
  const [filters, labels] = await Promise.all([listFilters(), listLabels()]);
  state.filters = filters;
  state.labels = labels;
}

// ---------- views ----------

function render(): void {
  const app = $('app');
  const banner = [
    state.error && h('div', { class: 'banner error', role: 'alert' }, state.error),
    state.notice && h('div', { class: 'banner notice', role: 'status' }, state.notice),
    state.busy && h('div', { class: 'banner busy' }, state.busy),
  ];
  if (!state.settings || state.showSetup) app.replaceChildren(...banner.filter(Boolean) as Node[], setupView());
  else if (!state.account) app.replaceChildren(...banner.filter(Boolean) as Node[], signInView());
  else app.replaceChildren(headerView(), ...banner.filter(Boolean) as Node[], listView());
}

function setupView(): HTMLElement {
  const s: Settings = state.settings ?? { clientType: 'desktop', clientId: '', clientSecret: '' };
  const draft = { ...s };
  const webRedirect = extensionRedirectUrl();

  const webNote = h(
    'p',
    { class: 'hint', hidden: draft.clientType !== 'web' },
    'Register this as an Authorized redirect URI on the Web application client: ',
    h('code', { class: 'copyable' }, webRedirect),
  );

  const radio = (value: ClientType, label: string) =>
    h(
      'label',
      { class: 'check' },
      h('input', {
        type: 'radio',
        name: 'clientType',
        checked: draft.clientType === value,
        onchange: () => {
          draft.clientType = value;
          webNote.hidden = value !== 'web';
        },
      }),
      label,
    );

  const save = async (e: Event) => {
    e.preventDefault();
    if (!draft.clientId.trim()) {
      state.error = 'Enter the client ID.';
      render();
      return;
    }
    const changed =
      !state.settings ||
      state.settings.clientId !== draft.clientId.trim() ||
      state.settings.clientType !== draft.clientType;
    state.settings = { ...draft, clientId: draft.clientId.trim(), clientSecret: draft.clientSecret.trim() };
    await saveSettings(state.settings);
    if (changed) {
      await forgetTokens();
      state.account = null;
    }
    state.showSetup = false;
    state.error = '';
    render();
  };

  return h(
    'section',
    { class: 'card setup' },
    h('h1', {}, 'Connect to your Google account'),
    h(
      'p',
      {},
      'This add-on talks to Gmail through your own Google Cloud OAuth client, so your data never passes through anyone else. One-time setup, about 10 minutes:',
    ),
    h(
      'ol',
      { class: 'steps' },
      h('li', {}, 'Open the ', h('a', { href: '#', onclick: openExternal('https://console.cloud.google.com/projectcreate') }, 'Google Cloud Console'), ' and create a project (any name).'),
      h('li', {}, 'Enable the ', h('a', { href: '#', onclick: openExternal('https://console.cloud.google.com/apis/library/gmail.googleapis.com') }, 'Gmail API'), ' for that project.'),
      h('li', {}, 'In ', h('a', { href: '#', onclick: openExternal('https://console.cloud.google.com/auth/overview') }, 'Google Auth Platform'), ': fill in Branding (app name, your email); under Audience choose External, then ', h('b', {}, 'Publish app'), '. (If you keep it in "Testing", you must add your Gmail address under Audience → Test users, and Google signs you out every 7 days.)'),
      h(
        'li',
        {},
        'Under Data Access → Add or remove scopes → "Manually add scopes", paste these two full URLs, click Add to table, tick them and save:',
        h('br', {}),
        h('code', { class: 'copyable' }, 'https://www.googleapis.com/auth/gmail.settings.basic'),
        h('br', {}),
        h('code', { class: 'copyable' }, 'https://www.googleapis.com/auth/gmail.labels'),
      ),
      h('li', {}, 'Under Clients, create a client of type ', h('b', {}, 'Desktop app'), ' and paste its ID and secret below.'),
    ),
    h(
      'p',
      { class: 'hint' },
      'At sign-in Google will show "Google hasn\u2019t verified this app". That\u2019s expected for a personal client: choose Advanced → Go to (your app).',
    ),
    h(
      'form',
      { class: 'form', onsubmit: save },
      h('fieldset', {}, h('legend', {}, 'Client type'), radio('desktop', 'Desktop app (recommended)'), radio('web', 'Web application')),
      webNote,
      h(
        'label',
        { class: 'field' },
        h('span', {}, 'Client ID'),
        h('input', {
          type: 'text',
          value: draft.clientId,
          placeholder: '1234567890-abc….apps.googleusercontent.com',
          spellcheck: false,
          oninput: (e: Event) => (draft.clientId = (e.target as HTMLInputElement).value),
        }),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', {}, 'Client secret'),
        h('input', {
          type: 'password',
          value: draft.clientSecret,
          autocomplete: 'off',
          spellcheck: false,
          oninput: (e: Event) => (draft.clientSecret = (e.target as HTMLInputElement).value),
        }),
      ),
      h('p', { class: 'hint' }, 'Stored only in Thunderbird\u2019s local extension storage.'),
      h(
        'div',
        { class: 'actions' },
        state.settings && h('button', { type: 'button', onclick: () => { state.showSetup = false; render(); } }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, 'Save'),
      ),
    ),
  );
}

function signInView(): HTMLElement {
  return h(
    'section',
    { class: 'card center' },
    h('h1', {}, 'Gmail Filters'),
    h('p', {}, 'Sign in with the Google account whose filters you want to manage.'),
    h(
      'div',
      { class: 'actions' },
      h('button', { onclick: () => { state.showSetup = true; render(); } }, 'Client settings'),
      h(
        'button',
        {
          class: 'primary',
          disabled: !!state.busy,
          onclick: () =>
            run('Waiting for Google sign-in…', async () => {
              const email = await signIn();
              state.account = { email: email ?? '' };
              state.busy = 'Loading filters…';
              render();
              await loadData();
              await consumePrefill();
            }),
        },
        'Sign in with Google',
      ),
    ),
  );
}

function headerView(): HTMLElement {
  const fileInput = h('input', {
    type: 'file',
    accept: '.xml,application/xml,text/xml',
    hidden: true,
    onchange: (e: Event) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      (e.target as HTMLInputElement).value = '';
      if (file) void importFile(file);
    },
  });
  return h(
    'header',
    { class: 'toolbar' },
    h('div', { class: 'title' }, h('h1', {}, 'Gmail Filters'), h('span', { class: 'muted' }, state.account?.email ?? '')),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'primary', onclick: () => openEditor(emptyForm()) }, 'New filter'),
      h('button', { onclick: () => fileInput.click(), title: 'Import a Gmail mailFilters.xml export' }, 'Import…'),
      h('button', { onclick: exportFile, disabled: !state.filters.length }, 'Export'),
      h('button', { onclick: () => run('Refreshing…', loadData) }, 'Refresh'),
      h('button', { onclick: () => { state.showSetup = true; render(); } }, 'Settings'),
      h(
        'button',
        {
          onclick: () =>
            run('Signing out…', async () => {
              await signOut();
              state.account = null;
              state.filters = [];
              state.labels = [];
            }),
        },
        'Sign out',
      ),
      fileInput,
    ),
  );
}

function listView(): HTMLElement {
  const listEl = h('div', { class: 'filters' });
  const countEl = h('span', { class: 'muted' });

  const criteriaCounts = new Map<string, number>();
  for (const f of state.filters) criteriaCounts.set(criteriaKey(f), (criteriaCounts.get(criteriaKey(f)) ?? 0) + 1);

  const fill = () => {
    const q = state.search.trim().toLowerCase();
    const rows = state.filters
      .map((f) => ({ f, crit: describeCriteria(f.criteria), acts: describeActions(f.action, labelName) }))
      .filter(({ crit, acts }) => !q || (crit + ' ' + acts.join(' ')).toLowerCase().includes(q));
    countEl.textContent = q ? `${rows.length} of ${state.filters.length} filters` : `${state.filters.length} filters`;
    listEl.replaceChildren(
      ...(rows.length
        ? rows.map(({ f, crit, acts }) =>
            h(
              'article',
              { class: 'filter' },
              h(
                'div',
                { class: 'filter-main' },
                h('code', { class: 'criteria' }, crit || '(no criteria)'),
                h('div', { class: 'chips' }, acts.map((a) => h('span', { class: 'chip' }, a))),
                (criteriaCounts.get(criteriaKey(f)) ?? 0) > 1 &&
                  h('span', { class: 'warn' }, 'Another filter uses exactly the same criteria'),
              ),
              h(
                'div',
                { class: 'filter-actions' },
                h('button', { onclick: () => openEditor(formFromFilter(f), f) }, 'Edit'),
                h('button', { title: 'Start a new filter from this one', onclick: () => openEditor(formFromFilter(f)) }, 'Duplicate'),
                h('button', { class: 'danger', onclick: () => removeFilter(f) }, 'Delete'),
              ),
            ),
          )
        : [h('p', { class: 'empty' }, state.filters.length ? 'No filters match your search.' : 'No filters yet.')]),
    );
  };

  const search = h('input', {
    type: 'search',
    placeholder: 'Search filters (criteria, labels, actions)…',
    value: state.search,
    oninput: (e: Event) => {
      state.search = (e.target as HTMLInputElement).value;
      fill();
    },
  });
  fill();
  return h('main', {}, h('div', { class: 'searchbar' }, search, countEl), listEl);
}

// ---------- editor ----------

function openEditor(form: FilterForm, original?: GmailFilter): void {
  const dialog = $<HTMLDialogElement>('editor');
  const errorsEl = h('div', { class: 'banner error', hidden: true });
  const preview = h('code', { class: 'criteria' });
  const updatePreview = () => {
    preview.textContent = describeCriteria(formToFilter(form).filter.criteria) || '(nothing yet)';
  };

  type StrKey = { [K in keyof FilterForm]: FilterForm[K] extends string ? K : never }[keyof FilterForm];
  type BoolKey = { [K in keyof FilterForm]: FilterForm[K] extends boolean ? K : never }[keyof FilterForm];

  const text = (key: StrKey, label: string, placeholder = '') =>
    h(
      'label',
      { class: 'field' },
      h('span', {}, label),
      h('input', {
        type: 'text',
        value: form[key],
        placeholder,
        spellcheck: false,
        oninput: (e: Event) => {
          (form as any)[key] = (e.target as HTMLInputElement).value;
          updatePreview();
        },
      }),
    );
  const check = (key: BoolKey, label: string) =>
    h(
      'label',
      { class: 'check' },
      h('input', {
        type: 'checkbox',
        checked: form[key],
        onchange: (e: Event) => {
          (form as any)[key] = (e.target as HTMLInputElement).checked;
          updatePreview();
        },
      }),
      label,
    );
  const select = (value: string, options: [string, string][], onChange: (v: string) => void, extra: Record<string, unknown> = {}) =>
    h(
      'select',
      { value, onchange: (e: Event) => onChange((e.target as HTMLSelectElement).value), ...extra },
      options.map(([v, l]) => h('option', { value: v }, l)),
    );

  // Label picker with inline "new label".
  const labelOptions = (): [string, string][] => {
    const opts: [string, string][] = [['', '(none)'], ...userLabels().map((l) => [l.id, l.name] as [string, string])];
    if (form.labelId && !opts.some(([id]) => id === form.labelId)) opts.push([form.labelId, `(unknown label ${form.labelId})`]);
    return opts;
  };
  const labelSlot = h('span', { class: 'inline' });
  const newLabelInput = h('input', { type: 'text', placeholder: 'New label name (use / for nesting)', hidden: true });
  const fillLabelSlot = () =>
    labelSlot.replaceChildren(select(form.labelId, labelOptions(), (v) => (form.labelId = v)));
  fillLabelSlot();
  const newLabelBtn = h('button', {
    type: 'button',
    onclick: async () => {
      if (newLabelInput.hidden) {
        newLabelInput.hidden = false;
        newLabelInput.focus();
        newLabelBtn.textContent = 'Create';
        return;
      }
      const name = newLabelInput.value.trim();
      if (!name) return;
      try {
        newLabelBtn.disabled = true;
        const label = state.labels.find((l) => l.name.toLowerCase() === name.toLowerCase()) ?? (await createLabel(name));
        if (!state.labels.some((l) => l.id === label.id)) state.labels.push({ ...label, type: 'user' });
        form.labelId = label.id;
        fillLabelSlot();
        newLabelInput.value = '';
        newLabelInput.hidden = true;
        newLabelBtn.textContent = 'New label…';
      } catch (e) {
        errorsEl.hidden = false;
        errorsEl.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        newLabelBtn.disabled = false;
      }
    },
  }, 'New label…');

  const testInGmail = h(
    'a',
    {
      href: '#',
      onclick: (e: Event) => {
        e.preventDefault();
        const q = describeCriteria(formToFilter(form).filter.criteria);
        if (!q) return;
        const user = state.account?.email ? `?authuser=${encodeURIComponent(state.account.email)}` : '';
        void browser.windows.openDefaultBrowser(`https://mail.google.com/mail/u/0/${user}#search/${encodeURIComponent(q)}`);
      },
    },
    'Test this search in Gmail ↗',
  );

  const save = async (e: Event) => {
    e.preventDefault();
    const { filter, errors } = formToFilter(form);
    if (errors.length) {
      errorsEl.hidden = false;
      errorsEl.replaceChildren(...errors.map((m) => h('div', {}, m)));
      return;
    }
    if (original && filterKey(original) === filterKey(filter)) {
      dialog.close();
      return;
    }
    const duplicate = state.filters.find((f) => f.id !== original?.id && filterKey(f) === filterKey(filter));
    if (duplicate) {
      errorsEl.hidden = false;
      errorsEl.textContent = 'An identical filter already exists.';
      return;
    }
    dialog.close();
    await run(original ? 'Saving filter…' : 'Creating filter…', async () => {
      if (original?.id) await replaceFilter(original.id, filter);
      else await createFilter(filter);
      state.filters = await listFilters();
      state.notice = original ? 'Filter updated.' : 'Filter created.';
    });
  };

  updatePreview();
  dialog.replaceChildren(
    h(
      'form',
      { class: 'form editor', onsubmit: save },
      h('h2', {}, original ? 'Edit filter' : 'New filter'),
      errorsEl,
      h(
        'fieldset',
        {},
        h('legend', {}, 'Messages that match'),
        h(
          'div',
          { class: 'grid' },
          text('from', 'From', 'alice@example.com OR *@example.org'),
          text('to', 'To'),
          text('subject', 'Subject'),
          text('query', 'Has the words', 'list:(news.example.com) OR "invoice"'),
          text('negatedQuery', 'Doesn\u2019t have'),
          h(
            'div',
            { class: 'field' },
            h('span', {}, 'Size'),
            h(
              'span',
              { class: 'inline' },
              select(form.sizeComparison, [['', '(any)'], ['larger', 'larger than'], ['smaller', 'smaller than']], (v) => {
                form.sizeComparison = v as FilterForm['sizeComparison'];
                updatePreview();
              }),
              h('input', {
                type: 'number',
                min: '0',
                step: 'any',
                class: 'narrow',
                value: form.sizeValue,
                oninput: (e: Event) => {
                  form.sizeValue = (e.target as HTMLInputElement).value;
                  updatePreview();
                },
              }),
              select(form.sizeUnit, [['MB', 'MB'], ['KB', 'KB'], ['B', 'bytes']], (v) => {
                form.sizeUnit = v as SizeUnit;
                updatePreview();
              }),
            ),
          ),
        ),
        h('div', { class: 'checks' }, check('hasAttachment', 'Has attachment'), check('excludeChats', 'Don\u2019t include chats')),
        h('p', { class: 'preview' }, 'Search: ', preview, ' ', testInGmail),
      ),
      h(
        'fieldset',
        {},
        h('legend', {}, 'Do this'),
        h(
          'div',
          { class: 'checks' },
          check('skipInbox', 'Skip the Inbox (archive)'),
          check('markRead', 'Mark as read'),
          check('star', 'Star it'),
          check('neverSpam', 'Never send to Spam'),
          check('trash', 'Delete it'),
        ),
        h(
          'div',
          { class: 'grid' },
          h('div', { class: 'field' }, h('span', {}, 'Apply label'), h('span', { class: 'inline' }, labelSlot, newLabelBtn), newLabelInput),
          h(
            'label',
            { class: 'field' },
            h('span', {}, 'Categorize as'),
            select(
              form.category,
              [['', '(don\u2019t change)'], ...(Object.entries(CATEGORIES) as [string, string][])],
              (v) => (form.category = v as '' | CategoryId),
            ),
          ),
          h(
            'label',
            { class: 'field' },
            h('span', {}, 'Importance'),
            select(
              form.important,
              [['', '(don\u2019t change)'], ['always', 'Always mark as important'], ['never', 'Never mark as important']],
              (v) => (form.important = v as FilterForm['important']),
            ),
          ),
          h(
            'div',
            {},
            text('forward', 'Forward to'),
            h('p', { class: 'hint' }, 'Must already be a verified forwarding address in Gmail settings.'),
          ),
        ),
        (form.otherAdd.length > 0 || form.otherRemove.length > 0) &&
          h(
            'p',
            { class: 'hint' },
            'Also kept unchanged: ',
            [...form.otherAdd.map((id) => `add ${labelName(id)}`), ...form.otherRemove.map((id) => `remove ${labelName(id)}`)].join(', '),
          ),
      ),
      original && h('p', { class: 'hint' }, 'Gmail can\u2019t edit filters in place: saving creates the new version, then deletes the old one.'),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'primary' }, original ? 'Save' : 'Create filter'),
      ),
    ),
  );
  dialog.showModal();
}

// ---------- actions ----------

function confirmDialog(message: string, okLabel: string, danger = true): Promise<boolean> {
  const dialog = $<HTMLDialogElement>('confirm');
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.replaceChildren(
      h(
        'form',
        { method: 'dialog', class: 'form' },
        h('p', {}, message),
        h(
          'div',
          { class: 'actions' },
          h('button', { value: 'cancel' }, 'Cancel'),
          h('button', { value: 'ok', class: danger ? 'danger' : 'primary' }, okLabel),
        ),
      ),
    );
    dialog.returnValue = '';
    dialog.showModal();
  });
}

async function removeFilter(f: GmailFilter): Promise<void> {
  const summary = describeCriteria(f.criteria);
  if (!f.id || !(await confirmDialog(`Delete the filter "${summary}"? This can\u2019t be undone.`, 'Delete'))) return;
  await run('Deleting filter…', async () => {
    await deleteFilter(f.id!);
    state.filters = state.filters.filter((x) => x.id !== f.id);
    state.notice = 'Filter deleted.';
  });
}

function exportFile(): void {
  const xml = exportXml(state.filters, (id) => state.labels.find((l) => l.id === id)?.name, state.account?.email);
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  const a = h('a', { href: url, download: 'mailFilters.xml' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function importFile(file: File): Promise<void> {
  let imported;
  try {
    imported = parseXml(await file.text());
  } catch (e) {
    state.error = e instanceof Error ? e.message : String(e);
    render();
    return;
  }
  const ok = await confirmDialog(
    `Import ${imported.length} filter${imported.length === 1 ? '' : 's'} into ${state.account?.email || 'this account'}? ` +
      'Missing labels will be created; filters identical to existing ones are skipped.',
    'Import',
    false,
  );
  if (!ok) return;

  await run('Importing filters…', async () => {
    const byName = new Map(state.labels.map((l) => [l.name.toLowerCase(), l.id]));
    const existing = new Set(state.filters.map(filterKey));
    let created = 0;
    let skipped = 0;
    const failures: string[] = [];
    for (const [i, { filter, labelNames }] of imported.entries()) {
      state.busy = `Importing filters… ${i + 1}/${imported.length}`;
      render();
      try {
        for (const name of labelNames) {
          let id = byName.get(name.toLowerCase());
          if (!id) {
            const label = await createLabel(name);
            state.labels.push({ ...label, type: 'user' });
            byName.set(name.toLowerCase(), (id = label.id));
          }
          (filter.action.addLabelIds ??= []).push(id);
        }
        if (existing.has(filterKey(filter))) {
          skipped++;
          continue;
        }
        await createFilter(filter);
        existing.add(filterKey(filter));
        created++;
      } catch (e) {
        failures.push(`${describeCriteria(filter.criteria)}: ${e instanceof Error ? e.message : e}`);
      }
    }
    state.filters = await listFilters();
    state.notice = `Imported ${created}, skipped ${skipped} duplicate${skipped === 1 ? '' : 's'}.`;
    if (failures.length) state.error = `${failures.length} failed:\n${failures.join('\n')}`;
  });
}

async function consumePrefill(): Promise<void> {
  const prefill = (await browser.storage.local.get(PREFILL_KEY))[PREFILL_KEY] as Partial<FilterForm> | undefined;
  if (!prefill || !state.account) return;
  await browser.storage.local.remove(PREFILL_KEY);
  openEditor({ ...emptyForm(), ...prefill });
}

async function focusSelf(): Promise<void> {
  const tab = await browser.tabs.getCurrent();
  if (tab?.id != null) await browser.tabs.update(tab.id, { active: true });
  if (tab?.windowId != null) await browser.windows.update(tab.windowId, { focused: true });
}

// ---------- boot ----------

browser.runtime.onMessage.addListener((message) => {
  if (message?.type === 'focus-manager') {
    return focusSelf().then(() => true);
  }
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[PREFILL_KEY]?.newValue) void consumePrefill();
});

async function init(): Promise<void> {
  state.settings = await getSettings();
  state.account = state.settings ? await currentAccount() : null;
  render();
  if (state.account) {
    await run('Loading filters…', loadData);
    await consumePrefill();
  }
}

void init();
