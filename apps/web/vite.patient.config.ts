/**
 * Separate patient build so clinical chunks are not pulled into `patient.html`.
 * Shares `dist` with the clinical build; filenames start with `patient` for precache / size budgets.
 */
import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { ALIASES, ENV_DIR } from './vite.shared.ts'

export default defineConfig({
  envDir: ENV_DIR,
  plugins: [react(), tailwindcss()],
  resolve: { alias: ALIASES },
  build: {
    outDir: process.env['VITE_BUILD_OUT_DIR'] || 'dist',
    emptyOutDir: false,
    rollupOptions: {
      input: { patient: path.resolve(import.meta.dirname, 'patient.html') },
      output: {
        entryFileNames: 'assets/patient-[hash].js',
        chunkFileNames: 'assets/patient-[name]-[hash].js',
        assetFileNames: 'assets/patient-[name]-[hash][extname]',
      },
    },
  },
})
