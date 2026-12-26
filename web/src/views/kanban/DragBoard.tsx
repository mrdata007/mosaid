// A kanban board whose cards are dragged between columns (plan new-apps W8a; built once, reused by the CRM
// pipeline and the tender pipeline). The board never computes a position: a drop says "this card, into that
// column, right after that card (or first)" and hands it to `onMove`; the screen sends it to the server and
// re-reads the columns it touched. While the move is pending the card is drawn where it was dropped; when the
// move fails (`onMove` resolves false) it goes back to where the server has it. Pointer (with a 5 px start so a
// click still opens the card) and keyboard (space, arrows, space) drag, through @dnd-kit/core.
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { showStubs } from '../replica';
import './dragboard.css';

export interface BoardColumn<T> {
  id: string;
  /** The column's cards in the server's order. */
  items: readonly T[];
  /** Header, quick create, footer: drawn by the screen. */
  head: ReactNode;
  /** Under the head, before the cards (e.g. the quick-create box). */
  top?: ReactNode;
  /** Replace the empty message while a column loads. Pass null when an error is already shown. */
  emptyState?: ReactNode;
  /** A folded column: its head only, no card, still a drop target. */
  folded?: boolean;
}

export interface Move {
  itemId: string;
  fromColumn: string;
  toColumn: string;
  /** The card it goes right after in the target column; null = first. */
  afterItemId: string | null;
}

/**
 * Where a drop lands, as "after which card" (pure). `ids` = the target column's cards in order; `overId` = the
 * card under the pointer (null = the column's empty space: at the end); `below` = the dragged card's middle is
 * under the middle of that card. The dragged card itself is left out. undefined = dropped on itself (no move).
 */
export function dropAfter(ids: readonly string[], activeId: string, overId: string | null, below: boolean): string | null | undefined {
  if (overId === activeId) return undefined;
  const rest = ids.filter((x) => x !== activeId);
  if (overId === null) return rest[rest.length - 1] ?? null;
  const i = rest.indexOf(overId);
  if (i < 0) return rest[rest.length - 1] ?? null;
  return below ? overId : (rest[i - 1] ?? null);
}

/** True when the move changes nothing (same column, same card before it). */
export function isNoop(ids: readonly string[], m: Move): boolean {
  if (m.fromColumn !== m.toColumn) return false;
  const i = ids.indexOf(m.itemId);
  return (ids[i - 1] ?? null) === m.afterItemId;
}

/** The column's cards with a pending move drawn (pure; positions stay the server's once it answers). */
export function withPending<T>(columnId: string, items: readonly T[], idOf: (t: T) => string, pending: (Move & { item: T }) | null): T[] {
  if (!pending) return [...items];
  const rest = items.filter((t) => idOf(t) !== pending.itemId);
  if (columnId !== pending.toColumn) return rest;
  const at = pending.afterItemId === null ? 0 : rest.findIndex((t) => idOf(t) === pending.afterItemId) + 1;
  return [...rest.slice(0, at), pending.item, ...rest.slice(at)];
}

// a card first (its column comes with it), else the column's empty space
const collide: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const pool = hits.length > 0 ? hits : rectIntersection(args);
  const card = pool.find((h) => String(h.id).startsWith('card:'));
  return card ? [card] : pool.slice(0, 1);
};

function DraggableCard({ id, column, disabled, children }: { id: string; column: string; disabled: boolean; children: ReactNode }) {
  const drag = useDraggable({ id, data: { column }, disabled });
  const drop = useDroppable({ id: `card:${id}`, data: { column, itemId: id } });
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      className="o-dragboard__item"
      data-dragging={drag.isDragging || undefined}
      {...drag.attributes}
      {...drag.listeners}
      // the card holds its own links and buttons: a group that can be focused and dragged, never a button around them
      role="group"
      aria-pressed={undefined}
      aria-disabled={undefined}
    >
      {children}
    </div>
  );
}

function Column({ id, head, top, emptyState, folded, label, children }: { id: string; head: ReactNode; top?: ReactNode; emptyState?: ReactNode; folded?: boolean; label: string; children: ReactNode }) {
  const { t } = useTranslation('views');
  const fallback = emptyState !== undefined ? emptyState : !showStubs() && <p className="o-dragboard__empty">{t('kanban.emptyStage')}</p>;
  const { setNodeRef, isOver } = useDroppable({ id: `col:${id}`, data: { column: id, itemId: null } });
  return (
    <section ref={setNodeRef} id={`stage-${id}`} className="o-dragboard__column" data-folded={folded || undefined} data-over={isOver || undefined} aria-label={label}>
      {head}
      {top}
      {!folded && <div className="o-dragboard__cards">{Array.isArray(children) && !children.length ? fallback : children}</div>}
    </section>
  );
}

export function DragBoard<T>({
  columns,
  idOf,
  card,
  columnLabel,
  canDrag,
  touchHold = false,
  onMove,
  after,
}: {
  columns: readonly BoardColumn<T>[];
  idOf: (t: T) => string;
  card: (t: T) => ReactNode;
  /** The column's accessible name. */
  columnLabel: (columnId: string) => string;
  canDrag: boolean;
  /** A quick touch gesture scrolls a wide board. A sustained press starts a move. */
  touchHold?: boolean;
  /** Sends the move; true = done (the columns are read again by the screen), false = refused (the card goes back). */
  onMove: (m: Move) => Promise<boolean>;
  /** After the last column (e.g. "+ Étape"). */
  after?: ReactNode;
}) {
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 5 } });
  const mouse = useSensor(MouseSensor, { activationConstraint: { distance: 5 } });
  const touch = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } });
  const sensors = useSensors(touchHold ? mouse : pointer, touchHold ? touch : null, useSensor(KeyboardSensor));
  const [active, setActive] = useState<T | null>(null);
  const [pending, setPending] = useState<(Move & { item: T }) | null>(null);
  const find = (itemId: string) => {
    for (const c of columns) {
      const t = c.items.find((x) => idOf(x) === itemId);
      if (t !== undefined) return { item: t, column: c };
    }
    return null;
  };

  const start = (e: DragStartEvent) => setActive(find(String(e.active.id))?.item ?? null);
  const end = async (e: DragEndEvent) => {
    setActive(null);
    const itemId = String(e.active.id);
    const from = find(itemId);
    const over = e.over;
    if (!from || !over || pending) return;
    const data = over.data.current as { column: string; itemId: string | null } | undefined;
    if (!data) return;
    const target = columns.find((c) => c.id === data.column);
    if (!target) return;
    const moved = e.active.rect.current.translated;
    const below = moved ? moved.top + moved.height / 2 > over.rect.top + over.rect.height / 2 : true;
    const ids = target.items.map(idOf);
    const afterItemId = target.folded ? (ids.filter((x) => x !== itemId).at(-1) ?? null) : dropAfter(ids, itemId, data.itemId, below);
    if (afterItemId === undefined) return;
    const m: Move = { itemId, fromColumn: from.column.id, toColumn: target.id, afterItemId };
    if (isNoop(from.column.items.map(idOf), m)) return;
    setPending({ ...m, item: from.item });
    try {
      await onMove(m);
    } finally {
      setPending(null);
    }
  };

  return (
    <DndContext sensors={sensors} collisionDetection={collide} onDragStart={start} onDragEnd={(e) => void end(e)} onDragCancel={() => setActive(null)}>
      <div className="o-dragboard" data-touch-hold={touchHold || undefined} aria-busy={pending !== null || undefined}>
        {columns.map((c) => (
          <Column key={c.id} id={c.id} head={c.head} top={c.top} emptyState={c.emptyState} folded={c.folded} label={columnLabel(c.id)}>
            {/* Disabled draggable controls also disable their links for assistive technology. */}
            {withPending(c.id, c.items, idOf, pending).map((t) =>
              canDrag ? (
                <DraggableCard key={idOf(t)} id={idOf(t)} column={c.id} disabled={pending !== null}>
                  {card(t)}
                </DraggableCard>
              ) : (
                <div key={idOf(t)}>{card(t)}</div>
              ),
            )}
          </Column>
        ))}
        {after}
      </div>
      <DragOverlay dropAnimation={null}>{active !== null ? <div className="o-dragboard__overlay">{card(active)}</div> : null}</DragOverlay>
    </DndContext>
  );
}
