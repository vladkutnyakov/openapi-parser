import { describe, expect, it } from 'vitest';
import {
  hasAttachment,
  isLikelyText,
  isTextualContentType,
  responseFileName,
  responseFile,
} from '../src/response-file';

describe('response-file', () => {
  it('распознаёт текстовые и бинарные Content-Type', () => {
    expect(isTextualContentType('application/json; charset=utf-8')).toBe(true);
    expect(isTextualContentType('text/csv')).toBe(true);
    expect(isTextualContentType('image/png')).toBe(false);
    expect(isTextualContentType('application/octet-stream')).toBe(false);
  });

  it('достаёт имя файла из Content-Disposition и URL', () => {
    expect(responseFileName({ 'content-disposition': 'attachment; filename="report.pdf"' }, 'https://api.test/download')).toBe('report.pdf');
    expect(responseFileName({ 'content-disposition': "attachment; filename*=UTF-8''%D0%BE%D1%82%D1%87%D1%91%D1%82.pdf" }, 'https://api.test/download')).toBe('отчёт.pdf');
    expect(responseFileName({}, 'https://api.test/files/photo.png?size=2')).toBe('photo.png');
    expect(responseFileName({}, 'https://api.test/')).toBe('response');
    const latin1 = String.fromCharCode(0xd0, 0xbe, 0xd1, 0x82, 0xd1, 0x87, 0xd1, 0x91, 0xd1, 0x82) + '.pdf';
    const win1252 = String.fromCodePoint(0xd0, 0xbe, 0xd1, 0x201a, 0xd1, 0x2021, 0xd1, 0x2018, 0xd1, 0x201a) + '.pdf';
    expect(responseFileName({ 'content-disposition': `attachment; filename="${latin1}"` }, 'https://api.test/download')).toBe('отчёт.pdf');
    expect(responseFileName({ 'content-disposition': `attachment; filename="${win1252}"` }, 'https://api.test/download')).toBe('отчёт.pdf');
    expect(responseFileName(
      { 'content-disposition': 'attachment; filename="%D0%BE%D1%82%D1%87%D1%91%D1%82.pdf"' },
      'https://api.test/download',
    )).toBe('отчёт.pdf');
    expect(responseFileName(
      { 'content-disposition': "attachment; filename*=UTF-8'ru'%D0%BE%D1%82%D1%87%D1%91%D1%82.pdf" },
      'https://api.test/download',
    )).toBe('отчёт.pdf');
    expect(responseFileName(
      { 'content-disposition': 'attachment; filename="=?UTF-8?B?0L7RgtGH0ZHRgi5wZGY=?="' },
      'https://api.test/download',
    )).toBe('отчёт.pdf');
    expect(responseFileName(
      { 'content-disposition': 'attachment; filename="=?UTF-8?Q?=D0=BE=D1=82=D1=87=D1=91=D1=82=2E=70=64=66?="' },
      'https://api.test/download',
    )).toBe('отчёт.pdf');
  });

  it('не портит обычное латинское имя', () => {
    expect(responseFileName({ 'content-disposition': 'attachment; filename="cafe.pdf"' }, 'https://api.test/')).toBe('cafe.pdf');
  });

  it('считает вложением attachment и filename', () => {
    expect(hasAttachment({ 'content-disposition': 'attachment; filename="a.txt"' })).toBe(true);
    expect(hasAttachment({ 'content-disposition': 'inline' })).toBe(false);
  });

  it('различает текстовые и бинарные байты без Content-Type', () => {
    expect(isLikelyText(new TextEncoder().encode('{"ok":true}'))).toBe(true);
    expect(isLikelyText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1]))).toBe(false);
  });

  it('собирает файл с base64-содержимым', () => {
    const file = responseFile(
      new Uint8Array([0, 1, 2, 255]),
      'application/octet-stream',
      { 'content-disposition': 'attachment; filename="blob.bin"' },
      'https://api.test/download',
    );
    expect(file).toMatchObject({ name: 'blob.bin', type: 'application/octet-stream' });
    expect(Buffer.from(file.data, 'base64')).toEqual(Buffer.from([0, 1, 2, 255]));
  });
});
