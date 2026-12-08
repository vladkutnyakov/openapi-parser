import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// base './' обязателен: окно грузит файл с диска (file://), и абсолютные /assets
// оттуда никуда не ведут.
export default defineConfig({
  base: './',
  plugins: [vue()],
  build: { outDir: 'dist', emptyOutDir: true },
});
