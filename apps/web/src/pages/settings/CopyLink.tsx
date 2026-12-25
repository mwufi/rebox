import { Copy } from 'lucide-react';
import { Button, Input, toast } from '../../ui';

export function CopyLink({ link }: { link: string }) {
  return (
    <div className="copy-link">
      <Input readOnly value={link} aria-label="Link" onFocus={(e) => e.target.select()} />
      <Button
        variant="primary"
        icon={<Copy size={14} />}
        onClick={() =>
          void navigator.clipboard.writeText(link).then(
            () => toast('Copied'),
            () => toast('Select the link and copy it', { tone: 'error' }),
          )
        }
      >
        Copy
      </Button>
    </div>
  );
}
