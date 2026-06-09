import dotenv from 'dotenv';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createExpressApp } from './electron/serverApp';
import type { ResolvedPaths } from './electron/paths-types';

dotenv.config();

const cwd = process.cwd();
const dataDir = path.join(cwd, 'data');

const dictionaries = [
  {
    id: 'xin-fahan',
    name: '新法汉',
    mdxPath: path.join(dataDir, '新法汉.mdx'),
    language: 'FR' as const,
  },
  {
    id: 'lerobert-dixel',
    name: 'Le Robert DixEL',
    mdxPath: path.join(dataDir, 'lerobertdixel.mdx'),
    mddPath: path.join(dataDir, 'lerobertdixel.mdd'),
    language: 'FR' as const,
  },
  {
    id: 'yinghan-dacidian',
    name: '英汉大词典（第2版）',
    mdxPath: path.join(dataDir, '英汉大词典（第2版）.mdx'),
    cssPath: path.join(dataDir, 'ecd.css'),
    language: 'EN' as const,
  },
];

// Mock electron app paths for non-Electron environments
const paths: ResolvedPaths = {
  userDataRoot: path.join(cwd, 'storage'),
  databasePath: path.join(cwd, 'storage', 'lexiread.sqlite'),
  uploadsDir: path.join(cwd, 'storage', 'uploads'),
  parsedDir: path.join(cwd, 'storage', 'parsed'),
  multimediaDir: path.join(cwd, 'storage', 'multimedia'),
  dictionaryPath: dictionaries[0]?.mdxPath ?? path.join(dataDir, '新法汉.mdx'),
  dictionaries,
  conjugationsPath: path.join(cwd, 'data', 'verbecc_conjugations_complete_full.json'),
  staticFilesDir: path.join(cwd, 'dist'),
};

async function startServer() {
  let devMiddleware: Parameters<typeof createExpressApp>[1];

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    devMiddleware = vite.middlewares;
  }

  const { app } = createExpressApp(paths, devMiddleware);

  const defaultPort = Number(process.env.PORT) || 3000;

  const listen = (port: number) => {
    const server = app.listen(port, '0.0.0.0', () => {
      const address = server.address();
      const activePort = typeof address === 'object' && address ? address.port : port;
      console.log(`Server running at http://localhost:${activePort}`);
    });

    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        console.warn(`Port ${port} is in use, trying ${port + 1}...`);
        listen(port + 1);
        return;
      }
      throw error;
    });
  };

  listen(defaultPort);
}

startServer();
