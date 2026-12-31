'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page() {
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8'), html = read('start.html'), ids = new Map(), saved = [];
  let focused = '';
  const node = id => ({ id, children: [], textContent: '', value: '', events: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(name, fn) { this.events[name] = fn; }, focus() { focused = id; }, click() {}, after() {},
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    get text() { return this.textContent + this.children.map(item => item.text ?? item).join(' '); } });
  for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) ids.set(id, Object.assign(node(id), { name: id }));
  const get = id => { assert.ok(ids.has(id), 'no element ' + id); return ids.get(id); };
  const context = vm.createContext({ document: { getElementById: get, createElement: () => node('') }, addEventListener() {}, TextEncoder, URLSearchParams, setTimeout() {},
    Blob: class { constructor(parts) { saved.push(parts.join('')); } }, URL: { createObjectURL() {}, revokeObjectURL() {} } });
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  return { get, saved, focused: () => focused, choose: choice => get('choices').events.click({ target: { dataset: { choice } } }),
    enter: values => { for (const [id, value] of Object.entries(values)) get(id).value = value; return get('typed').events.submit({ preventDefault() {} }); },
    open: (id, text) => get(id).events.change({ target: { files: [{ size: text.length, text: async () => text }] } }) };
}
module.exports = page;
