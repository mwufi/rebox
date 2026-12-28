/** Who got in, who was refused, and who changed people, settings and bots or took data out. */
import { useCallback, useEffect, useState } from 'react';
import type { GraphRole, SecurityEvent } from '../../api';
import { ROLE_NAMES } from '../../components/AccountMenu';
import { saveFile } from '../../lib/csv';
import { hostOf, plural, relativeTime } from '../../lib/format';
import { useApi } from '../../lib/hooks';
import { sentence } from '../../lib/signin';
import { Button, Select, toast } from '../../ui';

const GROUPS = [
  { value: '', label: 'Everything' },
  { value: 'sign_in,sign_in.connected,sign_out', label: 'Sign-ins' },
  { value: 'sign_in.refused,token.refused,access.refused', label: 'Refused' },
  { value: 'account.made,account.changed,account.token_made,account.token_ended,account.link_made,invite.made,invite.cancelled,assistant.connected,assistant.ended', label: 'People' },
  { value: 'settings.changed,template.added,question_template.installed,sample.removed,vocabulary.changed,alert.tested,bot.made,bot.changed,bot.token_made,app.connected,app.ended,upstream.added,upstream.key_changed,upstream.removed', label: 'Settings, bots and apps' },
  { value: 'list.shared,list.revoked,team.exported,team.deleted,log.exported,people.exported,entry.removed,removal.dismissed,removal.lifted,removal.kept_out,upstream.sent', label: 'Data taken out or deleted' },
];

const HOW: Record<string, string> = { link: 'with a link', setup: 'with the setup link', token: 'with an access token', google: 'with Google', x: 'with X', cosign: 'with Cosign', sso: 'with single sign-on' };
const REASONS: Record<string, string> = {
  not_invited: 'not invited',
  access_ended: 'their access has ended',
  invalid_invite: 'the link no longer works',
  wrong_email: 'the invite is for another address',
  invalid_code: 'the sign-in had expired',
  provider_refused: 'the provider refused',
};
const FIELDS: Record<string, string> = {
  access: 'who can read',
  writes: 'changes by members',
  joining: 'who can join',
  join_domains: 'the domains that can join',
  licence: 'the licence',
  description: 'the description',
  contact: 'the contact',
  name: 'the name',
};
const REACH: Record<string, string> = { everyone: 'what everyone sees', team: 'the Team space', me: 'all that they see' };
const role = (r: unknown) => ROLE_NAMES[r as GraphRole] ?? String(r);
const list = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** What happened, as the rest of a sentence that starts with who did it. */
export function whatHappened({ action, actor, target, detail: d }: SecurityEvent): string {
  const self = target !== null && target.id === actor?.id;
  const whose = self ? 'their own account' : (target?.name ?? target?.id ?? '');
  const how = HOW[String(d.how)] ?? '';
  switch (action) {
    case 'sign_in':
      return `signed in ${how}`.trim();
    case 'sign_in.connected':
      return `can now sign in ${how}`.trim();
    case 'sign_in.refused':
      return `could not sign in: ${REASONS[String(d.reason)] ?? 'refused'}`;
    case 'token.refused':
      return 'used an access token that does not work';
    case 'access.refused':
      return 'asked for something their role does not allow';
    case 'sign_out':
      return d.where === 'here' ? 'signed out' : d.where === 'others' ? 'signed out their other devices' : 'signed out everywhere';
    case 'account.made':
      return self ? `joined as ${role(d.role)}` : `added ${whose} as ${role(d.role)}`;
    case 'account.changed': {
      const parts = [];
      if (Array.isArray(d.status)) parts.push(d.status[1] === 'revoked' ? `removed access for ${whose}` : `gave access back to ${whose}`);
      if (Array.isArray(d.role)) parts.push(self ? `went from ${role(d.role[0])} to ${role(d.role[1])}` : `changed ${whose} from ${role(d.role[0])} to ${role(d.role[1])}`);
      if (Array.isArray(d.name)) parts.push(`renamed ${d.name[0] ?? target?.id} to ${d.name[1] ?? target?.id}`);
      return list(parts);
    }
    case 'account.token_made':
      return `made an access token for ${whose}`;
    case 'account.token_ended':
      return `ended the access token of ${whose}`;
    case 'account.link_made':
      return `made a sign-in link for ${whose}`;
    case 'invite.made':
      return `made an invite for ${d.email ?? (Number(d.uses) > 1 ? `up to ${d.uses} people` : 'one person')} as ${role(d.role)}`;
    case 'invite.cancelled':
      return 'cancelled an invite';
    case 'settings.changed':
      return `changed ${list(Object.keys(d).map((k) => FIELDS[k] ?? k))}`;
    case 'template.added':
      return `added the ${target?.id} template`;
    case 'question_template.installed':
      return `${d.changed ? 'changed' : 'added'} the questions of ${target?.id}`;
    case 'sample.removed':
      return 'removed the sample entries';
    case 'vocabulary.changed':
      return d.kind ? `changed the kind ${d.kind}` : `changed ${plural(Array.isArray(d.fields) ? d.fields.length : 1, 'field')}`;
    case 'alert.tested':
      return 'sent a test alert';
    case 'assistant.connected':
      return `connected the assistant ${d.name}${d.from ? (d.from === 'localhost' ? ' on a computer' : ` from ${d.from}`) : ''}, which sees ${REACH[String(d.sees)] ?? d.sees}${d.writes ? ' and can add notes and views and suggest changes' : ''}`;
    case 'assistant.ended':
      return d.reason === 'token_reused' ? `lost the assistant ${d.name}: its token was used twice, so somebody may have a copy` : `ended the assistant ${d.name}`;
    case 'app.connected':
      return `connected the app ${d.name}${d.edits === 'publish' ? ', which can publish changes' : d.edits === 'suggest' ? ', which can suggest changes' : ''}`;
    case 'app.ended':
      return `ended the app ${d.name}`;
    case 'upstream.added':
      return `started following ${d.name} (${hostOf(String(d.address))})`;
    case 'upstream.key_changed':
      return d.can ? `set the key that ${d.can === 'publish' ? 'publishes facts on' : 'suggests facts to'} ${d.name}` : `removed the key for ${d.name}`;
    case 'upstream.removed':
      return `stopped following ${d.name}`;
    case 'upstream.sent':
      return `${d.as === 'publish' ? 'published' : 'suggested'} ${plural(Number(d.facts), 'fact')} ${d.as === 'publish' ? 'on' : 'to'} ${d.name}`;
    case 'bot.made':
      return `added the bot ${target?.id}`;
    case 'bot.changed':
      return `changed the bot ${target?.id}`;
    case 'bot.token_made':
      return `made a new token for the bot ${target?.id}`;
    case 'list.shared':
      return d.updated ? 'updated a shared list' : 'shared a list by link';
    case 'list.revoked':
      return 'turned off a list link';
    case 'team.exported':
      return `downloaded ${d.format === 'json' ? 'everything in the Team space' : 'a table from the Team space'}`;
    case 'team.deleted':
      return `deleted ${({ fields: 'a Team field', pipelines: 'a Team pipeline', notes: 'a Team note', tasks: 'a Team task' } as Record<string, string>)[String(d.what)] ?? 'something'}`;
    case 'log.exported':
      return 'downloaded this log';
    case 'people.exported':
      return 'downloaded the list of people';
    case 'entry.removed':
      return `took an entry down (removal ${target?.id})`;
    case 'removal.dismissed':
      return `turned down removal request ${target?.id}`;
    case 'removal.lifted':
      return `lifted removal ${target?.id}`;
    case 'removal.kept_out':
      return `kept an entry out (removal ${target?.id})`;
    default:
      return action;
  }
}

const TOKENS: Record<string, string> = { admin: 'The server’s operator', ingest: 'The server’s bots' };
const who = (e: SecurityEvent) => (e.actor ? (e.actor.name ?? TOKENS[e.actor.id] ?? e.actor.id) : 'Someone');

export function SecurityLog() {
  const client = useApi();
  const [group, setGroup] = useState('');
  const [page, setPage] = useState<{ events: SecurityEvent[]; next: number | null }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const read = useCallback(
    async (before?: number, signal?: AbortSignal) => {
      setBusy(true);
      try {
        const more = await client.securityLog({ action: group || undefined, before, signal });
        setPage((p) => ({ events: before && p ? [...p.events, ...more.events] : more.events, next: more.next }));
        setError(undefined);
      } catch (err) {
        if (!signal?.aborted) setError(sentence(err));
      }
      if (!signal?.aborted) setBusy(false);
    },
    [client, group],
  );
  useEffect(() => {
    const ctl = new AbortController();
    void read(undefined, ctl.signal);
    return () => ctl.abort();
  }, [read]);

  const download = async () => {
    try {
      saveFile(await client.download('/v0/admin/log.csv'), `security-log-${hostOf(client.base || window.location.href)}.csv`);
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
  };

  if (error) return <p className="settings-error">{error}</p>;
  if (!page) return null;
  return (
    <div className="settings-body wide">
      <section>
        <header className="settings-head">
          <Select label="Show" value={group} onChange={setGroup} options={GROUPS} />
          <Button onClick={() => void download()}>Download CSV</Button>
        </header>
        {page.events.length === 0 && <p className="muted">Nothing here yet.</p>}
        <ul className="settings-list log">
          {page.events.map((e) => (
            <li key={e.id}>
              <span className="grow">
                <b>{who(e)}</b> {whatHappened(e)}
                {Number(e.detail.times) > 0 && <span className="muted"> · {plural(Number(e.detail.times), 'more time')} that minute</span>}
              </span>
              <span className="muted small">{e.address}</span>
              <time className="muted small" dateTime={e.at} title={new Date(e.at).toLocaleString()}>
                {relativeTime(e.at)}
              </time>
            </li>
          ))}
        </ul>
        {page.next !== null && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void read(page.next!)}>
            More
          </Button>
        )}
      </section>
    </div>
  );
}
