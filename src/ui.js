// Small helpers shared by every page. Formatting is pure, so Node can test it.
const InferUI = (() => {
  const svgNames = new Set(['svg', 'g', 'line', 'circle', 'path', 'rect', 'text', 'tspan', 'title', 'defs', 'pattern', 'clipPath']);

  // Labels come from usage files, so they are only ever inserted as text.
  // The content security policy blocks style attributes: set node.style properties instead.
  function make(name, props = {}, ...children) {
    const node = svgNames.has(name) ? document.createElementNS('http://www.w3.org/2000/svg', name) : document.createElement(name);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  // An amount under half a cent keeps two digits, because $0.00 would read as free.
  const usd = micros => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD',
    ...(micros && Math.abs(micros) < 5000 ? { minimumFractionDigits: 0, maximumSignificantDigits: 2 } : { maximumFractionDigits: Math.abs(micros) >= 1e8 ? 0 : 2 }) });
  const percent = (value, digits = 0) => (value * 100).toFixed(digits) + '%';
  const plural = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');
  const slug = stage => stage.toLowerCase().replaceAll(' ', '-');
  // "2026-12-27" to "27 Dec"
  const day = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

  /**
   * Spend as one bar with the saving cut from its end. `share` is the part saved. A possible
   * saving is only marked with a dashed line, because nothing has been cut yet.
   */
  function drawCut(bar, share, { possible = false, animate = false } = {}) {
    const cut = share > 0 && !possible, left = 1 - share;
    const kept = make('span', { class: 'cut-kept' }), saved = make('span', { class: 'cut-saved' });
    bar.className = 'cut' + (cut ? '' : ' whole') + (left > 0 ? '' : ' empty');
    bar.replaceChildren(...(left > 0 || !cut ? [kept] : []), ...(cut ? [saved] : []));
    // The slanted edge crosses the true value halfway up the bar.
    if (cut && left > 0) kept.style.width = 'calc(' + left * 100 + '% + var(--slant) / 2)';
    if (possible) {
      const mark = make('span', { class: 'cut-mark' });
      mark.style.left = left * 100 + '%';
      bar.append(mark);
    }
    if (!cut) return;
    void bar.offsetWidth; // Paint the whole bar first so the cut can be seen.
    if (animate) bar.classList.add('moves');
    bar.classList.add('is-cut');
  }

  // On small screens the navigation is a strip that scrolls. Center the current link in it
  // without moving the page.
  function showCurrentLink() {
    const strip = document.querySelector('.side'), link = strip?.querySelector('[aria-current]');
    if (!link) return;
    const outer = strip.getBoundingClientRect(), inner = link.getBoundingClientRect();
    strip.scrollLeft += inner.left + inner.width / 2 - outer.left - outer.width / 2;
  }
  // With a script, a small screen gets one button that lists every page. It shows the name of the page that is open.
  function addMenu() {
    const side = document.querySelector('.side'), nav = side?.querySelector('nav');
    if (!nav) return;
    const name = make('span'), button = make('button', { class: 'menu', type: 'button', 'aria-expanded': 'false' }, name);
    const show = open => { side.classList.toggle('is-open', open); button.setAttribute('aria-expanded', String(open)); };
    const current = () => { name.textContent = (nav.querySelector('[aria-current]')?.firstChild?.textContent ?? 'Menu').trim(); button.setAttribute('aria-label', name.textContent + ', all pages'); };
    side.classList.add('has-menu');
    nav.before(button);
    current();
    button.addEventListener('click', () => show(!side.classList.contains('is-open')));
    // In the workspace a link only changes the view, and its script marks the new one a moment later.
    nav.addEventListener('click', () => { if (side.classList.contains('is-open')) button.focus(); show(false); setTimeout(current); });
    // Going on with the keyboard closes it, so it covers nothing that has the focus.
    side.addEventListener('focusout', event => { if (event.relatedTarget && !side.contains(event.relatedTarget)) show(false); });
    addEventListener('hashchange', () => setTimeout(current));
    addEventListener('keydown', event => { if (event.key === 'Escape' && side.classList.contains('is-open')) { show(false); button.focus(); } });
    addEventListener('click', event => { if (!side.contains(event.target)) show(false); });
  }
  if (typeof document !== 'undefined') { for (const event of ['load', 'resize']) addEventListener(event, showCurrentLink); addEventListener('DOMContentLoaded', addMenu); }

  return { make, usd, percent, plural, slug, day, drawCut, showCurrentLink };
})();
if (typeof module !== 'undefined') module.exports = InferUI;
