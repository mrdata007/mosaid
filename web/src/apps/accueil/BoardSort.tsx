import { closestCenter, DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const GRIP = '⠿';
interface Entry { id: string; label: string; size?: string; content: ReactNode }
interface SortProps {
  entries: Entry[]; label: string; onMove: (item: string, target: string) => void;
  disabled: boolean; tabs?: boolean;
}
type Held = { id: string; target: string };

function SortItem({ entry, disabled, held, after, instructions, onKey }: {
  entry: Entry; disabled: boolean; held: Held | null; after: boolean; instructions: string;
  onKey: (e: KeyboardEvent<HTMLButtonElement>, id: string) => void;
}) {
  const { t } = useTranslation('accueil');
  const {setNodeRef:dragNode,setActivatorNodeRef,attributes,listeners} = useDraggable({ id: entry.id, disabled });
  const {setNodeRef:dropNode} = useDroppable({ id: entry.id, disabled });
  return <li ref={node => { dragNode(node); dropNode(node); }} data-sort-id={entry.id} data-size={entry.size}
    data-after={after || undefined} data-lifted={held?.id === entry.id || undefined} data-placeholder={held?.target === entry.id || undefined}>
    <button type="button" className="board-handle" ref={setActivatorNodeRef}
      {...attributes} {...listeners} aria-describedby={instructions} aria-label={t('board.move', { name: entry.label })}
      aria-pressed={held?.id === entry.id} disabled={disabled} onKeyDown={e => onKey(e, entry.id)}>
      <span aria-hidden="true">{GRIP}</span>
    </button>
    {entry.content}
  </li>;
}

/** Pick a visual neighbour in a wrapped grid, including wide cards and RTL. */
export function neighbour(rects: { id: string; x: number; y: number }[], id: string, key: string) {
  const origin = rects.find(rect => rect.id === id);
  if (!origin) return;
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
  const candidates = rects.map(rect => ({
    id: rect.id, ahead: ((horizontal ? rect.x - origin.x : rect.y - origin.y) * sign),
    across: Math.abs(horizontal ? rect.y - origin.y : rect.x - origin.x),
  })).filter(rect => rect.ahead > 1);
  candidates.sort((a,b) => (a.ahead + 3*a.across) - (b.ahead + 3*b.across));
  return candidates[0]?.id;
}

export function BoardSort({ entries, label, onMove, disabled, tabs }: SortProps) {
  const { t } = useTranslation('accueil');
  const [held, setHeld] = useState<Held | null>(null);
  const [message, setMessage] = useState('');
  const instructions = useId();
  const list = useRef<HTMLUListElement>(null);
  const positions = useRef(new Map<string,DOMRect>());
  useLayoutEffect(() => {
    const nodes = Array.from(list.current?.children ?? []) as HTMLElement[];
    const previous = positions.current;
    positions.current = new Map(nodes.map(node => [node.dataset.sortId!,node.getBoundingClientRect()]));
    if (!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return;
    for (const node of nodes) {
      const id = node.dataset.sortId!;
      const before = previous.get(id);
      const now = positions.current.get(id)!;
      if (before && (before.left !== now.left || before.top !== now.top)) {
        node.animate?.([{transform:`translate(${before.left-now.left}px,${before.top-now.top}px)`},{transform:'none'}],{duration:160,easing:'ease-out'});
      }
    }
  }, [entries]);
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 7 } }));
  const name = (id: string) => entries.find(e => e.id === id)?.label ?? '';
  function pick(id: string) {
    setHeld({ id, target: id }); setMessage(t('board.lifted', { name: name(id) }));
  }
  function preview(id: string, target: string) {
    setHeld({ id, target }); setMessage(t('board.moved', { name: name(id), position: entries.findIndex(e => e.id === target)+1, count: entries.length }));
  }
  function drop(id: string, target?: string) {
    setHeld(null);
    if (target) { if (id !== target) onMove(id, target); setMessage(t('board.dropped', { name: name(id) })); }
    else setMessage(t('board.cancelled'));
  }
  function key(e: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault(); if (held) drop(id, held.target); else pick(id);
    } else if (held && e.key === 'Tab') { drop(held.id); }
    else if (held && e.key === 'Escape') { e.preventDefault(); drop(id); }
    else if (held && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const nodes = Array.from(e.currentTarget.closest('ul')!.querySelectorAll<HTMLElement>(':scope > [data-sort-id]'));
      const target = neighbour(nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return {id: node.dataset.sortId!, x: rect.left+rect.width/2, y: rect.top+rect.height/2};
      }), held.target, e.key);
      if (target) {
        nodes.find(n => n.dataset.sortId === target)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        preview(id,target);
      }
    }
  }
  // The localized live region handles mouse, touch, keyboard and fallback actions.
  const announcements = { onDragStart: () => '', onDragOver: () => '', onDragEnd: () => '', onDragCancel: () => '' };
  return <DndContext sensors={sensors} collisionDetection={closestCenter} accessibility={{ announcements, screenReaderInstructions: { draggable: t('board.instructions') } }}
    onDragStart={e => pick(String(e.active.id))} onDragOver={e => { if (e.over) preview(String(e.active.id),String(e.over.id)); }}
    onDragEnd={e => drop(String(e.active.id),e.over ? String(e.over.id) : undefined)} onDragCancel={() => { setHeld(null); setMessage(t('board.cancelled')); }}>
    <span className="board-sr" id={instructions}>{t('board.instructions')}</span>
    <span className="board-sr" aria-live="polite" aria-atomic="true">{message}</span>
    <ul ref={list} className={tabs ? 'board-edit-tabs' : 'board-edit-grid'} aria-label={label}>
      {entries.map((entry,index) => <SortItem key={entry.id} entry={{...entry,content:<>{entry.content}
        <div className="board-step">
          {([-1,1] as const).map(dir => <button key={dir} type="button" disabled={disabled || !entries[index+dir]} onClick={() => {
            const target = entries[index+dir];
            if (target) { onMove(entry.id,target.id); setMessage(t('board.moved', {name:entry.label,position:index+dir+1,count:entries.length})); }
          }}>{t(dir < 0 ? 'board.earlier' : 'board.later')}</button>)}
        </div></>}} disabled={disabled} held={held} after={!!held && index > entries.findIndex(e => e.id === held.id)} instructions={instructions} onKey={key}/>)}
    </ul>
    <DragOverlay dropAnimation={null}>{held && <div aria-hidden="true" className="board-overlay">{name(held.id)}</div>}</DragOverlay>
  </DndContext>;
}
