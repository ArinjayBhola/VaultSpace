'use client';

import { FileOperations } from '@/components/files/operations';
import { PrivacyLock } from '@/components/privacy-lock';
import { Tooltip } from '@/components/ui/tooltip';
import { useEffect, useRef, useState } from 'react';
import { GlobalSearch } from '@/components/search/global-search';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Layers3,
  PanelLeftClose,
  PanelLeftOpen,
  LayoutDashboard,
  FolderClosed,
  Clock3,
  Activity,
  Star,
  Files,
  Images,
  Link2,
  Trash2,
  Settings2,
  ShieldCheck,
  Menu,
  Plus,
  ChevronRight,
  MoreHorizontal,
  HardDrive,
  X,
} from 'lucide-react';
import { useUploads } from '@/components/uploads/upload-provider';
import { userTimeZone } from '@/lib/time';
import { QUERY_STALE_TIME } from '@/lib/cache-policy';
import { api, bytes } from '@/lib/client';
import type { Analytics } from '@/types';
import { useLocalPreference } from '@/hooks/use-local-preference';
const links = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/files', label: 'My files', icon: FolderClosed },
  { href: '/gallery', label: 'Gallery', icon: Images },
  { href: '/starred', label: 'Starred', icon: Star },
  { href: '/collections', label: 'Collections', icon: Layers3 },
  { href: '/shared', label: 'Shared links', icon: Link2 },
];
const moreLinks = [
  { href: '/recent', label: 'Recent', icon: Clock3 },
  { href: '/documents', label: 'Documents', icon: Files },
  { href: '/activity', label: 'Activity', icon: Activity },
];
function activeLink(pathname: string, href: string) {
  return (
    pathname === href ||
    (href === '/files' &&
      (pathname.startsWith('/folders/') || pathname.startsWith('/files/'))) ||
    (href === '/documents' && pathname.startsWith('/documents/')) ||
    (href === '/collections' && pathname.startsWith('/collections/'))
  );
}
export function Shell({
  children,
}: {
  children: React.ReactNode;
  user: { name: string; email: string };
}) {
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const router = useRouter();
  const [density] = useLocalPreference('vault-density', 'comfortable');
  const [sidebarMode, setSidebarMode] = useLocalPreference(
    'vault-sidebar',
    'expanded',
  );
  const collapsed = sidebarMode === 'collapsed';
  const { pick } = useUploads();
  const [mobile, setMobile] = useState(false);
  const navigation = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!mobile) return;
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = () =>
      Array.from(
        navigation.current?.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),summary',
        ) ?? [],
      ).filter((element) => element.getClientRects().length > 0);
    focusable()[0]?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobile(false);
      }
      if (event.key === 'Tab') {
        const targets = focusable();
        const first = targets[0];
        const last = targets.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener('keydown', keydown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', keydown);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [mobile]);
  const [logoutError, setLogoutError] = useState('');
  const { data } = useQuery({
    queryKey: ['analytics', userTimeZone()],
    queryFn: () =>
      api<Analytics>(
        '/api/analytics?timezone=' + encodeURIComponent(userTimeZone()),
      ),
    staleTime: QUERY_STALE_TIME,
    refetchInterval: QUERY_STALE_TIME,
  });
  async function logout() {
    try {
      await api('/api/auth/sign-out', {});
      queryClient.clear();
      router.push('/login');
      router.refresh();
    } catch (e) {
      setLogoutError(e instanceof Error ? e.message : 'Logout failed.');
    }
  }
  function renderLink({ href, label, icon: Icon }: (typeof links)[number]) {
    const active = activeLink(pathname, href);
    return (
      <Tooltip key={href} label={label}>
        <Link
          href={href}
          aria-label={label}
          className={`nav-link ${active ? 'active' : ''}`}
          onClick={() => setMobile(false)}
          aria-current={active ? 'page' : undefined}
        >
          <Icon size={17} />
          <span className="sidebar-label">{label}</span>
          {href === '/files' && data && (
            <span className="sidebar-count">{data.totalFiles}</span>
          )}
        </Link>
      </Tooltip>
    );
  }
  return (
    <div
      className="shell"
      data-density={density}
      data-sidebar={collapsed ? 'collapsed' : 'expanded'}
    >
      <a href="#workspace" className="visually-hidden">
        Skip to workspace
      </a>
      {mobile && (
        <button
          aria-label="Close navigation"
          className="dialog-overlay"
          style={{ border: 0, zIndex: 85 }}
          onClick={() => setMobile(false)}
        />
      )}
      <aside
        id="vault-sidebar"
        ref={navigation}
        className={`sidebar ${mobile ? 'open' : ''}`}
        role={mobile ? 'dialog' : undefined}
        aria-modal={mobile ? true : undefined}
        aria-label="Vault navigation"
      >
        <Tooltip label="Vaultspace overview">
          <Link
            className="brand"
            href="/"
            aria-label="Vaultspace overview"

            onClick={() => setMobile(false)}
          >
            <span className="sidebar-brand-icon">
              <Layers3 className="brand-symbol" strokeWidth={1.9} />
            </span>
            <span className="sidebar-label sidebar-brand-copy">
              <span>VAULTSPACE</span>
              <small>Personal vault</small>
            </span>
          </Link>
        </Tooltip>
        <Tooltip label="New upload">
          <button
            className="btn primary sidebar-upload"
            aria-label="New upload"

            onClick={() =>
              pick(
                pathname.startsWith('/folders/')
                  ? pathname.split('/')[2]
                  : null,
              )
            }
          >
            <Plus size={18} />
            <span className="sidebar-label">New upload</span>
          </button>
        </Tooltip>
        {mobile && (
          <Tooltip label="Close navigation">
            <button
              className="icon-btn mobile-nav-close"
              aria-label="Close navigation"
              onClick={() => setMobile(false)}
            >
              <X size={18} />
            </button>
          </Tooltip>
        )}
        <div className="sidebar-navigation">
          <div className="nav-label">LIBRARY</div>
          <nav aria-label="Main navigation">
            {links.map(renderLink)}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className={`nav-link sidebar-more-trigger ${moreLinks.some((link) => activeLink(pathname, link.href)) ? 'active' : ''}`}
                  aria-label="More destinations"
                >
                  <MoreHorizontal size={17} />
                  <span className="sidebar-label">
                    {moreLinks.find((link) => activeLink(pathname, link.href))
                      ?.label ?? 'More'}
                  </span>
                  <ChevronRight
                    className="sidebar-more-chevron sidebar-label"
                    size={14}
                  />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="sidebar-more-menu"
                  side="right"
                  align="end"
                  sideOffset={12}
                  collisionPadding={12}
                >
                  <DropdownMenu.Label className="sidebar-more-menu-label">
                    More in your vault
                  </DropdownMenu.Label>
                  {moreLinks.map(({ href, label, icon: Icon }) => (
                    <DropdownMenu.Item key={href} asChild>
                      <Link
                        href={href}
                        className={`sidebar-more-item ${activeLink(pathname, href) ? 'is-active' : ''}`}
                        onClick={() => setMobile(false)}
                        aria-current={
                          activeLink(pathname, href) ? 'page' : undefined
                        }
                      >
                        <Icon size={17} />
                        <span>{label}</span>
                        {activeLink(pathname, href) && (
                          <span
                            className="sidebar-current-dot"
                            aria-hidden="true"
                          />
                        )}
                      </Link>
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </nav>
        </div>
        <div className="storage-footer">
          <Tooltip label="Storage usage">
            <Link
              href="/analytics"
              aria-label="Storage usage"
              onClick={() => setMobile(false)}
              className={`nav-link sidebar-storage ${pathname === '/analytics' ? 'active' : ''}`}
              aria-current={pathname === '/analytics' ? 'page' : undefined}
            >
              <HardDrive size={17} />
              <span className="sidebar-label sidebar-storage-copy">
                <span>Storage</span>
                <small>
                  {data
                    ? `${bytes(data.activeBytes + data.trashedBytes + data.derivedBytes)} used`
                    : 'View usage'}
                </small>
              </span>
              <ChevronRight className="sidebar-label" size={14} />
            </Link>
          </Tooltip>
          <nav className="sidebar-footer-actions" aria-label="Vault utilities">
            <Tooltip label="Settings">
              <Link
                href="/settings"
                aria-label="Settings"
                onClick={() => setMobile(false)}
                className={`nav-link ${pathname === '/settings' ? 'active' : ''}`}
                aria-current={pathname === '/settings' ? 'page' : undefined}
              >
                <Settings2 size={17} />
                <span className="sidebar-label">Settings</span>
              </Link>
            </Tooltip>
            <Tooltip label="Trash">
              <Link
                href="/trash"
                aria-label="Trash"
                onClick={() => setMobile(false)}
                className={`nav-link sidebar-trash ${pathname === '/trash' ? 'active' : ''}`}
                aria-current={pathname === '/trash' ? 'page' : undefined}
              >
                <Trash2 size={17} />
              </Link>
            </Tooltip>
          </nav>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <Tooltip label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            <button
              type="button"
              className="icon-btn desktop-sidebar-toggle"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}

              aria-expanded={!collapsed}
              aria-controls="vault-sidebar"
              onClick={() =>
                setSidebarMode(collapsed ? 'expanded' : 'collapsed')
              }
            >
              {collapsed ? (
                <PanelLeftOpen size={19} />
              ) : (
                <PanelLeftClose size={19} />
              )}
            </button>
          </Tooltip>
          <Tooltip label="Open navigation">
            <button
              className="icon-btn mobile-only"
              aria-label="Open navigation"
              aria-expanded={mobile}
              aria-controls="vault-sidebar"
              onClick={() => setMobile(true)}
            >
              <Menu size={20} />
            </button>
          </Tooltip>
          {pathname === '/gallery' ? (
            <div style={{ flex: 1 }} />
          ) : (
            <GlobalSearch />
          )}
          <div className="topbar-actions">
            <span className="badge" style={{ whiteSpace: 'nowrap' }}>
              <ShieldCheck size={12} />
              PRIVATE VAULT
            </span>
            <PrivacyLock onSignOut={() => void logout()} />
          </div>
        </header>
        <FileOperations />
        {data?.warningReached && (
          <div className="notice" style={{ margin: '16px 24px 0' }}>
            Tracked originals and previews exceed your configured storage
            warning threshold.{' '}
            <Link href="/analytics" className="link">
              Review storage
            </Link>
          </div>
        )}
        {logoutError && (
          <div role="alert" className="notice error">
            {logoutError}
            <Tooltip label="Dismiss">
              <button
                className="icon-btn"
                aria-label="Dismiss"
                onClick={() => setLogoutError('')}
              >
                <X size={14} />
              </button>
            </Tooltip>
          </div>
        )}
        <main className="content" id="workspace">
          {children}
        </main>
      </div>
    </div>
  );
}
