// Google Cast sender: lets the TV page on a computer, or the host's phone, send the party to a
// Google TV or Chromecast. The TV then runs the TV screen itself (/cast), so video and sound play
// natively instead of being re-encoded from a casted browser tab. Works in Chrome only.

const CAST_APP_ID = '90E46CFE';
const CAST_NS = 'urn:x-cast:com.karaokefun';

const CastSender = (() => {
  let getParty = () => null;
  let onChange = () => {};
  let ready = false;
  let role = 'tv'; // 'tv' (main screen) or 'audience' (second screen)
  let autoJoin = 'origin';
  let lastDevice = '';
  let onBusy = () => {};

  // Remember which devices got an audience screen, so the TV page doesn't auto-join those sessions.
  const AUDIENCE_KEY = 'k4p:audienceCasts';
  const audienceDevices = () => { try { return JSON.parse(localStorage.getItem(AUDIENCE_KEY)) || []; } catch { return []; } };
  const setAudienceDevices = (list) => localStorage.setItem(AUDIENCE_KEY, JSON.stringify(list));

  const context = () => cast.framework.CastContext.getInstance();

  function sendParty() {
    const session = ready && context().getCurrentSession();
    const party = getParty();
    if (session && party) session.sendMessage(CAST_NS, { type: 'party', ...party }).catch(() => {});
  }

  // Called by Google's sender script once it has loaded (ok is false outside Chrome).
  window.__onGCastApiAvailable = (ok) => {
    if (!ok) return;
    context().setOptions({
      receiverApplicationId: CAST_APP_ID,
      autoJoinPolicy: autoJoin === 'page' ? chrome.cast.AutoJoinPolicy.PAGE_SCOPED : chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    });
    context().addEventListener(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => {
      const S = cast.framework.SessionState;
      const device = context().getCurrentSession()?.getCastDevice()?.friendlyName || 'the TV';
      if (sessionState === S.SESSION_STARTED || sessionState === S.SESSION_RESUMED) {
        if (role === 'audience') {
          setAudienceDevices([...new Set([...audienceDevices(), device])]);
        } else if (sessionState === S.SESSION_RESUMED && audienceDevices().includes(device)) {
          // An audience screen is running there. Leave it alone (without stopping it).
          context().endCurrentSession(false);
          return;
        }
        if (role === 'audience') {
          // The device may already be the singer screen, which would stop the song. It tells us so.
          context().getCurrentSession()?.addMessageListener(CAST_NS, (_ns, msg) => {
            let m = msg;
            try { m = typeof msg === 'string' ? JSON.parse(msg) : msg; } catch { /* ignore */ }
            if (m?.type === 'busy') {
              context().endCurrentSession(false);
              onBusy();
            }
          });
        }
        sendParty();
        onChange(true, device);
      } else if (sessionState === S.SESSION_ENDED) {
        if (role === 'audience') setAudienceDevices(audienceDevices().filter((d) => d !== lastDevice));
        onChange(false);
      }
      lastDevice = device;
    });
    // Only offer casting when there's a Cast device on the network (the button hides itself otherwise).
    const showWhenAvailable = (state) => document.body.classList.toggle('cast-ready', state !== cast.framework.CastState.NO_DEVICES_AVAILABLE);
    context().addEventListener(cast.framework.CastContextEventType.CAST_STATE_CHANGED, ({ castState }) => showWhenAvailable(castState));
    showWhenAvailable(context().getCastState());
    ready = true;
  };

  return {
    /** party: () => ({ code, hostKey }) or null. onChange(casting, deviceName). */
    init({ party, onChange: cb, onBusy: busy, as = 'tv' }) {
      if (busy) onBusy = busy;
      role = as;
      autoJoin = as === 'audience' ? 'page' : 'origin';
      getParty = party;
      if (cb) onChange = cb;
      if (document.querySelector('script[data-cast-sender]')) return;
      const s = document.createElement('script');
      s.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
      s.dataset.castSender = '';
      document.head.append(s);
    },
    /** Tell the TV about a new party code (after the host switches). */
    partyChanged: sendParty,
    /** True once Google's Cast script has loaded and casting can start (Chrome on a computer or Android). */
    ready: () => ready,
    /** True while this page holds a cast session. */
    active: () => ready && Boolean(context().getCurrentSession()),
    stop() {
      if (ready) context().endCurrentSession(true);
    },
    /** Open Chrome's device picker. Resolves false when casting isn't possible here (not Chrome, or the Cast script didn't load). */
    async request() {
      if (!ready) return false;
      try { await context().requestSession(); } catch { /* the picker was closed without choosing */ }
      return true;
    },
  };
})();
