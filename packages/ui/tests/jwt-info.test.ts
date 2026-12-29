import { describe, expect, it } from 'vitest';
import { jwtInfo } from '../src/jwt-info';

function token(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: 'HS256' }): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode(header)}.${encode(payload)}.signature`;
}

describe('jwtInfo', () => {
  it('decodes claims and detects expiration', () => {
    const now = 1_700_000_000_000;
    const info = jwtInfo(`Bearer ${token({ sub: 'alice', iss: 'auth.test', exp: now / 1000 + 60, iat: now / 1000 })}`, now);
    expect(info).toMatchObject({
      subject: 'alice',
      issuer: 'auth.test',
      expiresAt: now + 60_000,
      issuedAt: now,
      expired: false,
    });
  });

  it('marks expired tokens', () => {
    const now = 1_700_000_000_000;
    const info = jwtInfo(token({ exp: now / 1000 - 1 }), now);
    expect(info?.expired).toBe(true);
  });

  it('handles tokens without exp and non-JWT values', () => {
    expect(jwtInfo(token({ sub: 'bob' }))?.expiresAt).toBeNull();
    expect(jwtInfo('opaque-token')).toBeNull();
    expect(jwtInfo('a.b.c')).toBeNull();
  });
});
