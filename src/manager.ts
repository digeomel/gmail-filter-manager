import type { Prefill } from './background';
import {
  extensionRedirectUrl,
  forgetAllAccounts,
  getActiveAccount,
  hasScope,
  NotSignedInError,
  SCOPE_MODIFY,
  setActiveAccount,
  signedInAccounts,
  signIn,
  signOut,
} from './lib/auth';
import { criteriaParts, describeActions, describeCriteria } from './lib/describe';
import { joinOrTerms, parseInput, splitOrTerms, termKey } from './lib/terms';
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
import { exportXml, filterToProps, parseXml, propsToImported, type ImportedFilter } from './lib/filterXml';
import { ALL_MAIL, findMatches, retroactiveChanges } from './lib/applyFilter';
import { gmailClient, type GmailClient, type GmailFilter, type GmailLabel } from './lib/gmail';
import { importFilters } from './lib/importFilters';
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

// ---------- chips ----------

/** Shows a term list as chips; long lists collapse behind "+N more". */
function termChips(terms: string[], limit = 12): HTMLElement {
  const box = h('div', { class: 'chips' });
  const draw = (all: boolean) => {
    const shown = all ? terms : terms.slice(0, limit);
    box.replaceChildren(
      ...shown.map((t) => h('span', { class: 'chip term' }, t)),
      ...(terms.length > limit
        ? [
            h(
              'button',
              { type: 'button', class: 'chip more', onclick: () => draw(!all) },
              all ? 'Show less' : `+${terms.length - limit} more`,
            ),
          ]
        : []),
    );
  };
  draw(false);
  return box;
}

/** Labelled, readable criteria: OR lists as chips, the rest as text. */
function criteriaView(f: GmailFilter): HTMLElement {
  const parts = criteriaParts(f.criteria);
  if (!parts.length) return h('span', { class: 'muted' }, '(no criteria)');
  return h(
    'div',
    { class: 'crit' },
    parts.map((p) =>
      h(
        'div',
        { class: 'crit-row' },
        h('span', { class: 'crit-label' }, p.label, p.terms && p.terms.length > 1 && h('span', { class: 'count' }, String(p.terms.length))),
        p.terms ? termChips(p.terms) : p.text ? h('code', { class: 'criteria' }, p.text) : null,
      ),
    ),
  );
}

/**
 * Editable chip list. Enter, comma or Tab adds what was typed; pasting an OR list, or lines,
 * adds every term; Backspace in the empty box takes the last chip back for editing; double-click edits a chip.
 */
function chipInput(
  initial: string[],
  onChange: (terms: string[]) => void,
  opts: { label: string; placeholder?: string; highlight?: Set<string> },
): HTMLElement {
  const terms = [...initial];
  const input = h('input', {
    type: 'text',
    class: 'chip-entry',
    placeholder: terms.length ? 'Add…' : (opts.placeholder ?? ''),
    spellcheck: false,
    'aria-label': `Add to ${opts.label}`,
  });
  const list = h('div', { class: 'chip-list' });
  const box = h('div', {
    class: 'chip-input',
    onclick: (e: Event) => {
      if (e.target === box || e.target === list) input.focus();
    },
  }, list);

  const render = () => {
    list.replaceChildren(
      ...terms.map((t, i) =>
        h(
          'span',
          {
            class: 'chip term' + (opts.highlight?.has(termKey(t)) ? ' new' : ''),
            title: 'Double-click to edit',
            ondblclick: () => {
              terms.splice(i, 1);
              changed();
              input.value = t;
              input.focus();
            },
          },
          t,
          h(
            'button',
            {
              type: 'button',
              class: 'chip-remove',
              'aria-label': `Remove ${t}`,
              onclick: (e: Event) => {
                e.stopPropagation();
                terms.splice(i, 1);
                changed();
                input.focus();
              },
            },
            '\u00d7',
          ),
        ),
      ),
      input,
    );
    input.placeholder = terms.length ? 'Add…' : (opts.placeholder ?? '');
  };
  const changed = () => {
    render();
    onChange([...terms]);
  };
  const commit = (raw: string): boolean => {
    const added = parseInput(raw).filter((t, i, all) =>
      !terms.some((x) => termKey(x) === termKey(t)) && all.findIndex((y) => termKey(y) === termKey(t)) === i,
    );
    input.value = '';
    if (!added.length) return false;
    terms.push(...added);
    changed();
    input.focus();
    return true;
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && input.value.trim())) {
      e.preventDefault(); // Enter must not submit the editor
      commit(input.value);
    } else if (e.key === 'Backspace' && !input.value && terms.length) {
      e.preventDefault();
      input.value = terms.pop()!;
      changed();
      input.focus();
    }
  });
  input.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    if (!/\bOR\b|[,;\n]/.test(text)) return; // a single term: let it paste normally
    e.preventDefault();
    commit(input.value + ' ' + text);
  });
  input.addEventListener('blur', () => {
    if (input.value.trim()) commit(input.value);
  });

  render();
  return box;
}

// ---------- state ----------

interface State {
  settings: Settings | null;
  /** Signed-in Google accounts. */
  accounts: string[];
  /** The account whose filters are shown. */
  active: string | null;
  /** Gmail addresses configured in Thunderbird (connection suggestions). */
  thunderbirdEmails: string[];
  /** Message-based prefill waiting for its account to be connected. */
  pendingPrefill: Prefill | null;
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
  accounts: [],
  active: null,
  thunderbirdEmails: [],
  pendingPrefill: null,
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
const scopeName = (id: string) => (id === ALL_MAIL ? 'All Mail' : id === 'INBOX' ? 'Inbox' : labelName(id));
const client = () => {
  if (!state.active) throw new NotSignedInError();
  return gmailClient(state.active);
};

async function run(busy: string, task: () => Promise<void>): Promise<void> {
  state.busy = busy;
  state.error = '';
  state.notice = '';
  render();
  try {
    await task();
  } catch (e) {
    if (e instanceof NotSignedInError) await refreshAccounts();
    state.error = e instanceof Error ? e.message : String(e);
  } finally {
    state.busy = '';
    render();
  }
}

async function loadData(): Promise<void> {
  const gmail = client();
  const [filters, labels] = await Promise.all([gmail.listFilters(), gmail.listLabels()]);
  if (gmail.account !== state.active) return; // switched meanwhile
  state.filters = filters;
  state.labels = labels;
}

async function refreshAccounts(): Promise<void> {
  state.accounts = await signedInAccounts();
  state.active = await getActiveAccount();
  if (!state.active) {
    state.filters = [];
    state.labels = [];
  }
}

/** Gmail/Googlemail addresses of Thunderbird accounts, offered as one-click sign-ins. */
async function loadThunderbirdEmails(): Promise<void> {
  try {
    const accounts = await browser.accounts.list(false);
    const emails = accounts.flatMap((a) => a.identities.map((i) => i.email.toLowerCase()));
    state.thunderbirdEmails = [...new Set(emails)].filter((e) => /@(gmail|googlemail)\.com$/.test(e)).sort();
  } catch {
    state.thunderbirdEmails = [];
  }
}

async function switchTo(account: string): Promise<void> {
  await setActiveAccount(account);
  state.active = account;
  state.filters = [];
  state.labels = [];
  state.search = '';
  render();
  await loadData();
}

function connect(loginHint?: string): Promise<void> {
  return run('Waiting for Google sign-in…', async () => {
    const email = await signIn(loginHint);
    state.accounts = await signedInAccounts();
    if (loginHint && email !== loginHint.toLowerCase()) {
      state.notice = `You signed in as ${email}, not ${loginHint}.`;
    }
    state.busy = `Loading filters for ${email}…`;
    await switchTo(email);
    await applyPrefill();
  });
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
  else if (!state.active) app.replaceChildren(...banner.filter(Boolean) as Node[], signInView());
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
      await forgetAllAccounts();
      await refreshAccounts();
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
        h('br', {}),
        'Optional, to apply filters to messages you already have:',
        h('br', {}),
        h('code', { class: 'copyable' }, 'https://www.googleapis.com/auth/gmail.modify'),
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

function suggestionButtons(): HTMLElement[] {
  return state.thunderbirdEmails
    .filter((e) => !state.accounts.includes(e))
    .map((e) => h('button', { class: 'primary', disabled: !!state.busy, onclick: () => connect(e) }, `Sign in as ${e}`));
}

function signInView(): HTMLElement {
  const suggestions = suggestionButtons();
  return h(
    'section',
    { class: 'card center' },
    h('h1', {}, 'Gmail Filters'),
    h('p', {}, 'Sign in with each Google account whose filters you want to manage. You can add more accounts later.'),
    suggestions.length > 0 && h('div', { class: 'stack' }, h('p', { class: 'hint' }, 'Gmail accounts in Thunderbird:'), suggestions),
    h(
      'div',
      { class: 'actions' },
      h('button', { onclick: () => { state.showSetup = true; render(); } }, 'Client settings'),
      h(
        'button',
        { class: suggestions.length ? '' : 'primary', disabled: !!state.busy, onclick: () => connect() },
        suggestions.length ? 'Another Google account…' : 'Sign in with Google',
      ),
    ),
  );
}

function addAccountDialog(): void {
  const dialog = $<HTMLDialogElement>('confirm');
  const choices = state.thunderbirdEmails.filter((e) => !state.accounts.includes(e));
  dialog.addEventListener(
    'close',
    () => {
      const v = dialog.returnValue;
      if (v === 'other') void connect();
      else if (v && v !== 'cancel') void connect(v);
    },
    { once: true },
  );
  dialog.replaceChildren(
    h(
      'form',
      { method: 'dialog', class: 'form' },
      h('h2', {}, 'Add a Google account'),
      choices.length > 0 && h('p', { class: 'hint' }, 'Gmail accounts in Thunderbird that aren\u2019t connected yet:'),
      h(
        'div',
        { class: 'stack' },
        choices.map((e) => h('button', { value: e, class: 'primary' }, e)),
        h('button', { value: 'other' }, choices.length ? 'Another Google account…' : 'Sign in with Google'),
      ),
      h('div', { class: 'actions' }, h('button', { value: 'cancel' }, 'Cancel')),
    ),
  );
  dialog.returnValue = '';
  dialog.showModal();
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
    h(
      'div',
      { class: 'title' },
      h('h1', {}, 'Gmail Filters'),
      h(
        'select',
        {
          title: 'Google account',
          value: state.active ?? '',
          disabled: !!state.busy,
          onchange: (e: Event) => {
            const account = (e.target as HTMLSelectElement).value;
            void run(`Loading filters for ${account}…`, () => switchTo(account));
          },
        },
        state.accounts.map((a) => h('option', { value: a }, a)),
      ),
      h('button', { onclick: addAccountDialog, title: 'Connect another Google account' }, 'Add account'),
    ),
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
          title: `Disconnect ${state.active}`,
          onclick: () =>
            run('Signing out…', async () => {
              await signOut(state.active!);
              await refreshAccounts();
              if (state.active) await switchTo(state.active);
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
        ? rows.map(({ f, acts }) =>
            h(
              'article',
              { class: 'filter' },
              h(
                'div',
                { class: 'filter-main' },
                criteriaView(f),
                h('div', { class: 'chips' }, acts.map((a) => h('span', { class: 'chip' }, a))),
                (criteriaCounts.get(criteriaKey(f)) ?? 0) > 1 &&
                  h('span', { class: 'warn' }, 'Another filter uses exactly the same criteria'),
              ),
              h(
                'div',
                { class: 'filter-actions' },
                h('button', { onclick: () => openEditor(formFromFilter(f), f) }, 'Edit'),
                h('button', { title: 'Start a new filter from this one', onclick: () => openEditor(formFromFilter(f)) }, 'Duplicate'),
                state.accounts.length > 1 &&
                  h('button', { title: 'Copy this filter to another Google account', onclick: () => copyFilterDialog(f) }, 'Copy to…'),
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

function openEditor(form: FilterForm, original?: GmailFilter, opts: { highlight?: string[] } = {}): void {
  const dialog = $<HTMLDialogElement>('editor');
  const gmail = client();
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
  const highlight = new Set((opts.highlight ?? []).map(termKey));

  /** A criteria field shown as chips while it is a plain OR list, else as text (switchable). */
  const termField = (key: StrKey, label: string, placeholder = '') => {
    const box = h('div', { class: 'field' });
    let asText = splitOrTerms(form[key]) === null;
    const draw = () => {
      const terms = splitOrTerms(form[key]);
      if (terms === null) asText = true;
      const count = h('span', { class: 'count', hidden: true });
      const setCount = (n: number) => {
        count.textContent = String(n);
        count.hidden = n < 2;
      };
      const toggle = h(
        'button',
        {
          type: 'button',
          class: 'link',
          onclick: () => {
            asText = !asText;
            draw();
          },
        },
        asText ? 'Show as chips' : 'Edit as text',
      );
      const canChips = () => splitOrTerms(form[key]) !== null;
      toggle.disabled = asText && !canChips();
      toggle.title = toggle.disabled ? 'Only a plain list of alternatives (a OR b OR …) can be shown as chips' : '';

      let control: HTMLElement;
      if (asText) {
        control = h('input', {
          type: 'text',
          value: form[key],
          placeholder,
          spellcheck: false,
          'aria-label': label,
          oninput: (e: Event) => {
            (form as any)[key] = (e.target as HTMLInputElement).value;
            toggle.disabled = !canChips();
            toggle.title = toggle.disabled ? 'Only a plain list of alternatives (a OR b OR …) can be shown as chips' : '';
            updatePreview();
          },
        });
      } else {
        setCount(terms!.length);
        control = chipInput(
          terms!,
          (t) => {
            (form as any)[key] = joinOrTerms(t);
            setCount(t.length);
            updatePreview();
          },
          { label, placeholder, highlight },
        );
      }
      box.replaceChildren(h('div', { class: 'field-head' }, h('span', {}, label, count), toggle), control);
    };
    draw();
    return box;
  };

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
        const label = state.labels.find((l) => l.name.toLowerCase() === name.toLowerCase()) ?? (await gmail.createLabel(name));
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
        const user = `?authuser=${encodeURIComponent(gmail.account)}`;
        void browser.windows.openDefaultBrowser(`https://mail.google.com/mail/u/0/${user}#search/${encodeURIComponent(q)}`);
      },
    },
    'Test this search in Gmail ↗',
  );

  // "Also apply to existing messages": off by default, Inbox preselected.
  let applyOn = false;
  const scope = new Set<string>(['INBOX']);
  const scopeSummary = h('span', { class: 'muted' });
  const updateScopeSummary = () => {
    scopeSummary.textContent = scope.size ? [...scope].map(scopeName).join(', ') : 'no folder selected';
  };
  const folderOptions: [string, string][] = [
    [ALL_MAIL, 'All Mail (everything except Spam and Trash)'],
    ['INBOX', 'Inbox'],
    ...userLabels().map((l) => [l.id, l.name] as [string, string]),
  ];
  const folderList = h('div', { class: 'folder-list' });
  const folderSearch = h('input', {
    type: 'search',
    placeholder: 'Find a label or folder…',
    'aria-label': 'Find a label or folder',
    oninput: () => fillFolders(),
  });
  const fillFolders = () => {
    const q = folderSearch.value.trim().toLowerCase();
    folderList.replaceChildren(
      ...folderOptions
        .filter(([id, name]) => !q || scope.has(id) || name.toLowerCase().includes(q))
        .map(([id, name]) =>
          h(
            'label',
            { class: 'check' },
            h('input', {
              type: 'checkbox',
              checked: scope.has(id) || (id !== ALL_MAIL && scope.has(ALL_MAIL)),
              disabled: id !== ALL_MAIL && scope.has(ALL_MAIL),
              onchange: (e: Event) => {
                if ((e.target as HTMLInputElement).checked) scope.add(id);
                else scope.delete(id);
                if (id === ALL_MAIL) fillFolders();
                updateScopeSummary();
              },
            }),
            name,
          ),
        ),
    );
  };
  fillFolders();
  updateScopeSummary();
  const scopeChooser = h(
    'div',
    { class: 'scope-chooser', hidden: true },
    folderSearch,
    folderList,
    h(
      'div',
      { class: 'note', role: 'note' },
      h('strong', {}, 'Changes may take a few minutes to show. '),
      'Gmail updates your messages straight away, but Thunderbird only notices when it next checks for mail. ' +
        'If a folder still looks unchanged, click on it or press Get Messages.',
    ),
    h(
      'p',
      { class: 'hint' },
      'This does to existing messages what the filter does to new ones: archive, mark as read, star, label, categorize or delete. ' +
        'Forwarding only happens for new mail. You\u2019ll see how many messages match before anything changes. ' +
        'The first time, Google asks for permission to change your messages.',
    ),
  );
  const applySection = h(
    'fieldset',
    {},
    h('legend', {}, 'Existing messages'),
    h(
      'label',
      { class: 'check' },
      h('input', {
        type: 'checkbox',
        onchange: (e: Event) => {
          applyOn = (e.target as HTMLInputElement).checked;
          scopeChooser.hidden = !applyOn;
        },
      }),
      'Also apply to matching messages in: ',
      scopeSummary,
    ),
    scopeChooser,
  );

  const save = async (e: Event) => {
    e.preventDefault();
    const { filter, errors } = formToFilter(form);
    if (errors.length) {
      errorsEl.hidden = false;
      errorsEl.replaceChildren(...errors.map((m) => h('div', {}, m)));
      return;
    }
    const scopeIds = [...scope];
    if (applyOn && !scopeIds.length) {
      errorsEl.hidden = false;
      errorsEl.textContent = 'Choose at least one place to apply the filter to, or untick \u201cAlso apply\u201d.';
      return;
    }
    const unchanged = !!original && filterKey(original) === filterKey(filter);
    if (unchanged && !applyOn) {
      dialog.close();
      return;
    }
    const duplicate = !unchanged && state.filters.find((f) => f.id !== original?.id && filterKey(f) === filterKey(filter));
    if (duplicate) {
      errorsEl.hidden = false;
      errorsEl.textContent = 'An identical filter already exists.';
      return;
    }
    dialog.close();
    await run(unchanged ? 'Applying filter…' : original ? 'Saving filter…' : 'Creating filter…', async () => {
      if (!unchanged) {
        if (original?.id) await gmail.replaceFilter(original.id, filter);
        else await gmail.createFilter(filter);
        if (gmail.account === state.active) state.filters = await gmail.listFilters();
        state.notice = original ? 'Filter updated.' : 'Filter created.';
      }
      if (applyOn) await applyToExisting(gmail, filter, scopeIds);
    });
  };

  updatePreview();
  dialog.replaceChildren(
    h(
      'form',
      { class: 'form editor', onsubmit: save },
      h('h2', {}, original ? 'Edit filter' : 'New filter', ' ', h('span', { class: 'muted' }, `\u2014 ${gmail.account}`)),
      errorsEl,
      h(
        'fieldset',
        {},
        h('legend', {}, 'Messages that match'),
        h(
          'div',
          { class: 'grid' },
          termField('from', 'From', 'Type an address, domain or "Name", then Enter'),
          termField('to', 'To'),
          termField('subject', 'Subject'),
          termField('query', 'Has the words', 'list:(news.example.com) OR "invoice"'),
          termField('negatedQuery', 'Doesn\u2019t have'),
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
      applySection,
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

/** Runs a filter's label changes on matching messages that already exist, after confirmation. */
async function applyToExisting(gmail: GmailClient, filter: GmailFilter, scope: string[]): Promise<void> {
  const prefix = state.notice ? state.notice + ' ' : '';
  const { add, remove } = retroactiveChanges(filter.action);
  if (!add.length && !remove.length) {
    state.notice = prefix + 'Nothing to apply to existing messages: forwarding only affects new mail.';
    return;
  }
  if (!(await hasScope(gmail.account, SCOPE_MODIFY))) {
    state.busy = 'Waiting for Google\u2019s permission to modify messages…';
    render();
    const email = await signIn(gmail.account, [SCOPE_MODIFY]);
    if (email !== gmail.account) {
      throw new Error(`Permission was granted for ${email}, not ${gmail.account}. Try again and choose ${gmail.account}.`);
    }
  }

  const where = scope.map(scopeName).join(', ');
  state.busy = `Finding matching messages in ${where}…`;
  render();
  const ids = await findMatches(gmail, filter.criteria, scope, (n) => {
    state.busy = `Finding matching messages in ${where}… ${n}`;
    render();
  });
  if (!ids.length) {
    state.notice = prefix + `No existing messages match in ${where}.`;
    return;
  }

  const plural = ids.length === 1 ? '' : 's';
  const what = describeActions({ addLabelIds: add, removeLabelIds: remove }, labelName).join(', ');
  const ok = await confirmDialog(
    `${ids.length} existing message${plural} in ${where} match this filter. Apply \u201c${what}\u201d to ${ids.length === 1 ? 'it' : 'them'} now?`,
    `Apply to ${ids.length}`,
    false,
  );
  if (!ok) {
    state.notice = prefix + 'Existing messages were left unchanged.';
    return;
  }
  await gmail.batchModify(ids, add, remove, (done) => {
    state.busy = `Applying to existing messages… ${done}/${ids.length}`;
    render();
  });
  state.notice =
    prefix +
    `Applied to ${ids.length} existing message${plural}.` +
    (filter.action.forward ? ' Forwarding only affects new mail.' : '') +
    ' Thunderbird may take a few minutes to show the changes; click the folder or press Get Messages to see them sooner.';
}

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
    await client().deleteFilter(f.id!);
    state.filters = state.filters.filter((x) => x.id !== f.id);
    state.notice = 'Filter deleted.';
  });
}

function exportFile(): void {
  const xml = exportXml(state.filters, (id) => state.labels.find((l) => l.id === id)?.name, state.active ?? '');
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  const a = h('a', { href: url, download: 'mailFilters.xml' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function runImport(account: string, items: ImportedFilter[], verb: string): Promise<void> {
  await run(`${verb}…`, async () => {
    const gmail = gmailClient(account);
    const isActive = account === state.active;
    const [labels, existing] = isActive
      ? [state.labels, state.filters]
      : await Promise.all([gmail.listLabels(), gmail.listFilters()]);
    const result = await importFilters(gmail, labels, existing, items, (done, total) => {
      state.busy = `${verb}… ${done}/${total}`;
      render();
    });
    if (isActive) {
      state.labels = result.labels;
      state.filters = await gmail.listFilters();
    }
    const where = isActive ? '' : ` in ${account}`;
    state.notice =
      `Created ${result.created} filter${result.created === 1 ? '' : 's'}${where}` +
      (result.skipped ? `, skipped ${result.skipped} already present.` : '.');
    if (result.failures.length) state.error = `${result.failures.length} failed:\n${result.failures.join('\n')}`;
  });
}

async function importFile(file: File): Promise<void> {
  let imported: ImportedFilter[];
  try {
    imported = parseXml(await file.text());
  } catch (e) {
    state.error = e instanceof Error ? e.message : String(e);
    render();
    return;
  }
  const account = state.active!;
  const ok = await confirmDialog(
    `Import ${imported.length} filter${imported.length === 1 ? '' : 's'} into ${account}? ` +
      'Missing labels will be created; filters identical to existing ones are skipped.',
    'Import',
    false,
  );
  if (ok) await runImport(account, imported, 'Importing filters');
}

function copyFilterDialog(f: GmailFilter): void {
  const dialog = $<HTMLDialogElement>('confirm');
  const targets = state.accounts.filter((a) => a !== state.active);
  const item = propsToImported(filterToProps(f, (id) => state.labels.find((l) => l.id === id)?.name));
  dialog.addEventListener(
    'close',
    () => {
      const v = dialog.returnValue;
      if (v && v !== 'cancel') void runImport(v, [item], `Copying filter to ${v}`);
    },
    { once: true },
  );
  dialog.replaceChildren(
    h(
      'form',
      { method: 'dialog', class: 'form' },
      h('h2', {}, 'Copy filter'),
      h('p', {}, h('code', { class: 'criteria' }, describeCriteria(f.criteria))),
      h('p', { class: 'hint' }, 'Labels are matched by name and created if missing.'),
      h('div', { class: 'stack' }, targets.map((a) => h('button', { value: a, class: 'primary' }, `Copy to ${a}`))),
      h('div', { class: 'actions' }, h('button', { value: 'cancel' }, 'Cancel')),
    ),
  );
  dialog.returnValue = '';
  dialog.showModal();
}

/** Lets the user pick a filter whose "From" list gets the given terms, then opens it for review. */
function addToFilterDialog(terms: string[]): void {
  const dialog = $<HTMLDialogElement>('picker');
  const termKeys = terms.map(termKey);
  const domains = termKeys.map((t) => t.split('@').pop()!).filter((d) => d.includes('.'));
  const candidates = state.filters
    .map((f) => ({ f, from: splitOrTerms(f.criteria?.from ?? '') ?? [] }))
    .filter((c) => c.from.length > 0)
    .map((c) => {
      const keys = c.from.map(termKey);
      const related = keys.some((k) => domains.some((d) => k === d || k.endsWith('@' + d) || k.endsWith('.' + d)));
      return { ...c, keys, related, has: termKeys.every((k) => keys.includes(k)) };
    })
    .sort((a, b) => Number(b.related) - Number(a.related) || b.from.length - a.from.length);

  const openFor = (f: GmailFilter, from: string[], keys: string[]) => {
    dialog.close();
    const form = formFromFilter(f);
    form.from = joinOrTerms([...from, ...terms.filter((t) => !keys.includes(termKey(t)))]);
    openEditor(form, f, { highlight: terms });
  };

  const listEl = h('div', { class: 'pick-list' });
  const fill = (q: string) => {
    const query = q.trim().toLowerCase();
    const rows = candidates.filter(
      ({ f }) =>
        !query ||
        (describeCriteria(f.criteria) + ' ' + describeActions(f.action, labelName).join(' ')).toLowerCase().includes(query),
    );
    listEl.replaceChildren(
      ...(rows.length
        ? rows.map(({ f, from, keys, related, has }) =>
            h(
              'button',
              { type: 'button', class: 'pick', disabled: has, onclick: () => openFor(f, from, keys) },
              h(
                'span',
                { class: 'pick-head' },
                h('span', { class: 'pick-title' }, describeActions(f.action, labelName).join(' · ') || '(no actions)'),
                has
                  ? h('span', { class: 'badge' }, 'Already included')
                  : related && h('span', { class: 'badge accent' }, 'Same domain'),
              ),
              h(
                'span',
                { class: 'pick-terms' },
                `${from.length} sender${from.length === 1 ? '' : 's'}: `,
                from.slice(0, 6).join(', '),
                from.length > 6 ? ` +${from.length - 6} more` : '',
              ),
            ),
          )
        : [
            h(
              'p',
              { class: 'empty' },
              candidates.length ? 'No filter matches your search.' : 'None of your filters has a "From" list yet.',
            ),
          ]),
    );
  };
  fill('');

  dialog.replaceChildren(
    h(
      'form',
      { method: 'dialog', class: 'form' },
      h('h2', {}, 'Add to a filter'),
      h('div', { class: 'chips' }, terms.map((t) => h('span', { class: 'chip term new' }, t))),
      h(
        'p',
        { class: 'hint' },
        `Choose the filter whose \u201cFrom\u201d list should include ${terms.length === 1 ? 'this' : 'these'}. ` +
          'It opens in the editor so you can check it before saving.',
      ),
      h('input', {
        type: 'search',
        placeholder: 'Search by label, action or sender…',
        'aria-label': 'Search filters',
        oninput: (e: Event) => fill((e.target as HTMLInputElement).value),
      }),
      listEl,
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          {
            type: 'button',
            onclick: () => {
              dialog.close();
              openEditor({ ...emptyForm(), from: joinOrTerms(terms) }, undefined, { highlight: terms });
            },
          },
          'New filter instead',
        ),
        h('button', { value: 'cancel' }, 'Cancel'),
      ),
    ),
  );
  dialog.showModal();
}

async function consumePrefill(): Promise<void> {
  const prefill = (await browser.storage.local.get(PREFILL_KEY))[PREFILL_KEY] as Prefill | undefined;
  if (!prefill?.form) return;
  await browser.storage.local.remove(PREFILL_KEY);
  state.pendingPrefill = prefill;
  await applyPrefill();
}

/** Opens the editor for a message-based prefill in the account the message belongs to. */
async function applyPrefill(): Promise<void> {
  const prefill = state.pendingPrefill;
  if (!prefill || !state.settings) return;
  const match = prefill.accountEmails.find((e) => state.accounts.includes(e));
  const wanted = prefill.accountEmails.find((e) => state.thunderbirdEmails.includes(e));

  if (match) {
    state.pendingPrefill = null;
    if (match !== state.active) await run(`Loading filters for ${match}…`, () => switchTo(match));
  } else if (wanted) {
    // A Gmail account from Thunderbird that isn't connected yet: ask to connect it first.
    state.notice = `This message is in ${wanted}. Connect that account to create the filter there.`;
    render();
    if (state.active) addAccountDialog();
    return;
  } else if (state.active) {
    state.pendingPrefill = null;
  } else {
    return; // keep it until an account is connected
  }
  if (prefill.append) addToFilterDialog(prefill.append.terms);
  else openEditor({ ...emptyForm(), ...prefill.form });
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
  await Promise.all([refreshAccounts(), loadThunderbirdEmails()]);
  render();
  if (state.active) await run(`Loading filters for ${state.active}…`, loadData);
  await consumePrefill();
}

void init();
