// Replaces the names of people in a usage CSV by codes. Everything happens in the browser, and nothing is sent or stored.
const InferCodes = (() => {
  const usage = () => typeof InferUsage !== 'undefined' ? InferUsage : require('./usage');
  const engine = () => typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const type = 'infermizer-team-key', done = /^p-[0-9a-f]{16}$/, bytes = text => new TextEncoder().encode(text);

  // The team ID is part of every code, so a stray space or line break would change all of them.
  const usable = team => typeof team === 'string' && team && team === team.trim() && !/[\x00-\x1f\x7f]/.test(team);

  /** The text of a new key file for this team. */
  function newKey(team) {
    team = (team ?? '').trim();
    if (!usable(team)) throw Error('Enter the team ID in one line');
    const random = crypto.getRandomValues(new Uint8Array(32));
    const key = btoa(String.fromCharCode(...random)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    return JSON.stringify({ type, v: 1, team, key }, null, 2) + '\n';
  }

  /** Reads a key file. No message repeats what is in the file, because that can be the key. */
  function readKey(text) {
    let content;
    try { content = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* The next line says what is wrong. */ }
    if (content?.type !== type) throw Error('This is not a team key file, or a part of it is missing');
    if (content.v !== 1) throw Error('This team key file has a version that this page does not know');
    if (!usable(content.team)) throw Error('The team ID in this file is empty, or has spaces around it or a line break');
    if (typeof content.key !== 'string' || content.key.length < 32) throw Error('The key in this file is too short. It needs at least 32 characters. Use an uncut copy');
    return { team: content.team, key: content.key };
  }

  // The reader quotes both spellings when two rows are the same after folding. A quoted text can be or hold the name of a
  // person, so this page says it without them.
  function parse(text) {
    try { return usage().parse(text); } catch (error) {
      throw Error(error.message.replace(/^(Row \d+ — )“[\s\S]*/, '$1Two rows of one day are for the same person, task and current model, written in two ways. Add these two rows together'));
    }
  }

  /**
   * Gives a function from a label to its code. The code is made from the folded name, so capitals, spaces and wide letters
   * do not matter, also between files. server/store.js uses the name as one file spells it. With the same key and team,
   * this page and the server therefore give the same code only for a name that is already folded, and different codes for
   * other spellings. That is accepted, because the upload on the web is meant to take only codes, which the server keeps.
   */
  async function coder({ team, key }) {
    if (!globalThis.crypto?.subtle) throw Error('This browser cannot make codes at this address. Open the page with https');
    // The key is used as text, as the server does. It is not decoded first.
    const secret = await crypto.subtle.importKey('raw', bytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return async label => {
      if (done.test(label)) return label;
      const hash = new Uint8Array(await crypto.subtle.sign('HMAC', secret, bytes(team + '\n' + engine().fold(label))));
      return 'p-' + Array.from(hash.subarray(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
    };
  }

  // Changes only the second field. Everything else in the line stays as it was written, with its quotes and spaces.
  function swap(line, code) {
    const commas = [];
    for (let i = 0, quoted = false; commas.length < 2; i++) {
      if (line[i] === '"') quoted = !quoted;
      else if (line[i] === ',' && !quoted) commas.push(i);
    }
    return line.slice(0, commas[0] + 1) + code + line.slice(commas[1]);
  }

  /** The file with codes, the number of people, how many had a code before, and the private list of names and codes. */
  async function replace(text, key) {
    // The reader checks the file first. It also gives each person one spelling: the first one in the file, for the private list.
    const rows = parse(text), labels = [...new Set(rows.map(row => row.employee))], code = await coder(key);
    const found = new Map(await Promise.all(labels.map(async label => [label, await code(label)])));
    const parts = text.split(/(\r?\n)/); // Lines and line ends take turns. The first line names the columns.
    rows.forEach((row, i) => { parts[2 * i + 2] = swap(parts[2 * i + 2], found.get(row.employee)); });
    const file = parts.join('');
    let coded;
    try { coded = parse(file); } catch (error) {
      if (/8 MiB/.test(error.message)) throw Error('With codes this file would be larger than 8 MiB. Split it into two files');
      throw Error('This file holds one person by name and by code, and two of the rows do not fit together. ' + error.message);
    }
    return { file, rows: coded, people: new Set(found.values()).size, already: labels.filter(label => done.test(label)).length,
      list: [...found].filter(([label]) => !done.test(label)) };
  }

  const cell = value => /[",]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  /** The private list as a table. */
  const listFile = list => [['name', 'code'], ...list].map(row => row.map(cell).join(',') + '\r\n').join('');

  return { newKey, readKey, coder, replace, listFile };
})();
if (typeof module !== 'undefined') module.exports = InferCodes;
