/** Root has no `pg` dep — resolve the client from apps/sync-api so versions stay aligned. */
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../apps/sync-api/package.json', import.meta.url))

/** @type {typeof import('pg')} */
const pg = require('pg')

export default pg
