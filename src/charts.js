// Every chart in the app. Each function takes engine results and returns one node that fills its container.
const InferCharts = (() => {
  const { make, usd, percent, plural, slug, day } = typeof InferUI !== 'undefined' ? InferUI : require('./ui');
  // Only evidence() needs these, so pages without it do not have to load them.
  const engine = () => typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const policy = () => typeof InferPolicy !== 'undefined' ? InferPolicy : require('./policy');

  const DAY = 86400000, WEEKLY_ABOVE = 120;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const px = value => Math.round(value * 10) / 10;

  // Two to four round gridline values up to the maximum. Zero is the baseline and is not included.
  function ticks(max) {
    if (!(max > 0)) return [];
    const power = 10 ** Math.floor(Math.log10(max));
    const lines = step => Math.floor(max / step + 1e-9);
    const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5].map(size => size * power).find(size => lines(size) <= 4);
    return Array.from({ length: lines(step) }, (_, i) => Number(((i + 1) * step).toPrecision(12)));
  }

  // One number style per axis, with just enough decimals to tell the gridlines apart.
  function moneyLabels(values) {
    const compact = values.at(-1) >= 1e10, unit = values[0] / 1e6;
    let digits = 0;
    while (digits < 6 && Math.abs(unit * 10 ** digits - Math.round(unit * 10 ** digits)) > 1e-6) digits++;
    if (digits === 1) digits = 2;
    const style = compact ? { notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 } : { minimumFractionDigits: digits, maximumFractionDigits: digits };
    return values.map(value => (value / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD', ...style }));
  }

  // One bar per calendar day, or per 7 days for a long period. Days without records stay visible as gaps.
  // Weeks count back from the last day, so only the first one can be short.
  function periods(series) {
    const first = Date.parse(series[0].date), last = Date.parse(series.at(-1).date);
    const days = (last - first) / DAY + 1, size = days > WEEKLY_ABOVE ? 7 : 1, count = Math.ceil(days / size);
    const iso = time => new Date(time).toISOString().slice(0, 10);
    const bars = Array.from({ length: count }, (_, i) => {
      const end = last - (count - 1 - i) * size * DAY;
      return { from: iso(Math.max(first, end - (size - 1) * DAY)), to: iso(end), cost: 0, savings: 0 };
    });
    for (const { date, cost, savings } of series) {
      const bar = bars[count - 1 - Math.floor((last - Date.parse(date)) / DAY / size)];
      bar.cost += cost;
      bar.savings += savings;
    }
    return { size, bars };
  }

  // 1, 2, 5, 10, 20, 50 and so on, from the last one at or below "from" to the first at or above "to".
  function roundCounts(from, to) {
    const all = Array.from({ length: 10 }, (_, i) => [1, 2, 5].map(n => n * 10 ** i)).flat();
    return all.slice(all.findLastIndex(n => n <= from), all.findIndex(n => n >= to) + 1);
  }

  // The 95% lower bound at each number of checks if the pass rate stays the same. Evenly spaced on a log axis.
  function curve(rate, from, to, include = [], compared = 1, steps = 120) {
    const counts = Array.from({ length: steps + 1 }, (_, i) => Math.round(from * (to / from) ** (i / steps)));
    return [...new Set([...counts, ...include])].sort((a, b) => a - b)
      .map(checks => ({ checks, bound: engine().lowerBound(rate * checks, checks, compared) }));
  }

  // What the evidence for one workload means, and the sentence that says so.
  function outlook(item, limits) {
    const { threshold, minimum } = policy().check(limits), target = percent(threshold) + ' target';
    const { passed, checked, critical, compared } = item;
    if (critical) return { kind: 'critical', total: null,
      caption: plural(critical, 'critical failure') + ' in ' + plural(checked, 'check') + (critical === 1 ? ' blocks' : ' block') + ' this workload at any target, whatever the pass rate.' };
    if (!checked) {
      const best = policy().checksNeeded({ passed: 1, checked: 1 }, limits);
      return { kind: 'empty', total: null, caption: 'No answers have been checked yet'
        + (best === null ? '.' : '; if every answer passed, ' + plural(best + 1, 'check') + ' would be enough for the ' + target + '.') };
    }
    const rate = passed / checked, bound = engine().lowerBound(passed, checked, compared), needed = policy().checksNeeded(item, limits);
    const end = item.candidateCost >= item.cost ? ', but the other model would not cost less.' : engine().savesNothing(item, { minimum, threshold }) ? ', but redoing the failed answers would cost more than the switch saves.' : '.';
    if (needed === 0) return { kind: 'past', total: null, caption: passed.toLocaleString('en-US') + ' of ' + plural(checked, 'check')
      + ' passed, which supports a pass rate of at least ' + percent(bound, 1) + ' against the ' + target + end };
    if (needed === null) return { kind: 'never', total: null, caption: rate <= threshold
      ? 'The pass rate of ' + percent(rate, 1) + ' is no higher than the ' + target + ', so more checks at this rate would not help.'
      : 'The pass rate of ' + percent(rate, 1) + ' is so close to the ' + target + ' that even 100,000 checks would not be enough.' };
    return { kind: 'later', total: checked + needed, caption: bound >= threshold
      ? 'The evidence is already above the ' + target + ', and ' + plural(needed, 'more check') + ' would reach the minimum of ' + minimum + end
      : 'At the current pass rate of ' + percent(rate, 1) + ', about ' + plural(needed, 'more check') + ' (' + (checked + needed).toLocaleString('en-US') + ' in total) would clear the ' + target + end };
  }

  const line = (name, x1, y1, x2, y2) => make('line', { class: name, x1: px(x1), y1: px(y1), x2: px(x2), y2: px(y2) });
  const dot = (name, cx, cy, r = 5) => make('circle', { class: name, cx: px(cx), cy: px(cy), r });
  const text = (name, x, y, value, anchor = 'start') => make('text', { class: name, x: px(x), y: px(y), 'text-anchor': anchor }, value);
  const cross = (name, x, y) => make('g', {}, ...['chart-halo', name].flatMap(style => [line(style, x - 5, y - 5, x + 5, y + 5), line(style, x - 5, y + 5, x + 5, y - 5)]));
  const message = value => make('div', { class: 'chart chart-empty' }, make('p', {}, value));

  // Centre each label on x, but keep all of it between two edges. The labels must be in the page.
  // Every width is read before anything moves, so the browser lays the chart out once.
  function centre(labels) {
    const widths = labels.map(([label]) => label.getComputedTextLength());
    labels.forEach(([label, x, low, high], i) => label.setAttribute('x', px(clamp(x - widths[i] / 2, low, Math.max(low, high - widths[i])))));
  }

  // The same numbers as the chart, for screen readers.
  function table(caption, heads, rows) {
    return make('div', { class: 'chart-data' }, make('table', {}, make('caption', {}, caption),
      make('thead', {}, make('tr', {}, ...heads.map(head => make('th', { scope: 'col' }, head)))),
      make('tbody', {}, ...rows.map(([head, ...cells]) => make('tr', {}, make('th', { scope: 'row' }, head), ...cells.map(cell => make('td', {}, cell)))))));
  }

  // Set when Enter or a click picks a value, because the page then replaces the focused chart.
  let returnFocus = false;

  /**
   * A plot drawn at its real pixel width, so text keeps its size, with one readout for mouse,
   * touch and keyboard. It is a slider to assistive technology, which reads valuetext on each move.
   * draw(width) returns the svg children, the x of every value, the labels to centre, and point(i)
   * for the highlight.
   */
  function plot({ label, height, values, start, readout, draw, data, onpick, low }) {
    const tip = make('div', { class: 'chart-tip', hidden: '' });
    const node = make('div', { class: 'chart-plot' + (onpick ? ' can-pick' : ''), tabindex: 0, role: 'slider', 'aria-label': label,
      'aria-valuemin': values[0], 'aria-valuemax': values.at(-1), ...(onpick ? {} : { 'aria-readonly': 'true' }) });
    node.style.height = height + 'px';
    let drawn, cursor, width = 0, index = start, shown = false;

    function describe() {
      node.setAttribute('aria-valuenow', values[index]);
      node.setAttribute('aria-valuetext', readout(index).join(', '));
    }
    function show(next) {
      index = clamp(next, 0, values.length - 1);
      shown = true;
      describe();
      if (!drawn) return;
      const [strong, ...rest] = readout(index), x = drawn.xs[index];
      cursor.replaceChildren(...drawn.point(index));
      tip.replaceChildren(make('strong', {}, strong), ...rest.map(value => make('span', {}, value)));
      tip.hidden = false;
      const right = x + 14, room = width - tip.offsetWidth;
      tip.style.left = clamp(right <= room ? right : x - 14 - tip.offsetWidth, 0, Math.max(0, room)) + 'px';
      tip.style.top = (low ? drawn.bottom - tip.offsetHeight - 8 : drawn.top) + 'px';
    }
    function hide() {
      shown = false;
      tip.hidden = true;
      cursor?.replaceChildren();
    }
    function nearest(event) {
      const x = event.clientX - node.getBoundingClientRect().left;
      return drawn.xs.reduce((best, value, i) => Math.abs(value - x) < Math.abs(drawn.xs[best] - x) ? i : best, 0);
    }
    function pick() {
      returnFocus = true;
      setTimeout(() => { returnFocus = false; }, 500);
      onpick(index);
    }
    const point = event => { if (drawn) show(nearest(event)); };
    node.addEventListener('pointermove', point);
    node.addEventListener('pointerdown', point);
    // A finger leaves as soon as it lifts, so a touch readout stays until focus moves on.
    node.addEventListener('pointerleave', event => { if (event.pointerType !== 'touch') hide(); });
    node.addEventListener('focus', () => { if (node.matches(':focus-visible')) show(index); });
    node.addEventListener('blur', hide);
    node.addEventListener('click', event => { if (onpick && drawn) { show(nearest(event)); pick(); } });
    node.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const moves = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
        PageDown: index - 7, PageUp: index + 7, Home: 0, End: values.length - 1 };
      if (event.key in moves) show(moves[event.key]);
      else if (event.key === 'Escape' && shown) hide();
      else if (onpick && (event.key === 'Enter' || event.key === ' ')) pick();
      else return;
      event.preventDefault();
    });

    // The first call comes before the first paint. A chart that is replaced before then is never drawn,
    // and one that leaves the page reports a size of zero, which ends the observer.
    new ResizeObserver(([entry], observer) => {
      if (!node.isConnected) return observer.disconnect();
      const next = Math.floor(entry.contentRect.width);
      if (!next || next === width) return;
      const first = !width;
      width = next;
      drawn = draw(width);
      cursor = make('g', {});
      node.replaceChildren(make('svg', { width, height, 'aria-hidden': 'true' }, ...drawn.nodes, cursor), tip);
      centre(drawn.labels);
      // Formatting a long table is the slowest part, so it waits until a slider stops replacing charts.
      if (first) setTimeout(() => { if (node.isConnected) node.after(data()); }, 200);
      if (first && onpick && returnFocus && document.activeElement === document.body) {
        node.focus({ preventScroll: true });
        returnFocus = false;
      }
      if (shown) show(index);
    }).observe(node);
    describe();
    return node;
  }

  // Gridlines, value labels and baseline. Returns the scale and the left edge of the plot.
  function valueAxis(max, width, top, bottom) {
    const values = ticks(max), labels = values.length ? moneyLabels(values) : [];
    const left = Math.max(2, ...labels.map(label => label.length)) * 7.5 + 10, y = value => bottom - value / (max || 1) * (bottom - top);
    const nodes = values.flatMap((value, i) => [line('chart-grid', left, y(value), width, y(value)), text('', left - 8, y(value) + 4, labels[i], 'end')]);
    return { left, y, nodes: [...nodes, line('chart-base', left, bottom, width, bottom), text('', left - 8, bottom + 4, '$0', 'end')] };
  }

  // Quality from 50% to 100%. Percentages keep strokes and dots undistorted without measuring each row.
  function track(proof, limits) {
    const at = value => clamp((value - 0.5) / 0.5 * 100, 0, 100) + '%', { rate, bound } = proof, critical = proof.status === 'Critical failure';
    const across = (name, x1, x2, y1 = 16, y2 = y1) => make('line', { class: name, x1, x2, y1, y2 });
    const label = rate === null ? 'No checks yet, target ' + percent(limits.threshold)
      : percent(rate, 1) + ' passed, at least ' + percent(bound, 1) + ' supported, target ' + percent(limits.threshold) + (critical ? ', critical failure found' : '');
    const target = [across('track-gap', at(limits.threshold), at(limits.threshold), 3, 29), across('track-target', at(limits.threshold), at(limits.threshold), 3, 29)];
    const node = make('svg', { class: 'track tone-' + slug(proof.stage), role: 'img', 'aria-label': label }, make('title', {}, label));
    if (rate === null) {
      node.append(make('rect', { class: 'track-none', x: 0, y: 5, width: '100%', height: 22, rx: 4 }), make('text', { x: 10, y: 20.5 }, 'No checks yet'));
      return node;
    }
    node.append(across('track-base', '0%', '100%'), across('track-base', '0%', '0%', 12, 20), across('track-base', '100%', '100%', 12, 20));
    if (rate >= 0.5) node.append(across('track-span', at(bound), at(rate)));
    // A pointed end means the value continues below 50%.
    if (bound < 0.5) node.append(make('path', { class: 'track-off', d: 'M7 9L0 16L7 23' }));
    else node.append(across('track-span-end', at(bound), at(bound), 10, 22));
    node.append(...target);
    if (rate < 0.5) node.append(make('text', { x: 14, y: 20.5 }, percent(rate) + ' passed'));
    else if (critical) node.append(make('svg', { class: 'track-cross', x: at(rate), y: 16 }, cross('chart-cross', 0, 0)));
    else node.append(make('circle', { class: 'chart-dot', cx: at(rate), cy: 16, r: 5 }));
    return node;
  }

  function sweep(points, limits, { onpick } = {}) {
    if (!points.length) return message('No quality targets to compare.');
    const max = Math.max(...points.map(point => point.savings)), height = 248, top = 32, bottom = 212;
    const away = point => Math.abs(point.threshold - limits.threshold);
    const here = points.reduce((best, point, i) => away(point) < away(points[best]) ? i : best, 0);
    const qualify = n => n ? plural(n, 'workload') + (n === 1 ? ' qualifies' : ' qualify') : 'No workload qualifies';
    const now = points[here];

    function draw(width) {
      const { left, y, nodes } = valueAxis(max, width, top, bottom), band = (width - left) / points.length;
      const xs = points.map((_, i) => left + (i + 0.5) * band);
      // Savings change in steps as workloads stop qualifying. Each target owns one level step.
      const steps = points.map((point, i) => 'V' + px(y(point.savings)) + 'H' + px(left + (i + 1) * band)).join('');
      const label = text('chart-strong', xs[here], 16, (now.savings ? usd(now.savings) : 'No saving') + ' at the ' + percent(now.threshold) + ' target');
      const last = points.length - 1, end = text('', xs[last], bottom + 20, percent(points[last].threshold), 'start');
      const named = points.map((_, i) => i).filter(i => i === 0 || (Math.round(points[i].threshold * 100) % 5 === 0 && (last - i) * band > 34 && i * band > 34));
      const marked = max > 0 ? [line('chart-marker', xs[here], 24, xs[here], bottom), dot('chart-now', xs[here], y(now.savings)), label]
        : [text('', (left + width) / 2, (top + bottom) / 2, 'No workload qualifies at these targets', 'middle')];
      return { xs, top, bottom, nodes: [...nodes,
        make('path', { class: 'chart-area', d: 'M' + px(left) + ' ' + bottom + steps + 'V' + bottom + 'Z' }),
        make('path', { class: 'chart-saving', d: 'M' + px(left) + ' ' + steps.slice(1) }),
        ...marked, end,
        ...named.map(i => text('', xs[i], bottom + 20, percent(points[i].threshold), 'middle'))],
      labels: [...(max > 0 ? [[label, xs[here], left, width]] : []), [end, xs[last], 0, width]],
      point: i => [line('chart-cursor', xs[i], top, xs[i], bottom), dot('chart-now is-saving', xs[i], y(points[i].savings))] };
    }

    return make('div', { class: 'chart' }, plot({ label: 'Saving at each quality target', height, draw, start: here, low: true,
      values: points.map(point => Math.round(point.threshold * 1000) / 10), onpick: onpick && (i => onpick(points[i].threshold)),
      readout: i => [points[i].savings ? usd(points[i].savings) + ' saved' : 'No saving', 'At the ' + percent(points[i].threshold) + ' target', qualify(points[i].recommendations),
        ...(onpick ? [i === here ? 'Current target' : 'Select to use this target'] : [])],
      data: () => table('Saving at each quality target', ['Target', 'Saving', 'Workloads'],
        points.map(point => [percent(point.threshold), usd(point.savings), String(point.recommendations)])) }));
  }

  // A bar with a rounded data end and a square foot.
  function column(x, y, width, height) {
    const r = Math.min(4, width / 2, height);
    return `M${px(x)} ${px(y + height)}V${px(y + r)}Q${px(x)} ${px(y)} ${px(x + r)} ${px(y)}H${px(x + width - r)}Q${px(x + width)} ${px(y)} ${px(x + width)} ${px(y + r)}V${px(y + height)}Z`;
  }
  const block = (x, y, width, height) => `M${px(x)} ${px(y)}h${px(width)}v${px(height)}h${px(-width)}Z`;

  function daily(series) {
    if (!series.length) return message('No spend in this period.');
    const { size, bars } = periods(series), max = Math.max(...bars.map(bar => bar.cost)), height = 232, top = 12, bottom = 200;
    const years = bars[0].from.slice(0, 4) !== bars.at(-1).to.slice(0, 4);
    const date = value => day(value) + (years ? ' ' + value.slice(0, 4) : '');
    const name = bar => bar.from === bar.to ? date(bar.from) : date(bar.from) + ' to ' + date(bar.to);

    function draw(width) {
      const { left, y, nodes } = valueAxis(max, width, top, bottom);
      // Few bars stay together at the left instead of drifting apart.
      const band = Math.min(72, (width - left) / bars.length), thick = Math.min(24, band - Math.min(2, band * 0.3), Math.max(band * 0.72, 2));
      const xs = bars.map((_, i) => left + (i + 0.5) * band);
      let kept = '', saved = '';
      bars.forEach((bar, i) => {
        const x = xs[i] - thick / 2, split = y(bar.cost - Math.max(0, bar.savings)), end = y(bar.cost);
        if (bar.savings <= 0) { if (bar.cost) kept += column(x, end, thick, bottom - end); return; }
        saved += column(x, end, thick, Math.max(1, split - end - 2));
        if (bottom > split) kept += block(x, split, thick, bottom - split);
      });
      // Labels count back from the last bar, at the closest round spacing that fits.
      const every = (size === 7 ? [1, 2, 4, 8, 13, 26, 52] : [1, 2, 7, 14, 28, 56]).find(n => n * band >= 72) ?? bars.length;
      const labels = bars.map((_, i) => i).filter(i => (bars.length - 1 - i) % every === 0).map(i => [text('', xs[i], bottom + 20, day(bars[i].to)), xs[i], 0, width]);
      const single = bars.length === 1 ? [text('chart-strong', xs[0] + 24, bottom - 34, usd(bars[0].cost) + ' spent'), text('', xs[0] + 24, bottom - 14, usd(bars[0].savings) + ' could be saved')] : [];
      return { xs, top, labels, nodes: [...nodes, make('path', { class: 'chart-kept', d: kept }), make('path', { class: 'chart-saved', d: saved }), ...labels.map(([label]) => label), ...single],
        point: i => [make('rect', { class: 'chart-pick', x: px(xs[i] - thick / 2 - 3), y: px(y(bars[i].cost) - 3), width: px(thick + 6), height: px(bottom - y(bars[i].cost) + 3), rx: 5 })] };
    }

    const unit = size === 7 ? 'Weekly spend' : 'Daily spend';
    return make('div', { class: 'chart' },
      make('p', { class: 'chart-legend' }, make('span', { class: 'is-kept' }, 'Still needed'), make('span', { class: 'is-saved' }, 'Could be saved'),
        ...(size === 7 ? [make('span', { class: 'chart-unit' }, 'Each bar is one week')] : [])),
      plot({ label: unit, height, draw, start: bars.length - 1, values: bars.map((_, i) => i + 1),
        readout: i => bars[i].cost ? [usd(bars[i].cost) + ' spent', name(bars[i]), usd(bars[i].cost - bars[i].savings) + ' still needed', usd(bars[i].savings) + ' could be saved'] : ['No spend', name(bars[i])],
        data: () => table(unit, [size === 7 ? 'Week' : 'Day', 'Spent', 'Still needed', 'Could be saved'],
          bars.map(bar => [name(bar), usd(bar.cost), usd(bar.cost - bar.savings), usd(bar.savings)])) }));
  }

  function evidence(item, limits) {
    const { kind, total, caption } = outlook(item, limits), { threshold, minimum } = policy().check(limits), { checked } = item;
    const note = make('figcaption', {}, caption);
    if (!checked) return make('figure', { class: 'chart' }, message(kind === 'critical' ? 'Critical failure' : 'No checks yet'), note);

    const rate = item.passed / checked, bound = engine().lowerBound(item.passed, checked, item.compared);
    const counts = roundCounts(Math.min(10, checked), Math.max(total ?? 0, checked, minimum) * (kind === 'never' ? 8 : 2));
    const points = curve(rate, counts[0], counts.at(-1), [...counts, checked, ...(total ? [total] : [])], item.compared);
    const indexOf = checks => points.findIndex(point => point.checks === checks), today = indexOf(checked);
    const [floor, step] = [[0.8, 0.05], [0.6, 0.1], [0.4, 0.2], [0.2, 0.2]].find(([low]) => low <= Math.min(bound, threshold) - 0.03) ?? [0, 0.25];
    const top = total ? 66 : 46, bottom = top + 184, height = bottom + 46;
    const tone = { past: 'ready', later: 'promising', never: 'not-ready', critical: 'not-ready' }[kind];

    function draw(width) {
      const left = 44, right = width - 8, y = value => bottom - (value - floor) / (1 - floor) * (bottom - top);
      const x = checks => left + Math.log(checks / counts[0]) / Math.log(counts.at(-1) / counts[0]) * (right - left);
      const xs = points.map(point => x(point.checks));
      const path = list => list.filter(point => point.bound >= floor).map((point, i) => (i ? 'L' : 'M') + px(x(point.checks)) + ' ' + px(y(point.bound))).join('');
      const grid = Array.from({ length: Math.round((1 - floor) / step) + 1 }, (_, i) => floor + i * step);
      const decade = (right - left) / Math.log10(counts.at(-1) / counts[0]);
      const shownCounts = counts.filter(n => decade * 0.3 > 40 || /^10*$/.test(String(n)));
      const inside = checks => clamp(x(checks), left + 6, right - 12);
      // The two level lines keep their labels apart: the higher one is named above, the lower one below when space is short.
      const space = y(threshold) - y(rate), targetY = y(threshold) + (space > 0 && space < 24 ? 16 : -7), rateY = y(rate) + (space > 0 || space < -40 ? -7 : 16);
      const now = text('chart-strong', 0, total ? 38 : 16, 'Today, ' + plural(checked, 'check'));
      const later = total && text('chart-strong', 0, 16, 'Enough at ' + plural(total, 'check'));
      return { xs, top, bottom, nodes: [
        ...grid.flatMap((value, i) => [line(i ? 'chart-grid' : 'chart-base', left, y(value), right, y(value)), text('', left - 8, y(value) + 4, percent(value), 'end')]),
        ...shownCounts.map(n => text('', inside(n), bottom + 20, n < 1e4 ? n.toLocaleString('en-US') : n / 1000 + 'K', 'middle')),
        text('', (left + right) / 2, bottom + 40, 'Answers checked, log scale', 'middle'),
        line('chart-rate', left, y(rate), right, y(rate)), line('chart-target', left, y(threshold), right, y(threshold)),
        line('chart-marker', x(checked), total ? 46 : 24, x(checked), bottom),
        ...(total ? [line('chart-later', x(total), 24, x(total), bottom)] : []),
        make('path', { class: 'chart-bound', d: path(points.slice(0, today + 1)) }), make('path', { class: 'chart-bound is-ahead', d: path(points.slice(today)) }),
        text('', left + 6, rateY, 'Measured ' + percent(rate, 1)), text('', left + 6, targetY, 'Target ' + percent(threshold)),
        ...(total ? [dot('chart-open', x(total), y(points[indexOf(total)].bound))] : []),
        kind === 'critical' ? cross('chart-cross', x(checked), y(bound)) : dot('chart-dot', x(checked), y(bound)),
        now, ...(later ? [later] : [])],
      labels: [[now, x(checked), left, total ? x(total) - 8 : right], ...(later ? [[later, x(total), left, right]] : [])],
      point: i => [line('chart-cursor', xs[i], top, xs[i], bottom), ...(points[i].bound >= floor ? [dot('chart-dot', xs[i], y(points[i].bound), 4)] : [])] };
    }

    const listed = [...new Set([...counts, checked, ...(total ? [total] : [])])].sort((a, b) => a - b).map(indexOf);
    const mark = i => i === today ? 'today' : points[i].checks === total ? 'enough' : '';
    return make('figure', { class: 'chart tone-' + tone }, plot({ label: 'Lowest supported pass rate by number of checks', height, draw, start: today, low: true,
      values: points.map(point => point.checks),
      readout: i => ['At least ' + percent(points[i].bound, 1), 'supported by ' + plural(points[i].checks, 'check'), mark(i) === 'today' ? 'Measured today' : 'If ' + percent(rate, 1) + ' pass'],
      data: () => table('Lowest supported pass rate if ' + percent(rate, 1) + ' of checks pass. Target ' + percent(threshold) + '.', ['Checks', 'Supported rate'],
        listed.map(i => [points[i].checks.toLocaleString('en-US') + (mark(i) && ', ' + mark(i)), percent(points[i].bound, 1)])) }), note);
  }

  return { track, sweep, daily, evidence, ticks, moneyLabels, periods, roundCounts, curve, outlook };
})();
if (typeof module !== 'undefined') module.exports = InferCharts;
