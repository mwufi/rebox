/** Who you are in this graph, at the foot of the sidebar. */
import { Bot, Code, Inbox, LogIn, LogOut, Moon, Settings, Sun } from 'lucide-react';
import { useState } from 'react';
import type { ServerCard } from '../api';
import { initials } from '../lib/format';
import { useTheme } from '../lib/hooks';
import { useSession } from '../lib/session';
import { Button, Dialog, Menu, type MenuItem } from '../ui';
import { TokenForm } from './Servers';

const ROLES: Partial<Record<ServerCard['you']['role'], string>> = { user: 'Member', admin: 'Owner', worker: 'Bot', ingest: 'Bot' };

export function AccountMenu() {
  const { card, server, problem, signIn, signOut } = useSession();
  const [theme, toggleTheme] = useTheme();
  const [signingIn, setSigningIn] = useState(false);
  const dark = theme === 'dark' || (theme === 'system' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const you = card?.you;
  const signedIn = you !== undefined && you.role !== 'anonymous';
  const can = you?.can;

  const items: MenuItem[] = [
    ...(can?.manage ? [{ label: 'Settings', icon: <Settings size={15} />, to: '/settings' }] : []),
    ...(can ? [] : [{ label: 'Review', icon: <Inbox size={15} />, to: '/review' }]),
    { label: 'Bots', icon: <Bot size={15} />, to: '/workers' },
    { label: 'API', icon: <Code size={15} />, to: '/api' },
    'separator',
    { label: dark ? 'Light theme' : 'Dark theme', icon: dark ? <Sun size={15} /> : <Moon size={15} />, onSelect: toggleTheme },
    ...(signedIn ? (['separator', { label: 'Sign out', icon: <LogOut size={15} />, onSelect: signOut }] as MenuItem[]) : []),
  ];
  const name = you?.name || you?.id || 'Signed in';

  return (
    <div className="account">
      {!signedIn && card && !problem && (
        <Button variant="frame" icon={<LogIn size={15} />} onClick={() => setSigningIn(true)} className="account-sign-in">
          Sign in
        </Button>
      )}
      <Menu
        label="Account"
        side="top"
        items={items}
        trigger={
          signedIn ? (
            <button type="button" className="account-btn">
              <span className="account-pic" aria-hidden="true">
                {initials(name)}
              </span>
              <span className="account-name">{name}</span>
              <span className="account-role">{ROLES[you.role]}</span>
            </button>
          ) : (
            <button type="button" className="icon-btn frame" aria-label="More">
              <Settings size={16} />
            </button>
          )
        }
      />
      <Dialog open={signingIn} onOpenChange={setSigningIn} title={`Sign in to ${card?.name ?? 'this graph'}`} width={400}>
        <TokenForm server={server} label="Your token" onDone={signIn} />
      </Dialog>
    </div>
  );
}
