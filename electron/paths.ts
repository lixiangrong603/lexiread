import { app } from 'electron';
import { mkdirSync } from 'fs';
import path from 'path';
import type { ResolvedPaths } from './paths-types';

export type { ResolvedPaths } from './paths-types';

function buildDictionaryConfigs(dataDir: string) {
  return [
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
}

function resolveStorageRoot(): string {
  // Prefer portable: storage alongside the exe so the user can copy the whole folder.
  const portableRoot = path.join(path.dirname(app.getPath('exe')), 'storage');
  try {
    mkdirSync(portableRoot, { recursive: true });
    return portableRoot;
  } catch {
    // Fallback for protected dirs like C:\Program Files
    return path.join(app.getPath('userData'), 'storage');
  }
}

export function resolveStoragePaths(): ResolvedPaths {
  const isPackaged = app.isPackaged;

  const storageRoot = isPackaged
    ? resolveStorageRoot()
    : path.join(app.getPath('userData'), 'storage');

  if (isPackaged) {
    // Production: resourcesPath has data/ (extraResources), __dirname is inside asar
    const dataDir = path.join(process.resourcesPath, 'data');
    const dictionaries = buildDictionaryConfigs(dataDir);
    return {
      userDataRoot: storageRoot,
      databasePath: path.join(storageRoot, 'lexiread.sqlite'),
      uploadsDir: path.join(storageRoot, 'uploads'),
      parsedDir: path.join(storageRoot, 'parsed'),
      multimediaDir: path.join(storageRoot, 'multimedia'),
      dictionaryPath: dictionaries[0]?.mdxPath ?? path.join(dataDir, '新法汉.mdx'),
      dictionaries,
      conjugationsPath: path.join(process.resourcesPath, 'data', 'verbecc_conjugations_complete_full.json'),
      staticFilesDir: path.join(__dirname, '..', 'dist'),
    };
  }

  // Development: everything is relative to project root.
  // __dirname is dist-electron/ (esbuild outdir), one level up is project root.
  const projectRoot = path.join(__dirname, '..');
  const dataDir = path.join(projectRoot, 'data');
  const dictionaries = buildDictionaryConfigs(dataDir);
  return {
    userDataRoot: storageRoot,
    databasePath: path.join(storageRoot, 'lexiread.sqlite'),
    uploadsDir: path.join(storageRoot, 'uploads'),
    parsedDir: path.join(storageRoot, 'parsed'),
    multimediaDir: path.join(storageRoot, 'multimedia'),
    dictionaryPath: dictionaries[0]?.mdxPath ?? path.join(dataDir, '新法汉.mdx'),
    dictionaries,
    conjugationsPath: path.join(projectRoot, 'data', 'verbecc_conjugations_complete_full.json'),
    staticFilesDir: path.join(projectRoot, 'dist'),
  };
}
