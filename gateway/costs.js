'use strict';

const keep = 30, most = 2000; // Days of history, and the largest number of rows.

/** What live answers really cost, for each task, requested model and model that answered. */
function costs(saved = [], targets) {
  const name = row => JSON.stringify([row.task, row.asked, row.served]);
  const rows = new Map(saved.filter(row => row.targets === targets(row.asked, row.served)).map(row => [name(row), row]));

  function add({ task, asked, served, costMicros, date }) {
    const key = name({ task, asked, served });
    if (!rows.has(key)) {
      if (rows.size >= most) rows.delete(rows.keys().next().value);
      rows.set(key, { task, asked, served, targets: targets(asked, served), days: {} });
    }
    const { days } = rows.get(key), day = days[date] ??= { requests: 0, priced: 0, costMicros: 0 };
    day.requests++;
    if (costMicros !== null) { day.priced++; day.costMicros += costMicros; }
    for (const old of Object.keys(days).sort().slice(0, -keep)) delete days[old];
  }

  const total = row => Object.values(row?.days ?? {}).reduce((sum, day) =>
    ({ requests: sum.requests + day.requests, priced: sum.priced + day.priced, costMicros: sum.costMicros + day.costMicros }), { requests: 0, priced: 0, costMicros: 0 });

  // The saving compares the average price of one answer. It is unknown until both models have answered 20 times.
  function list() {
    return [...rows.values()].map(row => {
      const own = total(row), old = total(rows.get(name({ ...row, served: row.asked })));
      const known = row.served !== row.asked && own.priced >= 20 && old.priced >= 20;
      return { task: row.task, asked: row.asked, served: row.served, ...own,
        ...(row.served !== row.asked && { savingMicros: known ? Math.round(old.costMicros / old.priced * own.priced - own.costMicros) : null }) };
    });
  }
  return { add, list, save: () => [...rows.values()] };
}

module.exports = { costs };
