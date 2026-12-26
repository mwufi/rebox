/** How to have a view made or changed: an assistant does it, with words this puts together. */
import { Copy } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { PageView } from '../api';
import { useApi } from '../lib/hooks';
import { useSession } from '../lib/session';
import { sentence } from '../lib/signin';
import { askAgain } from '../lib/hooks';
import { VIEWS_KEY } from '../lib/views';
import { Button, Dialog, Labeled, TextArea, toast } from '../ui';

const lines = (text: string) => text.split('\n').map((l) => l.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean);

/** What to say to an assistant that is connected to the graph. */
export function promptFor(graph: string, text: string, page?: Pick<PageView, 'id' | 'name'>): string {
  const wanted = lines(text).map((l) => `- ${l}`);
  return page
    ? [`In ${graph} on Rebox, change my view "${page.name}" (id ${page.id}):`, ...wanted].join('\n')
    : [`In ${graph} on Rebox, make me a view for these questions:`, ...wanted].join('\n');
}

export function AskForView({ page, onClose }: { page?: PageView; onClose: () => void }) {
  const client = useApi();
  const navigate = useNavigate();
  const { card } = useSession();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const asked = lines(text).length > 0;

  const copy = () =>
    navigator.clipboard.writeText(promptFor(card?.name ?? 'my graph', text, page)).then(
      () => {
        toast('Copied. Paste it to your assistant.');
        onClose();
      },
      () => toast('This browser did not allow copying', { tone: 'error' }),
    );
  const startEmpty = async () => {
    setBusy(true);
    try {
      const made = await client.makePage(card?.you.spaces?.includes('me') ? 'me' : 'team', { name: 'New view', blocks: [] });
      askAgain(VIEWS_KEY);
      onClose();
      navigate(`/v/${made.id}`);
    } catch (err) {
      toast(sentence(err), { tone: 'error' });
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={page ? 'Change this view' : 'New view'}
      description={page ? 'Say what should be different. Your assistant makes the change, and you can undo it here.' : 'Write down what you want to know. Your assistant turns it into a page that stays up to date.'}
      actions={
        <>
          {!page && (
            <Button variant="ghost" disabled={busy} onClick={() => void startEmpty()}>
              Start with an empty page
            </Button>
          )}
          <Button variant="primary" icon={<Copy size={14} />} disabled={!asked} onClick={() => void copy()}>
            Copy for your assistant
          </Button>
        </>
      }
    >
      <Labeled label={page ? 'What to change' : 'Questions, one on each line'}>
        {(id) => (
          <TextArea
            id={id}
            rows={5}
            autoFocus
            value={text}
            placeholder={page ? 'Only show the last 30 days' : 'What did I work on this week?\nWhich projects got the most sessions?'}
            onChange={(e) => setText(e.target.value)}
          />
        )}
      </Labeled>
      <p className="muted small">
        It has to be connected and allowed to make views.{' '}
        <Link to="/settings/assistants" className="text-link" onClick={onClose}>
          Your assistants
        </Link>
      </p>
    </Dialog>
  );
}
