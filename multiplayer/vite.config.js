import { defineConfig } from 'vite'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  root: 'public',
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'shared'),
      '@client-core': resolve(__dirname, 'client-core')
    }
  },
  server: {
    port: 3000,
    fs: {
      allow: [__dirname]
    },
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3001',
        ws: true,
        changeOrigin: true
      },
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true
      }
    }
  },
  test: {
    include: ['../tests/**/*.test.ts'],
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      external: [],
      output: {
        manualChunks: {
          vendor: ['socket.io-client', 'pica']
        }
      }
    },
    copyPublicDir: false
  },
  base: './',
  assetsInclude: ['**/*.png', '**/*.svg', '**/*.jpg', '**/*.jpeg', '**/*.gif']
})
