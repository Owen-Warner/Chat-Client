import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';

export default defineConfig({
  plugins: [wasm()],
  base: '/dist/',  // assets live at /dist/assets/ so generated URLs must include /dist/
  build: {
    target: 'esnext',  // required for top-level await (WASM init)
    outDir: 'public/dist',
    emptyOutDir: true,
    rollupOptions: {
      input: 'src/app.ts',
      output: { entryFileNames: 'app.js' },
    },
  },
});
