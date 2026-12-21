// Minimal typings for the Thunderbird MailExtension APIs this add-on uses.
// Kept local on purpose: small, version-proof, and easy to extend.

declare namespace browser {
  namespace identity {
    function getRedirectURL(path?: string): string;
    function launchWebAuthFlow(details: { url: string; interactive?: boolean }): Promise<string>;
  }

  namespace storage {
    interface StorageArea {
      get(keys?: string | string[] | null): Promise<Record<string, any>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const local: StorageArea;
    const onChanged: {
      addListener(
        cb: (changes: Record<string, { oldValue?: any; newValue?: any }>, areaName: string) => void,
      ): void;
    };
  }

  namespace runtime {
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<any>;
    const onMessage: {
      addListener(cb: (message: any, sender: unknown) => Promise<unknown> | void): void;
    };
  }

  namespace tabs {
    interface Tab {
      id?: number;
      windowId?: number;
    }
    function create(props: { url: string }): Promise<Tab>;
    function update(tabId: number, props: { active?: boolean }): Promise<Tab>;
    function getCurrent(): Promise<Tab | undefined>;
  }

  namespace windows {
    function update(windowId: number, props: { focused?: boolean }): Promise<unknown>;
    function openDefaultBrowser(url: string): Promise<void>;
  }

  namespace action {
    const onClicked: { addListener(cb: () => void): void };
  }

  namespace messages {
    interface MessageHeader {
      id: number;
      author: string;
      subject: string;
      recipients: string[];
      folder?: { accountId: string; path?: string };
    }
    interface MessagePart {
      headers?: Record<string, string[]>;
    }
    function getFull(messageId: number): Promise<MessagePart>;
  }

  namespace accounts {
    interface MailIdentity {
      email: string;
      name?: string;
    }
    interface MailAccount {
      id: string;
      name: string;
      type: string;
      identities: MailIdentity[];
    }
    function list(includeFolders?: boolean): Promise<MailAccount[]>;
    function get(accountId: string, includeFolders?: boolean): Promise<MailAccount | null>;
  }

  namespace menus {
    interface OnClickData {
      menuItemId: string | number;
      selectedMessages?: { messages: messages.MessageHeader[] };
    }
    function create(props: { id: string; title: string; contexts: string[]; parentId?: string }): void;
    function removeAll(): Promise<void>;
    const onClicked: { addListener(cb: (info: OnClickData) => void): void };
  }
}
