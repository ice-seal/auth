import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

/** 开发时 API 代理目标，可用环境变量 AUTHSYS_BACKEND 覆盖 */
const BACKEND = process.env.AUTHSYS_BACKEND || 'http://127.0.0.1:8080'

export default defineConfig({
  base: '/admin/',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // 输入上限与服务端共用一份（server/src/limits.ts，纯常量、不 import 任何东西）
      '@limits': fileURLToPath(new URL('../server/src/limits.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    fs: { allow: ['..'] }, // 开发服务器要能读到 ../server/src/limits.ts
    proxy: {
      '/admin/api': { target: BACKEND, changeOrigin: true },
      '/agent/api': { target: BACKEND, changeOrigin: true },
      '/install/api': { target: BACKEND, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
})
