// Opens the workspace with the team's stored data on a member's device, and with sample data for everybody else.
const InferTeamData = { async open(load, sample) {
  const $ = id => document.getElementById(id), foot = document.querySelector('.side-foot');
  try {
    const response = await fetch('api/usage', { cache: 'no-store' });
    if (response.status === 401) return sample();
    if (!response.ok) throw new Error((await response.json()).error);
    const rows = await response.json();
    foot.textContent = rows.length ? 'This page shows your team\'s stored data. It comes from the server. A file that you open here stays on this device.' : 'Your team has no data yet, so this is a sample. A file that you open here stays on this device. To store usage for the team, an admin imports it on the Team page.';
    if (rows.length) load(rows, 'Team data', false, 'People are shown as codes.');
    else sample();
  } catch (error) { sample(); $('problem').textContent = 'The team data could not be loaded, so this is a sample. ' + error.message + '.'; $('problem').hidden = false; }
} };
