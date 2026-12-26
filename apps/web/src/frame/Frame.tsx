/** The app frame: the graph's colour around a white sheet. A sidebar on a wide screen, a drawer on a phone. */
import { Dialog as Base } from '@base-ui/react/dialog';
import { Menu as MenuIcon, Search } from 'lucide-react';
import { Suspense, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { AccessIcon } from '../components/Audience';
import { AddContext } from '../components/AddEntry';
import { Boundary } from '../components/Boundary';
import { NewEntry, type Asked } from '../components/EditFact';
import { LensNotice } from '../components/Lens';
import { MovedNotice, StaleNotice } from '../components/Notices';
import { ServerGate } from '../components/Servers';
import { SignInReturn } from '../components/SignIn';
import { graphColors } from '../lib/graphColor';
import { kindLooks, kindStyles } from '../lib/kinds';
import { LiveUpdates } from '../lib/live';
import { hostLabel } from '../lib/servers';
import { useSession } from '../lib/session';
import { usePhone } from '../lib/useMedia';
import { IconButton, Toaster, TooltipProvider } from '../ui';
import { CommandPalette } from './CommandPalette';
import { GraphRail, Sidebar } from './Sidebar';

const SearchContext = createContext<() => void>(() => {});
/** Opens search over whatever page is showing. */
export const useOpenSearch = () => useContext(SearchContext);

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable);

export function useGraphColor() {
  const { server, servers } = useSession();
  const color = useMemo(
    () => graphColors(servers.some((s) => s.key === server.key) ? servers : [...servers, server], window.location.host).get(server.key)!,
    [server, servers],
  );
  useEffect(() => {
    document.documentElement.style.setProperty('--g', color);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  }, [color]);
}

export function Layout() {
  const { problem, card, server, servers, lens } = useSession();
  const { pathname } = useLocation();
  const phone = usePhone();
  const [searching, setSearching] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [asked, setAsked] = useState<Asked>({});
  const [adding, setAdding] = useState(false);
  const sheet = useRef<HTMLElement>(null);
  const kindCss = useMemo(() => kindStyles(kindLooks(card?.kinds ?? [])), [card]);
  const openSearch = useCallback(() => {
    setDrawer(false);
    setSearching(true);
  }, []);
  const openAdd = useCallback((ask: Asked) => {
    setDrawer(false);
    setAsked(ask);
    setAdding(true);
  }, []);
  useGraphColor();

  useEffect(() => {
    sheet.current?.scrollTo?.(0, 0);
    window.scrollTo(0, 0);
    setDrawer(false);
  }, [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = (e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing(e.target));
      if (!k) return;
      e.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  const rail = servers.length > 1;
  const page = (
    <main id="main" ref={sheet} className={`sheet${pathname === '/' || problem ? ' on-frame' : ''}`}>
      <LensNotice />
      <MovedNotice />
      <StaleNotice />
      {problem ? (
        <ServerGate />
      ) : (
        <Boundary key={lens} at={pathname}>
          <Suspense fallback={null}>
            <Outlet />
          </Suspense>
        </Boundary>
      )}
    </main>
  );

  return (
    <TooltipProvider delay={400}>
      <SearchContext.Provider value={openSearch}>
        <AddContext.Provider value={openAdd}>
          {kindCss && <style>{kindCss}</style>}
          <a href="#main" className="skip">
            Skip to content
          </a>
          {phone ? (
            <div className="app phone">
              <header className="topbar">
                <Base.Root open={drawer} onOpenChange={setDrawer}>
                  <Base.Trigger render={<IconButton variant="frame" label="Menu" icon={<MenuIcon size={20} />} tooltip={false} />} />
                  <Base.Portal>
                    <Base.Backdrop className="backdrop" />
                    <Base.Popup className="drawer">
                      <Base.Title className="sr-only">Menu</Base.Title>
                      {rail && <GraphRail />}
                      <Sidebar onSearch={openSearch} />
                    </Base.Popup>
                  </Base.Portal>
                </Base.Root>
                <span className="topbar-name">
                  {card?.name ?? server.name ?? hostLabel(server, window.location.host)} <AccessIcon access={card?.access} />
                </span>
                {!problem && <IconButton variant="frame" label="Search" icon={<Search size={20} />} onClick={openSearch} tooltip={false} />}
              </header>
              {page}
            </div>
          ) : (
            <div className="app" style={{ '--rail': rail ? '56px' : '0px' } as CSSProperties}>
              {rail && <GraphRail />}
              <Sidebar onSearch={openSearch} />
              {page}
            </div>
          )}
          <CommandPalette open={searching} onOpenChange={setSearching} />
          <NewEntry key={lens} {...asked} open={adding} onClose={() => setAdding(false)} />
          <SignInReturn />
          <LiveUpdates />
          <Toaster />
        </AddContext.Provider>
      </SearchContext.Provider>
    </TooltipProvider>
  );
}
