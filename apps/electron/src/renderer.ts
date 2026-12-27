import { createQapiApp } from '@qapi/ui';
import { createElectronHost } from './host-electron';


createQapiApp({ host: createElectronHost() }).mount('#app');
