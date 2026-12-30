/** Файл, выбранный в оболочке; содержимое едет base64, чтобы пережить JSON и IPC. */
export interface RequestFile {
  name: string;
  type: string;
  data: string;
}

export interface RequestMultipartPart {
  name: string;
  value?: string;
  file?: RequestFile;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  json: 'application/json',
  txt: 'text/plain',
  csv: 'text/csv',
  xml: 'application/xml',
  zip: 'application/zip',
};

export function guessMimeType(name: string): string {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  return Object.prototype.hasOwnProperty.call(MIME_BY_EXTENSION, extension)
    ? MIME_BY_EXTENSION[extension]
    : 'application/octet-stream';
}
