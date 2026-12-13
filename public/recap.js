// The night recap: who sang what tonight, with a few totals and a bar chart. Anyone in the party can open it.
// Usage: Recap.open(socket). Needs common.js.

const Recap = (() => {
  let overlay = null;
  let lastText = '';

  const clock = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const duration = (sec) => {
    const min = Math.round(sec / 60);
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${min % 60} min`;
  };

  function build() {
    const el = document.createElement('div');
    el.className = 'recap-overlay hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Night recap');
    el.innerHTML = `<div class="recap-card">
      <div class="recap-head"><h2>Tonight's recap</h2><button class="btn ghost small" data-recap="close" aria-label="Close">✕</button></div>
      <div class="recap-body"></div>
      <div class="recap-actions"><button class="btn small" data-recap="copy">Copy recap</button></div>
    </div>`;
    el.addEventListener('click', (ev) => {
      const act = ev.target.closest('[data-recap]')?.dataset.recap;
      if (ev.target === el || act === 'close') hide();
      if (act === 'copy') copy();
    });
    document.addEventListener('keydown', (ev) => ev.key === 'Escape' && isOpen() && hide());
    document.body.append(el);
    return el;
  }

  const isOpen = () => overlay && !overlay.classList.contains('hidden');
  const hide = () => overlay.classList.add('hidden');

  /** The recap as HTML. Exposed for the console and phone, which use the same layout. */
  function html(r) {
    if (!r.songs.length) return '<p class="faint">Nobody has sung yet. The recap fills in as songs finish.</p>';
    const t = r.totals;
    const max = Math.max(1, ...r.singers.map((s) => s.songs));
    const highlights = [
      r.singers[0] && `<li><span>Most songs</span><strong>${esc(r.singers[0].name)}</strong> · ${r.singers[0].songs}</li>`,
      r.topScore && `<li><span>Top score</span><strong>${esc(r.topScore.singerName)}</strong> · ${r.topScore.score} on ${esc(cleanTitle(r.topScore.title))}</li>`,
      r.longest && `<li><span>Longest song</span><strong>${esc(r.longest.singerName)}</strong> · ${fmtDuration(r.longest.playedSec)} of ${esc(cleanTitle(r.longest.title))}</li>`,
    ].filter(Boolean).join('');
    return `
      <div class="recap-stats">
        <div><b>${t.songs}</b><span>${t.songs === 1 ? 'song' : 'songs'}</span></div>
        <div><b>${t.singers}</b><span>${t.singers === 1 ? 'singer' : 'singers'}</span></div>
        <div><b>${t.seconds ? duration(t.seconds) : '–'}</b><span>of singing</span></div>
      </div>
      ${t.firstAt ? `<p class="faint recap-when">First song ${clock(t.firstAt)}, last one ended ${clock(t.lastAt)}</p>` : ''}
      <ul class="recap-highlights">${highlights}</ul>
      <h3 class="recap-sub">Songs per singer</h3>
      <ul class="recap-bars">${r.singers.map((s) => `
        <li><span class="recap-name">${esc(s.name)}</span>
          <span class="recap-bar"><i style="width:${Math.round((s.songs / max) * 100)}%"></i></span>
          <span class="recap-n">${s.songs}${s.bestScore !== null ? ` <span class="faint">· best ${s.bestScore}</span>` : ''}</span></li>`).join('')}
      </ul>
      <h3 class="recap-sub">Setlist</h3>
      <ol class="recap-list">${r.songs.map((s) => `
        <li><span class="faint">${clock(s.startedAt ?? s.endedAt)}</span>
          <span><strong>${esc(s.singerName)}</strong> · ${esc(cleanTitle(s.title))}</span>
          <span class="recap-score">${s.score !== null ? s.score : ''}</span></li>`).join('')}
      </ol>`;
  }

  /** Plain text for sharing in a group chat. */
  function text(r) {
    const t = r.totals;
    const lines = [`🎤 Karaoke night recap: ${t.songs} ${t.songs === 1 ? 'song' : 'songs'}, ${t.singers} ${t.singers === 1 ? 'singer' : 'singers'}${t.seconds ? `, ${duration(t.seconds)} of singing` : ''}`];
    if (r.topScore) lines.push(`🏆 Top score: ${r.topScore.singerName}, ${r.topScore.score} on ${cleanTitle(r.topScore.title)}`);
    lines.push('', ...r.songs.map((s, i) => `${i + 1}. ${s.singerName}: ${cleanTitle(s.title)}${s.score !== null ? ` (${s.score})` : ''}`));
    lines.push('', 'Made with karaokefun.app');
    return lines.join('\n');
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(lastText);
      toast('Recap copied. Paste it in your group chat!');
    } catch {
      toast("Couldn't copy here. Select the setlist and copy it instead.", { error: true });
    }
  }

  return {
    html,
    text,
    async open(socket) {
      overlay ??= build();
      try {
        const { recap } = await call(socket, 'room:recap');
        lastText = text(recap);
        $('.recap-body', overlay).innerHTML = html(recap);
        $('.recap-actions', overlay).classList.toggle('hidden', !recap.songs.length);
        overlay.classList.remove('hidden');
      } catch (err) {
        toast(err.message, { error: true });
      }
    },
  };
})();
