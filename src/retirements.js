// Models that their vendor stops or replaces. A test of a model that ends next month is wasted,
// and a task on such a model needs a new one by a fixed day. The dates are copied from the
// vendors' own pages by hand, so the list names the day of reading and can be out of date.
const InferRetirements = (() => {
  const read = '2026-12-31', near = 90, stale = 60; // Days.
  const vendors = {
    openai: { name: 'OpenAI', source: 'https://developers.openai.com/api/docs/deprecations' },
    google: { name: 'Google', source: 'https://aistudio.google.com/docs/deprecations' }
  };

  // vendor, last day or "" if requests are already sent on, model IDs, suggested replacement, what happens
  const list = [
    ['openai', '2026-10-23', 'gpt-3.5-turbo gpt-3.5-turbo-0125', 'gpt-5.6-terra'],
    ['openai', '2026-10-23', 'gpt-4 gpt-4-0613 gpt-4-1106-preview gpt-4-turbo gpt-4-turbo-2024-04-09 gpt-4o-2024-05-13', 'gpt-5.6-sol'],
    ['openai', '2026-10-23', 'gpt-4.1-nano gpt-4.1-nano-2025-04-14', 'gpt-5.6-luna'],
    ['openai', '2026-10-23', 'o1 o1-2024-12-17 o3-mini o3-mini-2025-01-31', 'gpt-5.6-sol'],
    ['openai', '2026-10-23', 'o4-mini o4-mini-2025-04-16', 'gpt-5.6-terra'],
    ['openai', '2026-12-11', 'gpt-5 gpt-5-2025-08-07 gpt-5-pro gpt-5-pro-2025-10-06 o3 o3-2025-04-16 o3-pro o3-pro-2025-06-10', 'gpt-6.2-sol'],
    ['openai', '2026-12-11', 'gpt-5-mini gpt-5-mini-2025-08-07', 'gpt-6.1-terra'],
    ['openai', '2026-12-11', 'gpt-5-nano gpt-5-nano-2025-08-07', 'gpt-6-luna'],
    ['openai', '2027-01-14', 'gpt-4o gpt-4o-2024-08-06 gpt-4o-2024-11-20 gpt-4o-mini gpt-4o-mini-2024-07-18', 'gpt-6-luna'],
    ['openai', '2027-01-14', 'gpt-4.1 gpt-4.1-2025-04-14 gpt-4.1-mini gpt-4.1-mini-2025-04-14', 'gpt-6-luna'],
    ['openai', '2027-04-01', 'gpt-5.4-nano gpt-5.4-nano-2026-03-17', 'gpt-6-luna'],
    ['openai', '2027-04-01', 'gpt-5.1 gpt-5.1-2025-11-13 gpt-5.3-codex', 'gpt-6.2-sol'],
    ['google', '2026-06-01', 'gemini-2.0-flash gemini-2.0-flash-001', 'gemini-3.6-flash'],
    ['google', '2026-06-01', 'gemini-2.0-flash-lite gemini-2.0-flash-lite-001', 'gemini-3.1-flash-lite'],
    ['google', '2026-12-01', 'gemini-2.5-pro', 'gemini-3.8-flash', 'rerouted'],
    ['google', '2026-12-01', 'gemini-2.5-flash', 'gemini-3.5-flash-lite', 'rerouted'],
    ['google', '2026-12-15', 'gemini-4-argon', 'gemini-4-carbon', 'rerouted'],
    ['google', '', 'gemini-3.7-flash', 'gemini-3.8-flash', 'rerouted'],
    ['google', '', 'gemini-3.5-flash', 'gemini-3.6-flash', 'rerouted'],
    ['google', '2027-05-07', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'earliest']
  ];
  const models = new Map(list.flatMap(([vendor, date, ids, to, kind = 'ends']) => ids.split(' ').map(id => [id, { id, vendor, date, to, kind }])));

  // "openai/gpt-4.1" and a fine-tuned "ft:gpt-4.1:team::x" end together with gpt-4.1.
  function entry(model) {
    const name = String(model).trim().toLowerCase().replace(/^ft:([^:]+):.*$/, '$1');
    return models.get(name.slice(name.lastIndexOf('/') + 1));
  }

  const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  const long = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

  /**
   * What a team must know about one model, or null. `urgent` is true when the model is gone,
   * answers as another model, or ends within 90 days. `today` is a date such as "2026-12-31".
   */
  function notice(model, today) {
    const found = entry(model);
    if (!found) return null;
    const { date, to, kind } = found, { name, source } = vendors[found.vendor];
    const left = date ? days(today, date) : 0, past = left < 0 || !date, when = left === 0 ? 'today' : 'in ' + left + (left === 1 ? ' day' : ' days');
    const text = kind === 'rerouted'
      ? past || left === 0 ? name + ' sends requests for ' + model + ' to ' + to + (date ? ' since ' + long(date) : '') + '. Earlier checks say nothing about that model.'
        : name + ' sends requests for ' + model + ' to ' + to + ' from ' + long(date) + ', ' + when + '.'
      : past ? name + ' stopped ' + model + ' on ' + long(date) + '. It suggests ' + to + '.'
      : name + ' stops ' + model + (kind === 'earliest' ? ' on ' + long(date) + ' at the earliest' : ' on ' + long(date) + ', ' + when) + '. It suggests ' + to + '.';
    return { model, to, date, past, left, urgent: past || left <= near, source, text,
      note: 'Read on the page of ' + name + ' on ' + long(read) + '.' + (days(read, today) > stale ? ' This list may be out of date.' : '') };
  }

  return { notice, list, read };
})();
if (typeof module !== 'undefined') module.exports = InferRetirements;
