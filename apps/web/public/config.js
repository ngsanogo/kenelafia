// Runtime deployment config, read before any UI string. Served fresh, never precached.
// In production regenerated at container start from DEFAULT_LOCALE (40-app-config.sh) so one image
// can default to any embedded locale without rebuild. This copy is the dev default / fallback.
window.__APP_CONFIG__ = { defaultLocale: 'fr' }
