import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { GraphAnswer, GraphQuestion } from '../api';
import { SkelRows } from '../components/bits';
import { KeepQuestion, QueryEditor } from '../components/ExploreActions';
import { FollowMonitor } from '../components/FollowMonitor';
import { ExploreFilters } from '../components/ExploreFilters';
import { ExploreResults } from '../components/ExploreResults';
import { choices, makeQuestion, operations, selection, type Choices, type Values } from '../lib/explore';
import { dayText, displayName, kindLabel } from '../lib/format';
import { useAgain, useApi, useAsync, useDebounced, usePredicates, useTitle } from '../lib/hooks';
import { followedBy, useFollowed } from '../lib/monitors';
import { useSession } from '../lib/session';
import { findView, GRAPH_VIEW, useViews, viewHref } from '../lib/views';
import { Button, PageHeader, Tabs, toast } from '../ui';
import '../styles/explore.css';

function Hint({ text, p, v, change }: { text: string; p: Values; v: Choices; change: (values: Values) => void }) {
  const api = useApi();
  const { op, target } = selection(p, v);
  const key = op === 'overlap' ? 'via' : !p.from ? 'from' : 'to';
  const kind = op === 'overlap' ? target?.object_kind : (p.from?.split(':')[1] ?? v.kinds[0]);
  const suggest = op !== 'discover' && !p.code && !p.year && p.scope !== 'list' && !p[key] && kind && kind !== '*';
  const { data } = useAsync(suggest ? `suggest:${kind}` : null, (signal) => api.query({ find: kind!, where: [], limit: 6 }, { signal }));
  const entries = (data?.results ?? []).filter((e) => e.name && ![p.from, p.to].includes(e.id)).slice(0, 4);
  return (
    <div className="explore-empty">
      <p>{text}</p>
      {entries.length > 0 && (
        <div className="explore-examples">
          <span>{kindLabel(kind!, 1)}</span>
          {entries.map((entity) => (
            <Button key={entity.id} variant="ghost" size="sm" onClick={() => change({ [key]: entity.id })}>
              {displayName(entity)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function useRefresh(monitor: boolean) {
  const [turn, reload] = useState(0);
  const refresh = () => reload((n) => n + 1);
  useAgain(refresh);
  useEffect(() => {
    if (!monitor) return;
    const update = () => {
      if (document.visibilityState !== 'hidden') refresh();
    };
    const timer = window.setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [monitor]);
  return { turn, refresh };
}

/** The last answer to a question, until the next one says something else. A monitor also shows when it last looked. */
function useSteady(question: string | null, answer: GraphAnswer | undefined, monitor: boolean) {
  const last = useRef<{ question: string | null; answer: GraphAnswer; text: string }>();
  if (last.current?.question !== question) last.current = undefined;
  if (answer && answer !== last.current?.answer) {
    const text = JSON.stringify({ ...answer, as_of: undefined, next: Boolean(answer.next) });
    if (monitor || last.current?.text !== text) last.current = { question, answer, text };
  }
  return last.current?.answer;
}

/** Own the later pages for exactly one query under exactly one viewer. */
function Matches({
  question,
  first,
  preset,
  mark,
  refresh,
}: {
  question: GraphQuestion;
  first: GraphAnswer;
  preset: string;
  mark?: () => Promise<void>;
  refresh: () => void;
}) {
  const client = useApi();
  const { byId } = usePredicates();
  const [more, append] = useState<GraphAnswer>();
  const [busy, loading] = useState(false);
  const answer = more ?? first;
  const moreResults = async () => {
    if (question.op !== 'discover' || !('find' in question) || !answer.next) return;
    loading(true);
    try {
      const next = await client.graph({ ...question, cursor: answer.next });
      append({ ...next, results: [...answer.results, ...next.results] });
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      loading(false);
    }
  };
  const watching = question.op === 'monitor';
  const actions = watching && (
    <div className="monitor-actions">
      <span>Checked {new Date(answer.as_of).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
      <Button variant="ghost" size="sm" onClick={refresh}>
        Refresh
      </Button>
      {mark && !answer.truncated && answer.results.length > 0 && (
        <Button
          size="sm"
          disabled={busy}
          onClick={async () => {
            loading(true);
            try {
              await mark();
            } catch (e) {
              toast((e as Error).message, { tone: 'error' });
            } finally {
              loading(false);
            }
          }}
        >
          Mark all read
        </Button>
      )}
    </div>
  );
  return (
    <ExploreResults
      answer={answer}
      names={byId}
      preset={preset}
      actions={actions}
      loadMore={
        answer.next && (
          <Button disabled={busy} onClick={moreResults}>
            Load more
          </Button>
        )
      }
    />
  );
}

function parameters(values: Values) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v && k !== 'view') params.set(k, v);
  return params;
}

export default function ExplorePage() {
  const client = useApi();
  const { card, lens, server } = useSession();
  const { list, loading } = usePredicates();
  const store = useViews();
  const [url, setParams] = useSearchParams();
  // The router commits a navigation in a transition. Keep the controls synchronous
  // so rapid changes to different filters compose while the URL catches up.
  const [pending, draft] = useState<URLSearchParams>();
  const params = pending ?? url;
  useEffect(() => {
    if (pending && pending.toString() === url.toString()) draft(undefined);
  }, [url, pending]);
  const navigate = useNavigate();
  const p = Object.fromEntries(params);
  const v = useMemo(() => choices(list, card?.kinds ?? []), [list, card]);
  const { op, preset, stage, predicate, find } = selection(p, v);
  const monitor = op === 'monitor';
  const { turn, refresh } = useRefresh(monitor);
  const ready = !loading && !!card;
  const { question, hint } = makeQuestion(p, v);
  const raw = question && JSON.stringify(question);
  const input = useDebounced(raw, 180);
  const waiting = input !== raw;
  const asked = useAsync(ready && input && !waiting ? `graph:${turn}:${input}` : null, (signal) => client.graph(question!, { signal }), {
    cache: false,
  });
  const request = { ...asked, data: useSteady((!waiting && input) || null, asked.data, monitor) };
  const open = findView(store.views, params.get('view'));
  const saved = open?.kind === GRAPH_VIEW && !open.shared ? open : undefined;
  const next = parameters(p);
  next.set('op', op);
  if (!p.code) {
    if (op === 'discover') {
      next.set('preset', preset);
      if (preset === 'investors') next.set('stage', stage);
      if (preset === 'entries') next.set('kind', find);
    }
    if (op === 'overlap' || monitor) next.set('predicate', predicate);
  }
  const change = (values: Values, reset = false) => {
    const update = parameters(reset ? values : { ...p, since: undefined, ...values });
    if (!reset && p.view) update.set('view', p.view);
    draft(update);
    setParams(update, { replace: true });
  };
  const since = question?.op === 'monitor' ? question.since : undefined;
  const { monitors } = useFollowed();
  // The inbox keeps what has been read of a question the server follows.
  const inInbox = followedBy(question, monitors)?.state === 'active';
  const mark =
    !inInbox && saved && saved.params === next.toString() && request.data && question?.op === 'monitor'
      ? async () => {
          const newer = new URLSearchParams(next);
          if (p.code) newer.set('code', JSON.stringify({ ...question, since: request.data!.as_of }));
          else newer.set('since', request.data!.as_of);
          const after = await store.save({ ...saved, params: newer.toString() });
          navigate(viewHref(after), { replace: true });
        }
      : undefined;
  const name = op === 'discover' && !p.code ? v.presets.find((o) => o.value === preset)!.label : operations.find((o) => o.id === op)!.label;
  useTitle(saved?.name ?? 'Explore');
  const content = (
    <>
      {p.code ? (
        <div className="explore-custom">
          <span>Custom query</span>
          <Button size="sm" onClick={() => change({ op }, true)}>
            Back to filters
          </Button>
        </div>
      ) : (
        <ExploreFilters p={p} v={v} change={change} />
      )}
      {monitor && since && (
        <div className="explore-custom">
          <span>Changes first reported after {dayText(since)}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => change(p.code ? { code: JSON.stringify({ ...question, since: undefined }) } : { since: undefined })}
          >
            Show earlier changes
          </Button>
        </div>
      )}
      {monitor && question && <FollowMonitor key={JSON.stringify([server.key, question])} question={question} />}
      {request.error ? (
        <p className="explore-warning" role="alert">
          {request.error.message}
        </p>
      ) : hint ? (
        <Hint text={hint} p={p} v={v} change={change} />
      ) : request.data && question ? (
        <Matches
          key={JSON.stringify([server.key, lens, card?.you.id, raw, request.data.as_of])}
          question={question}
          first={request.data}
          preset={p.code ? 'custom' : preset}
          mark={mark}
          refresh={refresh}
        />
      ) : (
        <SkelRows n={5} />
      )}
    </>
  );
  return (
    <div className="explore-page">
      <PageHeader
        title={saved?.name ?? 'Explore'}
        actions={
          <>
            <QueryEditor question={question} raw={p.code} apply={(code, op) => change({ code, op }, true)} />
            {lens === 'me' && (
              <KeepQuestion
                saved={saved}
                store={store}
                params={next.toString()}
                monitor={monitor}
                initial={name}
                disabled={!request.data || waiting}
                show={(view) => {
                  if (view) navigate(viewHref(view), { replace: true });
                  else setParams(next, { replace: true });
                }}
              />
            )}
          </>
        }
      />
      <div className="explore-body">
        <Tabs
          label="Graph operations"
          tabs={operations.map((item) => ({ ...item, content: item.id === op && ready ? content : null }))}
          value={op}
          onChange={(id) =>
            change({ op: id, from: !p.code && id !== 'discover' ? p.from : undefined, to: id === 'path' || id === 'shared' ? p.to : undefined }, true)
          }
        />
        {!ready && <SkelRows n={4} />}
      </div>
    </div>
  );
}
