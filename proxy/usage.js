'use strict';

// The observation limit applies to a single event or JSON object, never to forwarding.
const LIMIT = 4 * 1024 * 1024;

function counts(response) {
  if (response?.status !== 'completed' || typeof response.model !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(response.model)) return;
  const usage = response.usage;
  const tokens = {
    inputTokens: usage?.input_tokens,
    cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
    outputTokens: usage?.output_tokens,
    reasoningTokens: usage?.output_tokens_details?.reasoning_tokens ?? 0
  };
  if (Object.values(tokens).some(n => !Number.isSafeInteger(n) || n < 0) ||
      tokens.cachedInputTokens > tokens.inputTokens ||
      tokens.reasoningTokens > tokens.outputTokens) return;
  return { model: response.model, ...tokens };
}

// Parse an independent copy of the data. Never emit model-generated text or request data.
function observer(streaming, emit) {
  const decoder = new TextDecoder();
  let buffer = '', pending = '', discard = false, done = false;

  function consume(frame) {
    if (done || discard || frame.length > LIMIT) return;
    if (streaming) {
      frame = frame.split('\n').filter(line => line.startsWith('data:'))
        .map(line => line.slice(5)).join('\n');
      if (!frame.includes('response.completed')) return;
    }
    let parsed;
    try { parsed = JSON.parse(frame); } catch { return; }
    if (streaming && parsed?.type !== 'response.completed') return;
    const usage = counts(streaming ? parsed.response : parsed);
    if (usage) {
      done = true;
      emit(usage);
    }
  }

  return {
    push(chunk) {
      if (done || (!streaming && discard)) return;
      const data = decoder.decode(chunk, { stream: true });
      if (streaming) {
        // Preserve a trailing partial delimiter without repeatedly splitting a large frame.
        const frames = (pending + data).split(/\r?\n\r?\n/);
        const tail = frames.pop();
        for (const frame of frames) {
          consume(buffer + frame);
          buffer = '';
          discard = false;
        }
        pending = tail.match(/[\r\n]{1,3}$/)?.[0] || '';
        buffer += tail.slice(0, tail.length - pending.length);
      } else {
        buffer += data;
      }
      if (buffer.length > LIMIT || discard) {
        discard = true;
        buffer = '';
      }
    },
    end() { consume(buffer + pending + decoder.decode()); }
  };
}

module.exports = { observer };
