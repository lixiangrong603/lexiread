const { spawn } = require('child_process');

// Strip ELECTRON_RUN_AS_NODE — when inherited from VS Code / terminal environment
// it forces Electron to run as plain Node.js, breaking require('electron').
const cleanEnv = { ...process.env };
delete cleanEnv.ELECTRON_RUN_AS_NODE;

async function start() {
  const esbuild = require('esbuild');
  let shuttingDown = false;

  // Main process: CJS + packages external — all deps loaded from node_modules at runtime
  const mainCtx = await esbuild.context({
    entryPoints: ['electron/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    outExtension: { '.js': '.cjs' },
    outdir: 'dist-electron',
    sourcemap: true,
    logLevel: 'info',
  });

  // Preload: CJS (must be plain JS for sandboxed renderer)
  const preloadCtx = await esbuild.context({
    entryPoints: ['electron/preload.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    outExtension: { '.js': '.cjs' },
    outdir: 'dist-electron',
    sourcemap: true,
    logLevel: 'info',
  });

  await Promise.all([mainCtx.rebuild(), preloadCtx.rebuild()]);
  await Promise.all([mainCtx.watch(), preloadCtx.watch()]);

  console.log('[watch] build finished, watching for changes...');

  const electronBin = require('electron');
  const electronProcess = spawn(String(electronBin), ['.'], {
    stdio: 'inherit',
    env: { ...cleanEnv, NODE_NO_WARNINGS: '1' },
  });

  async function shutdown(exitCode, reason) {
    if (shuttingDown) return;
    shuttingDown = true;

    if (reason) {
      console.log(`[electron-dev] Shutting down: ${reason}`);
    }

    if (electronProcess.exitCode === null && !electronProcess.killed) {
      electronProcess.kill('SIGTERM');
    }

    await Promise.allSettled([mainCtx.dispose(), preloadCtx.dispose()]);
    process.exit(exitCode);
  }

  electronProcess.on('error', (error) => {
    console.error('[electron-dev] Failed to launch Electron:', error);
    void shutdown(1, 'electron spawn failed');
  });

  electronProcess.on('close', (code, signal) => {
    const exitCode = typeof code === 'number' ? code : signal ? 1 : 0;
    const reason = signal
      ? `electron exited via ${signal}`
      : `electron exited with code ${exitCode}`;
    void shutdown(exitCode, reason);
  });

  process.on('SIGINT', () => {
    void shutdown(130, 'received SIGINT');
  });

  process.on('SIGTERM', () => {
    void shutdown(143, 'received SIGTERM');
  });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
