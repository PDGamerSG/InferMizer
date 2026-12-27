// Every chart in the app. Each function takes engine results and returns one SVG or HTML node.
const InferCharts = (() => {
  const { make, usd, percent, slug } = InferUI;

  // Quality from 50% to 100%. Lower values sit at the left edge.
  function track(proof, limits) {
    const x = value => Math.max(0, Math.min(1, (value - 0.5) / 0.5)) * 200;
    const label = proof.rate === null ? 'No checks yet'
      : percent(proof.rate, 1) + ' passed, at least ' + percent(proof.bound, 1) + ' supported, target ' + percent(limits.threshold);
    const node = make('svg', { class: 'track', viewBox: '0 0 200 32', preserveAspectRatio: 'none', role: 'img', 'aria-label': label },
      make('title', {}, label), make('line', { class: 'base', x1: 0, x2: 200, y1: 16, y2: 16 }));
    if (proof.rate !== null) node.append(make('line', { class: 'span ' + slug(proof.stage), y1: 16, y2: 16,
      x1: x(proof.bound), x2: Math.max(x(proof.rate), x(proof.bound) + 2) }));
    node.append(make('line', { class: 'limit', x1: x(limits.threshold), x2: x(limits.threshold), y1: 3, y2: 29 }));
    return node;
  }

  function sweep(points, limits) {
    const top = Math.max(...points.map(p => p.savings), 1), w = 520, h = 220, left = 8, bottom = 188;
    const x = t => left + (t - 0.8) / 0.19 * (w - 2 * left), y = s => bottom - s / top * 150;
    // Savings change in steps as workloads stop qualifying, so the line is stepped too.
    const path = points.map((p, i) => (i ? 'H' + x(p.threshold) + 'V' : 'M' + x(p.threshold) + ' ') + y(p.savings)).join('');
    const here = points.reduce((a, b) => Math.abs(b.threshold - limits.threshold) < Math.abs(a.threshold - limits.threshold) ? b : a);
    const at = x(here.threshold), end = at > w * 0.6;
    return make('svg', { class: 'chart', viewBox: `0 0 ${w} ${h}`, role: 'img',
      'aria-label': 'Savings of ' + usd(here.savings) + ' at a ' + percent(here.threshold) + ' target, falling to ' + usd(points.at(-1).savings) + ' at 99%' },
      make('line', { class: 'axis', x1: 0, x2: w, y1: bottom, y2: bottom }),
      make('path', { class: 'curve', d: path }),
      make('line', { class: 'marker', x1: at, x2: at, y1: 24, y2: bottom }),
      make('text', { x: at + (end ? -8 : 8), y: 18, 'text-anchor': end ? 'end' : 'start' }, usd(here.savings) + ' at ' + percent(here.threshold)),
      make('text', { x: 0, y: h - 12 }, '80%'), make('text', { x: w, y: h - 12, 'text-anchor': 'end' }, '99%'));
  }

  function daily(series) {
    const w = 520, h = 220, bottom = 188, top = Math.max(...series.map(d => d.cost), 1), step = w / series.length;
    const node = make('svg', { class: 'chart', viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': 'Daily spend from ' + series[0].date + ' to ' + series.at(-1).date + ', highest ' + usd(top) },
      make('text', { x: 0, y: 14 }, 'Highest day ' + usd(top)));
    series.forEach((day, i) => {
      const full = day.cost / top * 160, saved = day.savings / top * 160, width = Math.min(step * 0.72, 40);
      const label = day.date + ': ' + usd(day.cost) + ' spent, ' + usd(day.savings) + ' could be saved';
      node.append(make('rect', { class: 'saved-bar', x: i * step, width, y: bottom - full, height: saved }, make('title', {}, label)),
        make('rect', { class: 'kept-bar', x: i * step, width, y: bottom - full + saved, height: full - saved }, make('title', {}, label)));
    });
    node.append(make('text', { x: 0, y: h - 12 }, series[0].date), make('text', { x: w, y: h - 12, 'text-anchor': 'end' }, series.at(-1).date));
    return node;
  }

  return { track, sweep, daily };
})();
