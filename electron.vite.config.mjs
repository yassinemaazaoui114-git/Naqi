import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

// Three parts: main (Node side, owns the window), preload (the safe bridge), renderer (the pages).
export default defineConfig({
  main: {},
  // index = the app's bridge; notice = the "Done" card's (T14.7)
  preload: {
    build: { rollupOptions: { input: { index: resolve('src/preload/index.js'), notice: resolve('src/preload/notice.js') } } }
  },
  renderer: {
    build: {
      rollupOptions: {
        // index = the app; kitchen = the design sheet (every component, light and dark); notice = the "Done" card (T14.7)
        input: {
          index: resolve('src/renderer/index.html'),
          kitchen: resolve('src/renderer/kitchen.html'),
          notice: resolve('src/renderer/notice.html')
        }
      }
    }
  }
})
