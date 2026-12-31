'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Runs the page without a browser. `raw` gives an element as it is. `get` and `choose` act as a person would:
// they stop reading before they look at the decision, and read on before they choose again.
function page({ today } = {}) {
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8'), html = read('start.html'), ids = new Map(), saved = [], windowEvents = {};
  let focused = '';
  const node = id => ({ id, children: [], textContent: '', value: '', events: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(name, fn) { this.events[name] = fn; }, focus() { focused = id; }, click() {}, after() {},
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    get text() { return this.textContent + this.children.map(item => item.text ?? item).join(' '); } });
  for (const [tag, id] of html.matchAll(/<[^>]* id="([^"]+)"[^>]*>/g)) ids.set(id, Object.assign(node(id), { name: id, hidden: / hidden[ >]/.test(tag) }));
  const raw = id => { assert.ok(ids.has(id), 'no element ' + id); return ids.get(id); };
  const get = id => { if (['decision', 'next'].includes(id) && !raw('stop').hidden) raw('stop').events.click(); return raw(id); };
  const context = vm.createContext({ document: { getElementById: raw, createElement: () => node('') }, addEventListener(name, fn) { windowEvents[name] = fn; }, TextEncoder, URLSearchParams, setTimeout() {},
    Blob: class { constructor(parts) { saved.push(parts.join('')); } }, URL: { createObjectURL() {}, revokeObjectURL() {} } });
  if (today) vm.runInContext(`{ const Real = Date; let now = Real.parse('${today}T12:00:00'); globalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }; globalThis.setToday = day => { now = Real.parse(day + 'T12:00:00'); }; }`, context);
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  return { confirm: answer => { context.confirm = answer; }, get, raw, saved, windowEvents, setToday: day => context.setToday(day), focused: () => focused,
    choose: choice => { if (!raw('more').hidden) raw('more').events.click(); raw('choices').events.click({ target: { dataset: { choice } } }); },
    enter: values => { for (const [id, value] of Object.entries(values)) raw(id).value = value; return raw('typed').events.submit({ preventDefault() {} }); },
    open: (id, text) => raw(id).events.change({ target: { files: [{ size: text.length, text: async () => text }] } }) };
}
module.exports = page;
