import type { EndpointEntry, OpenApiSpec } from '@qapi/core';

declare module '@qapi/plugin-runtime' {
  interface PluginEvents {
    'spec/loaded': { spec: OpenApiSpec; source: string };
    'spec/cleared': { source: string };
    'endpoint/selected': { endpoint: EndpointEntry | null };
  }
}
