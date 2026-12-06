'use strict';
const { UPDATE_WORKER_URL } = require('./app-update');

async function licenceRequest(fetch, route, body, server = UPDATE_WORKER_URL) {
  try {
    const response = await fetch(new URL(`/v1/licence/${route}`, server).toString(), {
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    return response.ok ? data : { code: response.status >= 500 ? 'offline' : data?.code || 'invalid_response',
      canTransfer: data?.canTransfer === true, transferAt: Number.isSafeInteger(data?.transferAt) ? data.transferAt : null };
  } catch {
    return { code: 'offline' };
  }
}

module.exports = { licenceRequest };
