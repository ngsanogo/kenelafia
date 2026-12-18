#!/usr/bin/env node
/**
 * Run turbo with the caller's environment (use `node --env-file=…` so DATABASE_URL
 * and friends come from `.env` / `.env.example`, not from inline credentials in package.json).
 */
import { spawnSync } from 'node:child_process'
import { ROOT } from './lib/entry.mjs'

const result = spawnSync('pnpm', ['exec', 'turbo', ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit',
  env: process.env,
})
process.exit(result.status ?? 1)
