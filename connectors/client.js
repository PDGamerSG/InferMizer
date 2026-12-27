'use strict';

/** A problem that the person who runs the command can fix. Its message never holds a key or vendor text. */
class Stop extends Error {}

/** HTTP 410: a page cursor is too old, so the pages must be read again from the start. */
class Expired extends Error {}

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

const hints = {
  400: 'The vendor refused the request. Check the dates and whether your plan includes this report',
  401: 'The key was refused',
  403: 'The key may not read usage. Give it read access to usage and cost',
  404: 'The report was not found. Check the address and your plan'
};

// Seconds, or a date. An unreadable value counts as missing.
function retryAfter(value, now) {
  if (!value) return null;
  const milliseconds = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : null;
}

/**
 * GET requests to one address with one key. Limits and server faults are tried again, others
 * stop at once. `refused` tells the caller which status ended the request.
 */
function client({ base, headers, attempts = 6, longest = 120e3, timeout = 60e3, sleep = wait, now = Date.now }) {
  return async function get(path, parameters = []) {
    const url = base + path + '?' + new URLSearchParams(parameters);
    for (let attempt = 1; ; attempt++) {
      let response, reason;
      try {
        // A redirect could carry the key to another address, so it counts as a failure.
        response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(timeout) });
        if (response.ok) return await response.json();
        reason = 'HTTP ' + response.status;
      } catch (error) {
        if (error instanceof SyntaxError) throw new Stop('The reply is not JSON. Check the address');
        response = undefined;
        reason = error.name === 'TimeoutError' ? 'no reply in time' : 'no connection';
      }
      const status = response?.status;
      await response?.body?.cancel().catch(() => {});
      if (status === 410) throw new Expired();
      if (status && status !== 429 && status < 500) {
        throw Object.assign(new Stop((hints[status] ?? 'The vendor refused the request') + ' (HTTP ' + status + ')'), { refused: status });
      }
      if (attempt === attempts) throw new Stop('The vendor did not answer after ' + attempts + ' attempts: ' + reason);
      const pause = retryAfter(response?.headers.get('retry-after'), now()) ?? 1000 * 2 ** (attempt - 1);
      if (pause > longest) throw new Stop('The vendor asks to wait ' + Math.ceil(pause / 60e3) + ' minutes. Try again later');
      await sleep(pause);
    }
  };
}

/** Read every page of one report. An expired cursor discards the pages that were read. */
async function pages(get, path, parameters, most = 10000) {
  for (let start = 1; ; start++) {
    const result = [], seen = new Set();
    try {
      for (let cursor; ;) {
        const page = await get(path, cursor ? [...parameters, ['page', cursor]] : parameters);
        if (!Array.isArray(page?.data)) throw new Stop('The reply has an unknown form');
        result.push(page);
        if (!page.has_more) return result;
        cursor = page.next_page;
        if (typeof cursor !== 'string' || !cursor || seen.has(cursor) || result.length >= most) throw new Stop('The vendor returned a page cursor that does not move forward');
        seen.add(cursor);
      }
    } catch (error) {
      if (!(error instanceof Expired)) throw error;
      if (start === 3) throw new Stop('The report changed while it was read, three times. Try again later');
    }
  }
}

module.exports = { client, pages, Stop, Expired };
