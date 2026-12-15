import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Tauri 需要固定端口与可预测的输出，dev server 不允许自动换端口
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
