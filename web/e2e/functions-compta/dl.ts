import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Download } from '@playwright/test';

/** Save a download; return its size and text (pdftotext for a PDF, the unzipped xml for an xlsx/zip, raw text otherwise). */
export async function downloadText(dl: Download, tag: string): Promise<{ path: string; name: string; bytes: number; text: string }> {
  const name = dl.suggestedFilename();
  const path = join(tmpdir(), `fc-${tag}-${name}`);
  await dl.saveAs(path);
  const buf = readFileSync(path);
  let text = '';
  if (buf.subarray(0, 4).toString() === '%PDF') text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
  else if (buf.subarray(0, 2).toString() === 'PK') {
    const out = join(tmpdir(), `fc-${tag}-x`);
    mkdirSync(out, { recursive: true });
    try {
      execFileSync('tar', ['-xf', path, '-C', out]);
      text = execFileSync('cmd', ['/c', `type ${join(out, 'xl', 'sharedStrings.xml')} ${join(out, 'xl', 'worksheets', 'sheet1.xml')}`], { encoding: 'utf8' });
    } catch { text = '(zip not unpacked)'; }
  } else text = buf.toString('utf8');
  writeFileSync(path + '.txt', text);
  return { path, name, bytes: buf.length, text: text.replace(/[  ]/g, ' ') };
}
