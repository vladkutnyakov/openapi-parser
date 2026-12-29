/** Decoded JWT claims for the auth manager preview. Pure; no verification. */

export interface JwtInfo {
  payload: Record<string, unknown>;
  /** exp/iat/nbf in ms; null when absent or not a finite number. */
  expiresAt: number | null;
  issuedAt: number | null;
  expired: boolean;
  issuer: string;
  subject: string;
}

export function jwtInfo(value: string, now = Date.now()): JwtInfo | null {
  const token = value.trim().replace(/^Bearer\s+/i, '');
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(decode(parts[0])) as unknown;
    if (!header || typeof header !== 'object' || typeof (header as { alg?: unknown }).alg !== 'string') {
      return null;
    }
    const parsed = JSON.parse(decode(parts[1])) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const payload = parsed as Record<string, unknown>;
    const expiresAt = seconds(payload.exp);
    return {
      payload,
      expiresAt,
      issuedAt: seconds(payload.iat),
      expired: expiresAt !== null && expiresAt <= now,
      issuer: typeof payload.iss === 'string' ? payload.iss : '',
      subject: typeof payload.sub === 'string' ? payload.sub : '',
    };
  } catch {
    return null;
  }
}

function seconds(claim: unknown): number | null {
  return typeof claim === 'number' && Number.isFinite(claim) ? claim * 1000 : null;
}

function decode(part: string): string {
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
