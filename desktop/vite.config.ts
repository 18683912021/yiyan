import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'node:fs';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const target = (env.VITE_API_BASE_URL || `http://${env.VITE_API_HOST || '127.0.0.1'}:8010`).replace(/\/(?:api\/?)?$/, '');
  return {
  plugins: [react()],
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')).version) },
  root: '.',
  base: './',
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target,
        changeOrigin: true,
        ws: true,
        configure(proxy) {
          proxy.on('error', (_error, _request, response) => {
            if (!response || !('writeHead' in response) || response.headersSent || response.writableEnded) return;
            response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ detail: {
              code: 'BACKEND_UNREACHABLE',
              message: '无法连接翻译后端。请先启动 backend 服务（本地默认端口 8010），再重新检测或重试；自定义服务请检查 VITE_API_BASE_URL。',
            } }));
          });
        },
      },
      '/api/ws': {
        target: target.replace(/^http/, 'ws'),
        ws: true,
        changeOrigin: true,
      },
    },
  },
  };
});
