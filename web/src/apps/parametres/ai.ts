// Paramètres › Assistants IA (audit 2026-11-20 row S4; MCP plan M1, migration 0098). Three screens over the server's
// ops, in the list look of Appareils:
// - Mes connexions IA (ai_connections.mine, any member but the shop phone: the server refuses the shop phone): the
//   person's own assistant connections; one opens to "Couper la connexion" (ai_connections.revoke_mine, no PIN:
//   removing access), asked first in a dialog.
// - Connexions IA (ai_connections.list, ai_log.view): every connection of the company, read only here (an admin cuts
//   one from Appareils with devices.revoke and the PIN).
// - Journal IA (ai_tool_calls.list, ai_log.view): who, which assistant, which tool, the result; the newest 200.
// The company switch "Connecteurs IA autorisés" (company.set_ai_connectors, owner + PIN + consent text version) is on
// the general page, section Assistants IA (connectors.tsx). The drafts switch (set_ai_drafts) is not drawn: read only today.
import { aiConnectionsList, aiConnectionsMine, aiConnectionsRevokeMine, aiToolCallsList, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { PersonalGuide, CompanyGuide } from './ConnectionGuide';
import { i18n } from '../../i18n';
import type { FieldDef, FormDef } from '../../views/form/types';
import { defineLocalList, localPage, type BadgeTone, type ColumnDef } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';

const k = (s: string) => `parametres:ai.${s}` as LabelKey;
export type AiConnection = OpOutput<typeof aiConnectionsMine>[number];
export type AiToolCall = OpOutput<typeof aiToolCallsList>[number];
export type ConnectionState = 'active' | 'expired' | 'revoked';

/** Cut, past its end, or live (pure; the server's timestamps). An end that cannot be read is never shown as live. */
export function connectionState(c: Pick<AiConnection, 'revokedAt' | 'expiresAt'>, now = Date.now()): ConnectionState {
  if (c.revokedAt) return 'revoked';
  const end = Date.parse(c.expiresAt);
  return Number.isNaN(end) || end <= now ? 'expired' : 'active';
}

/** A word of the catalogue under ai.<group>.<code>; an unknown code shows as the server sent it. */
function codeWord(group: 'vendor' | 'result', code: string): string {
  const key = `ai.${group}.${code}`;
  return i18n.exists(key, { ns: 'parametres' }) ? String(i18n.t(key as never, { ns: 'parametres' })) : code;
}

/** The AI log's assistant: the vendor word, then the client when it says more (null parts left out). */
export function logAssistantText(r: Pick<AiToolCall, 'vendor' | 'clientName'>): string | null {
  const v = r.vendor ? codeWord('vendor', r.vendor) : null;
  if (!v) return r.clientName;
  return r.clientName && r.clientName !== v ? `${v} (${r.clientName})` : v;
}

/** The AI log's result in words (ok, denied, rate_limited, ...); unknown: the server's word. */
export const resultText = (result: string) => codeWord('result', result);

/** The assistant's name: the vendor word, then the client the person approved (e.g. "Claude (Claude Desktop)"). */
export function assistantText(c: Pick<AiConnection, 'vendor' | 'clientName'>): string {
  const v = codeWord('vendor', c.vendor);
  return c.clientName && c.clientName !== v ? `${v} (${c.clientName})` : v;
}

const scopesText = (c: AiConnection) => c.scopes.map((s) => i18n.t(`ai.scope.${s === 'mosaid.read' ? 'read' : 'draft'}`, { ns: 'parametres' })).join(', ');

const STATE: Record<ConnectionState, { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  active: { tone: 'success', s: 'ok', labelKey: k('state.active') },
  expired: { tone: 'neutral', s: 'warn', labelKey: k('state.expired') },
  revoked: { tone: 'neutral', s: 'danger', labelKey: k('state.revoked') },
};

const connectionColumns = (withPerson: boolean): ColumnDef<AiConnection>[] => [
  { id: 'label', labelKey: k('columns.label'), widget: 'text', value: (c) => c.label, sort: 'label', grow: true },
  ...(withPerson ? [{ id: 'person', labelKey: k('columns.person'), widget: 'text', value: (c: AiConnection) => c.displayName, sort: 'person', width: 200 } satisfies ColumnDef<AiConnection>] : []),
  { id: 'assistant', labelKey: k('columns.assistant'), widget: 'text', value: assistantText, width: 220 },
  { id: 'scopes', labelKey: k('columns.scopes'), widget: 'text', value: scopesText, optional: 'show', width: 180 },
  { id: 'createdAt', labelKey: k('columns.createdAt'), widget: 'date', value: (c) => c.createdAt, sort: 'createdAt', optional: 'show', width: 170 },
  { id: 'lastUsedAt', labelKey: k('columns.lastUsedAt'), widget: 'date', value: (c) => c.lastUsedAt, sort: 'lastUsedAt', width: 170 },
  { id: 'expiresAt', labelKey: k('columns.expiresAt'), widget: 'date', value: (c) => c.expiresAt, optional: 'hide', width: 170 },
  { id: 'state', labelKey: k('columns.state'), widget: 'badge', value: (c) => connectionState(c), badge: (c) => STATE[connectionState(c)], width: 110 },
];

const connectionPage = (all: readonly AiConnection[], q: Parameters<typeof localPage>[1]) =>
  localPage([...all], q, {
    search: { label: (c) => c.label, person: (c) => c.displayName ?? '' },
    sort: { label: (c) => c.label, person: (c) => c.displayName ?? '', createdAt: (c) => c.createdAt, lastUsedAt: (c) => c.lastUsedAt ?? '' },
  });

const common = {
  sortFields: ['label', 'createdAt', 'lastUsedAt'],
  defaultSort: { field: 'createdAt', dir: 'desc' as const },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  // a connection is made by the assistant's consent page, never here
  noCreate: true,
};

export const MY_CONNECTIONS_LIST = defineLocalList({
  op: aiConnectionsMine,
  key: 'parametres.ai.mine',
  emptyHelp: { titleKey: 'parametres:aiEmpty.mine', bodyKeys: ['parametres:aiEmpty.help'] },
  banner: PersonalGuide,
  rowId: (c: AiConnection) => c.deviceId,
  columns: connectionColumns(false),
  page: (all, q) => connectionPage(all, q),
  search: { filters: [], groupBys: [], searchFields: [{ id: 'label', labelKey: k('search.label') }], defaultFilters: [], maxGroupBys: 1 },
  ...common,
});

export const AI_CONNECTIONS_LIST = defineLocalList({
  op: aiConnectionsList,
  key: 'parametres.ai.connections',
  banner: CompanyGuide,
  emptyHelp: { titleKey: 'parametres:aiEmpty.team', bodyKeys: ['parametres:aiEmpty.help'] },
  rowId: (c: AiConnection) => c.deviceId,
  columns: connectionColumns(true),
  page: (all, q) => connectionPage(all, q),
  search: {
    filters: [],
    groupBys: [],
    searchFields: [
      { id: 'label', labelKey: k('search.label') },
      { id: 'person', labelKey: k('search.person') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  ...common,
  sortFields: ['label', 'person', 'createdAt', 'lastUsedAt'],
  // read only here: an admin cuts a connection from Appareils (devices.revoke, PIN)
  rowOpens: false,
});

const RESULT_TONE: Record<string, BadgeTone> = { ok: 'success', approved: 'success', pending: 'info', denied: 'danger', internal: 'danger', rate_limited: 'warning' };
const eventText = (r: AiToolCall) => i18n.t(`ai.event.${r.event}`, { ns: 'parametres' });

export const AI_LOG_LIST = defineLocalList({
  op: aiToolCallsList,
  key: 'parametres.ai.log',
  emptyHelp: { titleKey: 'parametres:aiEmpty.log', bodyKeys: ['parametres:aiEmpty.logHelp'] },
  rowId: (r: AiToolCall) => String(r.id),
  columns: [
    { id: 'at', labelKey: k('log.at'), widget: 'date', value: (r) => r.at, sort: 'at', width: 170 },
    { id: 'person', labelKey: k('log.person'), widget: 'text', value: (r) => r.displayName, sort: 'person', width: 180 },
    { id: 'assistant', labelKey: k('log.assistant'), widget: 'text', value: logAssistantText, width: 180 },
    { id: 'event', labelKey: k('log.event'), widget: 'text', value: eventText, width: 150 },
    { id: 'tool', labelKey: k('log.tool'), widget: 'text', value: (r) => r.tool, sort: 'tool', grow: true },
    { id: 'args', labelKey: k('log.args'), widget: 'text', value: (r) => r.argsSummary, optional: 'hide', width: 220 },
    { id: 'rows', labelKey: k('log.rows'), widget: 'text', value: (r) => (r.rowCount === null ? null : String(r.rowCount)), optional: 'show', width: 90 },
    { id: 'duration', labelKey: k('log.duration'), widget: 'text', value: (r) => (r.durationMs === null ? null : i18n.t('ai.log.ms', { ns: 'parametres', value: r.durationMs })), optional: 'hide', width: 100 },
    {
      id: 'result',
      labelKey: k('log.result'),
      widget: 'badge',
      value: (r) => r.result,
      // the known words in French, any other as the server sent it
      badge: (r) => ({ tone: RESULT_TONE[r.result] ?? 'neutral', s: r.result === 'ok' ? 'ok' : 'warn', labelKey: k('log.result'), text: resultText(r.result) }),
      width: 120,
    },
  ],
  // the newest 200 (the op's most; older pages are not drawn here)
  useInput: () => ({ limit: 200 }),
  page: (all, q) =>
    localPage([...all], q, {
      search: { person: (r) => r.displayName ?? '', tool: (r) => r.tool ?? '' },
      sort: { at: (r) => r.at, person: (r) => r.displayName ?? '', tool: (r) => r.tool ?? '' },
    }),
  search: {
    filters: [],
    groupBys: [],
    searchFields: [
      { id: 'person', labelKey: k('search.person') },
      { id: 'tool', labelKey: k('search.tool') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['at', 'person', 'tool'],
  defaultSort: { field: 'at', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
});

function useMyConnection(id: string | null) {
  const q = useOp(aiConnectionsMine, {}, { enabled: id !== null });
  const data = id === null || q.data === undefined ? undefined : (q.data.find((c) => c.deviceId === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

const ro = (id: string, get: (c: AiConnection) => string | null, widget: 'char' | 'date' = 'char'): FieldDef<Record<string, never>, AiConnection> => ({
  id,
  labelKey: k(`fields.${id}`),
  widget,
  get: (_x, c) => (c ? get(c) : null),
  readOnly: () => true,
});

export const MY_CONNECTION_FORM: FormDef<AiConnection, Record<string, never>> = {
  key: 'parametres.ai.mine.form',
  createStub: true,
  editNeeds: [],
  useRecord: useMyConnection,
  recordId: (c) => c.deviceId,
  title: (c) => c?.label ?? null,
  toDraft: () => ({}),
  validate: () => ({}),
  save: (_c, _d, rec) => Promise.resolve(rec?.deviceId ?? ''),
  canEdit: () => false,
  status: () => '',
  steps: [],
  extraSteps: [],
  banner: (c) => (connectionState(c) === 'revoked' ? { tone: 'info', labelKey: k('banner.revoked') } : null),
  actions: (c) =>
    c && !c.revokedAt
      ? [
          {
            id: 'revoke',
            labelKey: k('revoke'),
            confirm: { titleKey: k('revokeTitle'), bodyKey: k('revokeBody'), values: (x) => ({ label: x.label, assistant: assistantText(x) }), confirmKey: k('revoke'), backKey: k('revokeBack') },
            run: (cl, x) => cl.callOp(aiConnectionsRevokeMine, { deviceId: x.deviceId }),
            // cut meanwhile (another tab, an admin): read again
            reloadOn: ['not_found'],
            // the shop phone may not; nothing came back: said plainly
            errorKeys: { forbidden_role: k('revokeForbidden'), network: k('revokeNetwork') },
            doneKey: k('revoked'),
          },
        ]
      : [],
  left: [ro('assistant', assistantText), ro('scopes', scopesText), ro('state', (c) => i18n.t(`ai.state.${connectionState(c)}`, { ns: 'parametres' }))],
  right: [ro('createdAt', (c) => c.createdAt, 'date'), ro('lastUsedAt', (c) => c.lastUsedAt, 'date'), ro('expiresAt', (c) => c.expiresAt, 'date')],
  tabs: [],
};

