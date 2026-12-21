import { getSettings, type Settings } from './settings';

/**
 * Google OAuth for a MailExtension: authorization code flow with PKCE,
 * run through browser.identity.launchWebAuthFlow. Tokens live only in
 * Thunderbird's extension storage; nothing leaves the machine except calls to Google.
 */

export const SCOPE_FILTERS = 'https://www.googleapis.com/auth/gmail.settings.basic';
export const SCOPE_LABELS = 'https://www.googleapis.com/auth/gmail.labels';
/** Optional, requested only when the user applies a filter to existing messages. */
export const SCOPE_MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
const SCOPES = ['openid', 'email', SCOPE_FILTERS, SCOPE_LABELS];

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

interface StoredTokens {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  email?: string;
  /** Scopes granted to this account so far (unknown for tokens stored before v0.4). */
  scopes?: string[];
}


export class NotSignedInError extends Error {
  constructor(message = 'Not signed in.') {
    super(message);
    this.name = 'NotSignedInError';
  }
}

/** Redirect URL for a Google "Web application" client (register it exactly as shown). */
export function extensionRedirectUrl(): string {
  return browser.identity.getRedirectURL();
}

/** Loopback redirect accepted by launchWebAuthFlow (Gecko 86+); works with "Desktop app" clients. */
export function loopbackRedirectUrl(): string {
  const hash = new URL(browser.identity.getRedirectURL()).hostname.split('.')[0];
  return `http://127.0.0.1/mozoauth2/${hash}`;
}

export function redirectUrlFor(settings: Settings): string {
  return settings.clientType === 'web' ? extensionRedirectUrl() : loopbackRedirectUrl();
}

// ---------- helpers ----------

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

function jwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1] ?? '';
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function requireSettings(): Promise<Settings> {
  const settings = await getSettings();
  if (!settings) throw new Error('The Google client is not configured yet.');
  return settings;
}

function clientParams(settings: Settings): Record<string, string> {
  const params: Record<string, string> = { client_id: settings.clientId };
  if (settings.clientSecret) params.client_secret = settings.clientSecret;
  return params;
}

async function tokenRequest(params: Record<string, string>): Promise<any> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      `Google token request failed: ${body.error_description || body.error || res.status}`,
    ) as Error & { code?: string };
    err.code = body.error;
    throw err;
  }
  return body;
}

// ---------- per-account token storage ----------

const ACCOUNTS_KEY = 'googleAccounts';
const ACTIVE_KEY = 'activeAccount';
const LEGACY_TOKENS_KEY = 'tokens';

type TokenMap = Record<string, StoredTokens>;

const norm = (email: string) => email.trim().toLowerCase();

async function loadAll(): Promise<TokenMap> {
  const stored = await browser.storage.local.get([ACCOUNTS_KEY, LEGACY_TOKENS_KEY]);
  const map: TokenMap = stored[ACCOUNTS_KEY] ?? {};
  const legacy = stored[LEGACY_TOKENS_KEY] as StoredTokens | undefined;
  if (legacy) {
    // Migrate the single-account format from v0.1.
    if (legacy.email) map[norm(legacy.email)] = legacy;
    await browser.storage.local.set({ [ACCOUNTS_KEY]: map });
    await browser.storage.local.remove(LEGACY_TOKENS_KEY);
  }
  return map;
}

async function saveAll(map: TokenMap): Promise<void> {
  await browser.storage.local.set({ [ACCOUNTS_KEY]: map });
}

async function updateAccount(email: string, tokens: StoredTokens | null): Promise<void> {
  const map = await loadAll();
  if (tokens) map[email] = tokens;
  else delete map[email];
  await saveAll(map);
}

// ---------- public API ----------

/**
 * Runs Google sign-in and stores the account. Returns the (lower-cased) email that signed in.
 * `extraScopes` asks for more than the basics (incremental authorization); missing ones throw.
 */
export async function signIn(loginHint?: string, extraScopes: string[] = []): Promise<string> {
  const settings = await requireSettings();
  const redirectUri = redirectUrlFor(settings);
  const verifier = randomString(48);
  const challenge = base64url(await sha256(verifier));
  const state = randomString(16);

  const url = new URL(AUTH_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: [...SCOPES, ...extraScopes].join(' '),
    include_granted_scopes: 'true',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: loginHint ? 'consent' : 'select_account consent',
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();

  const result = await browser.identity.launchWebAuthFlow({ url: url.toString(), interactive: true });
  const params = new URL(result).searchParams;
  if (params.get('error')) throw new Error(`Google sign-in failed: ${params.get('error')}`);
  if (params.get('state') !== state) throw new Error('Sign-in response did not match the request.');
  const code = params.get('code');
  if (!code) throw new Error('Google returned no authorization code.');

  const tok = await tokenRequest({
    ...clientParams(settings),
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });

  const granted = String(tok.scope ?? '').split(' ');
  if (![SCOPE_FILTERS, SCOPE_LABELS].every((s) => granted.includes(s))) {
    throw new Error(
      'Google did not grant all permissions. Sign in again and tick every checkbox on the consent screen ' +
        '(filters/settings and labels).',
    );
  }
  const missingExtra = extraScopes.filter((s) => !granted.includes(s));
  if (missingExtra.length) {
    throw new Error(
      'Google did not grant the extra permission. Sign in again and tick the checkbox for it ' +
        '(and make sure the scope is added under Data Access in your Google Cloud project).',
    );
  }
  const rawEmail = tok.id_token ? (jwtPayload(tok.id_token).email as string | undefined) : undefined;
  if (!rawEmail) throw new Error('Google did not return the account email address.');
  const email = norm(rawEmail);

  await updateAccount(email, {
    accessToken: tok.access_token,
    expiresAt: Date.now() + Number(tok.expires_in) * 1000,
    refreshToken: tok.refresh_token,
    email,
    scopes: granted.filter(Boolean),
  });
  return email;
}

const refreshInFlight = new Map<string, Promise<string>>();

export async function getAccessToken(account: string, forceRefresh = false): Promise<string> {
  const email = norm(account);
  const tokens = (await loadAll())[email];
  if (!tokens) throw new NotSignedInError(`${email} is not signed in.`);
  if (!forceRefresh && tokens.expiresAt - 60_000 > Date.now()) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await updateAccount(email, null);
    throw new NotSignedInError(`The session for ${email} expired. Please sign in again.`);
  }
  let pending = refreshInFlight.get(email);
  if (!pending) {
    pending = (async () => {
      try {
        const settings = await requireSettings();
        const tok = await tokenRequest({
          ...clientParams(settings),
          grant_type: 'refresh_token',
          refresh_token: tokens.refreshToken!,
        });
        await updateAccount(email, {
          ...tokens,
          accessToken: tok.access_token,
          expiresAt: Date.now() + Number(tok.expires_in) * 1000,
          refreshToken: tok.refresh_token ?? tokens.refreshToken,
          scopes: tok.scope ? String(tok.scope).split(' ').filter(Boolean) : tokens.scopes,
        });
        return tok.access_token as string;
      } catch (e) {
        if ((e as { code?: string }).code === 'invalid_grant') {
          await updateAccount(email, null);
          throw new NotSignedInError(`Google ended the session for ${email}. Please sign in again.`);
        }
        throw e;
      } finally {
        refreshInFlight.delete(email);
      }
    })();
    refreshInFlight.set(email, pending);
  }
  return pending;
}

/** Whether the account has granted the given scope. */
export async function hasScope(account: string, scope: string): Promise<boolean> {
  return (await loadAll())[norm(account)]?.scopes?.includes(scope) ?? false;
}

/** Signed-in Google accounts (lower-cased emails), sorted. */
export async function signedInAccounts(): Promise<string[]> {
  return Object.keys(await loadAll()).sort();
}

export async function getActiveAccount(): Promise<string | null> {
  const accounts = await signedInAccounts();
  const active = (await browser.storage.local.get(ACTIVE_KEY))[ACTIVE_KEY] as string | undefined;
  return active && accounts.includes(active) ? active : (accounts[0] ?? null);
}

export async function setActiveAccount(account: string): Promise<void> {
  await browser.storage.local.set({ [ACTIVE_KEY]: norm(account) });
}

export async function signOut(account: string): Promise<void> {
  const email = norm(account);
  const tokens = (await loadAll())[email];
  const token = tokens?.refreshToken ?? tokens?.accessToken;
  if (token) {
    await fetch(REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined);
  }
  await updateAccount(email, null);
}

/** Drop all local tokens without revoking (used when the client configuration changes). */
export async function forgetAllAccounts(): Promise<void> {
  await browser.storage.local.remove([ACCOUNTS_KEY, ACTIVE_KEY, LEGACY_TOKENS_KEY]);
}
