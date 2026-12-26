import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { GraphAnswer, GraphQuestion } from '../api';
import { SkelRows } from '../components/bits';
import { DraftQuestion } from '../components/DraftQuestion';
import { KeepQuestion, QueryEditor } from '../components/ExploreActions';
import { FollowMonitor } from '../components/FollowMonitor';
import { ExploreFilters } from '../components/ExploreFilters';
import { ExploreQuestion } from '../components/ExploreQuestion';
import { ExploreResults } from '../components/ExploreResults';
import { choices, makeQuestion, operations, selection, type Choices, type Values } from '../lib/explore';
import { dayText, displayName, kindLabel } from '../lib/format';
import { useAgain, useApi, useAsync, useDebounced, usePredicates, useTitle } from '../lib/hooks';
import { followedBy, useFollowed } from '../lib/monitors';
import { ASK, inputKey, isInputKey, nameOf, useFilled, useQuestions, type InstalledQuestion } from '../lib/questions';
import { useSession } from '../lib/session';
import { findView, GRAPH_VIEW, useViews, viewHref } from '../lib/views';
import { Button, PageHeader, Tabs, toast } from '../ui';
import '../styles/explore.css';

/** An entry the reader could start with: which control it goes in, and its kind. */
interface Suggest {
  key: string;
  kind: string;
}

function suggestion(p: Values, v: Choices): Suggest | undefined {
  const { op, target } = selection(p, v);
  const key = op === 'overlap' ? 'via' : !p.from ? 'from' : 'to';
  const kind = op === 'overlap' ? target?.object_kind : (p.from?.split(':')[1] ?? v.kinds[0]);
  return op !== 'discover' && !p.code && !p.year && p.scope !== 'list' && !p[key] && kind && kind !== '*' ? { key, kind } : undefined;
}

function Hint({ text, suggest, p, change }: { text: string; suggest?: Suggest; p: Values; change: (values: Values) => void }) {
  const api = useApi();
  const kind = suggest?.kind;
  const { data } = useAsync(kind ? `suggest:${kind}` : null, (signal) => api.query({ find: kind!, where: [], limit: 6 }, { signal }));
  const entries = (data?.results ?? []).filter((e) => e.name && !Object.values(p).includes(e.id)).slice(0, 4);
  return (
    <div className="explore-empty">
      <p>{text}</p>
      {entries.length > 0 && (
        <div className="explore-examples">
          <span>{kindLabel(kind!, 1)}</span>
          {entries.map((entity) => (
            <Button key={entity.id} variant="ghost" size="sm" onClick={() => change({ [suggest!.key]: entity.id })}>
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
  for (const [k, v] of Object.entries(values)) {
    // An input that was cleared differs from one nobody touched, which has its default.
    if ((v || (v === '' && isInputKey(k))) && k !== 'view') params.set(k, v);
  }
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
  const installed = useQuestions();
  const asking = p.op === ASK && !p.code;
  const chosen = asking ? (p.q ? installed.questions?.find((q) => nameOf(q) === p.q) : installed.questions?.[0]) : undefined;
  const given = useMemo(() => Object.fromEntries((chosen?.inputs ?? []).map((i) => [i.id, params.get(inputKey(i.id)) ?? undefined])), [chosen, params]);
  const filled = useFilled(chosen, given, p.v);
  const about = asking && filled.question ? chosen!.inputs.flatMap((i) => (i.type === 'entry' && given[i.id] ? [given[i.id]!] : [])) : [];
  const { data: named } = useAsync(about.length ? `names:${about.join()}` : null, (signal) => client.entities(about, { signal }));
  const { op: filter, preset, stage, predicate, find } = selection(p, v);
  const { question, hint } = asking ? filled : makeQuestion(p, v);
  const op = (asking && question?.op) || filter;
  const monitor = op === 'monitor';
  const { turn, refresh } = useRefresh(monitor);
  const ready = !loading && !!card && !(asking && !installed.questions && !installed.error);
  const raw = question && JSON.stringify(question);
  // While a draft is open, the question under it is neither shown nor asked.
  const [drafting, setDrafting] = useState(false);
  const input = useDebounced(raw, 180);
  const waiting = input !== raw;
  const asked = useAsync(ready && input && !waiting && !drafting ? `graph:${turn}:${input}` : null, (signal) => client.graph(question!, { signal }), {
    cache: false,
  });
  const request = { ...asked, data: useSteady((!waiting && input) || null, asked.data, monitor) };
  const open = findView(store.views, params.get('view'));
  const saved = open?.kind === GRAPH_VIEW && !open.shared ? open : undefined;
  // A filled-in question is kept as what it asks, so that it goes on meaning that when the question changes.
  const next = parameters(asking ? { code: raw } : p);
  next.set('op', op);
  if (!p.code && !asking) {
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
  const ask = (q: InstalledQuestion) => change({ op: ASK, q: nameOf(q), v: q.revision }, true);
  const suggest = asking ? filled.missing.flatMap((i): Suggest[] => (i.type === 'entry' ? [{ key: inputKey(i.id), kind: i.kinds[0]! }] : []))[0] : suggestion(p, v);
  const failed = request.error?.message ?? (asking ? (installed.error?.message ?? filled.error) : undefined);
  // Its form says what is wrong with a question that cannot be asked.
  const stopped = asking && !question && (!chosen || filled.changed || !!chosen.issues?.length || filled.problems.size > 0);
  const tab = asking ? ASK : op;
  const tabs = [...operations, ...(asking || installed.questions?.length ? [{ id: ASK, label: 'Questions' }] : [])];
  const name = chosen ? [named?.map(displayName).join(', '), chosen.title].filter(Boolean).join(' · ').slice(0, 120) : op === 'discover' && !p.code ? v.presets.find((o) => o.value === preset)!.label : operations.find((o) => o.id === op)!.label;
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
      ) : asking ? (
        !installed.error && (
          <ExploreQuestion
            questions={installed.questions ?? []}
            question={chosen}
            given={given}
            filled={filled}
            pick={ask}
            change={(values) =>
              change({ q: nameOf(chosen!), v: chosen!.revision, ...Object.fromEntries(Object.entries(values).map(([id, value]) => [inputKey(id), value])) })
            }
            update={() => change({ v: chosen!.revision })}
            aside={drafting}
          >
            {!!installed.questions?.length && (
              <DraftQuestion
                key={JSON.stringify([server.key, lens, card?.you.id])}
                questions={installed.questions}
                opened={setDrafting}
                ask={(q, values) => change({ op: ASK, q: nameOf(q), v: q.revision, ...Object.fromEntries(Object.entries(values).map(([id, value]) => [inputKey(id), value])) }, true)}
              />
            )}
          </ExploreQuestion>
        )
      ) : (
        <ExploreFilters p={p} v={v} change={change} />
      )}
      {!drafting && monitor && since && (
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
      {!drafting && monitor && question && <FollowMonitor key={JSON.stringify([server.key, question])} question={question} />}
      {drafting ? null : failed ? (
        <p className="explore-warning" role="alert">
          {failed}
        </p>
      ) : stopped ? null : hint ? (
        <Hint text={hint} suggest={suggest} p={p} change={change} />
      ) : request.data && question ? (
        <Matches
          key={JSON.stringify([server.key, lens, card?.you.id, raw, request.data.as_of])}
          question={question}
          first={request.data}
          preset={p.code || asking ? 'custom' : preset}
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
          !drafting && (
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
          )
        }
      />
      <div className="explore-body">
        <Tabs
          label="Graph operations"
          tabs={tabs.map((item) => ({ ...item, content: item.id === tab && ready ? content : null }))}
          value={tab}
          onChange={(id) =>
            change({ op: id, from: !p.code && id !== 'discover' ? p.from : undefined, to: id === 'path' || id === 'shared' ? p.to : undefined }, true)
          }
        />
        {!ready && <SkelRows n={4} />}
      </div>
    </div>
  );
}
