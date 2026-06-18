const { spawn } = require('child_process');

async function start() {
  const esbuild = require('esbuild');

  // Build Electron main + preload once, then watch
  const ctx = await esbuild.context({
    entryPoints: ['electron/main.ts', 'electron/preload.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    outdir: 'dist-electron',
    sourcemap: true,
    logLevel: 'info',
  });

  // Ensure first build completes before starting Electron
  await ctx.rebuild();
  await ctx.watch();

  // Start Electron
  const electronBin = require('electron');
  const electronProcess = spawn(String(electronBin), ['.'], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_DEV: '1', NODE_NO_WARNINGS: '1' },
  });

  electronProcess.on('close', () => {
    ctx.dispose();
    process.exit(0);
  });
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
