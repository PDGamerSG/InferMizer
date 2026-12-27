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

  const usd = micros => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD',
    maximumFractionDigits: Math.abs(micros) >= 1e8 ? 0 : 2 });
  const percent = (value, digits = 0) => (value * 100).toFixed(digits) + '%';
  const plural = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');
  const slug = stage => stage.toLowerCase().replaceAll(' ', '-');
  // "2026-12-27" to "27 Dec"
  const day = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

  return { make, usd, percent, plural, slug, day };
})();
if (typeof module !== 'undefined') module.exports = InferUI;
