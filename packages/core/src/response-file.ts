import type { RequestFile } from './request-multipart';
import { guessMimeType } from './request-multipart';

const TEXTUAL_TYPES: Record<string, true> = {
  'application/json': true,
  'application/xml': true,
  'application/javascript': true,
  'application/ecmascript': true,
  'application/x-www-form-urlencoded': true,
  'application/yaml': true,
  'application/x-yaml': true,
  'image/svg+xml': true,
};

export function isTextualContentType(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (!type) return true;
  if (type.startsWith('text/') || type.endsWith('+json') || type.endsWith('+xml')) return true;
  return Object.prototype.hasOwnProperty.call(TEXTUAL_TYPES, type);
}

export function hasAttachment(headers: Record<string, string>): boolean {
  const disposition = getHeader(headers, 'content-disposition') ?? '';
  return /^\s*attachment\b/i.test(disposition) || /\bfilename\*?\s*=/i.test(disposition);
}

export function responseFileName(
  headers: Record<string, string>,
  url: string,
  fallback = 'response',
): string {
  const disposition = getHeader(headers, 'content-disposition') ?? '';
  const extended = disposition.match(/filename\*\s*=\s*"?([^'";]+)'([^';]*)'([^;"]+)/i);
  const simple = disposition.match(/filename\s*=\s*(?:"((?:\\.|[^"])*)"|([^;]+))/i);
  const name = extended
    ? repairLatin1Utf8(safeDecode(extended[3].trim().replace(/^["']|["']$/g, '')))
    : simple
      ? repairLatin1Utf8(safeDecode(decodeMimeWords((simple[1] ?? simple[2]).replace(/\\"/g, '"').trim())))
      : '';
  const fromUrl = name || (() => {
    try {
      const pathname = new URL(url).pathname;
      return repairLatin1Utf8(safeDecode(pathname.split('/').filter(Boolean).pop() ?? ''));
    } catch {
      return '';
    }
  })();
  const clean = (fromUrl || fallback).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return clean || fallback;
}

export function responseFile(
  bytes: Uint8Array,
  contentType: string,
  headers: Record<string, string>,
  url: string,
): RequestFile {
  const name = responseFileName(headers, url);
  const type = contentType.split(';')[0].trim() || guessMimeType(name);
  return { name, type, data: encodeBase64(bytes) };
}

export function isLikelyText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return entry?.[1];
}

function safeDecode(value: string): string {
  if (!/%[0-9a-f]{2}/i.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
function decodeMimeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_match, charset: string, encoding: string, data: string) => {
    const bytes: number[] = [];
    if (encoding.toLowerCase() === 'b') {
      try {
        const binary = atob(data);
        for (let i = 0; i < binary.length; i++) bytes.push(binary.charCodeAt(i));
      } catch {
        return _match;
      }
    } else {
      const text = data.replace(/_/g, ' ');
      for (let i = 0; i < text.length; i++) {
        if (text[i] === '=' && /^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3))) {
          bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
          i += 2;
        } else {
          bytes.push(...new TextEncoder().encode(text[i]));
        }
      }
    }
    try {
      return new TextDecoder(charset, { fatal: true }).decode(Uint8Array.from(bytes));
    } catch {
      return _match;
    }
  });
}

const CP1252_BYTES: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85,
  0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a,
  0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92,
  0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c,
  0x017e: 0x9e, 0x0178: 0x9f,
};

/** Сервер может отдать UTF-8 имя прямо в filename=; заголовок читается как Latin-1/CP1252. */
function repairLatin1Utf8(value: string): string {
  if (!/[^\x00-\x7f]/.test(value)) return value;
  const bytes: number[] = [];
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code <= 0xff) bytes.push(code);
    else if (Object.prototype.hasOwnProperty.call(CP1252_BYTES, code)) bytes.push(CP1252_BYTES[code]);
    else return value;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return value;
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
