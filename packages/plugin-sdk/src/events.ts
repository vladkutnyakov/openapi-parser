import type { EndpointEntry, OpenApiSpec } from '@vladkutnyakov/qapi-core';

declare module '@vladkutnyakov/qapi-plugin-runtime' {
  interface PluginEvents {
    'spec/loaded': { spec: OpenApiSpec; source: string };
    'spec/cleared': { source: string };
    'endpoint/selected': { endpoint: EndpointEntry | null };
    /** Запрос открыть схему в панели схем; имя — из components.schemas. */
    'schema/open': { name: string };
  }
}
