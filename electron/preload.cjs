const { contextBridge, ipcRenderer } = require('electron');

const runtimeConfig = ipcRenderer.sendSync('pos:get-runtime-config') || {};

contextBridge.exposeInMainWorld('smartbitzDesktop', {
  isElectron: true,
  platform: typeof runtimeConfig.platform === 'string' ? runtimeConfig.platform : process.platform,
  appVersion: typeof runtimeConfig.appVersion === 'string' ? runtimeConfig.appVersion : '1.0.0',
  apiOrigin: typeof runtimeConfig.apiOrigin === 'string' ? runtimeConfig.apiOrigin : '',
  openCustomerDisplay: () => ipcRenderer.invoke('pos:open-customer-display'),
  printReceipt: () => ipcRenderer.invoke('pos:print-silent'),
  openExternal: (url) => {
    if (typeof url !== 'string') {
      return Promise.resolve({ ok: false, error: 'Invalid URL' });
    }
    return ipcRenderer.invoke('pos:open-external', url);
  },
  updateShutdownState: (state) => {
    if (!state || typeof state !== 'object') return;
    ipcRenderer.send('pos:shutdown-state', {
      pendingSyncCount: Number(state.pendingSyncCount) || 0,
      isSyncing: Boolean(state.isSyncing),
      lang: state.lang === 'ur' ? 'ur' : 'en',
    });
  },
});
