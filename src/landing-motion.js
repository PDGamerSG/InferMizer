// Motion for the landing page. The page is complete without this file: it only adds movement,
// and with "reduce motion" it shows each state at once.
(() => {
  const $ = id => document.getElementById(id), { percent } = InferUI;
  const small = innerWidth < 900, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  gsap.registerPlugin(ScrollTrigger);
  gsap.defaults({ ease: 'power3.out', duration: still ? 0 : .9 });

  if (!still) {
    const lenis = new Lenis({ autoRaf: false, anchors: { offset: -72 }, lerp: .12 });
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add(time => lenis.raf(time * 1000));
    gsap.ticker.lagSmoothing(0);
  }

  const shrink = self => $('bar').classList.toggle('is-small', self.scroll() > 60);
  ScrollTrigger.create({ start: 0, end: 'max', onUpdate: shrink, onRefresh: shrink });

  // Hero: the glass is whole at first, then a cut opens and the headline goes from wide to narrow.
  const glass = InferGlass.start($('glass'), { still, cut: small ? .92 : .81, rise: small ? .1 : .34 });
  const opening = { Ready: 1, Promising: .3 };
  const open = (stage, extra) => {
    if (!glass) return;
    if (still) { glass.open = opening[stage] ?? 0; glass.draw(); return; }
    gsap.to(glass, { open: opening[stage] ?? 0, duration: 1.4, ease: 'expo.out', overwrite: 'auto', ...extra });
  };
  if (glass && !still) open('Ready', { delay: .35, duration: 2, ease: 'expo.inOut' });
  $('demoChoice').addEventListener('sample', event => open(event.detail));
  if (!still) {
    const widen = (selector, delay) => gsap.from(selector, { fontStretch: '100%', duration: 1.6, delay, ease: 'expo.inOut' });
    widen('.hero-title .wide', .2);
    widen('.hero-title .narrow', .3);
    gsap.from('.hero-copy > :not(h1)', { opacity: 0, y: 14, stagger: .08, delay: .7 });
    if (glass) gsap.to(glass, { rise: .75, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });
  }

  // How it works: one scene follows the step that is being read.
  const scene = InferScene.start($('scene')), steps = [...$('storySteps').children];
  const words = [
    [InferScene.total + ' requests, one task', 'Each dot is a request that your current model answered.'],
    [InferScene.checked + ' answers checked', InferScene.passed + ' passed and ' + (InferScene.checked - InferScene.passed) + ' failed. None was a serious mistake.'],
    ['At least ' + percent(InferScene.bound, 1) + ' is supported', 'The evidence passes the ' + percent(InferEngine.policy.threshold) + ' target after ' + InferScene.readyFrom + ' checks.'],
    ['', 'Blue requests go to the smaller model.']
  ];
  const { shares } = InferScene;
  const say = (title, note) => { $('sceneTitle').textContent = title; $('sceneNote').textContent = note; };
  function share(value) {
    gsap.to(scene.state, { share: value, duration: still ? 0 : .7, onUpdate: scene.draw, onComplete: scene.draw });
    say(percent(value) + ' of requests moved', words[3][1]);
  }
  let current = -1;
  function show(index) {
    if (index === current) return;
    current = index;
    steps.forEach((step, i) => step.classList.toggle('is-current', i === index));
    gsap.to(scene.state, { at: index + 1, duration: still ? 0 : 1.1, ease: 'power2.inOut', overwrite: 'auto', onUpdate: scene.draw, onComplete: scene.draw });
    if (index === 3) share(shares[0]); else say(...words[index]);
  }
  const line = small ? '80%' : '62%';
  steps.forEach((step, i) => ScrollTrigger.create({ trigger: step, start: 'top ' + line, end: 'bottom ' + line, onToggle: self => { if (self.isActive) show(i); } }));
  let moved = 0;
  ScrollTrigger.create({ trigger: steps[3], start: 'top 45%', end: 'bottom 72%', onUpdate: ({ progress }) => {
    const next = Math.min(3, Math.floor(progress * 4));
    if (current === 3 && next !== moved) share(shares[moved = next]);
  } });
  show(0);

  // The footer repeats the light, and the name goes from a big model to a small one.
  const end = InferGlass.start($('glassEnd'), { still, cut: small ? .86 : .41, rise: small ? -.12 : .1 }), mark = $('wordmark');
  const letters = [...mark.textContent].map(letter => {
    const node = document.createElement('span');
    node.textContent = letter;
    return node;
  });
  mark.replaceChildren(...letters);
  const near = Object.fromEntries(letters.map((_, i) => [i, 0])); // Not an array, because GSAP would read it as a list of targets.
  let progress = 0;
  const stretch = () => letters.forEach((node, i) => {
    const place = i / (letters.length - 1), wide = 125 - 50 * place * progress;
    node.style.fontStretch = Math.min(125, wide + near[i] * 50).toFixed(1) + '%';
  });
  if (still) { progress = 1; stretch(); return; }
  if (end) gsap.to(end, { open: 1, ease: 'none', scrollTrigger: { trigger: '.closing', start: 'top 60%', end: 'bottom bottom', scrub: 1 } });
  ScrollTrigger.create({ trigger: mark, start: 'top bottom', end: 'bottom bottom', scrub: true, onUpdate: self => { progress = self.progress; stretch(); } });
  stretch();
  mark.addEventListener('pointermove', event => {
    letters.forEach((node, i) => {
      const box = node.getBoundingClientRect(), distance = Math.abs(event.clientX - box.left - box.width / 2) / innerWidth;
      gsap.to(near, { [i]: Math.max(0, 1 - distance * 5), duration: .5, overwrite: 'auto', onUpdate: stretch });
    });
  });
  mark.addEventListener('pointerleave', () => letters.forEach((_, i) => gsap.to(near, { [i]: 0, duration: .8, overwrite: 'auto', onUpdate: stretch })));

  // Fonts change the height of the text above, so measure again when they are ready.
  document.fonts.ready.then(() => ScrollTrigger.refresh());
})();
