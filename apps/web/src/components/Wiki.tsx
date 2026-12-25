/** Generated wiki article for an entity (CONTRACTS §14). Editors can write one; anyone can when the API says wikis are public. */
import { useEffect, useState } from 'react';
import { ApiError, type Wiki } from '../api';
import { relativeTime } from '../lib/format';
import { primeCache, useApi, useAsync } from '../lib/hooks';
import { Markdown } from '../lib/markdown';
import { useSession } from '../lib/session';
import { Button } from '../ui';

type Missing = { missing: true; can_generate: boolean; public: boolean };

function generateError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) return 'Only editors can do this.';
    if (err.status === 429) return `Rate limit reached; try again in ${err.body?.retry_after ?? 60}s.`;
    if (err.status === 503) return 'Wiki generation is turned off on this server.';
    if (err.status === 502) return 'The model call failed. Try again in a minute.';
    return err.message;
  }
  return (err as Error)?.message ?? 'Generation failed.';
}

export function WikiSection({ id, name }: { id: string; name: string }) {
  const client = useApi();
  const key = `wiki:${id}`;
  const r = useAsync<Wiki | Missing>(key, (signal) =>
    client.wiki(id, { signal }).catch((err: unknown) => {
      if (err instanceof ApiError && err.status === 404 && err.body?.error === 'not_found' && 'can_generate' in (err.body ?? {})) {
        return { missing: true, can_generate: Boolean(err.body?.can_generate), public: Boolean(err.body?.public) } as Missing;
      }
      throw err;
    }),
  );
  const [local, setLocal] = useState<Wiki | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLocal(null);
    setError(null);
  }, [id]);

  const data = local ?? r.data;
  const wiki = data && !('missing' in data) ? data : null;
  const you = useSession().card?.you;
  const allowed = Boolean(data?.public) || you?.role === 'admin' || Boolean(you?.can?.team);
  const canGenerate = allowed && Boolean(data && (data.can_generate ?? !('missing' in data)));

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const w = await client.generateWiki(id, { force: Boolean(wiki && !wiki.stale) });
      primeCache(key, w);
      setLocal(w);
    } catch (err) {
      setError(generateError(err));
    } finally {
      setBusy(false);
    }
  };

  const action = canGenerate && (
    <Button size="sm" variant={wiki ? 'ghost' : 'default'} onClick={generate} disabled={busy} aria-busy={busy}>
      {busy ? 'Writing…' : wiki ? (wiki.stale ? 'Update' : 'Write again') : 'Write an article'}
    </Button>
  );
  // Nothing to read and nothing the reader could do about it.
  if (!wiki && !action && !error) return null;

  return (
    <section className="wiki" aria-label="Article">
      {wiki ? (
        <article className={`wiki-article${busy ? ' busy' : ''}`}>
          <Markdown source={wiki.content_md} idPrefix={`wiki-${id.replace(/[^a-z0-9]/gi, '-')}`} />
          <p className="wiki-foot">
            Written by {wiki.model} {relativeTime(wiki.generated_at)}
            {wiki.stale && <span className="wiki-stale">New facts since</span>}
            {action}
          </p>
        </article>
      ) : (
        <p className="wiki-note">
          {busy ? `Writing about ${name} from its facts…` : 'No article yet'}
          {action}
        </p>
      )}
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
