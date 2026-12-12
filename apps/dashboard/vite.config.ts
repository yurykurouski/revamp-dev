import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { visualizer } from 'rollup-plugin-visualizer';

export default defineConfig({
  plugins: [
    react(),
    // `npm run analyze` writes dist/stats.html, a treemap of the bundle (REV-248)
    ...(process.env.ANALYZE
      ? [visualizer({ template: 'treemap', filename: 'dist/stats.html', gzipSize: true })]
      : []),
  ],
  resolve: {
    alias: {
      '@revamp/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
      '@revamp/validation': path.resolve(__dirname, '../../packages/validation/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
