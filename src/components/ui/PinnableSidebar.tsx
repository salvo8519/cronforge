import React, { useEffect, useState } from 'react';
import { ChevronDown, Pin, PinOff, X } from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import type { NavPageId } from '../../types';

const DESKTOP_COLLAPSED_STORAGE_KEY = 'cf_sidebar_groups';

export interface SidebarItem {
  id: NavPageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeCount?: number;
}

export interface SidebarGroup {
  id: string;
  title: string;
  items: SidebarItem[];
}

interface PinnableSidebarProps {
  groups: SidebarGroup[];
  activeId: NavPageId;
  onSelect: (id: NavPageId) => void;
  pinned: boolean;
  onTogglePin: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  pinLabel: string;
  unpinLabel: string;
  userSummary?: { fullName: string; roleName: string };
}

function readDesktopCollapsedState(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DESKTOP_COLLAPSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'boolean') next[k] = v;
      }
      return next;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function findGroupIdForItem(groups: SidebarGroup[], activeId: NavPageId): string | null {
  for (const group of groups) {
    if (group.items.some((item) => item.id === activeId)) {
      return group.id;
    }
  }
  return groups[0]?.id ?? null;
}

export function PinnableSidebar({
  groups,
  activeId,
  onSelect,
  pinned,
  onTogglePin,
  mobileOpen,
  onCloseMobile,
  pinLabel,
  unpinLabel,
  userSummary,
}: PinnableSidebarProps) {
  const [hovered, setHovered] = useState(false);
  const expanded = pinned || hovered;

  // Desktop: all 3 ERP categories expanded by default, collapse state persisted
  const [desktopCollapsed, setDesktopCollapsed] = useState<Record<string, boolean>>(
    readDesktopCollapsedState
  );

  // Mobile drawer: compact by default (only the group containing activeId is open)
  const [mobileOpenGroups, setMobileOpenGroups] = useState<Record<string, boolean>>(() => {
    const activeGroupId = findGroupIdForItem(groups, activeId);
    return activeGroupId ? { [activeGroupId]: true } : {};
  });

  // Ensure the group containing the active page is visible whenever mobile drawer opens or activeId changes
  useEffect(() => {
    const activeGroupId = findGroupIdForItem(groups, activeId);
    if (!activeGroupId) return;
    if (mobileOpen) {
      setMobileOpenGroups({ [activeGroupId]: true });
    }
  }, [mobileOpen, activeId, groups]);

  const toggleDesktopGroup = (groupId: string) => {
    setDesktopCollapsed((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        window.localStorage.setItem(DESKTOP_COLLAPSED_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleMobileGroup = (groupId: string) => {
    setMobileOpenGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  const renderNavContent = (isExpanded: boolean, isMobile = false) => (
    <div className="flex flex-col h-full bg-[var(--bg-surface)] border-r border-[var(--border-default)]">
      {/* 56px header: bicromatic wordmark only (no icon) */}
      <div className="h-14 shrink-0 px-4 flex items-center justify-between border-b border-[var(--border-divider)]">
        <div className="overflow-hidden">
          <BrandLogo variant="wordmark" compact={!isExpanded} />
        </div>
        {isMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Collapsible ERP Navigation Groups */}
      <nav className="flex-1 overflow-y-auto cf-scroll py-3 px-2 space-y-2" aria-label="Primary navigation">
        {groups.map((group, groupIndex) => {
          const hasActiveItem = group.items.some((item) => item.id === activeId);
          const isGroupOpen = isMobile
            ? Boolean(mobileOpenGroups[group.id])
            : !desktopCollapsed[group.id];
          const showItems = !isExpanded || isGroupOpen;

          return (
            <div key={group.id}>
              {isExpanded ? (
                <button
                  type="button"
                  onClick={() => (isMobile ? toggleMobileGroup(group.id) : toggleDesktopGroup(group.id))}
                  aria-expanded={isGroupOpen}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-[13px] font-semibold transition-colors cursor-pointer ${
                    !isGroupOpen && hasActiveItem
                      ? 'text-[var(--accent-primary)] hover:bg-[var(--bg-subtle)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <span className="truncate whitespace-nowrap">{group.title}</span>
                    {!isGroupOpen && hasActiveItem && (
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-primary)] shrink-0" aria-hidden="true" />
                    )}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
                      !isGroupOpen && hasActiveItem ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'
                    } ${isGroupOpen ? 'rotate-0' : '-rotate-90'}`}
                  />
                </button>
              ) : (
                groupIndex > 0 && <div className="my-2 mx-3 border-t border-[var(--border-divider)]" />
              )}

              {showItems && (
                <ul
                  className={
                    isExpanded
                      ? 'space-y-0.5 mt-0.5 ml-3 pl-2 border-l border-[var(--border-divider)]'
                      : 'space-y-0.5'
                  }
                >
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = item.id === activeId;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onSelect(item.id);
                            if (isMobile) onCloseMobile();
                          }}
                          title={!isExpanded ? item.label : undefined}
                          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                          } ${!isExpanded ? 'justify-center px-0' : ''}`}
                        >
                          <Icon className="w-4 h-4 shrink-0" />
                          {isExpanded && (
                            <>
                              <span className="truncate flex-1 text-left whitespace-nowrap">{item.label}</span>
                              {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                                <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                  {item.badgeCount}
                                </span>
                              )}
                            </>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </nav>

      {/* Footer Pin/Unpin control (desktop) or Active Role summary (mobile) */}
      {!isMobile ? (
        <div className="shrink-0 p-2 border-t border-[var(--border-divider)]">
          <button
            type="button"
            onClick={onTogglePin}
            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] transition-colors cursor-pointer ${
              !isExpanded ? 'justify-center px-0' : ''
            }`}
            title={pinned ? unpinLabel : pinLabel}
          >
            {pinned ? <PinOff className="w-4 h-4 shrink-0" /> : <Pin className="w-4 h-4 shrink-0" />}
            {isExpanded && <span className="whitespace-nowrap truncate">{pinned ? unpinLabel : pinLabel}</span>}
          </button>
        </div>
      ) : userSummary ? (
        <div className="shrink-0 px-4 py-3 border-t border-[var(--border-divider)] bg-[var(--bg-canvas)]/60">
          <div className="text-xs font-semibold text-[var(--text-primary)] truncate">{userSummary.fullName}</div>
          <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">{userSummary.roleName}</div>
        </div>
      ) : null}
    </div>
  );

  return (
    <>
      {/* Desktop rail spacer + sidebar */}
      <div
        className={`hidden lg:block shrink-0 relative z-30 ${pinned ? 'w-[240px]' : 'w-[64px]'}`}
        onMouseEnter={() => {
          if (!pinned) setHovered(true);
        }}
        onMouseLeave={() => {
          if (!pinned) setHovered(false);
        }}
      >
        <aside
          className={`fixed top-0 left-0 bottom-0 z-30 transition-[width] duration-150 ${
            expanded ? 'w-[240px]' : 'w-[64px]'
          } ${!pinned && hovered ? 'shadow-xl' : ''}`}
        >
          {renderNavContent(expanded, false)}
        </aside>
      </div>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/45" onClick={onCloseMobile} aria-hidden="true" />
          <aside className="relative z-10 w-[272px] max-w-[85vw] h-full shadow-xl">
            {renderNavContent(true, true)}
          </aside>
        </div>
      )}
    </>
  );
}
