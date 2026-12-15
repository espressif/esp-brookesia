// A message-only worker for the local directory service. It does not intercept page requests.
// sendBeacon and keepalive share one 64 KiB budget, even when a delta is split into chunks.
self.addEventListener('message', (event) => {
  const [reply, receipt, previous] = event.ports;
  if (
    event.origin !== self.location.origin ||
    event.data?.type !== 'save-delta' ||
    !reply ||
    !receipt
  ) {
    return;
  }
  const { request, priorWaitMs } = event.data;
  event.waitUntil(
    save(request, previous, reply, priorWaitMs).then(({ result, nextReceipt }) => {
      // A following edit can already be waiting on this port even if the tab has closed.
      receipt.postMessage(nextReceipt);
      receipt.close();
      reply.postMessage({ type: 'result', result });
      reply.close();
    }),
  );
});

async function save(request, previous, reply, rawPriorWaitMs) {
  const waitMs =
    typeof rawPriorWaitMs === 'number' && Number.isFinite(rawPriorWaitMs) && rawPriorWaitMs > 0
      ? rawPriorWaitMs
      : 30000;
  // Without a predecessor, the caller's expectedRevision is the confirmed base.
  // With a predecessor, do not assume request.expectedRevision is still current until prior reports it.
  let knownRevision = previous ? undefined : request.expectedRevision;
  try {
    if (previous) {
      const prior = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Timed out waiting for prior save.')),
          waitMs,
        );
        previous.onmessage = ({ data }) => {
          clearTimeout(timer);
          resolve(data);
        };
      });
      if (prior.dirPath !== request.dirPath) throw new Error('Workspace changed during save.');
      if (prior.conflict) {
        return {
          result: prior.conflict,
          nextReceipt: {
            dirPath: request.dirPath,
            revision: undefined,
            conflict: prior.conflict,
          },
        };
      }
      if (!prior.revision) {
        const errMsg = prior.error || 'Previous save failed before confirming disk revision.';
        const failed = { status: 503, data: { ok: false, error: errMsg } };
        return {
          result: failed,
          nextReceipt: {
            dirPath: request.dirPath,
            revision: undefined,
            failed: true,
            error: errMsg,
          },
        };
      }
      knownRevision = prior.revision;
      request.expectedRevision = prior.revision;
    }

    try {
      reply.postMessage({ type: 'started' });
    } catch {
      // Tab may already be closed; continue persisting to disk.
    }

    const response = await fetch('/__studio_fs/save-delta', {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(25000),
    });
    const data = await response.json();
    const result = { status: response.status, data };
    if (response.status === 409) {
      return {
        result,
        nextReceipt: {
          dirPath: request.dirPath,
          revision: undefined,
          conflict: result,
        },
      };
    }
    if (response.ok && data?.ok && data?.revision) {
      return {
        result,
        nextReceipt: {
          dirPath: request.dirPath,
          revision: data.revision,
        },
      };
    }
    // Server returned an explicit non-409 rejection (no disk commit); knownRevision remains valid.
    return {
      result,
      nextReceipt: {
        dirPath: request.dirPath,
        revision: knownRevision,
      },
    };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    // Pre-fetch failure or transport/timeout error: disk revision is uncertain.
    // Never write back a potentially stale expectedRevision that would poison the chain with a false 409.
    return {
      result: { status: 503, data: { ok: false, error: errMsg } },
      nextReceipt: {
        dirPath: request.dirPath,
        revision: undefined,
        failed: true,
        error: errMsg,
      },
    };
  } finally {
    previous?.close();
  }
}
