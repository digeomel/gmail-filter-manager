import type { FilterForm } from './lib/filterModel';

const MANAGER_PAGE = 'manager.html';
const MENU_ID = 'create-gmail-filter';
const PREFILL_KEY = 'pendingPrefill';

/** What the context menu hands to the manager tab. */
export interface Prefill {
  form: Partial<FilterForm>;
  /** Email addresses of the Thunderbird account the message belongs to. */
  accountEmails: string[];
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

async function prefillFor(msg: browser.messages.MessageHeader): Promise<Prefill> {
  let listId: string | undefined;
  try {
    const full = await browser.messages.getFull(msg.id);
    const raw = full.headers?.['list-id']?.[0];
    if (raw) listId = (/<([^>]+)>/.exec(raw)?.[1] ?? raw).trim();
  } catch {
    // Headers unavailable; fall back to the sender.
  }

  let accountEmails: string[] = [];
  try {
    const account = msg.folder ? await browser.accounts.get(msg.folder.accountId, false) : null;
    accountEmails = (account?.identities ?? []).map((i) => i.email.toLowerCase()).filter(Boolean);
  } catch {
    // Unknown account; the manager will use the active Google account.
  }

  // Mailing lists have many senders; matching the list is what people usually want.
  const form: Partial<FilterForm> = listId ? { query: `list:(${listId})` } : { from: emailFrom(msg.author) };
  return { form, accountEmails };
}

browser.action.onClicked.addListener(() => {
  void openManager();
});

// Recreate the menu whenever the event page starts, so it survives updates and restarts.
void browser.menus.removeAll().then(() =>
  browser.menus.create({ id: MENU_ID, title: 'Create Gmail filter from message…', contexts: ['message_list'] }),
);

browser.menus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== MENU_ID) return;
  const msg = info.selectedMessages?.messages?.[0];
  if (!msg) return;
  await browser.storage.local.set({ [PREFILL_KEY]: await prefillFor(msg) });
  await openManager();
});
