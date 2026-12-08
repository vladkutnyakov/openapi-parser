import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from './ipc';

// contextIsolation: страница видит только этот объект — Node и ipcRenderer ей недоступны,
// поэтому все привилегированные операции идут через main.
contextBridge.exposeInMainWorld('desktop', {
  loadSpec: (id: string, source: string) => ipcRenderer.invoke(CHANNELS.loadSpec, id, source),
  cancel: (id: string) => ipcRenderer.send(CHANNELS.cancel, id),
  saveAuthCookie: (origin: string, cookie: string) =>
    ipcRenderer.invoke(CHANNELS.saveAuthCookie, origin, cookie),
  sendRequest: (req: unknown) => ipcRenderer.invoke(CHANNELS.sendRequest, req),
  copyText: (text: string) => ipcRenderer.invoke(CHANNELS.copyText, text),
  openExternal: (url: string) => ipcRenderer.invoke(CHANNELS.openExternal, url),
  pickTextFile: () => ipcRenderer.invoke(CHANNELS.pickTextFile),
  saveTextFile: (suggestedName: string, text: string) =>
    ipcRenderer.invoke(CHANNELS.saveTextFile, suggestedName, text),
});
