/** /v/:id: a view made of blocks (CONTRACTS §27), which people read and assistants write. */
import { ArrowDown, ArrowUp, Columns2, Ellipsis, LayoutDashboard, Pencil, RectangleHorizontal, Sparkles, Text, Trash2, User, Users } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError, type PageBlock, type PageBody, type PageView } from '../api';
import { AskForView } from '../components/AskForView';
import { Audience } from '../components/Audience';
import { BlockView } from '../components/Blocks';
import { SkelRows } from '../components/bits';
import { relativeTime } from '../lib/format';
import { askAgain, updateCache, useApi, useAsync, useTitle } from '../lib/hooks';
import { useLive } from '../lib/live';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { VIEWS_KEY } from '../lib/views';
import { Button, Dialog, EmptyState, IconButton, Input, Labeled, Menu, PageHeader, TextArea, toast, type MenuItem } from '../ui';
import '../styles/view.css';

const keyOf = (id: string) => `page:${id}`;
const bodyOf = ({ name, description, blocks }: PageView): PageBody => ({ name, ...(description ? { description } : {}), blocks });

/**
 * Counts up when the blocks should ask again: soon after something changed, and each minute, as "the last
 * 15 minutes" moves on without anything changing. A page of many blocks asks less often, to stay well
 * within what one person may ask (§52).
 */
function useTurn(blocks: number, onChange: (subjects: ReadonlySet<string | null>) => void) {
  const [turn, setTurn] = useState(0);
  const waiting = useRef<number | undefined>(undefined);
  const last = useRef(0);
  const again = () => {
    if (waiting.current !== undefined) return;
    const gap = Math.max(2_000, blocks * 500);
    waiting.current = window.setTimeout(
      () => {
        waiting.current = undefined;
        last.current = Date.now();
        setTurn((n) => n + 1);
      },
      Math.max(0, last.current + gap - Date.now()),
    );
  };
  useLive((changes) => {
    onChange(new Set(changes.map((c) => c.subject)));
    again();
  }, again);
  const minute = useRef(again);
  minute.current = again;
  useEffect(() => {
    const timer = window.setInterval(() => document.visibilityState !== 'hidden' && minute.current(), 60_000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(waiting.current);
      waiting.current = undefined;
    };
  }, []);
  return { turn, again };
}

/** A block as its writer sees it: words for text, and the question itself for the rest. */
function EditBlock({ block, onSave, onClose }: { block: PageBlock | null; onSave: (block: PageBlock) => Promise<void>; onClose: () => void }) {
  const isText = !block || block.show === 'text';
  const [title, setTitle] = useState(block?.title ?? '');
  const [text, setText] = useState(() => {
    if (!block) return '';
    if (block.show === 'text') return block.text;
    const { title: _, ...rest } = block;
    return JSON.stringify(rest, null, 2);
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    let next: PageBlock;
    try {
      const rest = isText ? { ...block, show: 'text', text } : (JSON.parse(text) as object);
      next = { ...rest, title: title.trim() || undefined } as PageBlock;
    } catch {
      return setError('This is not valid JSON.');
    }
    setBusy(true);
    try {
      await onSave(next);
      onClose();
    } catch (err) {
      setError(sentence(err));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={block ? 'Edit block' : 'Add text'} width={isText ? 520 : 620}>
      <form className="invite-form" onSubmit={(e) => void save(e)}>
        <Labeled label="Title">{(id) => <Input id={id} maxLength={200} autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} />}</Labeled>
        <Labeled label={isText ? 'Text' : 'Question'} error={error}>
          {(id) => <TextArea id={id} rows={isText ? 8 : 16} className={isText ? undefined : 'mono'} spellCheck={isText} value={text} onChange={(e) => setText(e.target.value)} />}
        </Labeled>
        <div className="dialog-actions">
          <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Rename({ page, onSave, onClose }: { page: PageView; onSave: (body: PageBody) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(page.name);
  const [description, setDescription] = useState(page.description ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await onSave({ name: name.trim(), description: description.trim() || undefined, blocks: page.blocks });
      onClose();
    } catch (err) {
      setError(sentence(err));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title="Rename view">
      <form className="invite-form" onSubmit={(e) => void save(e)}>
        <Labeled label="Name" error={error}>
          {(id) => <Input id={id} maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}
        </Labeled>
        <Labeled label="Description">{(id) => <Input id={id} maxLength={1000} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} />}</Labeled>
        <div className="dialog-actions">
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Page({ page }: { page: PageView }) {
  const client = useApi();
  const navigate = useNavigate();
  const { card, lens } = useSession();
  const [open, setOpen] = useState<'ask' | 'rename' | 'text' | number | null>(null);
  const { turn, again } = useTurn(page.blocks.length, (subjects) => subjects.has(`local:view:${page.id}`) && askAgain(keyOf(page.id)));
  const { blocks } = page;
  const can = (space: 'me' | 'team') => lens === 'me' && Boolean(card?.you.spaces?.includes(space));
  const mayEdit = page.space === 'team' ? Boolean(card?.you.can?.team) : can('me');

  const show = (next: PageView) => {
    updateCache(keyOf(next.id), next);
    askAgain(VIEWS_KEY);
  };
  const save = async (body: PageBody) => show(await client.savePage(page.id, body));
  const attempt = (work: () => Promise<unknown>) => void work().catch((err: unknown) => toast(sentence(err), { tone: 'error' }));
  const undo = () => attempt(async () => show(await client.undoPage(page.id)));
  const change = (next: PageBlock[], said?: string) =>
    attempt(async () => {
      await save({ ...bodyOf(page), blocks: next });
      if (said) toast(said, { action: { label: 'Undo', onClick: undo } });
    });

  const moveTo = (space: 'me' | 'team') =>
    attempt(async () => {
      const next = await client.makePage(space, bodyOf(page));
      await client.deletePage(page.id);
      show(next);
      navigate(`/v/${next.id}`, { replace: true });
      toast(space === 'team' ? 'Your team can see it now' : 'Only you can see it now');
    });
  const remove = () =>
    attempt(async () => {
      await client.deletePage(page.id);
      askAgain(VIEWS_KEY);
      navigate('/', { replace: true });
      toast(`Deleted ${page.name}`, {
        action: {
          label: 'Undo',
          onClick: () =>
            attempt(async () => {
              const back = await client.makePage(page.space, bodyOf(page));
              show(back);
              navigate(`/v/${back.id}`);
            }),
        },
      });
    });

  const items: MenuItem[] = [
    { label: 'Add text', icon: <Text size={15} />, onSelect: () => setOpen('text') },
    { label: 'Rename', icon: <Pencil size={15} />, onSelect: () => setOpen('rename') },
    ...(page.space === 'me' && can('team') ? [{ label: 'Share with the team', icon: <Users size={15} />, onSelect: () => moveTo('team') }] : []),
    ...(page.space === 'team' && can('me') ? [{ label: 'Keep to myself', icon: <User size={15} />, onSelect: () => moveTo('me') }] : []),
    'separator',
    { label: 'Delete view', icon: <Trash2 size={15} />, danger: true, onSelect: remove },
  ];
  const itemsFor = (block: PageBlock, i: number): MenuItem[] => {
    const swap = (by: number) => () => {
      const next = [...blocks];
      [next[i], next[i + by]] = [next[i + by]!, next[i]!];
      change(next);
    };
    const half = block.width === 'half';
    return [
      { label: 'Edit', icon: <Pencil size={15} />, onSelect: () => setOpen(i) },
      { label: 'Move up', icon: <ArrowUp size={15} />, disabled: i === 0, onSelect: swap(-1) },
      { label: 'Move down', icon: <ArrowDown size={15} />, disabled: i === blocks.length - 1, onSelect: swap(1) },
      { label: half ? 'Full width' : 'Half width', icon: half ? <RectangleHorizontal size={15} /> : <Columns2 size={15} />, onSelect: () => change(blocks.map((b, n) => (n === i ? { ...b, width: half ? ('full' as const) : ('half' as const) } : b))) },
      'separator',
      { label: 'Remove', icon: <Trash2 size={15} />, danger: true, onSelect: () => change(blocks.filter((_, n) => n !== i), 'Block removed') },
    ];
  };
  const by = page.changed_by && (page.changed_by.id === card?.you.id ? 'you' : (page.changed_by.name ?? page.changed_by.id));

  return (
    <div className="view-page" data-for={page.space}>
      <PageHeader
        title={page.name}
        actions={
          mayEdit && (
            <>
              <Button icon={<Sparkles size={15} />} onClick={() => setOpen('ask')}>
                Ask for a change
              </Button>
              <Menu align="end" trigger={<IconButton label="View actions" icon={<Ellipsis size={16} />} tooltip={false} />} items={items} />
            </>
          )
        }
      >
        {page.description && <p className="view-about">{page.description}</p>}
        <p className="view-by">
          <Audience space={page.space} />
          <span>
            Changed {relativeTime(page.updated_at)}
            {by && ` by ${by}`}
            {page.via && ` with ${page.via}`}
          </span>
          {mayEdit && page.can_undo && (
            <button type="button" className="link-btn" onClick={undo}>
              Undo the last change
            </button>
          )}
        </p>
      </PageHeader>
      {blocks.length === 0 ? (
        <EmptyState
          icon={<LayoutDashboard size={28} />}
          title="This page is empty"
          action={
            mayEdit && (
              <>
                <Button onClick={() => setOpen('text')}>Add text</Button>
                <Button variant="primary" onClick={() => setOpen('ask')}>
                  Ask your assistant
                </Button>
              </>
            )
          }
        >
          Ask for the questions it should answer, or write something yourself.
        </EmptyState>
      ) : (
        <div className="blocks">
          {blocks.map((block, i) => (
            <BlockView
              key={`${i} ${block.show} ${block.title ?? ''}`}
              block={block}
              turn={turn}
              onRetry={again}
              menu={mayEdit && <Menu align="end" trigger={<IconButton size="sm" label={`Actions for ${block.title ?? `block ${i + 1}`}`} icon={<Ellipsis size={15} />} tooltip={false} />} items={itemsFor(block, i)} />}
            />
          ))}
        </div>
      )}
      {open === 'ask' && <AskForView page={page} onClose={() => setOpen(null)} />}
      {open === 'rename' && <Rename page={page} onSave={save} onClose={() => setOpen(null)} />}
      {open === 'text' && <EditBlock block={null} onSave={(b) => save({ ...bodyOf(page), blocks: [...blocks, b] })} onClose={() => setOpen(null)} />}
      {typeof open === 'number' && blocks[open] && (
        <EditBlock block={blocks[open]!} onSave={(b) => save({ ...bodyOf(page), blocks: blocks.map((x, n) => (n === open ? b : x)) })} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

export default function ViewPage() {
  const { id = '' } = useParams();
  const client = useApi();
  const { data, error } = useAsync(keyOf(id), (signal) => client.page(id, { signal }));
  useTitle(data?.name);
  const gone = error instanceof ApiError && error.status === 404;
  if (data && !gone) return <Page key={id} page={data} />;
  if (error) return <EmptyState title={gone ? 'There is no such view' : 'This view did not open'}>{gone ? 'It was deleted, or only somebody else can see it.' : sentence(error)}</EmptyState>;
  return <SkelRows n={8} />;
}
