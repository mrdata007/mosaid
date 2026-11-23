import { dashboardsCreate, dashboardsDelete, dashboardsRename, dashboardsReorder, dashboardsReset, dashboardsSaveLayout, dashboardsSelect } from '@erp/contract';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useBlocker } from 'react-router';
import { useTranslation } from 'react-i18next';
import { BoardSort } from './BoardSort';
import { boardTitle, BOARD_ICONS, editLayout, isTile, moveTo, type Board, type Boards, type Edit, type Slot } from './layout';
import type { Command, MakeCommand, Perform } from './Boards';
import type { TileId } from './logic';

interface Props {
  state: Boards;
  board: Board;
  eligible: TileId[];
  command: MakeCommand;
  perform: Perform;
  preview: (id: TileId) => ReactNode;
  busy: boolean;
  failed: boolean;
  close: () => void;
}
interface Step { job: Command; accepted?: () => void }
interface Undo { tile?: TileId; label: string; timer: ReturnType<typeof setTimeout>; undo: () => void }
const REMOVE_ICON = '×';
const SIZES = ['s','m','w'] as const;
const ICONS = ['home','star','building','cash'] as const;

export function BoardEditor({ state, board, eligible, command, perform, busy, failed, close, preview }: Props) {
  const { t } = useTranslation('accueil');
  const [edits, setEdits] = useState<Edit[]>([]);
  const [order, setOrder] = useState(() => state.dashboards.map(d => d.id));
  const [picker, setPicker] = useState(false);
  const [form, setForm] = useState<'rename'|'create'|null>(null);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<Board['icon']>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const pending = useRef<{ steps: Step[]; done?: () => void } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const afterUndo = useRef<(() => void) | null>(null);
  const navigation = useRef<string | null>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true; doneButton.current?.focus();
    return () => { live.current = false; if (timer.current) clearTimeout(timer.current); };
  }, []);
  const layout = edits.reduce(editLayout,board.layout);
  const visible = layout.filter((s): s is Slot & { tile: TileId } => isTile(s.tile) && eligible.includes(s.tile));
  const ordered = order.flatMap(id => state.dashboards.filter(d => d.id === id));
  const dirtyOrder = state.dashboards.some((d,i) => order[i] !== d.id);
  const occupied = layout.length + (undo?.tile ? 1 : 0);
  const writing = busy || saving || failed;
  const disabled = writing || !!undo;
  const blocker = useBlocker(edits.length > 0 || dirtyOrder || !!form || !!undo || saving || failed);
  const addEdit = (edit: Edit) => setEdits(items => [...items,edit]);

  // Keep each event UUID until its write is acknowledged. A partially saved edit resumes
  // at the first unacknowledged step, even when the server committed before a disconnect.
  async function drain() {
    if (running.current || !pending.current) return;
    running.current = true;
    setSaving(true);
    const work = pending.current;
    try {
      while (work.steps.length) {
        const step = work.steps[0]!;
        if (!await perform(step.job) || !live.current) return;
        work.steps.shift();
        step.accepted?.();
      }
      pending.current = null;
      work.done?.();
    } finally { running.current = false; if (live.current) setSaving(false); }
  }
  function save(next?: Step, done?: () => void, reset = false) {
    if (pending.current || running.current) return;
    const steps: Step[] = [];
    if (edits.length && !reset) steps.push({job:command(dashboardsSaveLayout,{id:board.id,version:board.version,edits}),accepted:() => setEdits([])});
    if (dirtyOrder) steps.push({job:command(dashboardsReorder,{ids:order})});
    if (next) steps.push(next);
    pending.current = { steps, done };
    void drain();
  }
  function formStep(): Step | undefined {
    if (!form || !name.trim() || [...name.trim()].length > 40) return;
    const job = form === 'create' ? command(dashboardsCreate,{name:name.trim(),icon}) : command(dashboardsRename,{id:board.id,name:name.trim(),icon});
    return {job,accepted:() => setForm(null)};
  }
  // In-app navigation waits for the same save/undo path as Terminer.
  useEffect(() => {
    if (blocker.state !== 'blocked' || undo || saving || failed || pending.current) return;
    if (navigation.current === blocker.location.key) return;
    navigation.current = blocker.location.key;
    save(formStep(),blocker.proceed);
  });
  function finish() {
    if (undo) {
      // Keep Annuler live for all eight seconds, even after Terminer.
      afterUndo.current = close;
    } else save(formStep(),close);
  }
  function stageRemoval(label: string, restore: () => void, expire: () => void, tile?: TileId) {
    const handle = setTimeout(() => { setUndo(null); timer.current = null; expire(); },8000);
    timer.current = handle; setUndo({label,timer:handle,undo:restore,tile});
  }
  // Run any requested exit with the latest draft, including a just-restored tile.
  useEffect(() => {
    if (!undo && afterUndo.current && !deleting && !pending.current && !running.current) {
      const done = afterUndo.current; afterUndo.current = null; save(undefined,done);
    }
  });
  function remove(tile: TileId) {
    const removal: Edit = {op:'remove',tile};
    addEdit(removal);
    stageRemoval(t(`tile.${tile}`),() => setEdits(current => current.filter(edit => edit !== removal)),() => {},tile);
  }
  function removeBoard() {
    setDeleting(true);
    stageRemoval(boardTitle(board, t('title')),() => setDeleting(false),() => save({job:command(dashboardsDelete,{id:board.id})},close));
  }
  function moveTile(id: string, target: string) {
    if (!isTile(id) || !isTile(target)) return;
    const sorted = moveTo(visible.map(s => s.tile),id,target);
    addEdit({op:'move',tile:id,after:sorted[sorted.indexOf(id)-1] ?? null});
  }
  function openForm(mode: 'rename'|'create') {
    setForm(mode);
    setName(mode === 'rename' ? boardTitle(board, t('title')) : '');
    setIcon(mode === 'rename' ? board.icon : null);
  }
  const addable = eligible.filter(id => id !== undo?.tile && !layout.some(s => s.tile === id));
  return <section className="board-editor" aria-label={t('board.edit')}>
    <header>
      <button type="button" className="o-btn o-btn--primary" ref={doneButton} disabled={saving || failed} onClick={finish}>{t('board.done')}</button>
      {saving && <span role="status">{t('board.saving')}</span>}
      {failed && <button type="button" onClick={() => void drain()}>{t('retry')}</button>}
    </header>
    <BoardSort tabs label={t('board.boards')} disabled={disabled} onMove={(id,to) => setOrder(moveTo(order,id,to))}
      entries={ordered.filter(d => !deleting || d.id !== board.id).map(d => ({
        id:d.id,label:boardTitle(d, t('title')),content:<button className="board-tab-name" type="button" aria-current={d.id === board.id || undefined} disabled={disabled}
          onClick={() => { if (d.id !== board.id) save({job:command(dashboardsSelect,{id:d.id})}); }}>
          {d.icon && <span aria-hidden="true">{BOARD_ICONS[d.icon]} </span>}<bdi>{boardTitle(d, t('title'))}</bdi></button>,
      }))}/>
    {!deleting && <>
      <div className="board-actions">
        <button type="button" disabled={disabled || order.length >= 10} onClick={() => openForm('create')}>{t('board.new')}</button>
        <button type="button" disabled={disabled} onClick={() => openForm('rename')}>{t('board.rename')}</button>
        <button type="button" disabled={disabled} onClick={() => save({job:command(dashboardsReset,{id:board.id,version:board.version}),accepted:() => setEdits([])},undefined,true)}>{t('board.reset')}</button>
        <button type="button" disabled={disabled || order.length === 1} onClick={removeBoard}>{t('board.delete')}</button>
      </div>
      {form && <form className="board-form" onSubmit={e => {
        e.preventDefault();
        const step = formStep();
        if (step) save(step);
      }}>
        <label>{t(form === 'create' ? 'board.newName' : 'board.name')}<input required autoFocus value={name} disabled={disabled} onChange={e => setName(e.target.value)}/></label>
        <label>{t('board.icon')}<select value={icon ?? ''} onChange={e => setIcon((e.target.value || null) as Board['icon'])}>
          <option value="">{t('board.noIcon')}</option>{ICONS.map(i => <option key={i} value={i}>{t(`board.${i}`)}</option>)}
        </select></label>
        <button disabled={disabled || !name.trim() || [...name.trim()].length > 40}>{t('board.apply')}</button>
        <button type="button" disabled={disabled} onClick={() => setForm(null)}>{t('board.cancel')}</button>
      </form>}
      <BoardSort label={t('tiles')} disabled={writing} onMove={moveTile} entries={visible.map(slot => {
        const label = t(`tile.${slot.tile}`);
        return {id:slot.tile,label,size:slot.size,content:<>
          {preview(slot.tile)}
          <label className="board-size"><span className="board-sr">{t('board.size',{name:label})}</span>
            <select aria-label={t('board.size',{name:label})} value={slot.size} disabled={writing} onChange={e => addEdit({op:'resize',tile:slot.tile,size:e.target.value as Slot['size']})}>
              {SIZES.map(size => <option key={size} value={size}>{t(`board.${size}`)}</option>)}</select>
          </label>
          <button type="button" aria-label={t('board.remove',{name:label})} disabled={disabled} onClick={() => remove(slot.tile)}>{REMOVE_ICON}</button>
        </>};
      })}/>
      <button type="button" disabled={writing || occupied >= 24 || !addable.length} aria-expanded={picker} onClick={() => setPicker(!picker)}>{t('board.add')}</button>
      {picker && <div className="board-picker" role="group" aria-label={t('board.picker')}>
        {addable.map(tile => <button type="button" key={tile} disabled={writing} onClick={() => {
          addEdit({op:'add',tile,size:'s',after:visible.at(-1)?.tile ?? null}); setPicker(false);
        }}>{t(`tile.${tile}`)}</button>)}
      </div>}
    </>}
    {undo && <div className="board-undo" role="status">{t('board.removed',{name:undo.label})}
      <button type="button" onClick={() => { clearTimeout(undo.timer); timer.current = null; undo.undo(); setUndo(null); }}>{t('board.undo')}</button></div>}
  </section>;
}
