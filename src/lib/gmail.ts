import { getAccessToken } from './auth';

export interface FilterCriteria {
  from?: string;
  to?: string;
  subject?: string;
  query?: string;
  negatedQuery?: string;
  hasAttachment?: boolean;
  excludeChats?: boolean;
  size?: number;
  sizeComparison?: 'larger' | 'smaller' | 'unspecified';
}

export interface FilterAction {
  addLabelIds?: string[];
  removeLabelIds?: string[];
  forward?: string;
}

export interface GmailFilter {
  id?: string;
  criteria: FilterCriteria;
  action: FilterAction;
}

export interface GmailLabel {
  id: string;
  name: string;
  type: 'system' | 'user';
}

export class GmailApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GmailApiError';
  }
}

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** Gmail API client bound to one signed-in Google account. */
export function gmailClient(account: string) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const send = (token: string) =>
      fetch(BASE + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    let res = await send(await getAccessToken(account));
    if (res.status === 401) res = await send(await getAccessToken(account, true));

    const text = await res.text();
    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    if (!res.ok) throw new GmailApiError(res.status, data?.error?.message ?? `HTTP ${res.status}`);
    return data as T;
  }

  const client = {
    account,

    async listFilters(): Promise<GmailFilter[]> {
      const res = await call<{ filter?: GmailFilter[] }>('GET', '/settings/filters');
      return res?.filter ?? [];
    },

    createFilter(filter: GmailFilter): Promise<GmailFilter> {
      return call<GmailFilter>('POST', '/settings/filters', { criteria: filter.criteria, action: filter.action });
    },

    deleteFilter(id: string): Promise<void> {
      return call<void>('DELETE', `/settings/filters/${encodeURIComponent(id)}`);
    },

    /** The API has no update: create the new version first, then delete the old one. */
    async replaceFilter(oldId: string, filter: GmailFilter): Promise<GmailFilter> {
      const created = await client.createFilter(filter);
      await client.deleteFilter(oldId);
      return created;
    },

    async listLabels(): Promise<GmailLabel[]> {
      const res = await call<{ labels?: GmailLabel[] }>('GET', '/labels');
      return res?.labels ?? [];
    },

    /** IDs of messages matching a Gmail search, optionally only those carrying one label. Needs gmail.modify. */
    async listMessageIds(q: string, labelId?: string, onPage?: (found: number) => void): Promise<string[]> {
      const ids: string[] = [];
      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({ q, maxResults: '500' });
        if (labelId) params.set('labelIds', labelId);
        if (pageToken) params.set('pageToken', pageToken);
        const res = await call<{ messages?: { id: string }[]; nextPageToken?: string }>('GET', `/messages?${params}`);
        for (const m of res?.messages ?? []) ids.push(m.id);
        pageToken = res?.nextPageToken;
        onPage?.(ids.length);
      } while (pageToken);
      return ids;
    },

    /** Adds/removes labels on up to 1000 messages per request. Needs gmail.modify. */
    async batchModify(ids: string[], addLabelIds: string[], removeLabelIds: string[], onBatch?: (done: number) => void): Promise<void> {
      for (let i = 0; i < ids.length; i += 1000) {
        const chunk = ids.slice(i, i + 1000);
        await call<void>('POST', '/messages/batchModify', { ids: chunk, addLabelIds, removeLabelIds });
        onBatch?.(i + chunk.length);
      }
    },

    createLabel(name: string): Promise<GmailLabel> {
      return call<GmailLabel>('POST', '/labels', {
        name,
        labelListVisibility: 'labelShow',
        messageListVisibility: 'show',
      });
    },
  };
  return client;
}

export type GmailClient = ReturnType<typeof gmailClient>;
