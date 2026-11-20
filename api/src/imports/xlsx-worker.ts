// Parser worker thread (plan D3 step 5). Started by parse.ts with a memory limit; parses one clean
// xlsx at a time on request and answers with the rows. parse.ts kills it on a timeout, after an
// error and after a number of parses; a crash here kills this thread, not the API.
import { parentPort } from 'node:worker_threads';
import { readCleanSheet } from './xlsx-read.js';

interface Job {
  id: number;
  zip: ArrayBuffer;
  sheet: string;
}

const port = parentPort;
if (port) {
  port.on('message', (job: Job) => {
    readCleanSheet(Buffer.from(job.zip), job.sheet).then(
      (rows) => port.postMessage({ type: 'done', id: job.id, ok: true, rows }),
      (err: unknown) => port.postMessage({ type: 'done', id: job.id, ok: false, error: err instanceof Error ? err.name : 'Error' }),
    );
  });
  port.postMessage({ type: 'ready' });
}
