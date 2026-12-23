// What the host's phone can do to get the singer screen onto a TV, worded for this phone. Plain browser script,
// also loaded by the tests.

const TvSetup = {
  /** iPhones and iPads (iPadOS says it's a Mac, but has a touch screen). */
  isApple({ ua = '', maxTouchPoints = 0 } = {}) {
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  },

  /**
   * The Chromecast option. castReady: Google's Cast script loaded (Chrome only). devicesFound: Chrome sees a
   * Chromecast on the network. Returns { note, canCast, casting }.
   */
  castAdvice({ ua = '', maxTouchPoints = 0, castReady = false, devicesFound = false, casting = false, device = '', waited = false } = {}) {
    if (casting) return { note: `Casting to ${device || 'the TV'}. It plays on the TV itself.`, canCast: false, casting: true };
    if (TvSetup.isApple({ ua, maxTouchPoints })) {
      return {
        note: "iPhone and iPad can't cast a web page to a Chromecast. Use a cable or a TV's web browser below, or cast from Chrome on a computer or an Android phone.",
        canCast: false,
      };
    }
    if (!castReady) {
      return {
        note: waited
          ? 'Casting from a phone works in Chrome on Android. Open karaokefun.app in Chrome to cast, or use one of the other ways below.'
          : 'Checking whether this browser can cast…',
        canCast: false,
      };
    }
    if (!devicesFound) {
      return { note: 'No Chromecast found yet. Your phone and the Chromecast need to be on the same Wi-Fi.', canCast: true };
    }
    return { note: 'Pick your Chromecast or Google TV. The party plays on the TV itself, so video and sound stay smooth.', canCast: true };
  },

  /** The 6-digit code a TV page shows, from whatever the host typed ("123 456", "123-456"). Null if it isn't one. */
  screenCode(typed) {
    const digits = String(typed ?? '').replace(/\D/g, '');
    return /^\d{6}$/.test(digits) ? digits : null;
  },
};
