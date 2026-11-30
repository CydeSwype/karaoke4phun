// Google Cast sender: lets the TV page on a computer, or the host's phone, send the party to a
// Google TV or Chromecast. The TV then runs the TV screen itself (/cast), so video and sound play
// natively instead of being re-encoded from a casted browser tab. Works in Chrome only.

const CAST_APP_ID = '90E46CFE';
const CAST_NS = 'urn:x-cast:com.karaoke4phun';

const CastSender = (() => {
  let getParty = () => null;
  let onChange = () => {};
  let ready = false;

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
      autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    });
    context().addEventListener(cast.framework.CastContextEventType.SESSION_STATE_CHANGED, ({ sessionState }) => {
      const S = cast.framework.SessionState;
      if (sessionState === S.SESSION_STARTED || sessionState === S.SESSION_RESUMED) {
        sendParty();
        onChange(true, context().getCurrentSession()?.getCastDevice()?.friendlyName || 'the TV');
      } else if (sessionState === S.SESSION_ENDED) {
        onChange(false);
      }
    });
    // Only offer casting when there's a Cast device on the network (the button hides itself otherwise).
    const showWhenAvailable = (state) => document.body.classList.toggle('cast-ready', state !== cast.framework.CastState.NO_DEVICES_AVAILABLE);
    context().addEventListener(cast.framework.CastContextEventType.CAST_STATE_CHANGED, ({ castState }) => showWhenAvailable(castState));
    showWhenAvailable(context().getCastState());
    ready = true;
  };

  return {
    /** party: () => ({ code, hostKey }) or null. onChange(casting, deviceName). */
    init({ party, onChange: cb }) {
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
    stop() {
      if (ready) context().endCurrentSession(true);
    },
  };
})();
