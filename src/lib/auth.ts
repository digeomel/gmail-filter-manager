import { getSettings, type Settings } from './settings';

/**
 * Google OAuth for a MailExtension: authorization code flow with PKCE,
 * run through browser.identity.launchWebAuthFlow. Tokens live only in
 * Thunderbird's extension storage; nothing leaves the machine except calls to Google.
 */

export const SCOPE_FILTERS = 'https://www.googleapis.com/auth/gmail.settings.basic';
export const SCOPE_LABELS = 'https://www.googleapis.com/auth/gmail.labels';
const SCOPES = ['openid', 'email', SCOPE_FILTERS, SCOPE_LABELS];

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const TOKENS_KEY = 'tokens';

interface StoredTokens {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  email?: string;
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

async function loadTokens(): Promise<StoredTokens | undefined> {
  return (await browser.storage.local.get(TOKENS_KEY))[TOKENS_KEY];
}

async function storeTokens(tokens: StoredTokens): Promise<void> {
  await browser.storage.local.set({ [TOKENS_KEY]: tokens });
}

async function clearTokens(): Promise<void> {
  await browser.storage.local.remove(TOKENS_KEY);
}

// ---------- public API ----------

export async function signIn(loginHint?: string): Promise<string | undefined> {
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
    scope: SCOPES.join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent',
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
  const missing = [SCOPE_FILTERS, SCOPE_LABELS].filter((s) => !granted.includes(s));
  if (missing.length) {
    throw new Error(
      'Google did not grant all permissions. Sign in again and tick every checkbox on the consent screen ' +
        '(filters/settings and labels).',
    );
  }

  const email = tok.id_token ? (jwtPayload(tok.id_token).email as string | undefined) : undefined;
  await storeTokens({
    accessToken: tok.access_token,
    expiresAt: Date.now() + Number(tok.expires_in) * 1000,
    refreshToken: tok.refresh_token,
    email,
  });
  return email;
}

let refreshInFlight: Promise<string> | null = null;

export async function getAccessToken(forceRefresh = false): Promise<string> {
  const tokens = await loadTokens();
  if (!tokens) throw new NotSignedInError();
  if (!forceRefresh && tokens.expiresAt - 60_000 > Date.now()) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await clearTokens();
    throw new NotSignedInError('Your session expired. Please sign in again.');
  }
  refreshInFlight ??= (async () => {
    try {
      const settings = await requireSettings();
      const tok = await tokenRequest({
        ...clientParams(settings),
        grant_type: 'refresh_token',
        refresh_token: tokens.refreshToken!,
      });
      await storeTokens({
        ...tokens,
        accessToken: tok.access_token,
        expiresAt: Date.now() + Number(tok.expires_in) * 1000,
        refreshToken: tok.refresh_token ?? tokens.refreshToken,
      });
      return tok.access_token as string;
    } catch (e) {
      if ((e as { code?: string }).code === 'invalid_grant') {
        await clearTokens();
        throw new NotSignedInError('Google ended the session. Please sign in again.');
      }
      throw e;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/** Returns the signed-in account (email may be empty), or null when signed out. */
export async function currentAccount(): Promise<{ email: string } | null> {
  const tokens = await loadTokens();
  return tokens ? { email: tokens.email ?? '' } : null;
}

export async function signOut(): Promise<void> {
  const tokens = await loadTokens();
  const token = tokens?.refreshToken ?? tokens?.accessToken;
  if (token) {
    await fetch(REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined);
  }
  await clearTokens();
}

/** Drop local tokens without revoking (used when the client configuration changes). */
export const forgetTokens = clearTokens;
