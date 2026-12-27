import { createApp } from 'vue';
import { App, setHost } from '@openapi-parser/ui';
import { createWebHost } from './host-web';

// Хост нужен до первого обращения к настройкам приложения.
setHost(createWebHost());

createApp(App).mount('#app');
