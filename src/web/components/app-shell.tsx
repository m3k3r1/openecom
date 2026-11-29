// The frame around every page of the app: the sidebar with the product's
// name, the workspace, the navigation and the account, a drawer in its place
// on a phone, the notice strip, and the page itself in a panel that scrolls.

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { LogIn, LogOut, PanelLeft, Settings, SunMoon, User } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { productName } from '../../shared/name';
import { cn } from '../lib/cn';
import { appStateQuery, sessionQuery } from '../lib/queries';
import { sessionChanged, signOut } from '../lib/session';
import { isActiveItem, type NavItem, navGroupsFor } from '../navigation';
import { StateNotice } from './state-notice';
import { ThemeChoice } from './theme-choice';
import { buttonVariants } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Skeleton } from './ui/skeleton';

// One row of the sidebar. The active row has a tint and a bar at its left edge.
const NAV_ROW_CLASS =
  'relative flex h-8 w-full cursor-pointer items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm text-sidebar-foreground/70 outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent/50 hover:text-sidebar-foreground focus-visible:ring-2 aria-expanded:bg-sidebar-accent/50 [&_svg]:size-4 [&_svg]:shrink-0 [&>span:last-child]:truncate';
const NAV_ROW_ACTIVE_CLASS =
  'bg-sidebar-accent font-medium text-sidebar-accent-foreground before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary';

function NavRow({ item, pathname, onNavigate }: { item: NavItem; pathname: string; onNavigate: () => void }) {
  const active = isActiveItem(item, pathname);
  const Icon = item.icon;
  return (
    <li className="relative">
      <Link
        to={item.to}
        onClick={onNavigate}
        aria-current={active ? 'page' : undefined}
        className={cn(NAV_ROW_CLASS, active && NAV_ROW_ACTIVE_CLASS)}
      >
        <Icon aria-hidden />
        <span>{item.label}</span>
      </Link>
    </li>
  );
}

/** The workspace the session works in, in the place a project switcher would have. */
function WorkspaceBox({ onNavigate }: { onNavigate: () => void }) {
  const { data: appState } = useQuery(appStateQuery);
  const workspace = appState?.workspace ?? null;

  let name: ReactNode = <Skeleton className="h-4 w-28" />;
  let detail: ReactNode = <Skeleton className="mt-1.5 h-3 w-20" />;
  if (appState) {
    name = workspace ? workspace.name : 'Sample data';
    detail = workspace ? (appState.mode === 'hosted' ? 'Hosted' : 'Self-hosted') : 'Not signed in';
  }

  return (
    <div className="flex items-stretch rounded-lg border border-sidebar-border bg-card">
      <div className="min-w-0 flex-1 px-3 py-2">
        <div className="truncate text-sm font-medium text-foreground">{name}</div>
        <div className="truncate text-xs text-muted-foreground">{detail}</div>
      </div>
      {workspace ? (
        <Link
          to="/settings"
          onClick={onNavigate}
          aria-label="Workspace settings"
          className="flex w-12 shrink-0 items-center justify-center rounded-r-lg border-l border-sidebar-border text-muted-foreground transition-colors outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Settings className="size-4" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}

/** The last rows of the sidebar: the account menu for a signed-in user, and the way in for a visitor. */
function AccountRows({ onNavigate }: { onNavigate: () => void }) {
  const session = useQuery(sessionQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      // Whether or not the server answered, what the page holds is read again for the session there is now.
      await sessionChanged(queryClient);
      setSigningOut(false);
      onNavigate();
      void navigate({ to: '/' });
    }
  }

  if (session.isPending) {
    return (
      <li className="flex h-8 items-center gap-2 p-2">
        <Skeleton className="size-4" />
        <Skeleton className="h-4 flex-1" />
      </li>
    );
  }

  const theme = (
    <DropdownMenuGroup>
      <DropdownMenuLabel>Theme</DropdownMenuLabel>
      <div className="px-1 pb-1">
        <ThemeChoice />
      </div>
    </DropdownMenuGroup>
  );

  if (!session.data) {
    return (
      <>
        <li className="relative">
          <Link to="/sign-in" onClick={onNavigate} className={NAV_ROW_CLASS}>
            <LogIn aria-hidden />
            <span>Sign in</span>
          </Link>
        </li>
        <li className="relative">
          <DropdownMenu>
            <DropdownMenuTrigger className={NAV_ROW_CLASS}>
              <SunMoon aria-hidden />
              <span>Theme</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" className="w-56">
              {theme}
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      </>
    );
  }

  return (
    <li className="relative">
      <DropdownMenu>
        <DropdownMenuTrigger className={NAV_ROW_CLASS} aria-label="Open account menu">
          <User aria-hidden />
          <span>{session.data.email}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" className="w-56">
          <DropdownMenuItem asChild>
            <Link to="/settings" onClick={onNavigate}>
              <Settings aria-hidden />
              Settings
            </Link>
          </DropdownMenuItem>
          {theme}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={signingOut} onSelect={() => void handleSignOut()}>
            <LogOut aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function SidebarContents({ onNavigate }: { onNavigate: () => void }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { data: appState } = useQuery(appStateQuery);
  return (
    <div className="flex size-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex flex-col px-3 pt-3 pb-1">
        <Link to="/" onClick={onNavigate} className="px-1 pb-2 text-base font-semibold text-sidebar-foreground">
          {productName}
        </Link>
        <WorkspaceBox onNavigate={onNavigate} />
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        <nav aria-label="Main navigation">
          {navGroupsFor(appState).map((group) => (
            <div key={group.label} className="relative flex w-full min-w-0 flex-col p-2 py-1">
              <div className="flex h-7 shrink-0 items-center rounded-md px-2 text-xs font-medium tracking-wider text-sidebar-foreground/70 uppercase">
                {group.label}
              </div>
              <ul className="flex w-full min-w-0 flex-col text-sm">
                {group.items.map((item) => (
                  <NavRow key={String(item.to)} item={item} pathname={pathname} onNavigate={onNavigate} />
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>

      <div className="flex flex-col border-t border-sidebar-border p-2 pb-safe">
        <ul className="flex w-full min-w-0 flex-col text-sm">
          <AccountRows onNavigate={onNavigate} />
        </ul>
      </div>
    </div>
  );
}

/** The frame of a page of the app. The page goes in as its child. */
export function AppShell({ children }: { children: ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const closeDrawer = () => setDrawerOpen(false);

  return (
    <div className="flex h-[100dvh] min-h-0 w-full overflow-hidden bg-sidebar">
      <aside className="hidden w-60 shrink-0 md:block">
        <SidebarContents onNavigate={closeDrawer} />
      </aside>

      <DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 animate-fade-in bg-black/50 md:hidden" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 w-60 animate-slide-in-left shadow-xl outline-none md:hidden"
          >
            <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
            <SidebarContents onNavigate={closeDrawer} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background md:mt-2 md:rounded-tl-lg md:border-t md:border-l md:border-sidebar-border">
        <div className="flex shrink-0 items-center gap-1 border-b border-border bg-card px-2 py-1.5 md:hidden">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation"
            className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
          >
            <PanelLeft aria-hidden />
          </button>
          <Link to="/" className="ml-1 font-semibold text-foreground">
            {productName}
          </Link>
        </div>
        <StateNotice />
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      </main>
    </div>
  );
}
