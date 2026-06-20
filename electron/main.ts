import './dom-polyfill.cjs';

process.env.NODE_NO_WARNINGS = '1';

import { app, BrowserWindow } from 'electron';
import { Menu } from 'electron';
import path from 'path';
import { get } from 'http';
import type { Server } from 'http';
import { createExpressApp } from './serverApp';
import { resolveStoragePaths } from './paths';

let mainWindow: BrowserWindow | null = null;
let expressServer: Server | null = null;
const VITE_DEV_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

function startExpressServer(port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    if (!serverCtx) {
      reject(new Error('Express server context has not been created.'));
      return;
    }

    const server = serverCtx.app.listen(port, '127.0.0.1');

    server.once('listening', () => {
      resolve(server);
    });

    server.once('error', (error) => {
      reject(error);
    });
  });
}

function isViteDevServer(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    get(url, (res) => {
      const chunks: Buffer[] = [];

      res.on('data', (chunk) => {
        chunks.push(Buffer.from(chunk));
      });

      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(res.statusCode === 200 && body.includes('/@vite/client'));
      });

      res.on('error', () => {
        resolve(false);
      });
    }).on('error', () => {
      resolve(false);
    });
  });
}

function waitForVite(basePort: number, timeoutMs = 30000): Promise<string> {
  return new Promise((resolve, reject) => {
    const start = Date.now();

    async function poll() {
      for (let port = basePort; port < basePort + 10; port += 1) {
        for (const host of VITE_DEV_HOSTS) {
          const url = `http://${host}:${port}`;

          if (await isViteDevServer(url)) {
            resolve(url);
            return;
          }
        }
      }

      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Vite dev server did not start on ports ${basePort}-${basePort + 9} within ${timeoutMs}ms`));
      } else {
        setTimeout(poll, 300);
      }
    }

    void poll();
  });
}

async function createWindow(port: number) {
  const isDev = !app.isPackaged;

  const url = isDev
    ? await waitForVite(5173)
    : `http://127.0.0.1:${port}`;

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

  if (isDev) {
    console.log(`[dev] Using Vite dev server at ${url}`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('[main] Page load failed:', errorCode, errorDescription, validatedURL);
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[main] Renderer process exited:', details.reason, details.exitCode);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[main] Page loaded successfully');
  });

  await mainWindow.loadURL(url);

  if (isDev) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

let serverCtx: ReturnType<typeof createExpressApp> | null = null;

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  const paths = resolveStoragePaths();
  serverCtx = createExpressApp(paths);

  expressServer = await startExpressServer(app.isPackaged ? 0 : 3010);

  const address = expressServer.address();
  const port = typeof address === 'object' && address ? address.port : 3000;

  if (!app.isPackaged) {
    console.log(`Express API server at http://127.0.0.1:${port}`);
  }

  await createWindow(port);
}).catch((error) => {
  console.error('[main] Failed to start application:', error);
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (expressServer?.listening) {
    event.preventDefault();
    expressServer.close(() => {
      if (serverCtx) {
        try { serverCtx.db.close(); } catch { /* ignore */ }
        serverCtx = null;
      }
      app.quit();
    });
    // Force-kill after 3 seconds if graceful close hangs
    expressServer.closeIdleConnections?.();
    setTimeout(() => {
      if (serverCtx) {
        try { serverCtx.db.close(); } catch { /* ignore */ }
        serverCtx = null;
      }
      app.exit(0);
    }, 3000).unref();
  } else {
    if (serverCtx) {
      try { serverCtx.db.close(); } catch { /* ignore */ }
      serverCtx = null;
    }
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && expressServer) {
    const port = app.isPackaged
      ? (expressServer.address() as { port: number }).port
      : 3010;
    void createWindow(port).catch((error) => {
      console.error('[main] Failed to recreate window:', error);
    });
  }
});
