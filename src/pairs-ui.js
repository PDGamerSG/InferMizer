// Page wiring for pairs.html: opens the file and passes its pairs to the views in pairs.js.
(() => {
  const { make, plural } = InferUI;
  const $ = id => document.getElementById(id);
  const megabytes = 64, limit = megabytes * 1024 * 1024;
  const explorer = InferPairs.explorer();
  $('answers').append(explorer.node);

  // Build everything that can fail before the page changes, so an error keeps the previous data.
  function load(pairs, label, sample) {
    const speed = InferPairs.speedView(pairs);
    explorer.update(pairs, { reset: true });
    $('speed').replaceChildren(speed);
    $('source').replaceChildren(make('strong', { class: sample ? 'is-sample' : '' }, label), ' ' + (sample ? 'Invented requests, answers, times and costs. Open your own file of up to ' + megabytes + ' MB, or drop it on this page. It stays on this device.'
      : plural(pairs.length, 'answer pair') + '. The file stays on this device.'));
    $('sample').hidden = sample;
    $('problem').hidden = true;
  }
  const loadSample = () => load(InferPairsSample.pairs(), 'Sample data', true);

  async function openFile(file) {
    if (!file) return;
    try {
      if (file.size > limit) throw new Error('The file is larger than ' + megabytes + ' MB');
      load(InferJudge.parsePairs(await file.text()), file.name, false);
    } catch (error) {
      $('problem').textContent = 'Could not open ' + file.name + '. ' + error.message + '. The previous data is still shown.';
      $('problem').hidden = false;
      $('problem').scrollIntoView({ block: 'nearest' });
    }
  }

  $('file').addEventListener('change', event => {
    const [file] = event.target.files;
    event.target.value = '';
    openFile(file);
  });
  $('sample').addEventListener('click', () => { loadSample(); $('file').focus(); });
  const hasFiles = event => event.dataTransfer?.types.includes('Files');
  addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    $('drop').hidden = false;
  });
  addEventListener('dragleave', event => { if (!event.relatedTarget) $('drop').hidden = true; });
  addEventListener('drop', event => {
    $('drop').hidden = true;
    if (!hasFiles(event)) return;
    event.preventDefault();
    openFile(event.dataTransfer.files[0]);
  });
  loadSample();
})();
