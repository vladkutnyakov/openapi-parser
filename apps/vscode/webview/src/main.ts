import { createApp } from 'vue';
import { App, setHost } from '@openapi-parser/ui';
import { createVscodeHost } from './host-vscode';
import { installCopyShortcut } from './copy-shortcut';
// импортируется только здесь: тема от VSCode нужна панели, но не веб-версии
import './vscode-theme.css';

const host = createVscodeHost();
// Хост нужен до первого обращения к настройкам приложения.
setHost(host);
installCopyShortcut(host);

createApp(App).mount('#app');
