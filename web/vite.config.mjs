import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// The Naqi website (ROADMAP T12.4): plain HTML / CSS / JS, built into out/web, which Naqi serves on 127.0.0.1
// (src/main/web.js). It uses the window's design system straight from src/renderer/.
export default defineConfig({
  root: resolve(import.meta.dirname),
  base: './',
  logLevel: 'warn',
  build: { outDir: resolve(import.meta.dirname, '../out/web'), emptyOutDir: true }
})
