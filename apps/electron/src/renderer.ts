import { createApp } from 'vue';
import { App, setHost } from '@openapi-parser/ui';
import { createElectronHost } from './host-electron';

// Хост нужен до первого обращения к настройкам приложения.
setHost(createElectronHost());

createApp(App).mount('#app');
