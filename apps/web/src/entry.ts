// The clinical app's first code: it loads the app, and says so when the app cannot load.
import { boot } from '@/boot/bootGuard'

void boot(() => import('./main'))
