'use strict';

const { randomUUID } = require('node:crypto');

const keep = 30, most = 2000; // Days of history, and the largest number of rows.

/**
 * The estimated saving in USD micros: the average price of the old model's answers, minus the
 * real cost. It is unknown until both models have 20 answers with a price.
 */
const saving = (own, old) => own.priced >= 20 && old?.priced >= 20 ? Math.round(old.costMicros / old.priced * own.priced - own.costMicros) : null;

/**
 * What live answers really cost, for each task, requested model and model that answered. `quote` names
 * the prices behind a pair of models. The team storage reads the model versions from `targets`.
 */
function costs(saved = [], targets, quote = () => undefined, write) {
  const name = row => JSON.stringify([row.task, row.asked, row.served]);
  const rows = new Map(saved.filter(row => row.targets === targets(row.asked, row.served) && row.prices === quote(row.asked, row.served)).map(row => [name(row), row]));

  function stamp(row) {
    if (!write) return;
    const event = randomUUID();
    write(row, event);
    row.event = event;
  }

  function add({ task, asked, served, costMicros, date }) {
    const key = name({ task, asked, served });
    if (!rows.has(key)) {
      if (rows.size >= most) rows.delete(rows.keys().next().value);
      rows.set(key, { task, asked, served, targets: targets(asked, served), prices: quote(asked, served), days: {} });
    }
    stamp(rows.get(key));
    const { days } = rows.get(key), day = days[date] ??= { requests: 0, priced: 0, costMicros: 0 };
    day.requests++;
    if (costMicros !== null) { day.priced++; day.costMicros += costMicros; }
    for (const old of Object.keys(days).sort().slice(0, -keep)) delete days[old];
  }

  /**
   * A candidate's call that broke off or timed out. The provider can still charge for it, and the
   * current model answers the request again. The charge is unknown, so it counts as an average one.
   */
  function lost({ task, asked, served, date }) {
    const row = rows.get(name({ task, asked, served })), { priced, costMicros } = total(row);
    if (!priced) return;
    stamp(row);
    const day = row.days[date] ??= { requests: 0, priced: 0, costMicros: 0 };
    day.costMicros += Math.round(costMicros / priced);
  }

  const total = row => Object.values(row?.days ?? {}).reduce((sum, day) =>
    ({ requests: sum.requests + day.requests, priced: sum.priced + day.priced, costMicros: sum.costMicros + day.costMicros }), { requests: 0, priced: 0, costMicros: 0 });

  function list() {
    return [...rows.values()].map(row => {
      const own = total(row), old = total(rows.get(name({ ...row, served: row.asked })));
      return { task: row.task, asked: row.asked, served: row.served, ...own,
        ...(row.served !== row.asked && { savingMicros: saving(own, old) }) };
    });
  }
  function measured({ task, current, candidate }) {
    const lookup = served => total(rows.get(name({ task, asked: current, served })));
    return saving(lookup(candidate), lookup(current));
  }
  function forget(model) {
    for (const [key, row] of rows) if (row.asked === model || row.served === model) rows.delete(key);
  }
  return { add, lost, forget, list, saving: measured, save: () => [...rows.values()] };
}

module.exports = { costs, saving };
