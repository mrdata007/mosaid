// Marchés function test helpers: three signed-in people (owner, ventes, checker: one session per user), op helpers
// through each page's own session, and the tender / contract set-ups the real-API Marchés spec uses.
import { expect, type Browser, type Page } from '@playwright/test';
import { signIn } from './helpers.js';
import { okp, rawp } from './ui.js';

export interface Crew {
  owner: Page;
  ventes: Page;
  checker: Page;
}
export async function crew(browser: Browser, viewport?: { width: number; height: number }): Promise<Crew> {
  const o = viewport ? { viewport } : {};
  return { owner: await signIn(browser, 'owner', o), ventes: await signIn(browser, 'ventes', o), checker: await signIn(browser, 'checker', o) };
}

export const ymd = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
export const frDate = (iso: string) => iso.split('-').reverse().join('/');
/** Casablanca wall-clock text n days ahead. */
export const localAt = (d: number, hh = 10) => `${ymd(d)}T${String(hh).padStart(2, '0')}:00`;
export const uuid = () => crypto.randomUUID();

/** The Checker approves the waiting check of this subject. */
export async function approve(checker: Page, subjectId: string) {
  const waiting = await okp<{ id: string; subjectId: string }[]>(checker, 'checks.waiting', {});
  const c = waiting.find((w) => w.subjectId === subjectId);
  if (!c) throw new Error(`no waiting check for ${subjectId}`);
  await okp(checker, 'checks.decide', { checkId: c.id, approve: true, note: null });
}

export async function clearPapers(page: Page, tenderId: string) {
  const list = await okp<{ rows: { id: string; docType: string | null }[] }>(page, 'tender_requirements.list', { tenderId });
  for (const r of list.rows) await okp(page, 'tender_requirements.save', { tenderId, requirementId: r.id, fields: r.docType ? { notApplicable: true } : { markedReady: true } });
}

export async function newTender(ventes: Page, ref: string, extra: object = {}): Promise<string> {
  const r = await okp<{ id: string }>(ventes, 'tenders.create', {
    clientEventId: uuid(), reference: ref, buyerName: 'Commune de Salé', object: `Travaux ${ref}`, nature: 'travaux',
    submissionDeadline: localAt(20), cautionCentimes: 150_000, estimateCentimes: 2_000_000, ...extra,
  });
  return r.id;
}

/** A tender made ready through the API (lines, papers, checks, go, active + checked caution): what a person does by hand. */
export async function readyTender(c: Crew, ref: string, lines?: object[]): Promise<string> {
  const id = await newTender(c.ventes, ref);
  await okp(c.ventes, 'tender_lines.import', {
    tenderId: id, lotId: null,
    lines: lines ?? [{ designation: 'Terrassement', unit: 'm3', quantity: 100, unitPriceCentimes: 45_000, vatRateBp: 2000 }, { designation: 'Béton', unit: 'm2', quantity: 50, unitPriceCentimes: 78_000, vatRateBp: 2000 }],
  });
  await clearPapers(c.ventes, id);
  await okp(c.ventes, 'tenders.request_check', { tenderId: id });
  await approve(c.checker, id);
  await okp(c.owner, 'tenders.decide_go', { tenderId: id, go: true, note: null });
  const gl = await okp<{ rows: { id: string; kind: string }[] }>(c.ventes, 'guarantees.list', { tenderId: id });
  const g = gl.rows.find((x) => x.kind === 'provisoire')!;
  await okp(c.ventes, 'guarantees.save', { clientEventId: uuid(), guaranteeId: g.id, fields: { status: 'active', bank: 'Banque Populaire', reference: `CP-${id.slice(0, 6)}`, issuedOn: ymd(0) } });
  await okp(c.ventes, 'guarantees.request_check', { guaranteeId: g.id });
  await approve(c.checker, g.id);
  return id;
}

/** A filed then won tender (PIN-free through the API as the owner's fresh session). */
export async function wonTender(c: Crew, ref: string): Promise<string> {
  const id = await readyTender(c, ref);
  await okp(c.owner, 'tenders.mark_submitted', { clientEventId: uuid(), tenderId: id });
  await okp(c.owner, 'tenders.mark_won', { tenderId: id });
  return id;
}

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** POST /v1/documents/<kind>/<id>/pdf from the page's session: the bytes (as a Buffer) and the text pdftotext reads from them. */
export async function fetchPdf(p: Page, kind: string, id: string): Promise<{ buf: Buffer; text: string; raw: string; status: number }> {
  const r = await p.evaluate(async ([k, i]) => {
    const x = await fetch(`/v1/documents/${k}/${i}/pdf`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: '{}' });
    let b = new Uint8Array(await x.arrayBuffer());
    if ((x.headers.get('content-type') ?? '').includes('json')) {
      // the route files the PDF in Documents and answers { fileId }: the bytes come from GET /v1/files/:id
      const j = JSON.parse(new TextDecoder().decode(b)) as { fileId?: string };
      if (j.fileId) b = new Uint8Array(await (await fetch(`/v1/files/${j.fileId}`, { credentials: 'same-origin' })).arrayBuffer());
    }
    let s = '';
    for (const c of b) s += String.fromCharCode(c);
    return { status: x.status, b64: btoa(s) };
  }, [kind, id] as const);
  const buf = Buffer.from(r.b64, 'base64');
  return { buf, status: r.status, text: pdfText(buf), raw: pdfText(buf, false) };
}
export function pdfText(buf: Buffer, layout = true): string {
  if (buf.subarray(0, 4).toString() !== '%PDF') return 'NOT A PDF: ' + buf.toString().slice(0, 200);
  const dir = mkdtempSync(join(tmpdir(), 'ft-pdf-'));
  const f = join(dir, 'a.pdf');
  writeFileSync(f, buf);
  return execFileSync('pdftotext', ['-enc', 'UTF-8', ...(layout ? ['-layout'] : []), f, '-'], { encoding: 'utf8' });
}
export { okp, rawp, expect };
