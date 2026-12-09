/**
 * iOS / standalone / Safari detection helpers for the Nuvio Web PWA.
 *
 * iOS cannot use `beforeinstallprompt`, so the install UX is manual:
 * if `isIOS() && !isStandalone()`, show a hint telling the user to use
 * Safari's Share -> "Add to Home Screen".
 */

type StandaloneNavigator = Navigator & { standalone?: boolean };

const IOS_USER_AGENT = /iphone|ipad|ipod/i;
const OTHER_BROWSER_USER_AGENT =
  /chrome|chromium|crios|edgios|fxios|opios|opr\/|samsungbrowser/i;
const SAFARI_USER_AGENT = /safari/i;

// User-agent checks are evaluated once per page session: the UA, platform,
// and touch-point count cannot change without a reload. The standalone
// media query is cached as a live MediaQueryList (its `matches` flag stays
// current passively, with no listener or timer attached).
let cachedIsIOS: boolean | undefined;
let cachedIsSafari: boolean | undefined;
let standaloneMediaQuery: MediaQueryList | null = null;

function getNavigator(): Navigator | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator;
}

function getStandaloneMediaQuery(): MediaQueryList | null {
  if (standaloneMediaQuery) return standaloneMediaQuery;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  standaloneMediaQuery = window.matchMedia('(display-mode: standalone)');
  return standaloneMediaQuery;
}

/**
 * True on iPhone/iPod, classic iPad (UA contains "ipad"), and iPadOS 13+
 * in desktop mode (UA reports as Macintosh, but the device has multi-touch).
 */
export function isIOS(): boolean {
  if (cachedIsIOS !== undefined) return cachedIsIOS;

  const nav = getNavigator();
  if (!nav) return false;

  cachedIsIOS =
    IOS_USER_AGENT.test(nav.userAgent) ||
    (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  return cachedIsIOS;
}

/**
 * True when the page is running as an installed Home Screen app.
 * Covers the standard `display-mode: standalone` media query (Android/desktop
 * and newer browsers) and iOS Safari's proprietary `navigator.standalone`.
 */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;

  const displayModeStandalone = getStandaloneMediaQuery()?.matches ?? false;

  const nav = getNavigator() as StandaloneNavigator | undefined;

  return Boolean(displayModeStandalone || nav?.standalone === true);
}

/**
 * True in Safari (including iPadOS desktop-mode Safari), excluding other
 * WebKit browsers on iOS such as Chrome (CriOS), Firefox (FxiOS) and Edge
 * (EdgiOS). Other browsers on iOS cannot install the PWA to the Home Screen
 * reliably, so the install hint should only be shown in Safari.
 */
export function isSafari(): boolean {
  if (cachedIsSafari !== undefined) return cachedIsSafari;

  const nav = getNavigator();
  if (!nav) return false;

  const { userAgent } = nav;
  cachedIsSafari =
    SAFARI_USER_AGENT.test(userAgent) && !OTHER_BROWSER_USER_AGENT.test(userAgent);
  return cachedIsSafari;
}

/** Show the manual "Add to Home Screen" hint only when it can succeed. */
export function shouldShowIOSInstallPrompt(): boolean {
  return isIOS() && isSafari() && !isStandalone();
}
