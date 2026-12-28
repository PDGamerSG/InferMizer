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

  const reason = error => error.message;
  return { call, reason };
})();
