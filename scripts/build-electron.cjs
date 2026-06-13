const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const polyfill = fs.readFileSync(
  path.join(__dirname, '..', 'electron', 'dom-polyfill.cjs'),
  'utf8',
);

/** @type {esbuild.BuildOptions} */
const base = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron', 'microsoft-cognitiveservices-speech-sdk'],
  outExtension: { '.js': '.cjs' },
  outdir: 'dist-electron',
  banner: { js: polyfill },
};

Promise.all([
  esbuild.build({ ...base, entryPoints: ['electron/main.ts'] }),
  esbuild.build({ ...base, entryPoints: ['electron/preload.ts'] }),
])
  .then(() => console.log('Electron build done.'))
  .catch(() => process.exit(1));
