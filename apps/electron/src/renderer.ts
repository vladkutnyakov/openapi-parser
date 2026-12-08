import { createApp } from 'vue';
import { App, setHost } from '@openapi-parser/ui';
import { createElectronHost } from './host-electron';

// setHost до createApp: useHooks и useTheme читают хранилище на этапе выполнения модуля
setHost(createElectronHost());

createApp(App, { docs: true }).mount('#app');
