(() => {
  const $ = id => document.getElementById(id);
  const { make, usd, percent, plural, slug } = InferUI;
  const limits = InferEngine.policy, target = percent(limits.threshold);
  const rate1 = value => percent(value, 1).replace('.0%', '%');
  // A bound just below the target must not round up to it.
  const least = value => rate1(value < limits.threshold ? Math.min(value, limits.threshold - 0.001) : value);
  const badge = (node, stage, text = stage) => { node.className = 'badge ' + slug(stage); node.textContent = text; };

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

  // Four sample workloads that end in four different ways.
  const { workloads, series } = InferEngine.analyze(InferSample.rows());
  const samples = ['Customer FAQs', 'Code documentation', 'Complex debugging', 'Policy questions']
    .map(task => workloads.find(item => item.task === task));

  function verdict(item, proof) {
    if (item.critical) return 'Keep ' + item.current + '. ' + (item.critical === 1 ? 'One critical failure blocks' : item.critical + ' critical failures block') + ' the switch, however high the pass rate.';
    if (proof.stage === 'Ready') return 'Start moving this task to ' + item.candidate + '. The evidence clears the target.';
    if (proof.stage === 'Promising') return 'Not yet. Check about ' + proof.needed + ' more answers at this pass rate to be sure.';
    return 'Keep ' + item.current + '. More checks at this pass rate would not change the result.';
  }

  function showSample(item, animate) {
    const proof = InferPolicy.evidence(item), possible = item.cost - item.candidateCost;
    for (const button of $('demoChoice').children) button.setAttribute('aria-pressed', button.textContent === item.task);
    $('demoTask').textContent = item.task;
    $('demoWho').textContent = item.employee + ', ' + item.team + '. ' + plural(item.requests, 'request') + ' in ' + plural(series.length, 'day') + '.';
    $('demoCurrent').replaceChildren(make('strong', {}, item.current), ' ' + usd(item.cost));
    $('demoSmaller').replaceChildren(make('strong', {}, item.candidate), ' ' + usd(item.candidateCost));
    $('demoChecks').textContent = item.passed + ' of ' + item.checked + ' answers passed, '
      + (item.critical ? plural(item.critical, 'critical failure') : 'no critical failures');
    const at = value => Math.max(0, (value - 0.5) * 200);
    $('demoSpan').className = 'range-span ' + slug(proof.stage);
    $('demoSpan').style.left = at(proof.bound) + '%';
    $('demoSpan').style.width = at(proof.rate) - at(proof.bound) + '%';
    $('demoDot').style.left = at(proof.rate) + '%';
    $('demoEvidence').textContent = rate1(proof.rate) + ' passed. With this many checks, the evidence supports at least ' + least(proof.bound) + '.';
    badge($('demoBadge'), proof.stage, item.critical ? 'Blocked' : proof.stage);
    $('demoVerdict').textContent = verdict(item, proof);
    drawCut($('demoCut'), possible / item.cost, { possible: proof.stage !== 'Ready', animate });
    if (proof.stage !== 'Promising') $('demoCut').querySelector('.cut-mark')?.remove();
    $('demoKept').textContent = usd(item.cost - item.savings) + ' still spent';
    $('demoSaved').textContent = item.savings ? usd(item.savings) + ' saved'
      : proof.stage === 'Promising' ? usd(possible) + ' possible, not proved' : 'No saving';
  }
  $('demoChoice').append(...samples.map(item => make('button', { type: 'button', onclick: () => showSample(item, true) }, item.task)));
  showSample(samples[0], false);

  // The lower bound against the number of checks. Drawn at its real width so the text stays readable.
  const most = Number($('checks').max);
  function boundChart(width, { checks, rate, bound, needed, stage }) {
    const height = 320, left = 44, right = width - 12, top = 28, bottom = height - 34;
    const x = n => left + n / most * (right - left), y = v => bottom - (Math.max(v, 0.5) - 0.5) * 2 * (bottom - top);
    const points = InferLanding.curve(rate, most).filter(p => p.bound >= 0.5);
    const line = part => part.map((p, i) => (i ? 'L' : 'M') + x(p.checks).toFixed(1) + ' ' + y(p.bound).toFixed(1)).join('');
    const from = needed === null ? Infinity : InferPolicy.checksNeeded({ passed: rate, checked: 1 }) + 1;
    const text = (px, py, anchor, words, name = '') => make('text', { x: px, y: py, 'text-anchor': anchor, class: name }, words);
    const goal = y(limits.threshold), level = y(rate), above = rate >= limits.threshold;
    // Keep the target's name clear of the end of the curve and of the measured line.
    const end = points.at(-1)?.bound ?? 0;
    const targetText = !above ? goal - 8 : end >= limits.threshold ? goal + 20 : rate >= 0.935 ? goal - 6 : y(end) + 20;
    const node = make('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img',
      'aria-label': 'At ' + checks + ' checks the evidence supports at least ' + least(bound) + '. '
        + (from <= most ? 'The task is ready from ' + from + ' checks.' : 'The line does not become ready within ' + most + ' checks.') });
    for (const value of [0.5, 0.6, 0.7, 0.8, 1]) node.append(
      make('line', { class: 'grid', x1: left, x2: right, y1: y(value), y2: y(value) }), text(left - 8, y(value) + 4, 'end', percent(value)));
    for (const n of width < 400 ? [0, 50, 100, most] : [0, 50, 100, 150, most]) node.append(text(x(n), height - 12, n === most ? 'end' : 'middle', n === most ? n + ' checks' : n));
    node.append(make('line', { class: 'goal', x1: left, x2: right, y1: goal, y2: goal }), text(left - 8, goal + 4, 'end', target, 'strong'),
      text(right, targetText, 'end', 'Target', 'strong'));
    if (rate >= 0.5) node.append(make('line', { class: 'measured', x1: left, x2: right, y1: level, y2: level }),
      text(right, level + (above ? -8 : 18), 'end', 'Measured ' + rate1(rate)));
    node.append(make('path', { class: 'curve ' + (from < Infinity ? 'promising' : slug(stage)), d: line(points.filter(p => p.checks <= from)) }),
      make('path', { class: 'curve ready', d: line(points.filter(p => p.checks >= from)) }));
    if (from <= most) node.append(make('line', { class: 'gate', x1: x(from), x2: x(from), y1: y(0.9), y2: bottom }),
      text(x(from) + (from > most / 2 ? -8 : 8), bottom - 10, from > most / 2 ? 'end' : 'start', 'Ready from ' + from + ' checks'));
    node.append(bound >= 0.5 ? make('circle', { class: 'here', cx: x(checks), cy: y(bound), r: 7 })
      : text(left + 8, bottom - 10, 'start', 'Your result is below 50%', 'strong'));

    const hair = make('line', { class: 'hair', y1: top, y2: bottom }), read = text(0, y(0.6) - 8, 'start', '', 'strong');
    const show = event => {
      const n = Math.max(1, Math.min(most, Math.round((event.offsetX - left) / (right - left) * most)));
      const px = x(n), flip = px > width / 2;
      hair.setAttribute('x1', px); hair.setAttribute('x2', px);
      read.setAttribute('x', px + (flip ? -8 : 8)); read.setAttribute('text-anchor', flip ? 'end' : 'start');
      read.textContent = plural(n, 'check') + ', at least ' + least(InferEngine.lowerBound(rate * n, n));
      node.append(hair, read);
    };
    node.addEventListener('pointermove', show);
    node.addEventListener('pointerleave', () => { hair.remove(); read.remove(); });
    return node;
  }

  function showProof() {
    const checks = Number($('checks').value), failures = Math.min(Number($('failures').value), checks), passed = checks - failures;
    // The control is about quality only, so the smaller model is taken to be cheaper.
    const proof = InferPolicy.evidence({ checked: checks, passed, critical: 0, cost: 1, candidateCost: 0 });
    $('checksValue').textContent = checks;
    $('failuresValue').textContent = failures;
    $('proofRate').textContent = rate1(proof.rate);
    $('proofBound').textContent = 'At least ' + least(proof.bound);
    badge($('proofBadge'), proof.stage);
    $('proofText').textContent = proof.stage === 'Ready' ? 'Even the low estimate is at or above ' + target + '. This task can start to move.'
      : proof.stage === 'Promising' ? 'Check about ' + plural(proof.needed, 'more answer') + ' at the same pass rate to be ready.'
      : 'The measured rate is not above the ' + target + ' target. More checks at this rate would not help.';
    const width = $('proofChart').clientWidth;
    if (width) $('proofChart').replaceChildren(boundChart(width, { checks, ...proof }));
  }
  $('proofForm').addEventListener('input', showProof);
  new ResizeObserver(showProof).observe($('proofChart'));
  showProof();

  function showSavings() {
    const fields = ['requests', 'priceCurrent', 'priceSmaller'].map($);
    for (const field of fields) field.setAttribute('aria-invalid', !field.value || !field.validity.valid);
    const share = Number($('share').value) / 100;
    const [requests, current, smaller] = fields.map(field => field.value && field.validity.valid ? field.valueAsNumber : NaN);
    const result = InferLanding.estimate({ requests, current, smaller, share });
    $('shareValue').textContent = percent(share);
    $('savingsLabel').textContent = !result ? 'Enter up to 100,000,000 requests and prices from $0 to $10,000.'
      : result.saving ? 'Possible saving on ' + usd(result.cost) + ' a month' : smaller >= current ? 'The smaller model does not cost less, so there is no saving' : 'Nothing to save yet';
    const total = result ? usd(result.saving) : '';
    $('savingsTotal').textContent = total;
    $('savingsTotal').classList.toggle('long', total.length > 9);
    drawCut($('savingsCut'), result && result.cost ? result.saving / result.cost : 0);
    $('savingsCut').hidden = !result;
    $('savingsKept').textContent = result ? usd(result.kept) + ' still spent' : '';
    $('savingsSaved').textContent = result ? usd(result.saving) + ' saved' : '';
  }
  $('savingsForm').addEventListener('input', showSavings);
  for (const id of ['proofForm', 'savingsForm']) $(id).addEventListener('submit', event => event.preventDefault());
  showSavings();
})();
