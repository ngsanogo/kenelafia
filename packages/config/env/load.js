/** Side-effect entry: load root `.env` before later imports evaluate. */
import { loadRootEnv } from './loadRootEnv.js'

loadRootEnv()
