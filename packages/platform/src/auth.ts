import { computed, ref, shallowReactive, shallowRef } from 'vue';
import type { AuthProfile, AuthProvider, AuthService, HostRequest, PluginContext, RequestAuth } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { getHost } from './host';
import type * as TokenModule from './token';
import type { BrowserProfile } from '@vladkutnyakov/qapi-plugin-sdk/host';

const registry = shallowReactive(new Map<string, AuthProvider>());
const providers = computed(() => [...registry.values()]);
const editor = shallowRef<{ source: string; origin: string; providerId?: string; values?: Record<string, string> } | null>(null);
const accounts = shallowReactive(new Map<string, AuthProfile[]>());
const choices = shallowReactive(new Map<string, string>());
const profiles = computed(() => accounts.get(editor.value?.source ?? '') ?? []);
const vaultError = ref(false);
const persistent = computed(() => !!getHost().authVault && !vaultError.value);
let ready: Promise<void> | undefined;
let writing = Promise.resolve();
let tokens: Promise<typeof TokenModule> | undefined;

function load() {
  return ready ??= (async () => {
    try {
      const data = await getHost().authVault?.load();
      if (!data) return;
      const stored: [string, AuthProfile[], string][] = JSON.parse(data);
      for (const [source, saved, selected] of stored) {
        if (!Array.isArray(saved)) throw new Error();
        accounts.set(source, [...saved, ...(accounts.get(source) ?? [])]);
        if (selected && !selection(source)) choices.set(JSON.stringify([source, null]), selected);
      }
    } catch {
      vaultError.value = true;
    }
  })();
}

function persist() {
  const vault = getHost().authVault;
  if (!vault) return;
  writing = writing.then(async () => {
    await load();
    if (vaultError.value) return;
    const stored = [];
    for (const [source, all] of accounts) {
      const saved = all.filter(p => p.remember);
      if (saved.length) stored.push([source, saved, saved.find(p => p.id === selection(source))?.id ?? '']);
    }
    await vault.save(JSON.stringify(stored));
  }).catch(() => { vaultError.value = true; });
}

function selection(source: string, endpoint?: string) {
  return choices.get(JSON.stringify([source, endpoint])) ?? '';
}

function select(source: string, id: string, endpoint?: string) {
  const key = JSON.stringify([source, endpoint]);
  if (id) choices.set(key, id);
  else choices.delete(key);
  if (!endpoint && accounts.get(source)?.some(p => p.remember)) persist();
}

function open(source: string, origin: string, providerId?: string, values?: Record<string, string>) {
  editor.value = { source, origin, providerId, values };
}

function browserProfile({ id, origin, remember, values }: AuthProfile): BrowserProfile {
  return {
    id, origin, remember: !!remember, loginUrl: values.loginUrl.trim(),
    successUrl: values.successUrl?.trim() || undefined, cookieName: values.cookieName?.trim() || undefined,
    csrfCookie: values.csrfCookie?.trim(), csrfHeader: values.csrfHeader?.trim(),
  };
}

async function clearSession(profile: AuthProfile) {
  try {
    await getHost().requestSession?.browser?.logout(browserProfile(profile));
    return true;
  } catch {
    return false;
  }
}

async function save(source: string, profile: AuthProfile) {
  const prior = accounts.get(source)?.find(p => p.id === profile.id);
  if (prior?.providerId === 'browser' && (profile.providerId !== 'browser' || prior.origin !== profile.origin
    || prior.remember !== profile.remember || prior.values.loginUrl !== profile.values.loginUrl)) {
    if (!await clearSession(prior)) return false;
  }
  const id = profile.id || crypto.randomUUID();
  void tokens?.then(module => module.clearTokenCache(id));
  const saved = JSON.parse(JSON.stringify({ ...profile, id })) as AuthProfile;
  accounts.set(source, [...(accounts.get(source) ?? []).filter(p => p.id !== id), saved]);
  select(source, id);
  if (!saved.remember) persist();
  return true;
}

async function remove(source: string, id: string) {
  const prior = accounts.get(source)?.find(p => p.id === id);
  if (prior?.providerId === 'browser' && !await clearSession(prior)) return false;
  void tokens?.then(module => module.clearTokenCache(id));
  accounts.set(source, accounts.get(source)?.filter(p => p.id !== id) ?? []);
  if (selection(source) === id) select(source, 'none');
  persist();
  return true;
}

export function useAuth() {
  void load();
  return { providers, profiles, editor, selection, select, open, save, remove, persistent, vaultError,
    browser: getHost().requestSession?.browser, browserProfile };
}

export function authService(ctx: PluginContext): AuthService {
  return {
    get browserAvailable() { return !!getHost().requestSession?.browser; },
    async login(source, id) {
      const profile = accounts.get(source)?.find(p => p.id === id);
      const browser = getHost().requestSession?.browser;
      if (!browser || profile?.providerId !== 'browser' || !registry.has('browser')) return false;
      return browser.login(browserProfile(profile));
    },
    registerProvider(provider) {
      const invalid = provider.id === 'browser'
        ? ctx.pluginId !== 'builtin:auth-standard' || !getHost().requestSession?.browser
        : !provider.rules.length;
      if (!provider.id || registry.has(provider.id) || invalid) throw new Error('Invalid auth provider');
      return ctx.effect(() => {
        if (provider.tokenFlow === 'pkce') {
          const redirect = getHost().oauthRedirectUri ?? 'http://127.0.0.1:43821/callback';
          provider = { ...provider, fields: provider.fields.map(field =>
            field.key === 'redirectUri' ? { ...field, defaultValue: redirect } : field) };
        }
        registry.set(provider.id, provider);
        return () => { registry.delete(provider.id); };
      });
    },
    list: source => (accounts.get(source) ?? []).map(({ id, name, origin, providerId }) => ({
      id, name, origin, providerId, available: registry.has(providerId),
    })),
    selection, select, open,
  };
}

function blocked(): never {
  throw new Error(t('auth.blocked'));
}

function clearHeader(headers: Record<string, string>, name: string) {
  for (const key of Object.keys(headers)) if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
}

// Секреты добавляем только в копию для оболочки, не в аргументы before/after.
export async function authorize(request: HostRequest, { source, endpoint, anonymous }: RequestAuth) {
  await load();
  const id = selection(source, endpoint) || (anonymous ? 'none' : selection(source));
  if (!id || id === 'session') return;
  request.omitCookies = true;
  clearHeader(request.headers, 'Authorization');
  clearHeader(request.headers, 'Cookie');
  if (id === 'none') return;
  const profile = accounts.get(source)?.find(p => p.id === id) ?? blocked();
  const provider = registry.get(profile.providerId) ?? blocked();
  const url = new URL(request.url, /^https?:\/\//i.test(source) ? source : undefined);
  if (!/^https?:$/.test(url.protocol) || url.origin !== profile.origin || url.username || url.password) blocked();
  request.url = url.href;
  let values = profile.values;
  if (provider.tokenFlow) {
    tokens ??= import('./token');
    const { accessToken } = await tokens;
    const token = await accessToken({ ...profile, values: { ...values, flow: provider.tokenFlow } }, getHost());
    // Вход через браузер может закончиться уже после удаления профиля или плагина.
    if (!accounts.get(source)?.includes(profile) || registry.get(profile.providerId) !== provider) blocked();
    values = { ...values, token };
  }
  const expand = (pattern: string) => pattern.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const value = values[key];
    if (!Object.prototype.hasOwnProperty.call(values, key) || typeof value !== 'string' || !value) blocked();
    return key === 'token' ? value.trim().replace(/^Bearer\s+/i, '') : value;
  });
  const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
  function header(name: string, value: string) {
    if (!token.test(name) || /^(host|content-length|transfer-encoding|__proto__)$/i.test(name) || /[\r\n]/.test(value)) blocked();
    clearHeader(request.headers, name);
    request.headers[name] = value;
  }
  for (const rule of provider.rules) {
    const target = expand(rule.target);
    const name = expand(rule.name);
    let value = expand(rule.value);
    if (rule.basic) value = 'Basic ' + btoa(Array.from(new TextEncoder().encode(value), c => String.fromCharCode(c)).join(''));
    if (target === 'header') header(name, value);
    else if (target === 'query') {
      url.searchParams.set(name, value);
      request.url = url.href;
    } else if (target === 'cookie') {
      if (!token.test(name) || /[;\r\n]/.test(value)) blocked();
      header('Cookie', (request.headers.Cookie ? request.headers.Cookie + '; ' : '') + `${name}=${value}`);
    } else blocked();
  }
  for (const { name, value } of profile.headers ?? []) header(name, value);
  if (profile.providerId === 'browser') {
    if (!getHost().requestSession?.browser) blocked();
    clearHeader(request.headers, 'Cookie');
    delete request.omitCookies;
    return browserProfile(profile);
  }
}
