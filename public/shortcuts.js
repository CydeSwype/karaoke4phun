// Press ? on a laptop to see the keyboard shortcuts for the page you're on.
// Usage: Shortcuts.init([['Space', 'Pause / play'], ['N', 'Skip']]). The list is shown newest-page-first, with ? and Esc added.

const Shortcuts = (() => {
  let overlay = null;

  function build(list) {
    const el = document.createElement('div');
    el.className = 'kb-overlay hidden';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Keyboard shortcuts');
    const rows = [...list, ['?', 'Show or hide this list'], ...(list.some(([k]) => k === 'Esc') ? [] : [['Esc', 'Close this list']])]
      .map(([k, d]) => `<div class="kb-row"><span class="kb-keys">${k.split(' / ').map((x) => `<kbd>${esc(x)}</kbd>`).join(' ')}</span><span>${esc(d)}</span></div>`)
      .join('');
    el.innerHTML = `<div class="kb-card"><h2>Keyboard shortcuts</h2>${rows}</div>`;
    el.addEventListener('click', (ev) => ev.target === el && hide());
    document.body.append(el);
    return el;
  }

  const show = () => overlay.classList.remove('hidden');
  const hide = () => overlay.classList.add('hidden');
  const isOpen = () => overlay && !overlay.classList.contains('hidden');

  return {
    init(list) {
      overlay = build(list);
      // Capture phase so Esc closes the list before the page's own handlers see it.
      document.addEventListener(
        'keydown',
        (ev) => {
          if (ev.target.closest?.('input, textarea, select, [contenteditable]') || ev.metaKey || ev.ctrlKey || ev.altKey) return;
          if (ev.key === '?') {
            ev.preventDefault();
            isOpen() ? hide() : show();
          } else if (ev.key === 'Escape' && isOpen()) {
            ev.stopPropagation();
            hide();
          }
        },
        true,
      );
    },
  };
})();
