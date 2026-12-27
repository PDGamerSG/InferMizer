// Requests to this site only, shared by the team pages.
const InferTeamAPI = (() => {
  async function call(path, body, type = 'application/json') {
    let response;
    try {
      response = await fetch('api/' + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': type }, body: type === 'application/json' ? JSON.stringify(body) : body });
    } catch { throw new Error('The server does not answer. Check your connection and try again'); }
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(value.error ?? 'The server could not do that'), { status: response.status });
    return value;
  }

  // The browser explains a failed passkey in technical words.
  function reason(error) {
    if (error.status) return error.message;
    if (error.name === 'NotAllowedError') return 'No passkey was used. Try again, or ask an owner for a new link';
    if (error.name === 'InvalidStateError') return 'This device has a passkey for you already. Sign in with it';
    if (['NotSupportedError', 'SecurityError', 'AbortError'].includes(error.name)) return 'This browser could not use a passkey here. Try another browser or device';
    return error.message;
  }
  return { call, reason };
})();
