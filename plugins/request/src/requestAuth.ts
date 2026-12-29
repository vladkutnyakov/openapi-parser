import {
  securityRequirements,
  type EndpointEntry,
  type OpenApiSpec,
  type SecurityScheme,
} from '@vladkutnyakov/qapi-core';
import type { AuthService, HostRequestResult } from '@vladkutnyakov/qapi-plugin-sdk';

export interface AuthSuggestion {
  scheme: string;
  providerId?: string;
  values: Record<string, string>;
  scopes: string[];
  schemeType?: string;
}

function hint(scheme: SecurityScheme | undefined): Pick<AuthSuggestion, 'providerId' | 'values'> {
  if (!scheme) return { values: {} };
  if (scheme.type === 'http') {
    const method = (scheme.scheme ?? '').toLowerCase();
    if (method === 'bearer') return { providerId: 'bearer', values: {} };
    if (method === 'basic') return { providerId: 'basic', values: {} };
  }
  if (scheme.type === 'apiKey') {
    return {
      providerId: 'apiKey',
      values: { name: scheme.name ?? '', location: scheme.in ?? 'header' },
    };
  }
  return { values: {} };
}

/** OpenAPI security schemes операции → подсказки для редактора профилей. */
export function authSuggestions(
  spec: OpenApiSpec | null,
  endpoint: EndpointEntry | null,
): AuthSuggestion[] {
  if (!spec || !endpoint) return [];
  const requirements = securityRequirements(spec, endpoint.operation);
  if (!requirements?.length) return [];
  const seen = new Map<string, AuthSuggestion>();
  const out: AuthSuggestion[] = [];
  for (const group of requirements) {
    for (const requirement of group) {
      const existing = seen.get(requirement.name);
      if (existing) {
        for (const scope of requirement.scopes) {
          if (!existing.scopes.includes(scope)) existing.scopes.push(scope);
        }
        continue;
      }
      const suggestion: AuthSuggestion = {
        scheme: requirement.name,
        ...hint(requirement.scheme),
        scopes: [...requirement.scopes],
        schemeType: requirement.scheme?.type,
      };
      seen.set(requirement.name, suggestion);
      out.push(suggestion);
    }
  }
  return out;
}

/** securityRequirements пуст или содержит пустую альтернативу — запрос можно слать без auth. */
export function isAnonymousRequest(
  spec: OpenApiSpec | null,
  endpoint: EndpointEntry | null,
): boolean {
  if (!spec || !endpoint) return false;
  const requirements = securityRequirements(spec, endpoint.operation);
  return requirements !== undefined &&
    (requirements.length === 0 || requirements.some((group) => group.length === 0));
}

function serverOrigin(url: string | undefined, source: string): string {
  if (!url) return '';
  try {
    const base = /^https?:\/\//i.test(source) ? source : undefined;
    return new URL(url, base).origin;
  } catch {
    return '';
  }
}

/** 403 не обязательно означает истечение сессии, поэтому предлагаем вход, но не повторяем запрос. */
export function mayNeedLogin(result: HostRequestResult | null): boolean {
  if (!result?.ok) return false;
  if (result.status === 401 || result.status === 403) return true;
  if (result.status < 300 || result.status >= 400) return false;
  const location = Object.entries(result.headers).find(([key]) => key.toLowerCase() === 'location')?.[1];
  return !!location && /(?:^|\/)(?:login|signin|sso|oauth2?|auth|realms)(?:[/?#]|$)/i.test(location);
}

const TOKEN_KEYS = ['access_token', 'token', 'accessToken', 'id_token'];

/** Токен из JSON-ответа (например, ответа на логин) для предзаполнения профиля. */
export function responseToken(
  result: HostRequestResult | null,
): { key: string; value: string } | undefined {
  if (!result?.ok) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.body);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const object = parsed as Record<string, unknown>;
  for (const key of TOKEN_KEYS) {
    const value = object[key];
    if (typeof value === 'string' && value.trim()) return { key, value: value.trim() };
  }
  return undefined;
}

/** Открыть редактор профиля с подсказками из спеки и (опционально) токеном из ответа. */
export function openAuthEditor(
  auth: AuthService,
  source: string,
  spec: OpenApiSpec | null,
  endpoint: EndpointEntry | null,
  serverUrl: string | undefined,
  token?: string,
): void {
  const suggestions = authSuggestions(spec, endpoint);
  const suggestion = suggestions.find((item) => item.providerId) ?? suggestions[0];
  const values: Record<string, string> = { ...(suggestion?.values ?? {}) };
  if (suggestion?.scopes.length) values.scopes = suggestion.scopes.join(' ');
  let providerId = suggestion?.providerId;
  if (token) {
    if (providerId === 'apiKey' || providerId === 'cookie' || providerId === 'custom') {
      values.value = token;
    } else {
      if (!providerId || providerId === 'basic') providerId = 'bearer';
      values.token = token;
    }
  }
  auth.open(
    source,
    serverOrigin(serverUrl, source),
    providerId,
    Object.keys(values).length ? values : undefined,
  );
}
