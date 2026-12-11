// The patient page's first code: it loads the page, and says so when the page cannot load.
import { boot } from '@/boot/bootGuard'

void boot(() => import('./main'))
