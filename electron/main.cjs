const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  isAllowedAppNavigation,
  isSafeExternalUrl,
  sanitizeConfiguredApiOrigin,
  startLocalStaticServer,
} = require('./staticServer.cjs');

const DEV_SERVER_URL = process.env.ELECTRON_START_URL || 'http://localhost:3000';
const APP_TITLE = 'SmartBitz POS';

let mainWindow = null;
let customerDisplayWindow = null;
let localServerHandle = null;
let activeAppOrigin = '';
let allowImmediateClose = false;
let shutdownState = {
  pendingSyncCount: 0,
  isSyncing: false,
  lang: 'en',
};

function isDevMode() {
  return (
    !app.isPackaged &&
    process.env.NODE_ENV !== 'production' &&
    process.env.ELECTRON_USE_DIST !== '1'
  );
}

function resolveDesktopApiOrigin() {
  const envOrigin = sanitizeConfiguredApiOrigin(
    process.env.SMARTBITZ_API_ORIGIN || process.env.VITE_API_ORIGIN || ''
  );
  if (envOrigin) {
    return envOrigin;
  }

  const configPath = path.join(__dirname, 'desktop-config.json');
  try {
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (raw && typeof raw.apiOrigin === 'string') {
        return sanitizeConfiguredApiOrigin(raw.apiOrigin);
      }
    }
  } catch {
    // Ignore optional desktop-config.json parse errors
  }

  return '';
}

function getWindowIconPath() {
  const pngPath = path.join(__dirname, 'assets', 'icon.png');
  return fs.existsSync(pngPath) ? pngPath : undefined;
}

function buildDesktopMenu(devMode) {
  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Print Receipt / Report',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.print({ silent: false, printBackground: true });
            }
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit SmartBitz POS' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...(devMode ? [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }] : []),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function attachWindowSecurityHandlers(win, getOriginFn) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const allowedOrigin = getOriginFn();
    if (!isAllowedAppNavigation(url, allowedOrigin)) {
      event.preventDefault();
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
    }
  });
}

async function resolveAppOrigin() {
  if (isDevMode()) {
    const parsedDev = new URL(DEV_SERVER_URL);
    activeAppOrigin = parsedDev.origin;
    return activeAppOrigin;
  }

  if (!localServerHandle) {
    const distDir = path.resolve(__dirname, '..', 'dist');
    localServerHandle = await startLocalStaticServer(distDir, {
      preferredPorts: process.env.SMARTBITZ_DESKTOP_PORT
        ? [Number(process.env.SMARTBITZ_DESKTOP_PORT), 47832, 47833, 0]
        : [47832, 47833, 47834, 0],
    });
  }
  activeAppOrigin = localServerHandle.origin;
  return activeAppOrigin;
}

async function createMainWindow() {
  const origin = await resolveAppOrigin();
  const iconPath = getWindowIconPath();

  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: APP_TITLE,
    icon: iconPath,
    autoHideMenuBar: true,
    resizable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    show: false,
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  });

  Menu.setApplicationMenu(buildDesktopMenu(isDevMode()));
  attachWindowSecurityHandlers(mainWindow, () => activeAppOrigin);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.on('close', (event) => {
    if (allowImmediateClose || !mainWindow || mainWindow.isDestroyed()) {
      return;
    }

    if (!shutdownState.isSyncing && shutdownState.pendingSyncCount <= 0) {
      return;
    }

    event.preventDefault();
    const isUrdu = shutdownState.lang === 'ur';
    const title = isUrdu ? 'محفوظ بندش کی تصدیق' : 'Confirm Safe Close — SmartBitz POS';
    const message = shutdownState.isSyncing
      ? isUrdu
        ? 'آف لائن فروخت کلاؤڈ کے ساتھ سنک ہو رہی ہے۔'
        : 'Offline POS sales are currently syncing to the cloud.'
      : isUrdu
      ? `${shutdownState.pendingSyncCount} آف لائن بل ابھی سنک ہونے باقی ہیں۔`
      : `${shutdownState.pendingSyncCount} offline transaction(s) are waiting to sync to the cloud.`;
    const detail = isUrdu
      ? 'آپ کا مقامی ڈیٹا محفوظ رہے گا، لیکن بہتر ہے کہ ایپ بند کرنے سے پہلے سنک مکمل ہونے دیں۔'
      : 'Your pending offline transactions stay safely saved on this PC and will sync when reopened online. Would you like to keep the POS open to finish syncing or close safely now?';

    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: isUrdu
        ? ['کھلا رکھیں اور سنک کریں', 'محفوظ طریقے سے بند کریں']
        : ['Stay Open & Sync', 'Close Safely'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title,
      message,
      detail,
    });

    if (choice === 1) {
      allowImmediateClose = true;
      mainWindow.close();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
      customerDisplayWindow.close();
    }
  });

  await mainWindow.loadURL(origin);
}

ipcMain.on('pos:get-runtime-config', (event) => {
  event.returnValue = {
    platform: process.platform,
    appVersion: app.getVersion(),
    apiOrigin: resolveDesktopApiOrigin(),
    isPackaged: app.isPackaged,
  };
});

ipcMain.on('pos:shutdown-state', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return;
  const count = Number(payload.pendingSyncCount);
  shutdownState = {
    pendingSyncCount: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
    isSyncing: Boolean(payload.isSyncing),
    lang: payload.lang === 'ur' ? 'ur' : 'en',
  };
});

ipcMain.handle('pos:open-customer-display', async () => {
  if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
    customerDisplayWindow.focus();
    return { opened: true };
  }

  const origin = await resolveAppOrigin();
  const iconPath = getWindowIconPath();

  customerDisplayWindow = new BrowserWindow({
    width: 900,
    height: 640,
    minWidth: 640,
    minHeight: 480,
    title: 'Customer Display — SmartBitz POS',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  });

  attachWindowSecurityHandlers(customerDisplayWindow, () => activeAppOrigin);

  customerDisplayWindow.on('closed', () => {
    customerDisplayWindow = null;
  });

  await customerDisplayWindow.loadURL(`${origin}/?display=customer`);
  return { opened: true };
});

ipcMain.handle('pos:print-silent', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: 'Main POS window unavailable' };
  }
  return new Promise((resolve) => {
    mainWindow.webContents.print(
      { silent: false, printBackground: true },
      (success, failureReason) => {
        resolve({ ok: success, error: failureReason || null });
      }
    );
  });
});

ipcMain.handle('pos:open-external', async (_event, rawUrl) => {
  if (!isSafeExternalUrl(rawUrl)) {
    return { ok: false, error: 'Blocked unsafe external URL' };
  }
  try {
    await shell.openExternal(rawUrl.trim());
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to open system browser',
    };
  }
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    await createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
  });
}

app.on('before-quit', () => {
  allowImmediateClose = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  if (localServerHandle) {
    void localServerHandle.close();
    localServerHandle = null;
  }
});
