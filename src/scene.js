// One scene for the four steps on the landing page. The same 240 requests become a task, a
// checked sample, the evidence curve and at last the spend bar with its cut.
const InferScene = (() => {
  const total = 240, checked = 100, passed = 98, failures = [37, 81], shares = [.1, .25, .5, 1];
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const target = engine.policy.threshold;
  const bounds = Array.from({ length: checked }, (_, i) => engine.lowerBound(passed / checked * (i + 1), i + 1));
  const readyFrom = bounds.findIndex((bound, i) => bound >= target && i + 1 >= engine.policy.minimum) + 1;
  const clamp = value => Math.max(0, Math.min(1, value)), mix = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);
  // Always the same scatter, so the scene looks the same after a resize.
  const random = i => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };

  /** Where dot `i` is in each state, as { x, y, size, square, tone, alpha }, in a box of w by h. */
  function place(i, state, w, h) {
    const sample = i % 12 < 5 ? Math.floor(i / 12) * 5 + i % 12 : -1; // 5 of every 12 requests are checked.
    const unit = Math.min(w / 24, h / 15);
    if (state === 0) return { x: random(i) * w, y: random(i + 500) * h, size: unit * .3, square: 0, tone: 'current', alpha: .35 };
    if (state === 1) {
      return { x: w / 2 + (i % 20 - 9.5) * unit * 1.08, y: h / 2 + (Math.floor(i / 20) - 5.5) * unit * 1.08, size: unit * .62, square: 0, tone: 'current', alpha: 1 };
    }
    if (state === 2) {
      if (sample < 0) {
        const rest = Math.floor(i / 12) * 7 + i % 12 - 5;
        return { x: w * .23 + (rest % 10 - 4.5) * unit * .72, y: h / 2 + (Math.floor(rest / 10) - 6.5) * unit * .72, size: unit * .36, square: 0, tone: 'current', alpha: .3 };
      }
      const failed = failures.includes(sample);
      return { x: w * .69 + (sample % 10 - 4.5) * unit * 1.18, y: h / 2 + (Math.floor(sample / 10) - 4.5) * unit * 1.18, size: unit * .74, square: 0, tone: failed ? 'stop' : 'saved', alpha: 1 };
    }
    if (state === 3) {
      const y = value => h * (.96 - (value - .5) / .5 * .92);
      if (sample < 0) {
        const rest = Math.floor(i / 12) * 7 + i % 12 - 5;
        return { x: rest / 139 * w, y: y(target), size: unit * .13, square: 0, tone: 'ink', alpha: .8 };
      }
      const bound = bounds[sample];
      return { x: (sample + .5) / checked * w, y: y(Math.max(bound, .5)), size: unit * .42, square: 0, tone: sample + 1 >= readyFrom ? 'saved' : 'promising', alpha: bound < .5 ? 0 : 1 };
    }
    // The spend bar: 40 columns of 6, leaning like the cut.
    const column = Math.floor(i / 6), row = i % 6, cell = Math.min(w / 46, h / 9);
    return { x: w / 2 + (column - 19.5) * cell - (row - 2.5) * cell * .244, y: h / 2 + (row - 2.5) * cell * 1.35, size: cell * .86, tall: 1.4, square: 1, tone: 'bar', column, alpha: 1 };
  }

  /** Returns { state, draw }. state.at goes from 0 to 4 and state.share is the part that has moved. */
  function start(canvas) {
    const context = canvas.getContext('2d'), state = { at: 0, share: 0 }, style = getComputedStyle(document.documentElement);
    const colors = Object.fromEntries(['current', 'saved', 'stop', 'promising', 'ink'].map(name => [name, style.getPropertyValue('--' + name).trim()]));
    const paint = tone => tone === 'bar' ? colors.current : colors[tone];
    let width = 0, height = 0, cache = [];

    function draw() {
      if (!width) return;
      const from = Math.min(3, Math.floor(state.at)), part = state.at - from;
      context.clearRect(0, 0, width, height);
      for (let i = 0; i < total; i++) {
        const a = cache[from][i], b = cache[from + 1][i];
        const t = smooth(clamp(part * 1.5 - random(i + 90) * .5));
        const size = mix(a.size, b.size, t), square = mix(a.square, b.square, t), tall = mix(a.tall ?? 1, b.tall ?? 1, t);
        const moved = b.tone === 'bar' && from === 3 ? clamp((b.column + 1 - 40 * (1 - state.share)) * 1.5) * t : 0;
        const x = mix(a.x, b.x, t) + moved * size * .8, y = mix(a.y, b.y, t);
        const box = [x - size / 2, y - size * tall / 2, size, size * tall, mix(size / 2, size * .16, square)];
        const layer = (color, alpha) => {
          if (alpha <= .01) return;
          context.globalAlpha = alpha;
          context.fillStyle = color;
          context.beginPath();
          context.roundRect(...box);
          context.fill();
        };
        layer(paint(a.tone), a.alpha * (1 - t));
        layer(moved > .5 ? colors.saved : paint(b.tone), b.alpha * t);
      }
      context.globalAlpha = 1;
    }
    new ResizeObserver(() => {
      const scale = Math.min(devicePixelRatio, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * scale;
      canvas.height = height * scale;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      cache = [0, 1, 2, 3, 4].map(at => Array.from({ length: total }, (_, i) => place(i, at, width, height)));
      draw();
    }).observe(canvas);
    return { state, draw };
  }

  return { start, place, total, checked, passed, failures, shares, readyFrom, bound: bounds.at(-1) };
})();
if (typeof module !== 'undefined') module.exports = InferScene;
