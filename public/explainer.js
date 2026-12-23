// "How it works": a step-by-step panel with a small animation and a few lines of text per step, aimed at
// whoever is hosting. Opens from the link on the home page. Arrow keys and the buttons move between steps.

const phone = (x, y, fill = 'pink') => `<rect class="panel" x="${x}" y="${y}" width="34" height="58" rx="6"/><rect class="${fill}" x="${x + 6}" y="${y + 9}" width="22" height="5" rx="2"/><rect class="ink" x="${x + 6}" y="${y + 20}" width="22" height="3"/><rect class="ink" x="${x + 6}" y="${y + 28}" width="16" height="3"/>`;
const tv = (x, y, w = 150, h = 90) => `<rect class="screen" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/><path class="ink" d="M${x + w / 2 - 20} ${y + h + 14}h40M${x + w / 2} ${y + h}v14"/>`;
const laptop = (x, y) => `<rect class="screen" x="${x}" y="${y}" width="120" height="76" rx="6"/><path class="ink" d="M${x - 14} ${y + 86}h148l-10 -10h-128z"/>`;

const STEPS = [
  {
    title: 'The big picture',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="Phones send songs to a TV that plays them">
      ${phone(40, 40)}${phone(40, 150, 'gold')}${phone(110, 95)}
      <path class="ink flow" d="M150 125 C 230 125 250 125 330 125"/>
      ${tv(340, 70, 240, 130)}
      <text x="460" y="112" class="dim">Now singing</text>
      <rect class="pink pop" x="410" y="122" width="100" height="10" rx="5"/>
      <text x="460" y="165" class="dim">Up next: Sam, Jo, Alex…</text>
      <g class="fly" style="--dx:170px;--dy:0"><circle class="gold" cx="170" cy="125" r="6"/></g>
      <g class="fly d1" style="--dx:170px;--dy:20px"><circle class="pink" cx="170" cy="105" r="6"/></g>
      <g class="fly d2" style="--dx:170px;--dy:-18px"><circle class="green" cx="170" cy="145" r="6"/></g>
    </svg>`,
    body: `<p><strong>Everyone uses their own phone. One TV plays the songs.</strong> Singers pick a song from YouTube on their phone and it joins the queue. The TV plays the queue in a fair rotation, so one person can't hog the mic.</p>
      <p>No app or account for anybody. As the host you need three things: a <strong>screen for the singer</strong> (a TV), a <strong>computer or phone to run the party</strong>, and wifi.</p>`,
  },
  {
    title: 'Pick how the TV gets the picture',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="Three ways to put karaoke on a TV: Chromecast, a cable, or the laptop itself">
      <g>${laptop(30, 60)}<text x="90" y="200" class="dim">Your computer</text></g>
      <g class="blink"><path class="ink flow" d="M180 95 C 240 60 260 50 320 50"/>${tv(320, 20, 110, 60)}<text x="375" y="115" class="dim">Chromecast</text><text x="375" y="131" class="dim">over wifi</text></g>
      <g class="blink d1"><path class="ink flow" d="M180 108 L 320 150"/>${tv(320, 130, 110, 60)}<text x="375" y="225" class="dim">HDMI or USB-C</text><text x="375" y="241" class="dim">cable</text></g>
      <g class="blink d2"><rect class="screen" x="500" y="95" width="110" height="70" rx="6"/><text x="555" y="136" class="dim">Laptop</text><text x="555" y="152" class="dim">is the TV</text></g>
    </svg>`,
    body: `<ul>
        <li><strong>Chromecast / Google TV (wireless):</strong> open the TV screen on your computer in Chrome and press the Cast button. Computer and Chromecast must be on the same wifi.</li>
        <li><strong>A cable to your computer:</strong> HDMI or USB-C to the TV. Open the TV screen on that second display and click once to start. Best for sound and for slow wifi.</li>
        <li><strong>The laptop itself:</strong> fine for a small group around one screen, or to try it out.</li>
      </ul>
      <p class="tip"><b>Tip:</b> Cast and cable both work from the host console's <em>Screens</em> panel too, so you can set up from your couch.</p>`,
  },
  {
    title: 'Cables and sound',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="A computer sending video and sound over one cable to a TV">
      ${laptop(30, 60)}
      <path class="ink" d="M180 100 H 470" stroke-width="5"/>
      <path class="ink flow" d="M180 100 H 470" stroke="var(--accent)" stroke-width="5"/>
      ${tv(470, 55, 140, 90)}
      <g class="wave"><path class="ink" d="M560 175 q10 12 0 24" stroke="var(--ok)"/></g>
      <g class="wave d1"><path class="ink" d="M575 168 q16 19 0 38" stroke="var(--ok)"/></g>
      <text x="320" y="85" class="dim">video + sound</text>
      <text x="320" y="130" class="dim">one cable</text>
      <rect class="panel" x="170" y="180" width="270" height="56" rx="10"/>
      <text x="305" y="204">Sound output → the TV</text><text x="305" y="224" class="dim">set once in your computer's sound settings</text>
    </svg>`,
    body: `<ul>
        <li><strong>HDMI carries sound too.</strong> But your computer has to send sound <em>to the TV</em>. On a Mac: System Settings → Sound → Output, pick the TV. On Windows: click the speaker icon and pick the TV. Chrome follows that choice.</li>
        <li><strong>No sound?</strong> Check the TV's volume and input, then the computer's sound output. Adapters and docks pass sound along as long as the TV shows up as the output.</li>
        <li><strong>USB-C only works for video if the port and the cable both support it.</strong> The port needs DisplayPort (look for a <em>DP</em> or Thunderbolt ⚡ symbol; most recent laptops and Macs have it). The cable must be a full-featured one: a phone-charging cable or a plain USB 2.0 cable carries <em>no video</em>.</li>
        <li><strong>Not sure?</strong> Use a USB-C to HDMI adapter and a normal HDMI cable. That works with any video-capable USB-C port.</li>
        <li><strong>From a phone:</strong> most recent phones send their screen over a USB-C to HDMI adapter (iPhone 15 and later, and most Android phones; some cheaper Android phones can't). The TV mirrors the phone, so the phone becomes the singer screen. Turn it sideways, plug in a charger if the adapter has a port, and run the party from a second phone with your host link.</li>
      </ul>`,
  },
  {
    title: 'Start the party',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="The TV shows a four-letter party code and a QR code">
      ${tv(150, 30, 340, 190)}
      <text x="270" y="105" class="big">KRKE</text><text x="270" y="130" class="dim">Join at karaokefun.app</text>
      <g class="pop"><rect class="gold" x="395" y="80" width="64" height="64" rx="6" opacity=".9"/><path d="M405 90h18v18h-18zM431 90h18v18h-18zM405 116h18v18h-18zM435 120h10v10h-10z" fill="#0b0912"/></g>
      <rect class="pink blink" x="240" y="165" width="160" height="30" rx="15"/><text x="320" y="185" style="fill:#1a0610">Start the party</text>
    </svg>`,
    body: `<ul>
        <li><strong>Hosting from your phone?</strong> Open <strong>karaokefun.app</strong> on it and tap <strong>Host from this phone</strong>. Then tap <strong>Connect a TV</strong>: cast to a Chromecast (Chrome on Android), plug the phone into the TV with a USB-C to HDMI adapter, or open <strong>karaokefun.app/tv</strong> on a smart TV's browser or a laptop and type the screen code it shows.</li>
        <li><strong>Hosting from a computer?</strong> On the computer that will run the show, open <strong>karaokefun.app</strong> and choose <strong>Open TV screen here</strong>.</li>
        <li>Move that window to the TV (or cast it) and click <strong>Start the TV</strong>. This gets the sound and full screen going.</li>
        <li>The TV shows a <strong>4-letter code and a QR code</strong>. That's your party.</li>
        <li>Songs wait in the queue until a TV screen is connected, so you can set things up before the screen is ready.</li>
      </ul>
      <p class="tip"><b>Tip:</b> Your party is saved. If the page reloads or the site updates mid-party, it picks up where it left off.</p>`,
  },
  {
    title: 'Get people singing',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="Phones scan the QR code on the TV and join the queue">
      ${tv(60, 50, 200, 130)}
      <rect class="gold" x="130" y="80" width="60" height="60" rx="6" opacity=".9"/><path d="M138 88h16v16h-16zM162 88h16v16h-16zM138 112h16v16h-16z" fill="#0b0912"/>
      ${phone(380, 70)}${phone(450, 110, 'gold')}${phone(520, 70, 'green')}
      <g class="wave"><circle class="ink" cx="270" cy="115" r="30" stroke="var(--accent)"/></g>
      <g class="wave d1"><circle class="ink" cx="270" cy="115" r="30" stroke="var(--accent)"/></g>
      <path class="ink flow" d="M280 115 H 370"/>
      <text x="470" y="215" class="dim">Pick a song, tap Add</text>
    </svg>`,
    body: `<ul>
        <li>Guests <strong>scan the QR code</strong> on the TV with their phone camera, or go to <strong>karaokefun.app</strong> and type the 4-letter code.</li>
        <li>They pick a name, search for a song, and tap <strong>Add</strong>. Search is limited to karaoke versions by default.</li>
        <li><strong>Same room every week?</strong> Choose <em>Keep this room</em> in the host panel. Your code and QR stay yours between parties, so you can print the QR code. Copy your host link too: it's how you get back in from another computer.</li>
        <li><strong>Want it private?</strong> Turn on <em>Require the QR code to join</em> in the host settings: the 4-letter code alone won't get anyone in.</li>
        <li>A <strong>second screen for the audience</strong> (lyrics and queue, no player) can show on another TV or cast to a second Chromecast.</li>
      </ul>`,
  },
  {
    title: 'Running it: phone or laptop',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="One host, two views: a phone and a laptop console">
      ${phone(80, 80)}<text x="97" y="165" class="dim">Phone view</text>
      ${laptop(260, 70)}<text x="320" y="200" class="dim">Console</text>
      <circle class="gold pop" cx="540" cy="110" r="26"/><text x="540" y="116" style="fill:#1a0610">🔑</text><text x="540" y="160" class="dim">one host key</text>
      <path class="ink flow" d="M120 110 H 245"/><path class="ink flow" d="M400 105 H 510"/>
    </svg>`,
    body: `<p><strong>You're the host either way, with the same powers.</strong> The phone view and the laptop console are two layouts of the same thing, and one host key works for both.</p>
      <ul>
        <li><strong>Host phone:</strong> start the party on your phone (<strong>Host from this phone</strong>), or scan the <em>host</em> QR on the TV (press <kbd>H</kbd> on the TV screen). Great for walking around the room. It adds songs, reorders, skips, and removes people.</li>
        <li><strong>Console:</strong> press <kbd>C</kbd> on the TV screen, or open the link from the TV's menu. It has a big queue, a search with previews, and the Screens panel for casting and displays. Best when you're sitting at a laptop.</li>
        <li>Opening the phone view on a laptop offers a one-click switch to the console, and the console links back to the phone view.</li>
      </ul>
      <p class="tip"><b>Keep the host key to yourself.</b> Anyone with it can run the party. Guests use the normal QR code.</p>`,
  },
  {
    title: 'Keep the good versions on top',
    art: `<svg viewBox="0 0 640 260" role="img" aria-label="Search results re-ordered by thumbs up and down">
      <g class="row"><rect class="panel" x="120" y="30" width="400" height="48" rx="10"/><text x="300" y="60">Song – Karaoke Version (great)</text><text x="490" y="60">👍 +3</text></g>
      <g class="row d1"><rect class="panel" x="120" y="100" width="400" height="48" rx="10"/><text x="300" y="130">Song – Karaoke Version</text></g>
      <g class="row d2"><rect class="panel" x="120" y="170" width="400" height="48" rx="10" opacity=".6"/><text x="300" y="200">Song – bad audio, no lyrics</text><text x="490" y="200">👎 −2</text></g>
    </svg>`,
    body: `<p>Not every YouTube result is a good one. As host, tap <strong>👍 or 👎</strong> on a search result. Votes from all hosts add up, and future searches show liked versions first and sink the poor ones. Everything starts neutral.</p>
      <p>Other quick things: press <kbd>?</kbd> for keyboard shortcuts, tap a queued song to swap its version, and rename or remove people from the singers list.</p>`,
  },
];

function build() {
  const back = document.createElement('div');
  back.className = 'ex-backdrop';
  back.hidden = true;
  back.innerHTML = `<div class="ex" role="dialog" aria-modal="true" aria-labelledby="ex-title">
    <div class="ex-top"><div class="ex-tabs"></div><button class="ex-close" aria-label="Close">×</button></div>
    <div class="ex-body"><div class="ex-art"></div><h3 id="ex-title"></h3><div class="ex-text"></div></div>
    <div class="ex-nav"><button class="btn ghost" data-dir="-1">Back</button><span class="faint"></span><button class="btn" data-dir="1">Next</button></div>
  </div>`;
  document.body.append(back);
  const $ = (s) => back.querySelector(s);
  let i = 0;
  const seen = new Set();

  function show(n) {
    i = Math.max(0, Math.min(STEPS.length - 1, n));
    seen.add(i);
    const s = STEPS[i];
    $('.ex-art').innerHTML = s.art;
    $('#ex-title').textContent = s.title;
    $('.ex-text').innerHTML = s.body;
    $('.ex-nav .faint').textContent = `${i + 1} of ${STEPS.length}`;
    $('[data-dir="-1"]').disabled = i === 0;
    const last = i === STEPS.length - 1;
    $('[data-dir="1"]').textContent = last ? 'Done' : 'Next';
    $('.ex-tabs').innerHTML = STEPS.map((st, k) => `<button class="ex-tab${k === i ? ' on' : seen.has(k) ? ' seen' : ''}" data-go="${k}" aria-label="Step ${k + 1}: ${st.title}"></button>`).join('');
  }

  function open() {
    back.hidden = false;
    show(0);
    $('[data-dir="1"]').focus();
  }
  const close = () => { back.hidden = true; };

  back.addEventListener('click', (ev) => {
    if (ev.target === back || ev.target.closest('.ex-close')) return close();
    const dir = ev.target.closest('[data-dir]');
    if (dir) return Number(dir.dataset.dir) === 1 && i === STEPS.length - 1 ? close() : show(i + Number(dir.dataset.dir));
    const go = ev.target.closest('[data-go]');
    if (go) show(Number(go.dataset.go));
  });
  document.addEventListener('keydown', (ev) => {
    if (back.hidden) return;
    if (ev.key === 'Escape') close();
    else if (ev.key === 'ArrowRight') show(i + 1);
    else if (ev.key === 'ArrowLeft') show(i - 1);
  });
  return open;
}

const open = build();
document.querySelectorAll('[data-explainer]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); open(); }));
if (location.hash === '#how-it-works') open();
