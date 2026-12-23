// A small window that holds the cast session for the audience screen. (A browser tab can hold only one
// cast, and the host console's own is for the singer screen.) The host console opens this and shows its
// state, and can disconnect it from there.

const params = new URLSearchParams(location.search);
const code = String(params.get('code') ?? '').toUpperCase();
const joinToken = new URLSearchParams(location.hash.slice(1)).get('j') || undefined;
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('karaokefun-cast') : null;
const el = (id) => document.getElementById(id);

let on = false;
let busyShown = false;
let device = '';

function render() {
  el('status').textContent = on ? `Showing on ${device}.` : 'Not casting yet.';
  el('status').classList.toggle('on', on);
  el('stop').classList.toggle('hidden', !on);
  // Our own button opens Chrome's device list, the same list the singer screen's Cast button shows.
  el('cast').classList.toggle('hidden', on || !CastSender.ready());
  if (!busyShown) el('nodevice').classList.toggle('hidden', CastSender.ready() || on);
}

/** Opens Chrome's list of Chromecasts. */
async function pick() {
  if (!(await CastSender.request())) {
    el('nodevice').classList.remove('hidden');
    el('nodevice').textContent = 'Casting needs Chrome. Open the host console in Chrome and try again.';
  }
}
el('cast').addEventListener('click', pick);

function announce() {
  channel?.postMessage({ type: 'audience', on, device });
}

if (!/^[A-Z]{4}$/.test(code)) {
  el('status').textContent = 'No party code. Open this from the host console.';
} else {
  CastSender.init({
    as: 'audience',
    party: () => ({ code, mode: 'audience', joinToken }),
    onBusy: () => {
      busyShown = true;
      el('nodevice').classList.remove('hidden');
      el('nodevice').textContent = 'That Chromecast is already showing the singer screen. Pick a different one for the audience screen.';
    },
    onChange: (casting, name) => {
      on = casting;
      device = casting ? name : '';
      render();
      announce();
    },
  });
  new MutationObserver(render).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

channel?.addEventListener('message', (ev) => {
  if (ev.data?.type === 'ask') announce();
  if (ev.data?.type === 'stop-audience') CastSender.stop();
});
el('stop').addEventListener('click', () => CastSender.stop());
// Closing this window ends the cast (nothing else could control it), so the TV isn't left on the audience screen.
window.addEventListener('pagehide', () => {
  if (on) CastSender.stop();
  channel?.postMessage({ type: 'audience', on: false, device: '' });
});

// Open Chrome's device list as soon as casting is ready, like the singer screen's button does. Chrome may want a
// click in this window first; then the big button above does it.
const readyWatch = setInterval(() => {
  if (!CastSender.ready()) return;
  clearInterval(readyWatch);
  render();
  if (!on && /^[A-Z]{4}$/.test(code)) pick();
}, 200);
setTimeout(() => clearInterval(readyWatch), 15000);

// If no Chromecast shows up, say what to check instead of waiting forever.
setTimeout(() => {
  if (!document.body.classList.contains('cast-ready') && !on) {
    el('nodevice').classList.remove('hidden');
    el('nodevice').textContent = 'No Chromecast found. Check it is on the same wifi as this computer, and that Chrome is allowed under Local Network in System Settings. To use a TV plugged into this computer instead, close this and choose Use connected display in the console.';
  }
}, 8000);
render();
