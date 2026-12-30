/**
 * Публичный вход пакета: чистая логика, работающая и в браузере, и в Node.
 * Всё, что требует Node-API (чтение файлов, сеть), живёт в пакете `@qapi/node` —
 * иначе бандлер веб-версии втянул бы `node:fs` в браузерный бандл.
 */
export * from './openapi-types';
export * from './errors';
export * from './endpoint-index';
export * from './endpoint-sections';
export * from './resolver';
export * from './json-body';
export * from './parameters';
export * from './schema-summary';
export * from './schema-doc';
export * from './schema-usages';
export * from './request-examples';
export * from './request-multipart';
export * from './response-file';
export * from './security';
