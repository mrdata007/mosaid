// A won tender's next steps (audit C1b): "Créer le projet" and "Créer le devis" open the NEW project / quote form
// filled from the tender (navigation state, never the URL: FormDef.prefill). Nothing is written here: the person
// checks the form and saves it with Enregistrer (projects.create / quotes.create, their own rights and rules).
// Filled: the project's name (reference — object, 120 characters at most) and description (the object); the
// customer only when the tender is tied to one (buyerCustomerId; never made up from the buyer's name); the quote's
// project when the tender already has one (projectId, e.g. made by "Créer le marché"). Not done here: the lines and
// prices of the quote (typed on the quote), and tying a new project back to the tender (no such write from a form).
import { projectsGet } from '@erp/contract';
import { useNavigate } from 'react-router';
import { useOp } from '../../api/query';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { useOpenable } from '../links';
import type { Tender } from './logic';
import { mk, mt } from './ui';

export const NEW_PROJECT_PATH = '/a/projet/projets/new';
export const NEW_QUOTE_PATH = '/a/ventes/devis/new';
const NAME_MAX = 120;
const NO_ID = '00000000-0000-4000-8000-000000000000';

type Ref = { id: string; name: string };
type TenderPart = Pick<Tender, 'reference' | 'object' | 'buyerName' | 'buyerCustomerId' | 'projectId'>;

/** The tender's customer: only when it is tied to one (the label is the buyer's name as the tender holds it). */
export function tenderCustomer(t: TenderPart): Ref | null {
  return t.buyerCustomerId ? { id: t.buyerCustomerId, name: t.buyerName } : null;
}

/** "AO 03/2026 — Travaux …", cut to the project name's 120 characters. */
export function projectNameOf(t: TenderPart): string {
  const name = `${t.reference.trim()} — ${t.object.trim()}`;
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1).trimEnd()}…` : name;
}

/** What the new project form reads (projets/projects.tsx parseProjectPrefill). */
export function projectState(t: TenderPart): { prefill: string } {
  return { prefill: JSON.stringify({ name: projectNameOf(t), description: t.object.trim(), customer: tenderCustomer(t) }) };
}

/** What the new quote form reads (ventes/devis.form.ts parseQuotePrefill). */
export function quoteState(t: TenderPart, projectName: string | null): { prefill: string } {
  return { prefill: JSON.stringify({ customer: tenderCustomer(t), project: t.projectId ? { id: t.projectId, name: projectName || t.reference } : null }) };
}

function NextDialog({ title, lines, path, state, onClose }: { title: string; lines: string[]; path: string; state: unknown; onClose: () => void }) {
  const label = useLabel();
  const navigate = useNavigate();
  const target = useOpenable()(path);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      buttons={[
        { label: label(mk('next.open')), primary: true, disabled: target === null, onClick: () => (onClose(), void navigate(path, { state })) },
        { label: label('views:dialog.cancel'), onClick: onClose },
      ]}
    >
      <ul className="o-mp-dialog__text">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <p className="o-mp-muted">{label(mk('next.nothingSaved'))}</p>
      {target === null && (
        <p className="o-mp-refusal" role="alert">
          {label(mk('next.cannotOpen'))}
        </p>
      )}
    </Dialog>
  );
}

/** "Créer le projet": a won tender without a project. */
export function CreateProjectDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const customer = tenderCustomer(rec);
  const lines = [mt('next.projectName', { name: projectNameOf(rec) }), customer ? mt('next.customer', { name: customer.name }) : mt('next.noCustomer', { buyer: rec.buyerName }), mt('next.notLinked')];
  return <NextDialog title={mt('next.projectTitle')} lines={lines} path={NEW_PROJECT_PATH} state={projectState(rec)} onClose={onClose} />;
}

/** "Créer le devis": a won tender; its project when it has one. */
export function CreateQuoteDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const customer = tenderCustomer(rec);
  const project = useOp(projectsGet, { projectId: rec.projectId ?? NO_ID }, { enabled: rec.projectId !== null });
  const projectName = project.data?.name ?? null;
  const lines = [
    customer ? mt('next.customer', { name: customer.name }) : mt('next.noCustomer', { buyer: rec.buyerName }),
    rec.projectId ? mt('next.project', { name: projectName ?? rec.reference }) : mt('next.noProject'),
    mt('next.linesTyped'),
  ];
  return <NextDialog title={mt('next.quoteTitle')} lines={lines} path={NEW_QUOTE_PATH} state={quoteState(rec, projectName)} onClose={onClose} />;
}
