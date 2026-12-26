/**
 * The table every list of entries uses. It draws rows it is given and never fetches: the parent
 * sorts, filters and loads more. Only the rows in view are in the page, so thousands stay quick.
 */
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, EyeOff, ListFilter, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { useHref, useNavigate } from 'react-router-dom';
import { displayName } from '../../lib/format';
import { usePhone } from '../../lib/useMedia';
import { PRIVATE_SAYS, spaceOfId } from '../../lib/audience';
import { Avatar, PrivateMark, SpaceIcon } from '../Entity';
import { IconButton } from '../Button';
import { Checkbox } from '../Field';
import { Menu, type MenuItem } from '../Menu';
import { Popover } from '../Popover';
import { toast } from '../Toast';
import { CellView, InlineEditor, ListEditor, cellPhrase, cellText, isNumeric, opensUnder } from './cells';
import type { CellType, DataColumn, DataRow, TableSort } from './types';

const ROW = 36;
const HEAD = 36;
const OVERSCAN = 10;
const MIN_WIDTH = 72;
const NAME_WIDTH = 260;
/** Numbers line up on the right; stars do not. */
const toRight = (type: CellType) => isNumeric(type) && type !== 'rating';

export interface DataTableProps {
  /** Names the table for screen readers. */
  label: string;
  rows: DataRow[];
  columns: DataColumn[];
  /** The first column: the entry itself. Its sort id is `name`. */
  nameLabel?: string;
  nameWidth?: number;
  /** How many rows there are in all, when the parent knows. */
  total?: number;
  loading?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  sort?: TableSort | null;
  onSortChange?: (sort: TableSort | null) => void;
  /** Adds "Filter" to a column's menu. */
  onFilter?: (columnId: string) => void;
  onHide?: (columnId: string) => void;
  /** The columns' ids in their new order. */
  onReorder?: (ids: string[]) => void;
  /** `name` for the first column. */
  onResize?: (columnId: string, width: number) => void;
  /** Where a row's name leads. */
  hrefOf?: (row: DataRow) => string;
  /** The full address of a row that lives on another graph, whose pages this one cannot show. */
  awayOf?: (row: DataRow) => string | undefined;
  /** Opens the row without leaving the page, such as in a side panel. */
  onOpen?: (row: DataRow) => void;
  /** Saves one cell; `was` is its value when editing began. The new value shows at once; a rejection puts the old one back and says why. */
  onEdit?: (rowId: string, columnId: string, value: unknown, was: unknown) => Promise<unknown>;
  /** The parent says itself why an edit was not saved. */
  silent?: boolean;
  selected?: ReadonlySet<string>;
  onSelectedChange?: (ids: ReadonlySet<string>) => void;
  /** Buttons in the bar that appears once rows are ticked. */
  selectionActions?: (ids: ReadonlySet<string>, clear: () => void) => ReactNode;
  /** At the end of the header, such as a button that adds a column. */
  addColumn?: ReactNode;
  /** Shown in place of the rows when there are none. */
  empty?: ReactNode;
}

interface Pending {
  was: unknown;
  value: unknown;
}
const keyOf = (rowId: string, columnId: string) => `${rowId}\n${columnId}`;

export function DataTable(props: DataTableProps) {
  const { rows, columns, onEdit, empty, loading, silent } = props;
  const phone = usePhone();
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(new Map());

  const valueOf = useCallback(
    (row: DataRow, column: DataColumn) => {
      const p = pending.get(keyOf(row.id, column.id));
      const own = row.values[column.id];
      return p && p.was === own ? p.value : own;
    },
    [pending],
  );

  const edit = useCallback(
    (row: DataRow, column: DataColumn, value: unknown, was: unknown = row.values[column.id]) => {
      if (!onEdit) return;
      const key = keyOf(row.id, column.id);
      const mine: Pending = { was: row.values[column.id], value };
      setPending((m) => new Map(m).set(key, mine));
      onEdit(row.id, column.id, value, was).catch((err: Error) => {
        setPending((m) => {
          if (m.get(key) !== mine) return m;
          const next = new Map(m);
          next.delete(key);
          return next;
        });
        if (!silent) toast(`${column.label} was not saved. ${err.message}`, { tone: 'error' });
      });
    },
    [onEdit, silent],
  );

  if (!loading && rows.length === 0 && empty) return <>{empty}</>;
  return phone ? <RowList {...props} valueOf={valueOf} /> : <Grid {...props} columns={columns} valueOf={valueOf} edit={edit} />;
}

interface Values {
  valueOf: (row: DataRow, column: DataColumn) => unknown;
}

type Leads = Pick<DataTableProps, 'onOpen' | 'hrefOf' | 'awayOf'>;

function useOpen({ onOpen, hrefOf, awayOf }: Leads) {
  const navigate = useNavigate();
  return (row: DataRow) => {
    const away = awayOf?.(row);
    if (onOpen) onOpen(row);
    else if (away) window.location.assign(away);
    else if (hrefOf) navigate(hrefOf(row));
  };
}

function NameLink({ row, hrefOf, awayOf, onOpen, tabIndex, children }: Leads & { row: DataRow; tabIndex?: number; children: ReactNode }) {
  const open = useOpen({ onOpen, hrefOf, awayOf });
  const here = useHref(hrefOf?.(row) ?? '#');
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    open(row);
  };
  return (
    <a href={awayOf?.(row) ?? here} className="row-link" tabIndex={tabIndex} onClick={onClick}>
      {children}
    </a>
  );
}

function Grid({
  label,
  rows,
  columns,
  nameLabel = 'Name',
  nameWidth,
  total,
  loading,
  hasMore,
  onLoadMore,
  sort,
  onSortChange,
  onFilter,
  onHide,
  onReorder,
  onResize,
  hrefOf,
  awayOf,
  onOpen,
  onEdit,
  selected,
  onSelectedChange,
  selectionActions,
  addColumn,
  valueOf,
  edit,
}: DataTableProps & Values & { edit: (row: DataRow, column: DataColumn, value: unknown, was?: unknown) => void }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const editCell = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0, scrolled: false });
  const [active, setActive] = useState<{ r: number; c: number } | null>(null);
  const [editing, setEditing] = useState<{ row: string; column: string; was: unknown } | null>(null);
  const [drag, setDrag] = useState<{ id: string; width: number } | null>(null);
  const lastTick = useRef<number | null>(null);
  const withShift = useRef(false);
  const open = useOpen({ onOpen, hrefOf, awayOf });

  useLayoutEffect(() => {
    const el = box.current!;
    const read = () => setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight && v.scrolled === el.scrollLeft > 0 ? v : { top: el.scrollTop, height: el.clientHeight, scrolled: el.scrollLeft > 0 }));
    read();
    el.addEventListener('scroll', read, { passive: true });
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null;
    resize?.observe(el);
    return () => {
      el.removeEventListener('scroll', read);
      resize?.disconnect();
    };
  }, []);

  const height = view.height || 1200;
  const from = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const to = Math.min(rows.length, Math.ceil((view.top + height) / ROW) + OVERSCAN);

  useEffect(() => {
    if (hasMore && !loading && to >= rows.length - 5) onLoadMore?.();
  }, [hasMore, loading, to, rows.length, onLoadMore]);

  const widthOf = (c: DataColumn | null) => (drag && drag.id === (c?.id ?? 'name') ? drag.width : c ? (c.width ?? 160) : (nameWidth ?? NAME_WIDTH));
  const template = [widthOf(null), ...columns.map(widthOf)].map((w) => `${w}px`).join(' ') + (addColumn ? ' minmax(48px, 1fr)' : ' 1fr');

  const move = (r: number, c: number) => {
    const next = { r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(columns.length, c)) };
    setActive(next);
    const el = box.current!;
    const y = next.r * ROW;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + ROW + HEAD > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW + HEAD - el.clientHeight;
    const left = columns.slice(0, next.c - 1).reduce((x, col) => x + widthOf(col), 0);
    if (next.c === 0) el.scrollLeft = 0;
    else if (left < el.scrollLeft) el.scrollLeft = left;
    else if (widthOf(null) + left + widthOf(columns[next.c - 1]!) > el.scrollLeft + el.clientWidth) el.scrollLeft = widthOf(null) + left + widthOf(columns[next.c - 1]!) - el.clientWidth;
  };

  const tick = (index: number, on: boolean, range: boolean) => {
    if (!onSelectedChange) return;
    const next = new Set(selected);
    const start = range && lastTick.current !== null ? lastTick.current : index;
    for (let i = Math.min(start, index); i <= Math.max(start, index); i++) {
      if (on) next.add(rows[i]!.id);
      else next.delete(rows[i]!.id);
    }
    lastTick.current = index;
    onSelectedChange(next);
  };

  const startEdit = (row: DataRow, column: DataColumn) => {
    if (!onEdit || !column.editable) return;
    if (column.type === 'checkbox') edit(row, column, valueOf(row, column) !== true);
    // One line would lose the others: a text of several is changed where the row opens.
    else if (column.type === 'text' && String(valueOf(row, column) ?? '').includes('\n')) open(row);
    else setEditing({ row: row.id, column: column.id, was: valueOf(row, column) });
  };
  const stopEdit = () => {
    setEditing(null);
    box.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== box.current || editing) return;
    const at = active ?? { r: 0, c: 0 };
    const page = Math.max(1, Math.floor(height / ROW) - 2);
    const steps: Record<string, [number, number]> = {
      ArrowDown: [1, 0],
      ArrowUp: [-1, 0],
      ArrowRight: [0, 1],
      ArrowLeft: [0, -1],
      PageDown: [page, 0],
      PageUp: [-page, 0],
      Home: [0, -at.c],
      End: [0, columns.length],
    };
    const row = rows[at.r];
    const column = columns[at.c - 1];
    if (steps[e.key] && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (active) move(at.r + steps[e.key]![0], at.c + steps[e.key]![1]);
      else move(at.r, at.c);
    } else if (e.key === 'Enter' && row) {
      e.preventDefault();
      if (column?.editable && onEdit) startEdit(row, column);
      else open(row);
    } else if (e.key === ' ' && row) {
      e.preventDefault();
      if (column?.type === 'checkbox') startEdit(row, column);
      else tick(at.r, !selected?.has(row.id), e.shiftKey);
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && row && column?.editable && onEdit && column.type !== 'checkbox') {
      e.preventDefault();
      edit(row, column, null);
    } else if (e.key === 'c' && (e.metaKey || e.ctrlKey) && row && !window.getSelection()?.toString()) {
      void navigator.clipboard?.writeText(column ? cellText(column, valueOf(row, column)) : displayName(row.entity));
    } else if (e.key === 'Escape') {
      if (selected?.size) onSelectedChange?.(new Set());
      setActive(null);
    }
  };

  const startDrag = (column: DataColumn | null) => (e: PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const x = e.clientX;
    const was = widthOf(column);
    const colId = column?.id ?? 'name';
    let width = was;
    el.setPointerCapture(e.pointerId);
    const onMove = (m: globalThis.PointerEvent) => {
      width = Math.max(MIN_WIDTH, Math.round(was + m.clientX - x));
      setDrag({ id: colId, width });
    };
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      onResize?.(colId, width);
      setDrag(null);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp, { once: true });
  };

  const headerMenu = (column: DataColumn | null, index: number): MenuItem[] => {
    const colId = column?.id ?? 'name';
    const items: MenuItem[] = [];
    if (onSortChange && column?.sortable !== false) {
      const on = (order: 'asc' | 'desc') => sort?.id === colId && sort.order === order;
      const pick = (order: 'asc' | 'desc') => () => onSortChange(on(order) ? null : { id: colId, order });
      items.push({ label: 'Sort ascending', icon: <ArrowUp size={14} />, checked: on('asc'), onSelect: pick('asc') }, { label: 'Sort descending', icon: <ArrowDown size={14} />, checked: on('desc'), onSelect: pick('desc') });
    }
    if (onFilter) items.push({ label: 'Filter', icon: <ListFilter size={14} />, onSelect: () => onFilter(colId) });
    if (column) {
      const swap = (by: number) => () => {
        const ids = columns.map((c) => c.id);
        [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
        onReorder?.(ids);
      };
      if (onReorder && columns.length > 1)
        items.push('separator', { label: 'Move left', icon: <ArrowLeft size={14} />, disabled: index === 0, onSelect: swap(-1) }, { label: 'Move right', icon: <ArrowRight size={14} />, disabled: index === columns.length - 1, onSelect: swap(1) });
      if (onHide) items.push({ label: 'Hide', icon: <EyeOff size={14} />, onSelect: () => onHide(column.id) });
      if (column.menu?.length) items.push('separator', ...column.menu);
    }
    return items[0] === 'separator' ? items.slice(1) : items;
  };

  const header = (column: DataColumn | null, index: number) => {
    const colId = column?.id ?? 'name';
    const sorted = sort?.id === colId ? sort.order : null;
    const items = headerMenu(column, index);
    const inner = (
      <>
        {column?.icon}
        <span className="th-label">{column?.label ?? nameLabel}</span>
        {column?.space && (
          <span className="private-mark" data-space={column.space} title={PRIVATE_SAYS[column.space]}>
            <SpaceIcon space={column.space} size={12} />
          </span>
        )}
        {sorted && (sorted === 'asc' ? <ArrowUp size={13} aria-hidden /> : <ArrowDown size={13} aria-hidden />)}
      </>
    );
    return (
      <div key={colId} role="columnheader" aria-colindex={index + 2} aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : undefined} className={`th${column ? '' : ' first'}`} data-num={column && toRight(column.type) ? '' : undefined}>
        {!column && onSelectedChange && (
          <Checkbox
            checked={selected?.size ? (selected.size >= rows.length ? true : 'some') : false}
            onChange={(on) => onSelectedChange(new Set(on ? rows.map((r) => r.id) : []))}
            label="Select all loaded rows"
          />
        )}
        {items.length ? <Menu label={column?.label ?? nameLabel} items={items} trigger={<button type="button">{inner}</button>} /> : <span className="th-plain">{inner}</span>}
        {onResize && <span className="th-grip" aria-hidden="true" onPointerDown={startDrag(column)} />}
      </div>
    );
  };

  const footers = columns.some((c) => c.footer !== undefined);
  const visible = rows.slice(from, to);

  return (
    <div className="data-table-box">
      <div
        ref={box}
        role="grid"
        aria-label={label}
        aria-rowcount={(total ?? rows.length) + 1}
        aria-colcount={columns.length + 1}
        aria-multiselectable={onSelectedChange ? true : undefined}
        aria-activedescendant={active && rows[active.r] ? `${id}-${active.r}-${active.c}` : undefined}
        aria-busy={loading}
        tabIndex={0}
        className="grid"
        data-scrolled={view.scrolled || undefined}
        data-ticked={selected?.size ? '' : undefined}
        style={{ '--cols': template } as CSSProperties}
        onKeyDown={onKeyDown}
      >
        <div role="row" aria-rowindex={1} className="tr head">
          {header(null, -1)}
          {columns.map((c, i) => header(c, i))}
          <div className="th tail">{addColumn}</div>
        </div>
        <div role="presentation" className="tbody" style={{ height: rows.length * ROW }}>
          {visible.map((row, n) => {
            const r = from + n;
            const ticked = selected?.has(row.id) ?? false;
            return (
              <div key={row.id} role="row" aria-rowindex={r + 2} aria-selected={onSelectedChange ? ticked : undefined} className="tr" style={{ transform: `translateY(${r * ROW}px)` }}>
                <div role="gridcell" id={`${id}-${r}-0`} className="td first" data-space={spaceOfId(row.entity.id) ?? undefined} data-active={active?.r === r && active.c === 0 ? '' : undefined} onClick={() => setActive({ r, c: 0 })}>
                  {onSelectedChange && (
                    <span
                      className="tick"
                      onClickCapture={(e) => {
                        withShift.current = e.shiftKey;
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox checked={ticked} onChange={(on) => tick(r, on, withShift.current)} label={`Select ${displayName(row.entity)}`} tabIndex={-1} />
                    </span>
                  )}
                  <Avatar entity={row.entity} size={22} />
                  <NameLink row={row} hrefOf={hrefOf} awayOf={awayOf} onOpen={onOpen} tabIndex={-1}>
                    {displayName(row.entity)}
                  </NameLink>
                  <PrivateMark id={row.entity.id} />
                </div>
                {columns.map((column, i) => {
                  const value = valueOf(row, column);
                  const cellLabel = `${column.label} for ${displayName(row.entity)}`;
                  const isEditing = editing?.row === row.id && editing.column === column.id;
                  const isActive = active?.r === r && active.c === i + 1;
                  const cell = (
                    <div
                      key={column.id}
                      ref={isEditing ? editCell : undefined}
                      role="gridcell"
                      aria-colindex={i + 2}
                      id={`${id}-${r}-${i + 1}`}
                      className="td"
                      data-num={toRight(column.type) ? '' : undefined}
                      data-space={row.spaces?.[column.id]}
                      data-said={(row.spaces?.[column.id] && !column.space) || undefined}
                      data-active={isActive || isEditing ? '' : undefined}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('a,button')) return;
                        if (isActive && column.type !== 'checkbox') startEdit(row, column);
                        else setActive({ r, c: i + 1 });
                      }}
                    >
                      {isEditing && !opensUnder(column) ? (
                        <InlineEditor
                          column={column}
                          value={value}
                          label={cellLabel}
                          onCancel={stopEdit}
                          onCommit={(v) => {
                            stopEdit();
                            if (v !== (editing.was ?? null)) edit(row, column, v, editing.was);
                          }}
                        />
                      ) : column.render ? (
                        column.render(row)
                      ) : (
                        <CellView column={column} value={value} label={cellLabel} onEdit={(v) => edit(row, column, v)} />
                      )}
                    </div>
                  );
                  if (!isEditing || !opensUnder(column)) return cell;
                  return [
                    cell,
                    <Popover key="editor" open onOpenChange={(o) => !o && stopEdit()} label={cellLabel} anchor={editCell} className="list-editor-pop" sideOffset={2}>
                      <ListEditor
                        column={column}
                        value={value}
                        label={cellLabel}
                        onCancel={stopEdit}
                        onCommit={(v) => {
                          if (column.type !== 'multi-select' && !(column.type === 'record' && !column.single)) stopEdit();
                          edit(row, column, v);
                        }}
                      />
                    </Popover>,
                  ];
                })}
                <div className="td tail" />
              </div>
            );
          })}
        </div>
        {loading && <div className="grid-more" aria-hidden="true" />}
        {footers && (
          <div role="row" className="tr foot">
            <div className="td first" />
            {columns.map((c) => (
              <div key={c.id} className="td" data-num={toRight(c.type) ? '' : undefined}>
                {c.footer}
              </div>
            ))}
            <div className="td tail" />
          </div>
        )}
      </div>
      {selected && selected.size > 0 && selectionActions && <SelectionBar selected={selected} clear={() => onSelectedChange?.(new Set())} actions={selectionActions} />}
    </div>
  );
}

function SelectionBar({ selected, clear, actions }: { selected: ReadonlySet<string>; clear: () => void; actions: NonNullable<DataTableProps['selectionActions']> }) {
  return (
    <div className="selection-bar" role="toolbar" aria-label="Selected rows">
      <span>{selected.size.toLocaleString('en-US')} selected</span>
      {actions(selected, clear)}
      <IconButton variant="frame" size="sm" label="Clear selection" icon={<X size={15} />} onClick={clear} />
    </div>
  );
}

/** On a phone each row is a name, its first value, and what the list is ordered by. */
function RowList({ label, rows, columns, nameLabel = 'Name', sort, onSortChange, hasMore, loading, onLoadMore, hrefOf, awayOf, onOpen, valueOf }: DataTableProps & Values) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || loading || typeof IntersectionObserver !== 'function') return;
    const seen = new IntersectionObserver((e) => e[0]?.isIntersecting && onLoadMore?.(), { rootMargin: '600px' });
    seen.observe(end.current!);
    return () => seen.disconnect();
  }, [hasMore, loading, onLoadMore, rows.length]);
  const sorted = columns.find((c) => c.id === sort?.id);
  const lines = columns.filter((c) => c.type !== 'url' && c !== sorted);
  const Arrow = sort?.order === 'desc' ? ArrowDown : ArrowUp;
  const orders: MenuItem[] = [{ id: 'name', label: nameLabel, type: 'text' } satisfies DataColumn, ...columns.filter((c) => c.sortable !== false)].map((c) => {
    const on = sort?.id === c.id;
    const order = on ? (sort.order === 'asc' ? 'desc' : 'asc') : isNumeric(c.type) ? 'desc' : 'asc';
    return { label: c.label, checked: on, onSelect: () => onSortChange?.({ id: c.id, order }) };
  });
  return (
    <>
      {onSortChange && rows.length > 0 && (
        <div className="row-list-sort">
          <Menu
            label="Sort by"
            align="end"
            items={orders}
            trigger={
              <button type="button" aria-label={`Sorted by ${sorted?.label ?? nameLabel}`}>
                {sorted?.label ?? nameLabel}
                <Arrow size={13} aria-hidden />
              </button>
            }
          />
        </div>
      )}
      <ul className="row-list" aria-label={label} aria-busy={loading}>
        {rows.map((row) => (
          <li key={row.id}>
            <NameLink row={row} hrefOf={hrefOf} awayOf={awayOf} onOpen={onOpen}>
              <Avatar entity={row.entity} size={36} />
              <span className="row-list-text">
                <span>
                  {displayName(row.entity)} <PrivateMark id={row.entity.id} />
                </span>
                <span className="muted small">
                  {lines
                    .map((c) => cellPhrase(c, valueOf(row, c)))
                    .filter((text, i, all) => text && all.indexOf(text) === i)
                    .slice(0, 2)
                    .join(' · ')}
                </span>
              </span>
              {sorted && (
                <span className="row-list-by" data-space={row.spaces?.[sorted.id]} data-said={row.spaces?.[sorted.id] ? '' : undefined}>
                  {sorted.type === 'url' || sorted.type === 'record' ? cellText(sorted, valueOf(row, sorted)) : <CellView column={sorted} value={valueOf(row, sorted)} label={sorted.label} />}
                </span>
              )}
            </NameLink>
          </li>
        ))}
      </ul>
      <div ref={end} />
    </>
  );
}
