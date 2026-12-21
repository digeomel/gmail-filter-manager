import type { FilterForm } from './lib/filterModel';

const MANAGER_PAGE = 'manager.html';
const MENU_ID = 'create-gmail-filter';
export const PREFILL_KEY = 'pendingPrefill';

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

async function prefillFor(msg: browser.messages.MessageHeader): Promise<Partial<FilterForm>> {
  let listId: string | undefined;
  try {
    const full = await browser.messages.getFull(msg.id);
    const raw = full.headers?.['list-id']?.[0];
    if (raw) listId = (/<([^>]+)>/.exec(raw)?.[1] ?? raw).trim();
  } catch {
    // Headers unavailable; fall back to the sender.
  }
  // Mailing lists have many senders; matching the list is what people usually want.
  return listId ? { query: `list:(${listId})` } : { from: emailFrom(msg.author) };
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
