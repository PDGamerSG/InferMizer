// Opens the workspace page with the team's stored data in place of the sample.
const InferTeamData = { async open(load) {
  const $ = id => document.getElementById(id);
  document.querySelector('.side-foot').textContent = 'This page shows your team\'s stored data. A file that you open here stays on this device.';
  try {
    const response = await fetch('api/usage', { cache: 'no-store' });
    if (response.status === 401) return location.replace('team.html');
    if (!response.ok) throw new Error((await response.json()).error);
    const rows = await response.json();
    if (rows.length) load(rows, 'Team data', false, 'People are shown as codes.');
    else { $('headline').textContent = 'No usage is stored yet'; $('subline').textContent = 'An admin can import a usage CSV on the team page.'; }
  } catch (error) { $('problem').textContent = 'The team data could not be loaded. ' + error.message + '.'; $('problem').hidden = false; }
} };
