/**
 * iOS / standalone / Safari detection helpers for the Nuvio Web PWA.
 *
 * iOS cannot use `beforeinstallprompt`, so the install UX is manual:
 * if `isIOS() && !isStandalone()`, show a hint telling the user to use
 * Safari's Share -> "Add to Home Screen".
 */

type StandaloneNavigator = Navigator & { standalone?: boolean };

function getNavigator(): Navigator | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator;
}

/**
 * True on iPhone/iPod, classic iPad (UA contains "ipad"), and iPadOS 13+
 * in desktop mode (UA reports as Macintosh, but the device has multi-touch).
 */
export function isIOS(): boolean {
  const nav = getNavigator();
  if (!nav) return false;

  if (/iphone|ipad|ipod/i.test(nav.userAgent)) return true;

  // iPadOS 13+ "desktop" Safari: Macintosh UA + touch support.
  return nav.platform === 'MacIntel' && nav.maxTouchPoints > 1;
}

/**
 * True when the page is running as an installed Home Screen app.
 * Covers the standard `display-mode: standalone` media query (Android/desktop
 * and newer browsers) and iOS Safari's proprietary `navigator.standalone`.
 */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;

  const displayModeStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;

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
  const nav = getNavigator();
  if (!nav) return false;

  const { userAgent } = nav;
  const isOtherBrowser =
    /chrome|chromium|crios|edgios|fxios|opios|opr\/|samsungbrowser/i.test(userAgent);

  return /safari/i.test(userAgent) && !isOtherBrowser;
}

/** Show the manual "Add to Home Screen" hint only when it can succeed. */
export function shouldShowIOSInstallPrompt(): boolean {
  return isIOS() && isSafari() && !isStandalone();
}
