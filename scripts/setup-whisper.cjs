/**
 * Download whisper.cpp binary and model for local transcription.
 * Run: node scripts/setup-whisper.cjs
 */
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RELEASE_DIR = path.join(ROOT, 'whisper-cpp', 'Release');
const MODELS_DIR = path.join(ROOT, 'whisper-cpp', 'models');

const WHISPER_VERSION = 'v1.8.0';
const MODEL_NAME = 'ggml-small.bin';

const platform = process.platform;
const isWin = platform === 'win32';
const isMac = platform === 'darwin';
const isLinux = platform === 'linux';

function getBinaryName() {
  if (isWin) return 'whisper-cli.exe';
  if (isMac || isLinux) return 'whisper-cli';
  return 'whisper-cli';
}

function getDownloadUrl() {
  const base = `https://github.com/ggerganov/whisper.cpp/releases/download/${WHISPER_VERSION}`;
  if (isWin) return `${base}/whisper-cli.exe`;
  if (isMac) return `${base}/whisper-cli-mac`;
  if (isLinux) return `${base}/whisper-cli-linux`;
  throw new Error(`Unsupported platform: ${platform}`);
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    console.log(`  Downloading ${url}`);
    const file = fs.createWriteStream(dest);
    const request = https.get(url, { timeout: 30000 }, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        file.close();
        https.get(response.headers.location, (res) => {
          const total = parseInt(res.headers['content-length'] || '0', 10);
          let downloaded = 0;
          res.on('data', (chunk) => {
            downloaded += chunk.length;
            if (total > 0) {
              process.stdout.write(`\r  ${Math.round(downloaded / total * 100)}% (${(downloaded / 1024 / 1024).toFixed(1)} MB)`);
            }
            file.write(chunk);
          });
          res.on('end', () => { process.stdout.write('\n'); file.end(); resolve(); });
          res.on('error', reject);
        }).on('error', reject);
        return;
      }
      const total = parseInt(response.headers['content-length'] || '0', 10);
      let downloaded = 0;
      response.on('data', (chunk) => {
        downloaded += chunk.length;
        if (total > 0) {
          process.stdout.write(`\r  ${Math.round(downloaded / total * 100)}% (${(downloaded / 1024 / 1024).toFixed(1)} MB)`);
        }
        file.write(chunk);
      });
      response.on('end', () => { process.stdout.write('\n'); file.end(); resolve(); });
      response.on('error', reject);
    });
    request.on('error', reject);
    request.setTimeout(30000, () => { request.destroy(); reject(new Error('Timeout')); });
  });
}

function downloadModel() {
  const mirrors = [
    `https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/${MODEL_NAME}`,
    `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_NAME}`,
  ];
  const dest = path.join(MODELS_DIR, MODEL_NAME);

  if (fs.existsSync(dest)) {
    console.log(`Model already exists: ${dest}`);
    return Promise.resolve();
  }

  async function tryMirrors(index) {
    if (index >= mirrors.length) throw new Error('All mirrors failed');
    try {
      await download(mirrors[index], dest);
      console.log(`  Model saved to ${dest}`);
    } catch (e) {
      console.log(`  Mirror failed: ${mirrors[index]}`);
      return tryMirrors(index + 1);
    }
  }
  return tryMirrors(0);
}

function downloadBinary() {
  const binaryName = getBinaryName();
  const dest = path.join(RELEASE_DIR, binaryName);

  if (fs.existsSync(dest)) {
    console.log(`Binary already exists: ${dest}`);
    return Promise.resolve();
  }

  const url = getDownloadUrl();
  return download(url, dest).then(() => {
    if (!isWin) {
      fs.chmodSync(dest, 0o755);
    }
    console.log(`  Binary saved to ${dest}`);
  }).catch((err) => {
    console.error(`\n  Failed to download binary: ${err.message}`);
    console.error(`  Please download manually from: ${url}`);
    console.error(`  And place it at: ${dest}`);
    throw err;
  });
}

async function verify() {
  const binaryName = getBinaryName();
  const binPath = path.join(RELEASE_DIR, binaryName);

  if (!fs.existsSync(binPath)) {
    throw new Error(`Binary not found: ${binPath}`);
  }

  return new Promise((resolve, reject) => {
    const proc = spawn(binPath, ['--help'], { stdio: 'pipe' });
    let output = '';
    proc.stdout.on('data', (d) => { output += d.toString(); });
    proc.stderr.on('data', (d) => { output += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0 || code === 1) {
        console.log(`  whisper.cpp ${WHISPER_VERSION} ready.`);
        const firstLine = output.split('\n')[0] || '';
        console.log(`  ${firstLine}`);
        resolve();
      } else {
        reject(new Error(`whisper-cli exited with code ${code}`));
      }
    });
    proc.on('error', reject);
  });
}

async function main() {
  console.log('Setting up whisper.cpp for local transcription...\n');

  await fs.promises.mkdir(RELEASE_DIR, { recursive: true });
  await fs.promises.mkdir(MODELS_DIR, { recursive: true });

  console.log('[1/2] Downloading whisper.cpp binary...');
  await downloadBinary();

  console.log('\n[2/2] Downloading ggml-tiny model...');
  await downloadModel();

  console.log('\nVerifying...');
  await verify();

  console.log('\nDone! whisper.cpp is ready for local transcription.');
}

main().catch((err) => {
  console.error(`\nSetup failed: ${err.message}`);
  process.exit(1);
});
