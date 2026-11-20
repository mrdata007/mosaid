// Santé du système (slice A4): migration level, flags yes / no / unknown (never a made-up "yes"), job beats with
// late and unknown shown as such (never a false green), DB size, inbox counts, notice import nights.
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fail, ok, renderAdmin, sessionAs } from './kit';

const job = (j: string, state: string, at: string | null = '2026-11-20T08:00:00.000Z') => ({ job: j, state, at, ok: state === 'ok' ? true : state === 'failed' ? false : null, detail: state === 'failed' ? 'exit=1' : null, lastOkAt: state === 'ok' ? at : null });

const HEALTH = {
  serverTime: '2026-11-20T10:00:00.000Z',
  lastMigration: '0208_staff_demo_and_ai',
  databaseBytes: 52_428_800,
  flags: { sms: 'yes', email: 'no', aiClient: null, inboxReader: 'yes' },
  flagsAt: '2026-11-20T07:00:00.000Z',
  jobs: [
    job('backup', 'ok'),
    job('backup_check', 'failed'),
    job('purge_drive', 'late', '2026-11-17T03:00:00.000Z'),
    job('purge_demo_requests', 'unknown', null),
    job('import_notices', 'ok'),
    job('health_beat', 'unknown', null),
  ],
  inbox: { failed: 2, stuckReading: 0 },
  demoRequestsNew: 4,
  noticeRuns: [{ startedAt: '2026-11-20T02:00:00.000Z', endedAt: null, requests: 12, newNotices: 3, knownNotices: 40, unreadable: 1, stoppedReason: null }],
};

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

describe('health page', () => {
  it('migration, size, flags (unknown stays unknown), jobs with honest states, inbox, notice runs', async () => {
    renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /health': [ok(HEALTH)] }, '/sante');
    expect(await screen.findByText('0208_staff_demo_and_ai')).toBeInTheDocument();
    expect(document.body).toHaveTextContent(/50\sMo/);
    // flags: yes / no / unknown
    const flag = (label: string) => screen.getByText(label).closest('.o-field') as HTMLElement;
    expect(flag('SMS')).toHaveTextContent('Oui');
    expect(flag('E-mail')).toHaveTextContent('Non');
    expect(flag('IA (Claude)')).toHaveTextContent('Inconnu');
    expect(within(flag('IA (Claude)')).getByText('Inconnu')).toHaveAttribute('data-tone', 'neutral');
    // jobs: only an ok beat is green
    const badge = (name: string) => within(rowOf(name)).getByText(/^(OK|Échec|En retard|Inconnu)$/);
    expect(badge('Sauvegarde')).toHaveTextContent('OK');
    expect(badge('Sauvegarde')).toHaveAttribute('data-tone', 'success');
    expect(badge('Contrôle de la sauvegarde')).toHaveTextContent('Échec');
    expect(badge('Purge des fichiers supprimés')).toHaveTextContent('En retard');
    expect(badge('Purge des fichiers supprimés')).toHaveAttribute('data-tone', 'warning');
    expect(badge('Contrôle du disque (15 min)')).toHaveTextContent('Inconnu');
    expect(badge('Contrôle du disque (15 min)')).toHaveAttribute('data-tone', 'neutral');
    expect(rowOf('Contrôle du disque (15 min)')).toHaveTextContent('Jamais');
    const greens = Array.from(document.querySelectorAll('tr[data-state] .o-badge[data-tone="success"]'));
    expect(greens).toHaveLength(2);
    // inbox and notice runs
    expect(screen.getByText('Lectures en échec').closest('.o-field')).toHaveTextContent('2');
    expect(rowOf('En cours')).toHaveTextContent('12');
    // demo requests still new (0208), with a link to the list
    expect(screen.getByText('Nouvelles demandes à traiter').closest('.o-field')).toHaveTextContent('4');
    expect(screen.getByRole('link', { name: 'Voir les demandes' })).toHaveAttribute('href', '/demandes');
  });

  it('nothing reported yet: every job unknown, flags unknown, "Jamais signalé"; no run', async () => {
    const empty = {
      ...HEALTH,
      lastMigration: null,
      flags: { sms: null, email: null, aiClient: null, inboxReader: null },
      flagsAt: null,
      jobs: HEALTH.jobs.map((j) => job(j.job, 'unknown', null)),
      noticeRuns: [],
    };
    renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /health': [ok(empty)] }, '/sante');
    expect(await screen.findByText('Jamais signalé')).toBeInTheDocument();
    expect(document.querySelectorAll('.o-badge[data-tone="success"]')).toHaveLength(0);
    expect(screen.getByText("Aucun import pour l'instant.")).toBeInTheDocument();
  });

  it('error: message and retry', async () => {
    const { user } = renderAdmin({ 'GET /session': [sessionAs('lecture')], 'GET /health': [fail(500, 'internal'), ok(HEALTH)] }, '/sante');
    expect(await screen.findByText('Une erreur est survenue. Réessayez.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /réessayer/i }));
    expect(await screen.findByText('0208_staff_demo_and_ai')).toBeInTheDocument();
  });
});
