import { describe, expect, it } from 'vitest';
import { guessMimeType } from '../src/request-multipart';

describe('guessMimeType', () => {
  it('определяет тип по расширению', () => {
    expect(guessMimeType('contract.pdf')).toBe('application/pdf');
    expect(guessMimeType('NOTE.TXT')).toBe('text/plain');
  });

  it('не берёт свойства прототипа как расширения', () => {
    expect(guessMimeType('file.constructor')).toBe('application/octet-stream');
    expect(guessMimeType('file.toString')).toBe('application/octet-stream');
  });
});
