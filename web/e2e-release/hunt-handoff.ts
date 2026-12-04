import { createInterface } from 'node:readline/promises';

export default async function handoff() {
  if (process.env.R4_KEEP !== '1') return;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('Local hunter accounts are available at http://127.0.0.1:4395');
    console.log('Private checklists and sign-in details: ' + process.env.R4_RUN_DIR);
    await terminal.question('Press Enter when the hunters have finished to close the disposable stack. ');
  } finally {
    terminal.close();
  }
}
