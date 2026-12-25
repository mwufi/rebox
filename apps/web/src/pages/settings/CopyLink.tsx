import { Copy } from 'lucide-react';
import { Button, Input, toast } from '../../ui';

export function CopyLink({ link, label = 'Link' }: { link: string; label?: string }) {
  return (
    <div className="copy-link">
      <Input readOnly value={link} aria-label={label} onFocus={(e) => e.target.select()} />
      <Button
        variant="primary"
        icon={<Copy size={14} />}
        onClick={() =>
          void navigator.clipboard.writeText(link).then(
            () => toast('Copied'),
            () => toast(`Select the ${label.toLowerCase()} and copy it`, { tone: 'error' }),
          )
        }
      >
        Copy
      </Button>
    </div>
  );
}
