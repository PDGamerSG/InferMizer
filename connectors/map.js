'use strict';

const { Stop } = require('./client');
const { money } = require('./money');

const kinds = ['input', 'output', 'cachedInput', 'cacheWrite', 'cacheWriteLong'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const entries = (value, name) => {
  if (value === undefined) return [];
  if (!object(value)) throw new Stop('Map: "' + name + '" must be an object');
  return Object.entries(value);
};

function only(value, allowed, name) {
  if (!object(value)) throw new Stop('Map: ' + name + ' must be an object');
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  if (extra !== undefined) throw new Stop('Map: unknown field "' + extra + '" in ' + name);
}

/** The importer's rule for labels. */
const usable = label => typeof label === 'string' && label === label.trim() && label.length >= 1 && label.length <= 80 && !/^[=+@-]|[\x00-\x1f\x7f]/.test(label);

/** Check the map file and turn prices into picodollars per token. */
function readMap(value) {
  only(value, ['tasks', 'candidates', 'prices'], 'the file');
  const tasks = new Map(), prices = new Map(), candidates = new Map();
  for (const [id, entry] of entries(value.tasks, 'tasks')) {
    only(entry, ['task', 'team'], 'tasks "' + id + '"');
    if (!usable(entry.task) || !usable(entry.team)) throw new Stop('Map: tasks "' + id + '" needs a task and a team of 1 to 80 characters');
    tasks.set(id, { task: entry.task, team: entry.team });
  }
  for (const [model, entry] of entries(value.prices, 'prices')) {
    only(entry, kinds, 'prices "' + model + '"');
    if (entry.input === undefined || entry.output === undefined) throw new Stop('Map: prices "' + model + '" needs input and output');
    const price = {};
    for (const [kind, amount] of Object.entries(entry)) {
      if (typeof amount !== 'number' || !(amount >= 0 && amount <= 1e5)) throw new Stop('Map: prices "' + model + '" needs USD per million tokens');
      price[kind] = money(amount) / 1000000n;
    }
    prices.set(model, price);
  }
  for (const [current, candidate] of entries(value.candidates, 'candidates')) {
    if (!usable(candidate) || candidate === current) throw new Stop('Map: candidates "' + current + '" needs another model');
    if (!prices.has(candidate)) throw new Stop('Map: add a price for the candidate "' + candidate + '"');
    candidates.set(current, candidate);
  }
  return { tasks, prices, candidates };
}

module.exports = { readMap, usable, kinds };
