import * as fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

const { lockPath, dev, ino, ownerToken, intervalMs, staleMs, status } = workerData;

function markLost() {
  Atomics.store(status, 0, -1);
  Atomics.notify(status, 0);
}

function sameFile(stat) {
  return stat.dev === dev && stat.ino === ino;
}

function renew() {
  if (!sameFile(fs.lstatSync(lockPath, { bigint: true }))) return false;

  // Pin the file across verification and renewal. A path replacement must
  // never let an old heartbeat touch the next owner's lock.
  const fd = fs.openSync(lockPath, 'r+');
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (
      !sameFile(stat) ||
      fs.readFileSync(fd, 'utf8').trim() !== ownerToken ||
      Date.now() - Number(stat.mtimeMs) >= staleMs
    ) {
      return false;
    }
    const now = new Date();
    fs.futimesSync(fd, now, now);
    return sameFile(fs.lstatSync(lockPath, { bigint: true }));
  } finally {
    fs.closeSync(fd);
  }
}

function pulse(checkpoint = false) {
  try {
    if (Atomics.load(status, 0) >= 0 && renew()) {
      if (checkpoint) {
        Atomics.compareExchange(status, 0, 0, 1);
        Atomics.notify(status, 0);
      }
      return;
    }
  } catch {
    // A failed read or renewal is also a lost lease.
  }
  markLost();
  clearInterval(timer);
  parentPort.close();
}

// Keep the Worker alive and renewing independently of the blocked build thread.
const timer = setInterval(pulse, intervalMs);
parentPort.on('message', () => pulse(true));
process.once('exit', markLost);
