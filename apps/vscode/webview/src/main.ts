import { createQapiApp } from '@qapi/ui';
import { createVscodeHost } from './host-vscode';
import { installCopyShortcut } from './copy-shortcut';
// импортируется только здесь: тема от VSCode нужна панели, но не веб-версии
import './vscode-theme.css';

const host = createVscodeHost();
installCopyShortcut(host);

createQapiApp({ host }).mount('#app');
