/** /settings/questions: the question files on this graph (docs/TEMPLATES.md). A file is looked at before anything is added. */
import { Download, FileUp, Plus } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { ApiError, type Issue, type TemplatePreview } from '../../api';
import { labelOf } from '../../lib/facts';
import { kindLabel, plural, titled } from '../../lib/format';
import { clearCache, useApi, usePredicates } from '../../lib/hooks';
import { useQuestions } from '../../lib/questions';
import { useSession } from '../../lib/session';
import { sentence } from '../../lib/signin';
import { Button, Dialog, Labeled, TextArea, toast } from '../../ui';

const and = new Intl.ListFormat('en');

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      <ul>{children}</ul>
    </section>
  );
}

/** What adding a file would do, in the words of the graph. */
function Preview({ p }: { p: TemplatePreview }) {
  const { byId } = usePredicates();
  const added = new Map(p.kinds.adds.map((k) => [k.id, k.many]));
  const many = (kinds: string[]) => and.format(kinds.map((k) => added.get(k) ?? titled(kindLabel(k))));
  const STATE = { new: 'New', changed: 'Changed', same: 'Already here' };
  const has = p.kinds.has.length + p.fields.has.length;
  return (
    <div className="template-preview">
      <Part title="Questions">
        {p.questions.map((q) => (
          <li key={q.id}>
            <b>{q.title}</b>
            <span className="muted">{[STATE[q.state], q.pages.length && `shown on the pages of ${many(q.pages)}`].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </Part>
      {p.removes.length > 0 && (
        <Part title="Questions taken out">
          {p.removes.map((q) => (
            <li key={q.id}>{q.title}</li>
          ))}
        </Part>
      )}
      {p.kinds.adds.length > 0 && (
        <Part title="New kinds">
          {p.kinds.adds.map((k) => (
            <li key={k.id}>{k.many}</li>
          ))}
        </Part>
      )}
      {p.fields.adds.length + p.fields.widens.length > 0 && (
        <Part title="New fields and links">
          {p.fields.adds.map((f) => (
            <li key={f.id}>
              <b>{f.label}</b>
              <span className="muted">
                {f.object_kind ? `Links ${many(f.subject_kinds)} to ${f.object_kind === '*' ? 'any entry' : many([f.object_kind])}` : `A field on ${many(f.subject_kinds)}`}
              </span>
            </li>
          ))}
          {p.fields.widens.map((f) => (
            <li key={f.id}>
              <b>{labelOf(f.id, byId)}</b>
              <span className="muted">Is here, and will also be on {many(f.kinds)}</span>
            </li>
          ))}
        </Part>
      )}
      {has > 0 && <p className="muted small">Also uses {plural(has, 'kind or field', 'kinds and fields')} this graph has already. They stay as they are.</p>}
      {p.state === 'changed' && <p className="muted small">Views that people saved keep asking what they ask now.</p>}
    </div>
  );
}

function AddQuestions({ onClose }: { onClose: () => void }) {
  const client = useApi();
  const { refresh } = useSession();
  const file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<TemplatePreview>();
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [issues, setIssues] = useState<Issue[]>([]);
  const [busy, setBusy] = useState(false);
  const write = (next: string) => {
    setText(next);
    setError('');
    setIssues([]);
  };
  const run = async (what: (template: unknown) => Promise<void>) => {
    setError('');
    setIssues([]);
    setStale(false);
    let template: unknown;
    try {
      template = JSON.parse(text);
    } catch {
      return setError('This is not a complete JSON file.');
    }
    setBusy(true);
    try {
      await what(template);
    } catch (err) {
      const body = err instanceof ApiError ? err.body : null;
      if (body?.error === 'stale_preview' && body.preview) {
        setPreview(body.preview);
        setStale(true);
      } else {
        setPreview(undefined);
        setIssues(body?.issues ?? []);
        setError(body?.issues?.length ? 'This file cannot be added to this graph.' : sentence(err));
      }
    }
    setBusy(false);
  };
  const look = () => run(async (template) => setPreview(await client.previewQuestions(template)));
  const add = () =>
    run(async (template) => {
      const { state } = await client.installQuestions(template, preview!.basis);
      clearCache();
      refresh();
      toast(state === 'installed' ? 'Nothing had to change' : `${preview!.name} ${state === 'new' ? 'added' : 'updated'}`);
      onClose();
    });
  const done = preview?.state === 'installed';
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      width={560}
      title={preview ? preview.name : 'Add questions'}
      description={preview ? undefined : 'A question file is JSON. You see what it would add before anything changes.'}
      actions={
        preview ? (
          <>
            <Button onClick={() => setPreview(undefined)}>Back</Button>
            {done ? (
              <Button variant="primary" onClick={onClose}>
                Done
              </Button>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => void add()}>
                {preview.state === 'new' ? 'Add to this graph' : 'Update'}
              </Button>
            )}
          </>
        ) : (
          <Button variant="primary" disabled={busy || !text.trim()} onClick={() => void look()}>
            Preview
          </Button>
        )
      }
    >
      {preview ? (
        <>
          {stale && (
            <p className="settings-problem" role="alert">
              The graph changed after you looked. This is what the file would do now.
            </p>
          )}
          {done && <p>This graph has these questions already, just as they are in the file.</p>}
          {preview.was && preview.was.name !== preview.name && <p className="muted">It was called {preview.was.name}.</p>}
          <Preview p={preview} />
        </>
      ) : (
        <div className="invite-form">
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            hidden
            aria-label="Question file"
            onChange={async (e) => {
              const chosen = e.target.files?.[0];
              e.target.value = '';
              if (chosen) write(await chosen.text());
            }}
          />
          <div>
            <Button icon={<FileUp size={16} />} onClick={() => file.current?.click()}>
              Choose a file
            </Button>
          </div>
          <Labeled label="Or paste it here" error={error}>
            {(id) => <TextArea id={id} rows={12} className="mono" spellCheck={false} value={text} onChange={(e) => write(e.target.value)} />}
          </Labeled>
          {issues.length > 0 && (
            <ul className="template-issues" aria-label="What is wrong with the file">
              {issues.map((i) => (
                <li key={`${i.path} ${i.message}`}>
                  <span className="mono">{i.path || 'the file'}</span> {i.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  );
}

export function QuestionSettings() {
  const client = useApi();
  const { templates, error } = useQuestions();
  const [adding, setAdding] = useState(false);
  const save = async (id: string) => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(await client.questionTemplate(id), null, 2)], { type: 'application/json' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: `${id}.json` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
    }
  };
  return (
    <div className="settings-body wide">
      <p className="muted">Questions that people fill in, in Explore and on the pages of entries. Everyone who can read this graph can ask them.</p>
      <div>
        <Button icon={<Plus size={16} />} onClick={() => setAdding(true)}>
          Add questions
        </Button>
      </div>
      {error && <p role="alert">{sentence(error)}</p>}
      {templates?.map((t) => (
        <section key={t.id} aria-label={t.name}>
          <div className="settings-head">
            <h2>{t.name}</h2>
            <Button size="sm" variant="ghost" icon={<Download size={14} />} aria-label={`Download ${t.name}`} onClick={() => void save(t.id)}>
              Download
            </Button>
          </div>
          {t.description && <p className="muted">{t.description}</p>}
          <ul className="settings-list">
            {t.questions.map((q) => (
              <li key={q.id}>
                <span className="vocab-field">
                  <b>{q.title}</b>
                  {!!q.issues?.length && <span className="settings-problem">Cannot be asked any more: {q.issues.map((i) => i.message).join('; ')}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {adding && <AddQuestions onClose={() => setAdding(false)} />}
    </div>
  );
}
