import type { FilterForm } from './lib/filterModel';
import { normalizeTerm, termKey } from './lib/terms';

const MANAGER_PAGE = 'manager.html';
const MENU_PARENT = 'gmail-filters';
const MENU_CREATE = 'create-gmail-filter';
const MENU_ADD_ADDRESS = 'add-sender-address';
const MENU_ADD_NAME = 'add-sender-name';
const PREFILL_KEY = 'pendingPrefill';

/** What the context menu hands to the manager tab. */
export interface Prefill {
  form: Partial<FilterForm>;
  /** Email addresses of the Thunderbird account the message belongs to. */
  accountEmails: string[];
  /** Add these terms to the "From" list of a filter the user picks, instead of creating one. */
  append?: { terms: string[] };
}

/** Focus an open manager tab (it answers the message), or open a new one. */
async function openManager(): Promise<void> {
  try {
    if ((await browser.runtime.sendMessage({ type: 'focus-manager' })) === true) return;
  } catch {
    // No manager tab is listening.
  }
  await browser.tabs.create({ url: browser.runtime.getURL(MANAGER_PAGE) });
}

function emailFrom(author: string): string {
  const angle = /<([^>]+)>/.exec(author);
  return (angle ? angle[1] : author).trim();
}

/** Display name of `"Ruben Hassid" <ruben@substack.com>`, or '' when there is none. */
function nameFrom(author: string): string {
  const name = author.replace(/<[^>]*>/, '').trim().replace(/^"(.*)"$/, '$1').trim();
  return name && !name.includes('@') ? name : '';
}

async function accountEmailsOf(msg: browser.messages.MessageHeader): Promise<string[]> {
  try {
    const account = msg.folder ? await browser.accounts.get(msg.folder.accountId, false) : null;
    return (account?.identities ?? []).map((i) => i.email.toLowerCase()).filter(Boolean);
  } catch {
    return []; // Unknown account; the manager will use the active Google account.
  }
}

async function prefillFor(msg: browser.messages.MessageHeader): Promise<Prefill> {
  let listId: string | undefined;
  try {
    const full = await browser.messages.getFull(msg.id);
    const raw = full.headers?.['list-id']?.[0];
    if (raw) listId = (/<([^>]+)>/.exec(raw)?.[1] ?? raw).trim();
  } catch {
    // Headers unavailable; fall back to the sender.
  }

  const accountEmails = await accountEmailsOf(msg);

  // Mailing lists have many senders; matching the list is what people usually want.
  const form: Partial<FilterForm> = listId ? { query: `list:(${listId})` } : { from: emailFrom(msg.author) };
  return { form, accountEmails };
}

browser.action.onClicked.addListener(() => {
  void openManager();
});

/** Sender addresses or names of the selected messages, as filter terms, without duplicates. */
function senderTerms(messages: browser.messages.MessageHeader[], kind: 'address' | 'name'): string[] {
  const terms = new Map<string, string>();
  for (const m of messages) {
    // A sender without a display name falls back to the address.
    const term = normalizeTerm((kind === 'name' && nameFrom(m.author)) || emailFrom(m.author));
    if (term && !terms.has(termKey(term))) terms.set(termKey(term), term);
  }
  return [...terms.values()];
}

// Recreate the menu whenever the event page starts, so it survives updates and restarts.
void browser.menus.removeAll().then(() => {
  const contexts = ['message_list'];
  browser.menus.create({ id: MENU_PARENT, title: 'Gmail filters', contexts });
  browser.menus.create({ id: MENU_CREATE, parentId: MENU_PARENT, title: 'Create filter from message…', contexts });
  browser.menus.create({ id: MENU_ADD_ADDRESS, parentId: MENU_PARENT, title: 'Add sender address to a filter…', contexts });
  browser.menus.create({ id: MENU_ADD_NAME, parentId: MENU_PARENT, title: 'Add sender name to a filter…', contexts });
});

browser.menus.onClicked.addListener(async (info) => {
  const messages = info.selectedMessages?.messages ?? [];
  const msg = messages[0];
  if (!msg) return;
  let prefill: Prefill;
  if (info.menuItemId === MENU_CREATE) {
    prefill = await prefillFor(msg);
  } else if (info.menuItemId === MENU_ADD_ADDRESS || info.menuItemId === MENU_ADD_NAME) {
    const kind = info.menuItemId === MENU_ADD_NAME ? 'name' : 'address';
    prefill = { form: {}, accountEmails: await accountEmailsOf(msg), append: { terms: senderTerms(messages, kind) } };
  } else {
    return;
  }
  await browser.storage.local.set({ [PREFILL_KEY]: prefill });
  await openManager();
});
