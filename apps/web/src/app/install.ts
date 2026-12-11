/**
 * PWA install detection + iOS environment, in service of the "Add to Home Screen" (A2HS) prompt.
 * On iPadOS, only an installed PWA escapes ITP eviction (~7 days inactivity), so guiding
 * installation is the first protection for local records while sync does not exist.
 */

/** True if the app runs in installed mode (standalone / minimal-ui / window-controls-overlay / iOS). */
export function isAppInstalled(): boolean {
  if (typeof window === 'undefined') return false
  // Manifest declares display_override:['window-controls-overlay','standalone']: an installed desktop
  // runs in window-controls-overlay, so testing only 'standalone' would false-negative and harass an
  // already-installed caregiver.
  const installedModes = ['standalone', 'minimal-ui', 'window-controls-overlay']
  const byDisplayMode = installedModes.some(
    (m) => window.matchMedia?.(`(display-mode: ${m})`)?.matches ?? false,
  )
  const iosStandalone = (window.navigator as unknown as { standalone?: boolean }).standalone === true
  return byDisplayMode || iosStandalone
}

/** True on iPad/iPhone Safari (iPadOS 13+ presents as Mac: detect touch). */
export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const isIosDevice = /iPad|iPhone|iPod/.test(ua)
  const isIpadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  const isSafari = /^((?!chrome|android|crios|fxios|edgios).)*safari/i.test(ua)
  return (isIosDevice || isIpadOs) && isSafari
}
