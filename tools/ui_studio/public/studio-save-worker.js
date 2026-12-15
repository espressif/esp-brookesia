// A message-only worker for the local directory service. It does not intercept page requests.
// sendBeacon and keepalive share one 64 KiB budget, even when a delta is split into chunks.
self.addEventListener('message', (event) => {
  const [reply, receipt, previous] = event.ports;
  if (event.origin !== self.location.origin || event.data?.type !== 'save-delta' || !reply || !receipt) {
    return;
  }
  const { request } = event.data;
  event.waitUntil(
    save(request, previous).then((result) => {
      // A following edit can already be waiting on this port even if the tab has closed.
      receipt.postMessage({
        dirPath: request.dirPath,
        revision: result.data?.revision || request.expectedRevision,
        conflict: result.status === 409 ? result : undefined,
      });
      receipt.close();
      reply.postMessage(result);
      reply.close();
    }),
  );
});

async function save(request, previous) {
  try {
    if (previous) {
      const prior = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for prior save.')), 30000);
        previous.onmessage = ({ data }) => {
          clearTimeout(timer);
          resolve(data);
        };
      });
      if (prior.dirPath !== request.dirPath) throw new Error('Workspace changed during save.');
      if (prior.conflict) return prior.conflict;
      request.expectedRevision = prior.revision;
    }
    const response = await fetch('/__studio_fs/save-delta', {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(25000),
    });
    return { status: response.status, data: await response.json() };
  } catch (error) {
    return { status: 503, data: { ok: false, error: error.message } };
  } finally {
    previous?.close();
  }
}
