import { onBeforeUnmount, ref } from 'vue';
import { getHost } from '../host';

export function useOperationCopy() {
  const copied = ref<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onBeforeUnmount(() => clearTimeout(copiedTimer));

  async function copy(text: string, key: string) {
    await getHost().copyText(text);
    copied.value = key;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied.value = null), 1500);
  }
  return { copied, copy };
}
