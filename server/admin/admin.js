// Admin page: live view over a socket, history from the JSON API.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tz = -new Date().getTimezoneOffset(); // minutes ahead of UTC

const fmt = (n) => Number(n || 0).toLocaleString();
const mins = (m) => {
  m = Math.max(0, Math.round(m));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
const clock = (ts) => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const card = (n, label, extra = '') => `<div class="card"><div class="n">${n}</div><div class="l">${label}</div>${extra}</div>`;
const QUOTA = 10000; // YouTube's default daily quota units

// ---- live -----------------------------------------------------------------------

const socket = io('/admin');
socket.on('connect', () => {
  socket.emit('tz', tz);
  setStatus(true, 'Live');
});
socket.on('disconnect', () => setStatus(false, 'Reconnecting…'));
socket.on('connect_error', () => setStatus(false, 'Signed out? Reload to sign in again.'));
function setStatus(on, text) {
  $('#dot').classList.toggle('on', on);
  $('#status').textContent = text;
}

socket.on('live', (d) => {
  const t = d.totals;
  const td = d.today;
  const pct = Math.min(100, (td.quotaUnits / QUOTA) * 100);
  $('#live-cards').innerHTML =
    card(fmt(t.rooms), 'Parties running') +
    card(fmt(t.phonesNow), 'Phones connected') +
    card(fmt(t.tvsOnline), 'TVs online') +
    card(fmt(t.audienceNow), 'Audience screens') +
    card(fmt(t.claimed), 'Kept rooms', `<div class="d">${fmt(t.resting)} resting between parties</div>`) +
    card(fmt(td.parties), 'Parties started today') +
    card(fmt(td.joiners), 'People joined today') +
    card(fmt(td.songsPlayed), 'Songs played today') +
    card(fmt(td.searches), 'Searches today', `<div class="d">${fmt(td.apiSearches)} reached YouTube</div>`) +
    card(`${fmt(td.quotaUnits)}`, 'YouTube quota used today', `<div class="bar"><i style="width:${pct}%"></i></div><div class="d">of ${fmt(QUOTA)} units</div>`) +
    card(fmt(td.rateLimited + td.partiesBlocked), 'Blocked today', `<div class="d">${fmt(td.rateLimited)} requests · ${fmt(td.partiesBlocked)} parties</div>`);

  $('#live-rooms').innerHTML = d.rooms.length
    ? `<tr><th>Code</th><th>State</th><th>Started</th><th class="num">Running</th><th class="num">Phones now</th><th class="num">Peak</th><th class="num">Joined</th><th class="num">Queued</th><th class="num">Played</th><th>Address</th></tr>` +
      d.rooms.map((r) => `<tr>
        <td><strong>${esc(r.code)}</strong>${r.claimed ? ' <span class="pill">kept</span>' : ''}</td>
        <td>${state(r)}</td>
        <td>${clock(r.startedAt)}</td>
        <td class="num">${mins(r.minutes)}</td>
        <td class="num">${r.remotesNow}${r.audienceNow ? ` <span class="faint">+${r.audienceNow} aud.</span>` : ''}</td>
        <td class="num">${r.peakRemotes}</td>
        <td class="num">${r.joiners}</td>
        <td class="num">${r.queued}</td>
        <td class="num">${r.songsPlayed}</td>
        <td class="faint">${esc(r.address)}</td></tr>`).join('')
    : '<tr><td class="empty">No parties running right now.</td></tr>';
  $('#live-kinds').innerHTML = kindsTable(td.byKind);
  $('#live-offenders').innerHTML = offendersTable(d.blocks.offenders);
  $('#live-hourly').innerHTML = hourlyTable(d.blocks.hourly);
  $('#live-server').textContent = `Server up ${mins(d.server.uptimeMin)}, ${d.server.rssMB} MB memory, Node ${d.server.node}, trust proxy: ${d.server.trustProxy}.`;
  $('#live-note').textContent = `${fmt(t.socketsOpen)} connections open. Updated ${new Date(d.now).toLocaleTimeString()}.`;
});

function state(r) {
  if (r.singing && r.tvOnline) return '<span class="pill ok">singing</span>';
  if (r.tvOnline && r.idleMinutes < 30) return '<span class="pill ok">open</span>';
  if (r.tvOnline) return `<span class="pill warn">idle ${mins(r.idleMinutes)}</span>`;
  return `<span class="pill">TV offline · ${mins(r.idleMinutes)}</span>`;
}

// ---- tabs -----------------------------------------------------------------------

for (const tab of document.querySelectorAll('.tab')) {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $('#tab-live').hidden = tab.dataset.tab !== 'live';
    $('#tab-history').hidden = tab.dataset.tab !== 'history';
    if (tab.dataset.tab === 'history') loadHistory();
  });
}

// ---- history --------------------------------------------------------------------

let rangeDays = 30;
$('#range').innerHTML = [7, 30, 90, 365].map((d) => `<button data-days="${d}" class="${d === rangeDays ? 'active' : ''}">${d === 365 ? '1 year' : `${d} days`}</button>`).join('');
$('#range').addEventListener('click', (e) => {
  const d = Number(e.target.dataset.days);
  if (!d) return;
  rangeDays = d;
  $('#range').querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === d));
  loadHistory();
});

async function loadHistory() {
  const res = await fetch(`/admin/api/history?days=${rangeDays}&tz=${tz}`);
  if (res.status === 401) return location.reload();
  renderHistory(await res.json());
}

function delta(cur, prev) {
  if (!prev) return cur ? '<div class="d up">new</div>' : '';
  const p = Math.round(((cur - prev) / prev) * 100);
  return `<div class="d ${p > 0 ? 'up' : p < 0 ? 'down' : ''}">${p > 0 ? '+' : ''}${p}% vs previous ${rangeDays} days</div>`;
}

function renderHistory(h) {
  const t = h.totals;
  $('#hist-cards').innerHTML =
    card(fmt(t.activeParties), 'Active parties', delta(t.activeParties, t.previousActiveParties)) +
    card(fmt(t.parties), 'Parties started', delta(t.parties, t.previousParties) + `<div class="d">${fmt(t.parties - t.activeParties)} had nobody join</div>`) +
    card(fmt(t.joiners), 'People joined') +
    card(mins(t.medianMinutes), 'Median party length') +
    card(fmt(t.songsPlayed), 'Songs played') +
    card(fmt(t.distinctHosts), 'Different TVs', `<div class="d">${fmt(t.returningHosts)} ran parties on 2+ days</div>`);

  $('#charts').innerHTML = [
    chart('Parties per day', h.days, 'activeParties'),
    chart('People joined per day', h.days, 'joiners'),
    chart('Average party length (min)', h.days, 'avgMinutes'),
    chart('New TVs per day', h.days, 'newHosts'),
    chart('Searches per day', h.days, 'searches'),
    chart('Blocked requests per day', h.days, 'rateLimited'),
  ].join('');

  $('#recent').innerHTML = h.recent.length
    ? `<tr><th>Started</th><th>Code</th><th class="num">Length</th><th class="num">Joined</th><th class="num">Peak</th><th class="num">Songs</th><th>Host</th><th>Address</th></tr>` +
      h.recent.map((p) => `<tr><td>${clock(p.startedAt)}</td><td><strong>${esc(p.code)}</strong>${p.open ? ' <span class="pill ok">open</span>' : ''}</td><td class="num">${mins(p.minutes)}</td><td class="num">${p.joiners}</td><td class="num">${p.peakRemotes}</td><td class="num">${p.songsPlayed}</td><td class="faint">${esc(p.host)}</td><td class="faint">${esc(p.address)}</td></tr>`).join('')
    : '<tr><td class="empty">No parties recorded yet.</td></tr>';

  $('#addresses').innerHTML = h.topAddresses.length
    ? `<div class="scroll"><table><tr><th>Address (hashed)</th><th class="num">Parties started</th></tr>${h.topAddresses.map((a) => `<tr><td>${esc(a.address)}</td><td class="num">${a.parties}${a.parties >= 8 ? ' <span class="pill warn">worth a look</span>' : ''}</td></tr>`).join('')}</table></div>`
    : '<div class="empty">Nothing yet.</div>';

  $('#hist-kinds').innerHTML = kindsTable(h.days.reduce((all, r) => { for (const [k, v] of Object.entries(r.byKind)) all[k] = (all[k] ?? 0) + v; return all; }, {}));

  $('#daily').innerHTML =
    `<tr><th>Day</th><th class="num">Parties</th><th class="num">Active</th><th class="num">Joined</th><th class="num">Peak phones</th><th class="num">Avg length</th><th class="num">Songs</th><th class="num">New TVs</th><th class="num">Searches</th><th class="num">Blocked</th></tr>` +
    [...h.days].reverse().map((d) => `<tr><td>${esc(d.day)}</td><td class="num">${d.parties}</td><td class="num">${d.activeParties}</td><td class="num">${d.joiners}</td><td class="num">${d.peakRemotes}</td><td class="num">${d.avgMinutes ? mins(d.avgMinutes) : '–'}</td><td class="num">${d.songsPlayed}</td><td class="num">${d.newHosts}</td><td class="num">${d.searches}</td><td class="num">${d.rateLimited + d.partiesBlocked}</td></tr>`).join('');
}

const KIND_HELP = {
  'blocked:search': 'search rate limit (30 a minute per address)',
  'blocked:qr': 'QR image rate limit (60 a minute per address)',
  'blocked:join-after-fails': 'join refused: this address already failed 20 times in 10 minutes',
  'blocked:join-rate': 'join refused: too many join attempts from this address',
  'blocked:new-party': 'new TV refused: too many new parties from this address, or the server is full',
  'failed:join': 'a join that failed (wrong code, missing QR token, banned, bad host key)',
};

function kindsTable(byKind = {}) {
  const rows = Object.entries(byKind).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return '<tr><td class="empty">Nothing blocked or failed in this period. (Reasons are recorded from this version on.)</td></tr>';
  return '<tr><th>Reason</th><th class="num">Count</th><th>Meaning</th></tr>' +
    rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${fmt(v)}</td><td class="faint">${esc(KIND_HELP[k] ?? '')}</td></tr>`).join('');
}

function offendersTable(list = []) {
  if (!list.length) return '<tr><td class="empty">None since the last restart.</td></tr>';
  return '<tr><th>Reason</th><th>Address (hashed)</th><th class="num">Times</th><th>First</th><th>Last</th><th>Last request</th></tr>' +
    list.map((o) => `<tr><td>${esc(o.kind)}</td><td>${esc(o.address)}</td><td class="num">${fmt(o.count)}</td><td>${clock(o.first)}</td><td>${clock(o.last)}</td><td class="faint">${esc(o.detail)}</td></tr>`).join('');
}

function hourlyTable(list = []) {
  const rows = list.filter((r) => r.total || Object.keys(r.kinds).length);
  if (!rows.length) return '<tr><td class="empty">Nothing in the last 24 hours.</td></tr>';
  return '<tr><th>Hour (UTC)</th><th class="num">Blocked</th><th>By reason</th></tr>' +
    rows.reverse().map((r) => `<tr><td>${esc(r.hour.replace('T', ' '))}:00</td><td class="num">${fmt(r.total)}</td><td class="faint">${esc(Object.entries(r.kinds).map(([k, v]) => `${k} ${v}`).join(', '))}</td></tr>`).join('');
}

/** A small bar chart as inline SVG. */
function chart(title, rows, key) {
  const W = 300, H = 110, pad = 14;
  const vals = rows.map((r) => r[key] || 0);
  const max = Math.max(1, ...vals);
  const bw = W / rows.length;
  const bars = rows.map((r, i) => {
    const h = Math.round(((r[key] || 0) / max) * (H - pad - 4));
    const label = key === 'avgMinutes' ? mins(r[key]) : fmt(r[key]);
    return `<rect x="${i * bw + Math.min(1, bw * 0.15)}" y="${H - pad - h}" width="${Math.max(1, bw - Math.min(2, bw * 0.3))}" height="${Math.max(h, r[key] ? 1 : 0)}" rx="1.5" style="fill:var(--accent)"><title>${esc(r.day)}: ${label}</title></rect>`;
  }).join('');
  const total = key === 'avgMinutes' ? '' : ` · ${fmt(vals.reduce((a, b) => a + b, 0))} total`;
  return `<div class="chart"><h3>${esc(title)}<span class="faint">${total}</span></h3>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${bars}
      <text x="0" y="${H - 2}" style="fill:var(--text-faint);font-size:9px">${esc(rows[0]?.day ?? '')}</text>
      <text x="${W}" y="${H - 2}" text-anchor="end" style="fill:var(--text-faint);font-size:9px">${esc(rows.at(-1)?.day ?? '')}</text></svg></div>`;
}
