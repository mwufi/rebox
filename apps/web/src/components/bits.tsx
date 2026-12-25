import { Check, Copy } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { HANDLE_LABEL, kindLabel, type HandleKind } from '../lib/format';

export const entityPath = (id: string) => `/e/${encodeURIComponent(id)}`;
export const workerPath = (id: string) => `/workers/${encodeURIComponent(id)}`;
export const historyPath = (id: string) => `/e/${encodeURIComponent(id)}/history`;
export const graphPath = (id: string) => `/e/${encodeURIComponent(id)}/graph`;

export function KindGlyph({ kind }: { kind: string }) {
  return <span className="kind-glyph" data-kind={kind} aria-hidden="true" />;
}

export function KindTag({ kind, plural }: { kind: string; plural?: boolean }) {
  return (
    <span className="kind" data-kind={kind}>
      <KindGlyph kind={kind} />
      {plural ? kindLabel(kind) : kind}
    </span>
  );
}

export function HandleHint({ kind }: { kind: HandleKind }) {
  return (
    <span className="handle-hint" title={`Only known by this ${HANDLE_LABEL[kind]}; no real name yet`}>
      {HANDLE_LABEL[kind]}
    </span>
  );
}

export function Skel({ w = '100%', h = 14, style }: { w?: number | string; h?: number; style?: CSSProperties }) {
  return <span className="skel" style={{ width: w, height: h, ...style }} aria-hidden="true" />;
}

/** N skeleton rows at the same height as real rows, so content lands without shifting. */
export function SkelRows({ n, h = 41, className = 'facts' }: { n: number; h?: number; className?: string }) {
  return (
    <ul className={className} aria-busy="true" aria-label="loading">
      {Array.from({ length: n }, (_, i) => (
        <li key={i} style={{ minHeight: h }}>
          <Skel w={`${45 + ((i * 37) % 40)}%`} h={13} />
          <span />
          <Skel w={54} h={10} />
        </li>
      ))}
    </ul>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } finally {
        ta.remove();
      }
    }
    setDone(true);
    setTimeout(() => setDone(false), 1200);
  };
  return (
    <button type="button" className={`copy-btn${done ? ' done' : ''}`} onClick={copy} aria-label={done ? 'Copied' : label} title={label}>
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

export function ErrorBox({ error }: { error: Error }) {
  return (
    <div className="error-box" role="alert">
      {error.message}
    </div>
  );
}
