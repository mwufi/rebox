/** Who you are in this graph, at the foot of the sidebar. */
import { Bot, Code, Inbox, LogIn, LogOut, Moon, Settings, Sun } from 'lucide-react';
import { useState } from 'react';
import type { GraphRole, ServerCard } from '../api';
import { initials } from '../lib/format';
import { useTheme } from '../lib/hooks';
import { useSession } from '../lib/session';
import { Button, Menu, type MenuItem } from '../ui';
import { SignInDialog } from './SignIn';

export const ROLE_NAMES: Record<GraphRole, string> = { member: 'Member', editor: 'Editor', steward: 'Steward', owner: 'Owner' };
const TOKENS: Partial<Record<ServerCard['you']['role'], string>> = { admin: 'Operator', worker: 'Bot', ingest: 'Bot' };

export function AccountMenu() {
  const { card, problem, signOut, asEveryone } = useSession();
  const [theme, toggleTheme] = useTheme();
  const [signingIn, setSigningIn] = useState(false);
  const dark = theme === 'dark' || (theme === 'system' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const you = card?.you;
  const signedIn = you !== undefined && you.role !== 'anonymous';
  const can = you?.can;

  const items: MenuItem[] = [
    ...(can && (you?.role === 'user' || can.manage) ? [{ label: 'Settings', icon: <Settings size={15} />, to: '/settings' }] : []),
    ...(you?.role === 'user' && can?.suggest && !can.review ? [{ label: 'Your suggestions', icon: <Inbox size={15} />, to: '/review' }] : []),
    ...(can ? [] : [{ label: 'Review', icon: <Inbox size={15} />, to: '/review' }]),
    { label: 'Bots', icon: <Bot size={15} />, to: '/workers' },
    { label: 'API', icon: <Code size={15} />, to: '/api' },
    'separator',
    { label: dark ? 'Light theme' : 'Dark theme', icon: dark ? <Sun size={15} /> : <Moon size={15} />, onSelect: toggleTheme },
    ...(signedIn ? (['separator', { label: 'Sign out', icon: <LogOut size={15} />, onSelect: signOut }] as MenuItem[]) : []),
  ];
  const role = you?.role === 'user' ? ROLE_NAMES[you.graph_role ?? 'member'] : you && TOKENS[you.role];
  const name = you?.name || you?.id || role || 'Signed in';

  return (
    <div className="account">
      {!signedIn && !asEveryone && card && !problem && (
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
              {role !== name && <span className="account-role">{role}</span>}
            </button>
          ) : (
            <button type="button" className="icon-btn frame" aria-label="More">
              <Settings size={16} />
            </button>
          )
        }
      />
      <SignInDialog open={signingIn} onOpenChange={setSigningIn} />
    </div>
  );
}
