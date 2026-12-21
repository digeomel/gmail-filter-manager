export type ClientType = 'desktop' | 'web';

export interface Settings {
  /** 'desktop' = Google "Desktop app" client with loopback redirect (recommended). */
  clientType: ClientType;
  clientId: string;
  clientSecret: string;
}

const KEY = 'settings';

export async function getSettings(): Promise<Settings | null> {
  const stored = (await browser.storage.local.get(KEY))[KEY] as Settings | undefined;
  return stored?.clientId ? stored : null;
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [KEY]: settings });
}
