(async () => {
  const $ = id => document.getElementById(id), { call, reason } = InferTeamAPI;
  // The part after # is never sent to a server by itself, so the link stays out of logs.
  const link = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  const fail = error => { $('problem').textContent = reason(error) + '.'; $('problem').hidden = false; };

  async function create() {
    $('create').disabled = true;
    $('problem').hidden = true;
    try {
      const { options } = await call('join/options', { link });
      const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: options });
      await call('join', { link, response });
      location.replace('team.html');
    } catch (error) { fail(error); $('create').disabled = false; }
  }
  $('create').addEventListener('click', create);
  try {
    const { user, company } = await call('join/options', { link });
    $('title').textContent = 'Join ' + company;
    $('lead').textContent = 'You will sign in as ' + user + '. The link works once.';
    $('create').hidden = false;
  } catch (error) { $('lead').textContent = 'This link cannot be used.'; fail(error); }
})();
