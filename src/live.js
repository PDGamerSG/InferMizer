// The live gateway page. It reads the demo server every two seconds and sends the pressed buttons.
const InferLive = (() => {
  const ui = typeof InferUI !== 'undefined' ? InferUI : require('./ui');
  const { make, percent, plural } = ui;
  const target = 0.9;
  const tones = { Recommend: 'ready', 'More samples needed': 'promising', 'Needs review': 'promising' };
  const names = { promote: 'Promoted', advance: 'Moved up', complete: 'Completed', refuse: 'Refused', 'roll back': 'Rolled back' };

  // What one task card says and offers.
  function describe(item) {
    const { status, checked, passed, bound, route } = item;
    const evidence = checked ? passed.toLocaleString('en-US') + ' of ' + checked.toLocaleString('en-US') + ' answers passed. The evidence supports at least ' + percent(bound, 1) + '.'
      : 'No answers have been compared yet.';
    if (route) {
      return { evidence, badge: route.state === 'complete' ? 'Fully switched' : 'Switching', tone: 'ready', action: 'rollback', button: 'Take traffic back', note: route.note };
    }
    const ready = status === 'Recommend';
    return { evidence, badge: ready ? 'Ready to switch' : status, tone: tones[status] ?? 'not-ready', action: ready ? 'promote' : 'force', button: ready ? 'Start with 10%' : 'Start anyway',
      note: ready ? 'The lower bound is above 90%.' : 'The gateway refuses this switch unless a person gives a reason. Try it to see the guard.' };
  }

  function speed(stats) {
    if (!stats || stats.costChange === null || stats.change.median === null) return 'Speed and cost appear after the first answers.';
    const faster = stats.change.median < 0;
    return Math.abs(Math.round(stats.change.median)).toLocaleString('en-US') + ' ms' + (faster ? ' faster' : ' slower') + ' and ' +
      percent(Math.abs(stats.costChange)) + (stats.costChange < 0 ? ' cheaper' : ' dearer') + ' at the median.';
  }

  function ago(from, now) {
    const seconds = Math.max(0, Math.round((now - from) / 1000));
    if (seconds < 60) return seconds + ' s ago';
    const minutes = Math.round(seconds / 60);
    return minutes < 60 ? minutes + ' min ago' : Math.round(minutes / 60) + ' h ago';
  }

  // Points of the two lines, scaled to a chart that shows pass rates from 50% to 100%.
  function lines(trend, width, height) {
    const last = trend.at(-1)?.[0] ?? 1, first = trend[0]?.[0] ?? 0;
    const x = n => last === first ? width : (n - first) / (last - first) * width;
    const y = rate => (1 - Math.max(0, (rate - 0.5) / 0.5)) * height;
    const path = index => trend.map((point, i) => (i ? 'L' : 'M') + x(point[0]).toFixed(1) + ' ' + y(point[index]).toFixed(1)).join('');
    return { rate: path(1), bound: path(2), target: y(target) };
  }

  if (typeof document !== 'undefined') start();
  return { describe, speed, ago, lines };

  function start() {
    const $ = id => document.getElementById(id);
    const cards = new Map();
    let failures = 0, pending = false;

    function createCard(task) {
      const parts = { badge: make('span', { class: 'badge' }), evidence: make('p', { class: 'note small' }), speed: make('p', { class: 'note small' }),
        chart: make('svg', { viewBox: '0 0 300 90', role: 'img', preserveAspectRatio: 'none' }), split: make('div', { class: 'split', 'aria-hidden': 'true' }), share: make('p', { class: 'share' }),
        note: make('p', { class: 'note small' }), problem: make('p', { class: 'problem small', role: 'alert', hidden: '' }), button: make('button', { class: 'button', type: 'button', onclick: () => act(parts.action, task) }) };
      parts.moved = make('span');
      parts.split.append(parts.moved);
      parts.node = make('article', { class: 'panel task' },
        make('div', { class: 'panel-head' }, make('h3', { class: 'heading' }, task), parts.badge),
        make('div', { class: 'panel-body' }, parts.chart, make('p', { class: 'key small' }, make('span', { class: 'is-rate' }, 'Pass rate'), make('span', { class: 'is-bound' }, 'Supported by evidence'), make('span', { class: 'is-target' }, '90% target')),
          parts.evidence, parts.speed, parts.split, parts.share, parts.note, make('div', { class: 'task-foot' }, parts.problem, parts.button)));
      $('cards').append(parts.node);
      cards.set(task, parts);
      return parts;
    }

    function draw(item) {
      const parts = cards.get(item.task) ?? createCard(item.task), text = describe(item), path = lines(item.trend, 300, 90);
      parts.badge.className = 'badge ' + text.tone;
      parts.badge.textContent = text.badge;
      parts.evidence.textContent = text.evidence;
      parts.speed.textContent = 'Smaller model: ' + speed(item.speed);
      parts.chart.setAttribute('aria-label', text.evidence);
      parts.chart.replaceChildren(make('line', { class: 'line-target', x1: 0, x2: 300, y1: path.target, y2: path.target }), make('path', { class: 'line-rate', d: path.rate }), make('path', { class: 'line-bound', d: path.bound }));
      const share = item.route?.share ?? 0;
      parts.moved.style.width = share * 100 + '%';
      parts.share.textContent = share ? percent(share) + ' of requests go to the smaller model' : 'All requests go to the current model';
      parts.note.textContent = text.note;
      parts.action = text.action;
      parts.button.textContent = text.button;
      parts.button.classList.toggle('primary', text.action === 'promote');
    }

    function render(state) {
      for (const id of ['totals', 'tasks', 'failure', 'history', 'answers']) $(id).hidden = false;
      $('totals').replaceChildren(...[
        ['Requests answered', state.requests.toLocaleString('en-US'), state.failed ? plural(state.failed, 'request') + ' failed' : 'None failed'],
        ['Answers compared', state.compared.toLocaleString('en-US'), 'Users never wait for a copy'],
        ['Cost of the copies today', '$' + (state.spentMicros / 1e6).toFixed(3), 'Limited by a daily cap'],
        ['Rescued requests', state.fallbacks.toLocaleString('en-US'), 'The current model answered instead']
      ].map(([name, value, note]) => make('div', {}, make('dt', {}, name), make('dd', { class: 'figure' }, value), make('dd', {}, note))));
      state.tasks.forEach(draw);
      const live = state.tasks.some(item => item.route), broken = state.incident > 0;
      $('failureText').textContent = broken ? 'The smaller model is failing for another ' + plural(Math.ceil(state.incident / 1000), 'second') + '. Users still get answers, because the current model takes over.'
        : live ? 'Every call to the smaller model will fail. The gateway should notice and take the traffic back without help.' : 'Start a switch first. Then a failure has live traffic to affect.';
      $('break').textContent = broken ? 'Repair it now' : 'Break it for 3 minutes';
      $('break').disabled = !broken && !live;
      $('break').dataset.action = broken ? 'repair' : 'break';
      $('historyEmpty').hidden = state.log.length > 0;
      $('log').replaceChildren(...state.log.map(entry => make('li', {}, make('span', { class: 'badge ' + (entry.action === 'roll back' || entry.action === 'refuse' ? 'not-ready' : 'ready') }, names[entry.action] ?? entry.action),
        make('p', {}, make('strong', {}, entry.task), ' ' + (entry.action === 'refuse' ? '' : percent(entry.share) + '. ') + entry.reason),
        make('span', { class: 'note small' }, (entry.by === 'guard' ? 'Automatic, ' : 'By a visitor, ') + ago(Date.parse(entry.at), state.now)))));
    }

    async function refresh() {
      try {
        const response = await fetch('api/live/state', { cache: 'no-store' });
        if (!response.ok) throw new Error(response.status === 429 ? 'Too many requests. Updates continue in a minute.' : 'The demo server does not answer. Trying again.');
        render(await response.json());
        failures = 0;
        $('state').textContent = 'Live. Updated every 2 seconds while this page is open.';
      } catch (error) {
        failures++;
        $('state').textContent = error instanceof TypeError || error instanceof SyntaxError ? 'The demo server does not answer. Trying again.' : error.message;
      }
    }

    async function act(action, task) {
      if (pending) return;
      pending = true;
      const problem = cards.get(task)?.problem ?? $('problem');
      for (const node of [$('problem'), ...[...cards.values()].map(parts => parts.problem)]) node.hidden = true;
      try {
        // A task without enough evidence is first sent as a normal switch, so that the refusal is visible.
        const first = action === 'force' && !cards.get(task).refused ? 'promote' : action;
        const response = await fetch('api/live/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: first, task }) });
        const result = await response.json();
        if (action === 'force') cards.get(task).refused = first === 'promote' && !result.ok;
        if (!result.ok) {
          problem.textContent = result.error + '.' + (first === 'promote' && action === 'force' ? ' Press the button again to override the rule.' : '');
          problem.hidden = false;
        }
      } catch {
        problem.textContent = 'The demo server does not answer. Try again in a minute.';
        problem.hidden = false;
      } finally { pending = false; }
      await refresh();
    }

    $('break').addEventListener('click', () => act($('break').dataset.action));
    (async function loop() {
      if (!document.hidden) await refresh();
      setTimeout(loop, Math.min(30000, 2000 * 2 ** Math.min(failures, 4)));
    })();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  }
})();
if (typeof module !== 'undefined') module.exports = InferLive;
