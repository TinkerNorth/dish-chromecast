import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
    base: './',
    build: {
        assetsInlineLimit: 1024,
        emptyOutDir: true,
        outDir: '../dist',
        rolldownOptions: {
            input: {
                index: resolve(import.meta.dirname, 'src/index.html'),
                probe: resolve(import.meta.dirname, 'src/probe.html')
            }
        },
        target: 'chrome90'
    },
    cacheDir: '../node_modules/.vite',
    root: 'src',
    server: {
        port: 9000
    }
});
