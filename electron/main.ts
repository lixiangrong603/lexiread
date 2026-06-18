process.env.NODE_NO_WARNINGS = '1';

import { app, BrowserWindow } from 'electron';
import { Menu } from 'electron';
import path from 'path';
import type { Server } from 'http';
import { createExpressApp } from './serverApp';
import { resolveStoragePaths } from './paths';

let mainWindow: BrowserWindow | null = null;
let expressServer: Server | null = null;

async function createWindow(port: number) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const url = app.isPackaged
    ? `http://127.0.0.1:${port}`
    : 'http://localhost:5173';

  await mainWindow.loadURL(url);
}

let serverCtx: ReturnType<typeof createExpressApp> | null = null;

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  const paths = resolveStoragePaths();
  serverCtx = createExpressApp(paths);

  if (app.isPackaged) {
    expressServer = serverCtx.app.listen(0, '127.0.0.1', () => {
      const address = expressServer!.address();
      const port = typeof address === 'object' && address ? address.port : 3000;
      createWindow(port);
    });
  } else {
    expressServer = serverCtx.app.listen(3010, '127.0.0.1', () => {
      console.log('Express API server at http://127.0.0.1:3010');
    });
    createWindow(3010);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (serverCtx) {
    try { serverCtx.db.close(); } catch { /* ignore shutdown errors */ }
    serverCtx = null;
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && expressServer) {
    const port = app.isPackaged
      ? (expressServer.address() as { port: number }).port
      : 3010;
    createWindow(port);
  }
});
