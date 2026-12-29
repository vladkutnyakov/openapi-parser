import type { AuthProfile, HostBridge, HostRequest, HostRequestResult } from '@vladkutnyakov/qapi-plugin-sdk';

/** Общий loopback-callback с обработчиком OAuth-входа в оболочке. */
export const LOOPBACK_REDIRECT_URI = 'http://127.0.0.1:43821/callback';

const EXPIRY_LEEWAY_MS = 30_000;

interface CachedToken {
  token: string;
  /** Фактический срок истечения с уже вычтенным запасом; Infinity — срок неизвестен. */
  expiresAt: number;
  refreshToken?: string;
}

const cache = new Map<string, CachedToken>();
const inflight = new Map<string, Promise<string>>();
let cacheGeneration = 0;

/** Сбросить кеш токенов (при указании id — только для одного профиля), например при выходе. */
export function clearTokenCache(profileId?: string): void {
  cacheGeneration++;
  for (const key of cache.keys()) {
    if (profileId === undefined || key.startsWith(`${profileId}\u0000`)) cache.delete(key);
  }
  for (const key of inflight.keys()) {
    if (profileId === undefined || key.startsWith(`${profileId}\u0000`)) inflight.delete(key);
  }
}

/**
 * Возвращает (и кеширует в памяти) access token для профиля.
 *
 * Поддерживаемые значения `profile.values.flow`:
 * - `client_credentials`: `tokenUrl` (или `issuer`), `clientId`, при необходимости `clientSecret`, `scope`.
 * - `pkce`: `issuer` или `tokenUrl` + `authorizationUrl`, `clientId`, при необходимости `clientSecret`,
 *   `scope`, `redirectUri`. Использует S256 PKCE, проверку state и refresh token, если он пришёл.
 * - `login`: `loginUrl`, `loginBody` (JSON), при необходимости `tokenPath`, `refreshUrl`, `refreshPath`,
 *   `expiresPath`. Пути `tokenPath`/`refreshPath`/`expiresPath` — точечные пути в JSON-ответе;
 *   `refreshPath` указывает, где лежит refresh token.
 */
export async function accessToken(profile: AuthProfile, host: HostBridge): Promise<string> {
  const key = profileKey(profile);
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  const pending = inflight.get(key);
  if (pending) return pending;

  const generation = cacheGeneration;
  let task: Promise<string> | undefined;
  task = (async () => {
    try {
      const next = await obtain(profile, host, cached);
      if (generation === cacheGeneration) cache.set(key, next);
      return next.token;
    } finally {
      if (inflight.get(key) === task) inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

function profileKey(profile: AuthProfile): string {
  const entries = Object.entries(profile.values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${profile.id}\u0000${JSON.stringify(entries)}`;
}

async function obtain(profile: AuthProfile, host: HostBridge, previous?: CachedToken): Promise<CachedToken> {
  const values = profile.values;
  if (values.flow === 'pkce') return obtainPkce(values, host, previous);
  if (values.flow === 'client_credentials') return obtainClientCredentials(values, host);
  if (values.flow === 'login') return obtainLogin(values, host, previous);
  throw new Error(`Unsupported auth flow: ${values.flow ?? ''}`);
}

function obtainClientCredentials(values: Record<string, string>, host: HostBridge): Promise<CachedToken> {
  const clientId = required(values.clientId, 'clientId');
  const clientSecret = nonEmpty(values.clientSecret);
  const scope = nonEmpty(values.scope);

  return (async () => {
    const tokenUrl = await resolveTokenUrl(values, host);
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
    });
    if (clientSecret) form.set('client_secret', clientSecret);
    if (scope) form.set('scope', scope);

    const body = await postForm(host, tokenUrl, form);
    return parseOAuthToken(body, Date.now());
  })();
}

async function obtainPkce(
  values: Record<string, string>,
  host: HostBridge,
  previous?: CachedToken,
): Promise<CachedToken> {
  const clientId = required(values.clientId, 'clientId');
  const clientSecret = nonEmpty(values.clientSecret);
  const scope = nonEmpty(values.scope);
  const hostRedirect = host.oauthRedirectUri;
  const redirectUri = resolveRedirectUri(values.redirectUri, hostRedirect);
  const explicitTokenUrl = nonEmpty(values.tokenUrl);
  const explicitAuthorizationUrl = nonEmpty(values.authorizationUrl);
  if (explicitTokenUrl) secureUrl(explicitTokenUrl, 'tokenUrl');
  if (explicitAuthorizationUrl) secureUrl(explicitAuthorizationUrl, 'authorizationUrl');

  const endpoints = await resolveOAuthEndpoints(values, host, true);

  if (previous?.refreshToken) {
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: previous.refreshToken,
      client_id: clientId,
    });
    if (clientSecret) form.set('client_secret', clientSecret);
    const body = await postForm(host, endpoints.tokenUrl, form);
    return parseOAuthToken(body, Date.now(), previous.refreshToken);
  }

  const oauthLogin = host.oauthLogin;
  if (!oauthLogin) throw new Error('Host does not support oauthLogin');
  if (!endpoints.authorizationUrl) throw new Error('authorizationUrl or issuer is required');

  const verifier = base64Url(randomBytes(32));
  const challenge = await pkceChallenge(verifier);
  const state = base64Url(randomBytes(32));

  const authorize = new URL(endpoints.authorizationUrl);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', clientId);
  authorize.searchParams.set('redirect_uri', redirectUri);
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  authorize.searchParams.set('state', state);
  if (scope) authorize.searchParams.set('scope', scope);

  const callbackUrl = await oauthLogin.call(host, authorize.href, redirectUri);
  const callback = checkCallback(callbackUrl, redirectUri);
  const error = callback.searchParams.get('error');
  if (error) {
    const description = callback.searchParams.get('error_description');
    throw new Error(`OAuth authorization failed: ${error}${description ? ` (${description})` : ''}`);
  }
  const returnedState = callback.searchParams.get('state');
  if (!returnedState || !safeEqual(returnedState, state)) throw new Error('OAuth state mismatch');
  const code = callback.searchParams.get('code');
  if (!code) throw new Error('OAuth callback has no authorization code');

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
  });
  if (clientSecret) form.set('client_secret', clientSecret);
  const body = await postForm(host, endpoints.tokenUrl, form);
  return parseOAuthToken(body, Date.now());
}

async function obtainLogin(
  values: Record<string, string>,
  host: HostBridge,
  previous?: CachedToken,
): Promise<CachedToken> {
  const loginUrl = secureUrl(required(values.loginUrl, 'loginUrl'), 'loginUrl').href;
  const loginBody = jsonBody(required(values.loginBody, 'loginBody'), 'loginBody');
  const refreshUrlValue = nonEmpty(values.refreshUrl);
  const refreshUrl = refreshUrlValue ? secureUrl(refreshUrlValue, 'refreshUrl').href : undefined;
  const tokenPath = nonEmpty(values.tokenPath);
  const refreshPath = nonEmpty(values.refreshPath);
  const expiresPath = nonEmpty(values.expiresPath);
  if (tokenPath) parsePath(tokenPath);
  if (refreshPath) parsePath(refreshPath);
  if (expiresPath) parsePath(expiresPath);

  if (previous?.refreshToken && refreshUrl) {
    const body = await postJson(host, refreshUrl, JSON.stringify({ refresh_token: previous.refreshToken }));
    return parseLoginToken(body, tokenPath, refreshPath, expiresPath, Date.now(), previous.refreshToken);
  }

  const body = await postJson(host, loginUrl, loginBody);
  return parseLoginToken(body, tokenPath, refreshPath, expiresPath, Date.now());
}

function parseLoginToken(
  body: string,
  tokenPath: string | undefined,
  refreshPath: string | undefined,
  expiresPath: string | undefined,
  now: number,
  previousRefreshToken?: string,
): CachedToken {
  const json = tryJson(body);
  const token = extractLoginToken(body, json, tokenPath);
  let expiresAt = Infinity;

  if (expiresPath) {
    if (json === undefined) throw new Error('Login response is not valid JSON');
    const raw = readPath(json, expiresPath);
    const ms = parseExpiryValue(raw, now);
    if (ms === null) throw new Error(`expiresPath "${expiresPath}" did not resolve to an expiry`);
    expiresAt = withLeeway(ms, now);
  } else if (isObject(json) && json.expires_in !== undefined) {
    const ms = parseRelativeExpiry(json.expires_in, now);
    if (ms !== null) expiresAt = withLeeway(ms, now);
  } else {
    const jwtExp = jwtExpiry(token);
    if (jwtExp !== null) expiresAt = withLeeway(jwtExp, now);
  }
  const refreshToken = extractLoginRefreshToken(json, refreshPath) ?? previousRefreshToken;
  return { token, expiresAt, refreshToken };
}

function extractLoginRefreshToken(json: unknown, refreshPath: string | undefined): string | undefined {
  if (!refreshPath) return undefined;
  const value = readPath(json, refreshPath);
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function extractLoginToken(body: string, json: unknown, tokenPath: string | undefined): string {
  if (tokenPath) {
    const value = readPath(json, tokenPath);
    if (typeof value === 'string' && value.trim()) return value;
    throw new Error(`tokenPath "${tokenPath}" did not resolve to a token`);
  }
  if (isObject(json)) {
    for (const key of ['access_token', 'token', 'accessToken']) {
      const value = json[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  if (typeof json === 'string' && json.trim()) return json.trim();
  const raw = body.trim();
  if (raw) return raw;
  throw new Error('Login response has no token');
}

async function resolveTokenUrl(values: Record<string, string>, host: HostBridge): Promise<string> {
  const explicit = nonEmpty(values.tokenUrl);
  if (explicit) return secureUrl(explicit, 'tokenUrl').href;
  const endpoints = await resolveOAuthEndpoints(values, host, false);
  return endpoints.tokenUrl;
}

async function resolveOAuthEndpoints(
  values: Record<string, string>,
  host: HostBridge,
  needAuthorization: boolean,
): Promise<{ tokenUrl: string; authorizationUrl?: string }> {
  const explicitToken = nonEmpty(values.tokenUrl);
  const explicitAuth = nonEmpty(values.authorizationUrl);
  let tokenUrl = explicitToken ? secureUrl(explicitToken, 'tokenUrl').href : undefined;
  let authorizationUrl = explicitAuth ? secureUrl(explicitAuth, 'authorizationUrl').href : undefined;

  const needsDiscovery = !tokenUrl || (needAuthorization && !authorizationUrl);
  if (needsDiscovery) {
    const issuer = nonEmpty(values.issuer);
    if (!issuer) throw new Error('tokenUrl and authorizationUrl (or issuer) are required');
    const metadata = await discover(issuer, host);
    if (!tokenUrl) {
      if (typeof metadata.token_endpoint !== 'string') throw new Error('OIDC discovery has no token_endpoint');
      tokenUrl = secureUrl(metadata.token_endpoint, 'discovered token_endpoint').href;
    }
    if (needAuthorization && !authorizationUrl) {
      if (typeof metadata.authorization_endpoint !== 'string') {
        throw new Error('OIDC discovery has no authorization_endpoint');
      }
      authorizationUrl = secureUrl(metadata.authorization_endpoint, 'discovered authorization_endpoint').href;
    }
  }
  if (!tokenUrl) throw new Error('tokenUrl or issuer is required');
  if (needAuthorization && !authorizationUrl) throw new Error('authorizationUrl or issuer is required');
  return { tokenUrl, authorizationUrl };
}

async function discover(issuerValue: string, host: HostBridge): Promise<Record<string, unknown>> {
  const issuer = secureUrl(issuerValue, 'issuer');
  if (issuer.search || issuer.hash) throw new Error('issuer must not contain query or fragment');
  const normalized = issuer.href.replace(/\/+$/, '');
  const result = await send(host, {
    url: `${normalized}/.well-known/openid-configuration`,
    method: 'GET',
    headers: { accept: 'application/json' },
  });
  const metadata = parseJsonObject(result.body, 'OIDC discovery response');
  if (typeof metadata.issuer === 'string') {
    const discoveredIssuer = secureUrl(metadata.issuer, 'discovered issuer').href.replace(/\/+$/, '');
    if (discoveredIssuer !== normalized) throw new Error('OIDC discovery issuer does not match issuer');
  }
  return metadata;
}

function parseOAuthToken(body: string, now: number, previousRefreshToken?: string): CachedToken {
  const json = parseJsonObject(body, 'token response');
  const token = json.access_token;
  if (typeof token !== 'string' || !token.trim()) throw new Error('Token response has no access_token');
  const refreshToken =
    typeof json.refresh_token === 'string' && json.refresh_token
      ? json.refresh_token
      : previousRefreshToken;
  let expiresAt = Infinity;
  const relative = parseRelativeExpiry(json.expires_in, now);
  if (relative !== null) {
    expiresAt = withLeeway(relative, now);
  } else {
    const jwtExp = jwtExpiry(token);
    if (jwtExp !== null) expiresAt = withLeeway(jwtExp, now);
  }
  return { token, expiresAt, refreshToken };
}

async function postForm(host: HostBridge, url: string, form: URLSearchParams): Promise<string> {
  const result = await send(host, {
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form.toString(),
  });
  return result.body;
}

async function postJson(host: HostBridge, url: string, body: string): Promise<string> {
  const result = await send(host, {
    url,
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body,
  });
  return result.body;
}

type SuccessfulRequest = Extract<HostRequestResult, { ok: true }>;

async function send(host: HostBridge, request: Omit<HostRequest, 'omitCookies'>): Promise<SuccessfulRequest> {
  const sendRequest = host.sendRequest;
  if (!sendRequest) throw new Error('Host does not support sending requests');
  const result = await sendRequest.call(host, { ...request, omitCookies: true });
  if (!result.ok) throw new Error(`Auth request failed: ${result.code}`);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Auth request failed: HTTP ${result.status}${result.statusText ? ` ${result.statusText}` : ''}`);
  }
  return result;
}

function resolveRedirectUri(value: string | undefined, hostRedirect: string | undefined): string {
  const trusted = nonEmpty(hostRedirect);
  if (trusted) return trustedRedirectUrl(trusted);
  const raw = nonEmpty(value) ?? LOOPBACK_REDIRECT_URI;
  if (raw === LOOPBACK_REDIRECT_URI) return raw;
  return secureUrl(raw, 'redirectUri').href;
}

function trustedRedirectUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('oauthRedirectUri must be a valid URL');
  }
  if (url.username || url.password) throw new Error('oauthRedirectUri must not contain credentials');
  if (url.hash) throw new Error('oauthRedirectUri must not contain a fragment');
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) return url.href;
  throw new Error('oauthRedirectUri must use HTTPS or localhost HTTP');
}

function checkCallback(callbackUrl: string, redirectUri: string): URL {
  if (typeof callbackUrl !== 'string' || !callbackUrl) throw new Error('OAuth callback URL is missing');
  let callback: URL;
  try {
    callback = new URL(callbackUrl);
  } catch {
    throw new Error('OAuth callback URL is invalid');
  }
  const expected = new URL(redirectUri);
  if (callback.protocol !== expected.protocol || callback.host !== expected.host || callback.pathname !== expected.pathname) {
    throw new Error('OAuth callback URL does not match redirectUri');
  }
  return callback;
}

function secureUrl(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field} must be a valid URL`);
  }
  if (url.username || url.password) throw new Error(`${field} must not contain credentials`);
  if (url.protocol !== 'https:') throw new Error(`${field} must use HTTPS`);
  if (url.hash) throw new Error(`${field} must not contain a fragment`);
  return url;
}

function required(value: string | undefined, field: string): string {
  const trimmed = nonEmpty(value);
  if (!trimmed) throw new Error(`${field} is required`);
  return value!.trim();
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function jsonBody(value: string, field: string): string {
  try {
    JSON.parse(value);
  } catch {
    throw new Error(`${field} must be valid JSON`);
  }
  return value;
}

function tryJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function parseJsonObject(body: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  if (!isObject(parsed)) throw new Error(`${label} must be a JSON object`);
  return parsed;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePath(path: string): string[] {
  const normalized = path.trim().replace(/^\$\./, '');
  const parts = normalized.split('.');
  if (!normalized || parts.some(part => !part)) throw new Error(`Invalid dotted path: ${path}`);
  return parts;
}

function readPath(root: unknown, path: string): unknown {
  let cursor: unknown = root;
  for (const part of parsePath(path)) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cursor, part)) return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function parseRelativeExpiry(value: unknown, now: number): number | null {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(seconds)) return null;
  return now + seconds * 1000;
}

function parseExpiryValue(value: unknown, now: number): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (value > 1e12) return value;
    if (value > 1e9) return value * 1000;
    return now + value * 1000;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) return parseExpiryValue(numeric, now);
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function withLeeway(expiresAt: number, now: number): number {
  if (!Number.isFinite(expiresAt)) return Infinity;
  const lifetime = expiresAt - now;
  if (lifetime <= 0) return expiresAt;
  return expiresAt - Math.min(EXPIRY_LEEWAY_MS, lifetime * 0.1);
}

function jwtExpiry(token: string): number | null {
  const parts = token.trim().replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) return null;
  try {
    const decoded = decodeBase64Url(parts[1]);
    const payload = JSON.parse(decoded) as unknown;
    if (!isObject(payload) || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
    return payload.exp * 1000;
  } catch {
    return null;
  }
}

function decodeBase64Url(value: string): string {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomBytes(length: number): Uint8Array {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) throw new Error('Web Crypto is unavailable');
  return crypto.getRandomValues(new Uint8Array(length));
}

async function pkceChallenge(verifier: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto is unavailable');
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
