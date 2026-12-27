'use strict';

// One home or office can have billions of IPv6 addresses, but they share the first four groups.
function network(address = '') {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!plain.includes(':')) return plain;
  const [head, tail] = plain.toLowerCase().split('::'), first = head ? head.split(':') : [];
  const zeros = tail === undefined ? 0 : 8 - first.length - (tail ? tail.split(':').length : 0);
  return [...first, ...Array(Math.max(0, zeros)).fill('0'), ...(tail ? tail.split(':') : [])].slice(0, 4).map(part => part.replace(/^0+(?=.)/, '')).join(':');
}

const headers = ['x-forwarded-for', 'cf-connecting-ip'];

/**
 * The visitor's address. `header` is the one that the proxy in front sets itself: the last entry of
 * x-forwarded-for behind one proxy, or cf-connecting-ip behind Cloudflare. Without a proxy it must
 * stay empty, because a visitor can send any header.
 */
const visitor = (req, header) => (header && req.headers[header]?.split(',').at(-1).trim()) || req.socket.remoteAddress;

/** Count requests per network and in total. Both counts start again every minute. */
function limiter(most, perAddress, now = Date.now) {
  let minute = 0, total = 0, seen = new Map();
  return from => {
    const address = network(from);
    const current = Math.floor(now() / 60000);
    if (current !== minute) { minute = current; total = 0; seen = new Map(); }
    const count = (seen.get(address) ?? 0) + 1;
    if (total >= most || count > perAddress) return false;
    total++;
    seen.set(address, count);
    return true;
  };
}

module.exports = { limiter, network, visitor, headers };
