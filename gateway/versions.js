'use strict';

const { randomUUID } = require('node:crypto');

const { identity } = require('./config');

/**
 * The exact model that a provider names in its replies, for each configured model. A name such as
 * "small-latest" can point to another model from one day to the next. Then every earlier check is
 * about a model that is no longer in use. `changed(name, from, to)` runs when that happens.
 */
function versions(saved = [], models, changed, write = () => {}) {
  const seen = new Map(saved.filter(item => models.get(item.name)?.target === item.target).map(item => [item.name, { version: item.version, event: item.event, first: item.first }]));
  // The first name only says what already answered. It is no other model, so the identity stays.
  const target = name => { const known = seen.get(name); return identity(models.get(name), known?.first ? undefined : known?.version).target; };
  return {
    targets: (current, candidate) => target(current) + '\n' + target(candidate),
    /** Only for a reply that just arrived. An older one would look like a change back. */
    note(name, version) {
      const before = seen.get(name)?.version;
      if (!version || version === before) return false;
      const event = randomUUID();
      const known = { version, event, ...(!before && { first: true }) };
      write({ name, target: models.get(name).target, ...known });
      seen.set(name, known);
      if (before) changed(name, before, version);
      return true;
    },
    // A reply without a version proves nothing, so it stays current.
    current: (name, version) => !version || !seen.has(name) || seen.get(name).version === version,
    save: () => [...seen].map(([name, value]) => ({ name, target: models.get(name).target, ...value }))
  };
}

module.exports = { versions };
