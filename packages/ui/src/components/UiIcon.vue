<script lang="ts">
const paths = {
  close: 'M5 5l10 10M15 5 5 15',
  add: 'M10 3v14M3 10h14',
  menu: 'M3 5h14M3 10h14M3 15h14',
  check: 'm3 10 5 5 9-10',
  edit: 'm3 17 1-4L14 3l3 3L7 16zM12 5l3 3',
  search: 'M14 8a6 6 0 1 1-12 0 6 6 0 1 1 12 0m-2 4 6 6',
  all: 'M2 4h6l2 2h8v10H2Z',
  favorites: 'M10 2l2.5 5 5.5.8-4 4 .9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-4L7.5 7Z',
  recent: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M10 5v5l4 2',
  layers: 'm2 6 8-4 8 4-8 4Z M2 10l8 4 8-4 M2 14l8 4 8-4',
  plugins: 'M2 3h6v6H2zM12 2h6v6h-6zM2 12h6v6H2zM11 12h6v6h-6z',
  chevron: 'm5 8 5 5 5-5',
};
</script>

<script setup lang="ts">
defineProps<{ name: keyof typeof paths }>();
</script>

<template>
  <svg class="ui-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>

<style scoped>
.ui-icon { flex: none; vertical-align: middle; }
</style>
