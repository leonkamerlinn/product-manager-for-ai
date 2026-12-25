import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { webStyles } from './scripts/webStyles.ts';

const here = import.meta.dirname;

export default defineConfig({
  main: {
    build: { outDir: join(here, 'out/main'), externalizeDeps: false, rollupOptions: { input: join(here, 'src/main/index.ts'), external: ['electron', 'node-pty'] } },
  },
  preload: {
    // A sandboxed preload is one plain script.
    build: { outDir: join(here, 'out/preload'), externalizeDeps: false, rollupOptions: { input: join(here, 'src/preload/index.ts'), external: ['electron'], output: { format: 'cjs', entryFileNames: 'index.cjs' } } },
  },
  renderer: {
    root: join(here, 'src/renderer'),
    plugins: [webStyles(), react()],
    // The web app's pages and this app's parts use the one React of the checkout.
    resolve: { dedupe: ['react', 'react-dom'] },
    build: { outDir: join(here, 'out/renderer'), emptyOutDir: true, cssMinify: false, rollupOptions: { input: join(here, 'src/renderer/index.html') }, chunkSizeWarningLimit: 10_000 },
  },
});
