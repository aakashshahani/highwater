import { defineConfig } from 'vite';

// The app imports the engine from ../engine/src and, in development, reads data
// straight from ../data/out (scripts/prepare copies it into public/ for builds).
export default defineConfig({
  server: { fs: { allow: ['..'] }, port: 5190 },
  build: { target: 'es2022', rollupOptions: { input: { main: 'index.html', proof: 'proof.html' } } },
});
