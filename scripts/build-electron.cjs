const esbuild = require('esbuild');

/** @type {esbuild.BuildOptions} */
const mainConfig = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron', 'microsoft-cognitiveservices-speech-sdk', 'css-tree', 'ytdlp-nodejs'],
  outExtension: { '.js': '.cjs' },
  outdir: 'dist-electron',
};

/** @type {esbuild.BuildOptions} */
const preloadConfig = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outExtension: { '.js': '.cjs' },
  outdir: 'dist-electron',
};

const fs = require('fs');
const path = require('path');

Promise.all([
  esbuild.build({ ...mainConfig, entryPoints: ['electron/main.ts'] }),
  esbuild.build({ ...preloadConfig, entryPoints: ['electron/preload.ts'] }),
])
  .then(() => {
    // jsdom's XMLHttpRequest-impl.js calls require.resolve('./xhr-sync-worker.js')
    // at module load time. When bundled, this resolves relative to dist-electron/.
    const xhrWorkerSrc = path.join(
      __dirname, '..', 'node_modules', 'jsdom', 'lib', 'jsdom', 'living', 'xhr', 'xhr-sync-worker.js',
    );
    const xhrWorkerDest = path.join(__dirname, '..', 'dist-electron', 'xhr-sync-worker.js');
    fs.copyFileSync(xhrWorkerSrc, xhrWorkerDest);

    // pdfjs-dist sets workerSrc = "./pdf.worker.mjs" in Node.js, so it tries to
    // load the worker relative to dist-electron/main.cjs inside the ASAR.
    const pdfWorkerSrc = path.join(
      __dirname, '..', 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.mjs',
    );
    const pdfWorkerDest = path.join(__dirname, '..', 'dist-electron', 'pdf.worker.mjs');
    fs.copyFileSync(pdfWorkerSrc, pdfWorkerDest);

    console.log('Electron build done.');
  })
  .catch(() => process.exit(1));
