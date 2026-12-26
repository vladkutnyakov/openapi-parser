<script setup lang="ts">
import { h, isVNode, onErrorCaptured, ref, watch } from 'vue';
import type { EndpointEntry, GeneratedBlock, OpenApiSpec } from '@openapi-parser/core';
import type { Panel, Tab, ViewData } from '../composables/pluginTabs';
import { t } from '../i18n';
import PluginTabView from './PluginTabView.vue';

const props = defineProps<{
  view: Panel | Tab;
  spec: OpenApiSpec | null;
  endpoint: EndpointEntry | null;
  blocks: GeneratedBlock[];
  active: boolean;
  sessionSource?: string;
  close?: () => void;
}>();
const error = ref('');
watch([() => props.endpoint, () => props.spec], () => { error.value = ''; });
// Отдельный дочерний компонент нужен, чтобы перехватить и setup, и render плагина.
onErrorCaptured(cause => {
  error.value = cause instanceof Error ? cause.message || cause.name : String(cause) || 'Error';
  return false;
});

// Не передаём неиспользованные данные спеки атрибутами корневого DOM-элемента.
// Ключ регистрации меняется при замене компонента, поэтому тип стабилен до выгрузки.
const component = typeof props.view.component === 'object'
  ? { inheritAttrs: false, props: ['spec', 'endpoint', 'blocks', 'active', 'sessionSource', 'close'], ...props.view.component }
  : props.view.component;

const Content = () => {
  const data: ViewData = {
    spec: props.spec, endpoint: props.endpoint, active: props.active,
    blocks: props.blocks, sessionSource: props.sessionSource, close: props.close,
  };
  if (component) return h(component, { ...data });
  if (!props.active) return null;
  const result = (props.view as Panel).render!(data);
  if (isVNode(result)) return result;
  const text = String(result ?? '');
  return props.close ? h('pre', text) : h(PluginTabView, { text });
};
</script>

<template>
  <p v-if="error" class="plugin-error" role="alert">{{ t('plugins.applyFailed', { message: error }) }}</p>
  <Content v-else />
</template>

<style scoped>
.plugin-error { color: var(--danger); padding: 12px; overflow-wrap: anywhere; }
</style>
