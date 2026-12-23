import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // The bank logos ship as their own files, byte for byte as their NOTICE.md pins them (STU-815): never inlined,
    // which would rewrite a small SVG. Every other asset keeps the default limit.
    assetsInlineLimit: (file) => (file.includes('/src/components/bankLogo/') ? false : undefined),
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
})
