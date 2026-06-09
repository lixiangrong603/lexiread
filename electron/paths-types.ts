export interface DictionaryConfig {
  id: string;
  name: string;
  mdxPath: string;
  language: 'EN' | 'FR';
  mddPath?: string;
  cssPath?: string;
}

export interface ResolvedPaths {
  userDataRoot: string;
  databasePath: string;
  uploadsDir: string;
  parsedDir: string;
  multimediaDir: string;
  dictionaryPath: string;
  dictionaries: DictionaryConfig[];
  conjugationsPath: string;
  staticFilesDir: string;
}
