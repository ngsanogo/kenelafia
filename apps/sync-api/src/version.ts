/** Server version string; separate module avoids importing `app.ts` (cycle with health routes). */
/**
 * From `APP_VERSION` at image build; empty env falls back to `0.0.0-dev` so unstamped builds are
 * obvious (`??` would treat empty string as set).
 */
const stamped = process.env.APP_VERSION?.trim()
export const VERSION = stamped != null && stamped !== '' ? stamped : '0.0.0-dev'
