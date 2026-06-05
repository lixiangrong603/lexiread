import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  const isElectronDev = process.env.ELECTRON_DEV === '1';

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: isElectronDev ? {
        '/api': {
          target: 'http://127.0.0.1:3010',
          changeOrigin: true,
        },
      } : undefined,
    },
  };
});
