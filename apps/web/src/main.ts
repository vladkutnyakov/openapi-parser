import { createQapiApp } from '@qapi/ui';
import { createWebHost } from './host-web';


createQapiApp({ host: createWebHost() }).mount('#app');
