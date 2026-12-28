(async () => {
  const $ = id => document.getElementById(id), { call, reason } = InferTeamAPI;
  // The part after # is never sent to a server by itself, so the link stays out of logs.
  const link = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  const fail = error => { $('problem').textContent = reason(error) + '.'; $('problem').hidden = false; };

  $('open').addEventListener('click', async () => {
    $('open').disabled = true;
    $('problem').hidden = true;
    try { await call('join', { link }); location.replace('team.html'); } catch (error) { fail(error); $('open').disabled = false; }
  });
  try {
    const { user, company } = await call('invite', { link });
    $('title').textContent = 'Join ' + company;
    $('lead').textContent = 'You are ' + user + ' here. This link works once.';
    $('open').hidden = false;
  } catch (error) {
    // Somebody who opens a used link again on the same device is in already.
    if (await call('me').catch(() => null)) return location.replace('team.html');
    $('look').hidden = false;
    $('lead').textContent = 'This link cannot be used.';
    fail(error);
  }
})();
