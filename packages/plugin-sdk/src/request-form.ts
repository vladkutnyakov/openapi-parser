import type { HostRequestResult } from './host';

export interface RequestDraftMultipart {
  name: string;
  kind: 'text' | 'file';
  value?: string;
  fileName?: string;
  fileSize?: number;
  fileType?: string;
}

export interface RequestDraftAuth {
  id: string;
  name: string;
  anonymous: boolean;
}

export interface RequestDraftSnapshot {
  endpointId: string;
  method: string;
  url: string;
  path: string;
  serverUrl: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  pathParams: Record<string, string>;
  contentType: string;
  body: string | null;
  multipart: RequestDraftMultipart[];
  auth: RequestDraftAuth;
  fingerprint: string;
  sending: boolean;
}

export interface RequestDraftPatch {
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  pathParams?: Record<string, string>;
  multipart?: Array<{ name: string; kind?: 'text' | 'file'; value?: string }>;
  serverUrl?: string;
}

export interface RequestFormService {
  draft(): RequestDraftSnapshot | null;
  edit(patch: RequestDraftPatch): RequestDraftSnapshot;
  send(signal?: AbortSignal): Promise<HostRequestResult>;
  result(): HostRequestResult | null;
}
