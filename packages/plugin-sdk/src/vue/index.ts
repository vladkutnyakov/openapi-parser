import type { ComputedRef, InjectionKey } from 'vue';

export const requestEnvironment: InjectionKey<{
  servers: ComputedRef<{ url: string; description?: string }[]>;
  selectedServer: ComputedRef<string>;
  selectServer: (url: string) => void;
}> = Symbol('requestEnvironment');

export { default as SchemaTree } from './SchemaTree.vue';
export { useOperationCopy } from './useOperationCopy';
export { overviewMedia, useOperationData, type OverviewMedia } from './useOperationData';
