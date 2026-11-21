// A won tender's next steps (audit C1b): "Créer le projet" and "Créer le devis" open the NEW project / quote form
// filled from the tender (navigation state, never the URL: FormDef.prefill). Nothing is written here: the person
// checks the form and saves it with Enregistrer (projects.create / quotes.create, their own rights and rules).
// Filled: the project's name (reference — object, 120 characters at most) and description (the object); the
// customer only when the tender is tied to one (buyerCustomerId), under the CUSTOMER's own name read with
// customers.get (never the tender's free-text buyer name); the quote's project when the tender has one, under the
// project's own name read with projects.get. While a name loads, "Ouvrir le formulaire" waits; a name that cannot be
// read leaves that field out (said in the dialog). Not done here: the quote's lines and prices (typed on the quote),
// and tying a new project back to the tender (no such write from a form).
import { customersGet, projectsGet } from '@erp/contract';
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
type Name = { name: string | null; pending: boolean };

/** A record under its own name: only when the id is set AND its name was read (null otherwise: the field stays empty). */
export function refOf(id: string | null, name: string | null | undefined): Ref | null {
  return id && name ? { id, name } : null;
}

/** "AO 03/2026 — Travaux …", cut to the project name's 120 characters. */
export function projectNameOf(t: TenderPart): string {
  const name = `${t.reference.trim()} — ${t.object.trim()}`;
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1).trimEnd()}…` : name;
}

/** What the new project form reads (projets/projects.tsx parseProjectPrefill); customerName = customers.get's name. */
export function projectState(t: TenderPart, customerName: string | null): { prefill: string } {
  return { prefill: JSON.stringify({ name: projectNameOf(t), description: t.object.trim(), customer: refOf(t.buyerCustomerId, customerName) }) };
}

/** What the new quote form reads (ventes/devis.form.ts parseQuotePrefill); the names are the records' own. */
export function quoteState(t: TenderPart, customerName: string | null, projectName: string | null): { prefill: string } {
  return { prefill: JSON.stringify({ customer: refOf(t.buyerCustomerId, customerName), project: refOf(t.projectId, projectName) }) };
}

/** The customer's own name (customers.get): pending while it loads, null when it cannot be read. */
function useCustomerName(id: string | null): Name {
  const q = useOp(customersGet, { customerId: id ?? NO_ID }, { enabled: id !== null });
  return id === null ? { name: null, pending: false } : { name: q.data?.name ?? null, pending: q.isPending && !q.isError };
}

/** The project's own name (projects.get): pending while it loads, null when it cannot be read. */
function useProjectName(id: string | null): Name {
  const q = useOp(projectsGet, { projectId: id ?? NO_ID }, { enabled: id !== null });
  return id === null ? { name: null, pending: false } : { name: q.data?.name ?? null, pending: q.isPending && !q.isError };
}

function NextDialog({ title, lines, path, state, waiting, onClose }: { title: string; lines: string[]; path: string; state: unknown; waiting: boolean; onClose: () => void }) {
  const label = useLabel();
  const navigate = useNavigate();
  const target = useOpenable()(path);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      buttons={[
        { label: label(mk('next.open')), primary: true, disabled: target === null || waiting, onClick: () => (onClose(), void navigate(path, { state })) },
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

/** The customer line: its own name, loading, not readable, or none tied. */
function customerLine(t: TenderPart, c: Name): string {
  if (!t.buyerCustomerId) return mt('next.noCustomer', { buyer: t.buyerName });
  if (c.pending) return mt('next.loading');
  return c.name ? mt('next.customer', { name: c.name }) : mt('next.customerUnknown');
}

/** "Créer le projet": a won tender without a project. */
export function CreateProjectDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const customer = useCustomerName(rec.buyerCustomerId);
  const lines = [mt('next.projectName', { name: projectNameOf(rec) }), customerLine(rec, customer), mt('next.notLinked')];
  return <NextDialog title={mt('next.projectTitle')} lines={lines} path={NEW_PROJECT_PATH} state={projectState(rec, customer.name)} waiting={customer.pending} onClose={onClose} />;
}

/** "Créer le devis": a won tender; its project when it has one. */
export function CreateQuoteDialog({ rec, onClose }: { rec: Tender; onClose: () => void }) {
  const customer = useCustomerName(rec.buyerCustomerId);
  const project = useProjectName(rec.projectId);
  const projectText = !rec.projectId ? mt('next.noProject') : project.pending ? mt('next.loading') : project.name ? mt('next.project', { name: project.name }) : mt('next.projectUnknown');
  const lines = [customerLine(rec, customer), projectText, mt('next.linesTyped')];
  return <NextDialog title={mt('next.quoteTitle')} lines={lines} path={NEW_QUOTE_PATH} state={quoteState(rec, customer.name, project.name)} waiting={customer.pending || project.pending} onClose={onClose} />;
}
