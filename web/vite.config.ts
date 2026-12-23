import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

function precompressStaticAssets(): Plugin {
  const exts = new Set(['.js', '.css', '.svg', '.json', '.webmanifest', '.html']);
  let outDir = 'dist';
  return {
    name: 'folio-precompress',
    apply: 'build',
    configResolved(cfg) {
      outDir = path.resolve(cfg.root, cfg.build.outDir);
    },
    async closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (entry.name === '.vite') continue;
            walk(full);
            continue;
          }
          if (!exts.has(path.extname(entry.name).toLowerCase())) continue;
          files.push(full);
        }
      };
      walk(outDir);
      await Promise.all(
        files.map(async (full) => {
          const raw = await fs.promises.readFile(full);
          if (raw.length < 512) return;
          const [gz, br] = await Promise.all([
            gzipAsync(raw, { level: zlib.constants.Z_BEST_COMPRESSION }),
            brotliCompressAsync(raw, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
                [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
              },
            }),
          ]);
          const writes: Promise<void>[] = [];
          if (gz.length < raw.length) {
            writes.push(fs.promises.writeFile(`${full}.gz`, gz));
          }
          if (br.length < raw.length) {
            writes.push(fs.promises.writeFile(`${full}.br`, br));
          }
          await Promise.all(writes);
        })
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), precompressStaticAssets()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/static': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/mcp': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/llms.txt': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/.well-known': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    manifest: true,
    rollupOptions: {
      output: {
        experimentalMinChunkSize: 3000,
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/klinecharts/')) return 'charts';
          if (norm.includes('/node_modules/qrcode/')) return 'qrcode';
          if (
            norm.includes('/node_modules/react/') ||
            norm.includes('/node_modules/react-dom/') ||
            norm.includes('/node_modules/scheduler/') ||
            norm.includes('/node_modules/react-router') ||
            norm.includes('/node_modules/@tanstack/react-query')
          ) {
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'html', 'lcov'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/test/**', 'src/main.tsx', 'src/vite-env.d.ts', 'src/**/*.d.ts'],
    },
  },
});
