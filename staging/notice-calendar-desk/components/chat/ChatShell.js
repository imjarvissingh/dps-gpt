import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { BRANDING, WORKSPACES, hasLeadershipRole } from '../../lib/chat/types.js';
import { destinations } from '../../lib/app/workspaces.mjs';

const ROLE_LABELS = Object.freeze({
  non_teaching: 'Staff',
  teacher: 'Teacher',
  administrator: 'Administrator',
  vice_principal: 'Vice Principal',
  principal: 'Principal'
});

function formatRole(role) {
  return ROLE_LABELS[role] || role;
}

export default function ChatShell({
  workspace,
  onSelectWorkspace,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  currentUser,
  authMode,
  selectedDepartmentId,
  onSelectDepartmentId,
  onSignOut,
  appWorkspaces,
  onOpenManualReport,
  statusAnnouncement,
  composer,
  children
}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const menuBtnRef = useRef(null);
  const closeBtnRef = useRef(null);
  const asideRef = useRef(null);
  const wasOpenRef = useRef(false);

  // Initial focus on open; focus back on the Menu button on close (when it is actually visible).
  useEffect(() => {
    if (sidebarOpen) {
      wasOpenRef.current = true;
      // The closed drawer is `visibility: hidden` and transitions to visible, so the first focus() can be
      // refused (a hidden element is not focusable). Retry on the next frames until it takes.
      let tries = 0;
      let raf;
      const focusClose = () => {
        closeBtnRef.current?.focus();
        if (document.activeElement !== closeBtnRef.current && tries++ < 10) raf = requestAnimationFrame(focusClose);
      };
      focusClose();
      return () => cancelAnimationFrame(raf);
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const menu = menuBtnRef.current;
      if (menu && menu.getClientRects().length) menu.focus();
    }
  }, [sidebarOpen]);

  // Modal behaviour while the drawer is open: Escape closes, Tab / Shift+Tab wrap inside the drawer
  // and focus can never rest outside it. The background is also `inert` (below); this handler is the
  // fallback that keeps Tab from leaving for the browser chrome, which `inert` alone does not prevent.
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const FOCUSABLE = 'a[href],button:not([disabled]),select:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const items = () => [...(asideRef.current?.querySelectorAll(FOCUSABLE) ?? [])].filter((el) => el.getClientRects().length);
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const list = items();
      if (!list.length) {
        e.preventDefault();
        return;
      }
      const active = document.activeElement;
      const inside = asideRef.current?.contains(active);
      if (e.shiftKey && (active === list[0] || !inside)) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && (active === list[list.length - 1] || !inside)) {
        e.preventDefault();
        list[0].focus();
      }
    }
    function onFocusIn(e) {
      if (asideRef.current && !asideRef.current.contains(e.target)) closeBtnRef.current?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [sidebarOpen]);

  // The drawer only exists on narrow screens. If the window grows past the breakpoint, leave modal mode.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 961px)');
    const onChange = (e) => {
      if (e.matches) setSidebarOpen(false);
    };
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);

  function handleNavAction(fn) {
    setSidebarOpen(false);
    fn();
  }

  const isTestAdapter = authMode === 'test-adapter';
  const showLeadership = hasLeadershipRole(currentUser);
  const departments = currentUser?.departments || [];

  const headerTitle =
    workspace === WORKSPACES.PUBLIC
      ? 'Public School Information'
      : workspace === WORKSPACES.LEADERSHIP
        ? 'Leadership Operations'
        : 'Staff Operations Chat';

  return (
    <div className="app-layout">
      <a href="#main-chat" className="skip-link" inert={sidebarOpen}>
        Skip to main content
      </a>

      <div
        className={`drawer-backdrop ${sidebarOpen ? 'is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <aside
        ref={asideRef}
        className={`sidebar ${sidebarOpen ? 'is-open' : ''}`}
        role={sidebarOpen ? 'dialog' : undefined}
        aria-modal={sidebarOpen ? 'true' : undefined}
        aria-label="Workspace navigation"
      >
        <div className="brand-row">
          <span className="brand-mark" aria-hidden="true">D</span>
          <div className="brand-text">
            <p className="brand-title">{BRANDING.productName}</p>
            <p className="brand-sub">{BRANDING.subtitle}</p>
          </div>
          {sidebarOpen && (
            <button
              ref={closeBtnRef}
              type="button"
              className="btn btn-secondary btn-sm drawer-close-btn"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close navigation menu"
            >
              Close
            </button>
          )}
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => handleNavAction(onNewConversation)}
        >
          + New conversation
        </button>

        {currentUser && onOpenManualReport && departments.length > 0 && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => handleNavAction(onOpenManualReport)}
          >
            Manual Report Form
          </button>
        )}

        <nav aria-label="Workspaces">
          <p className="nav-section-title">Workspaces</p>
          <ul className="nav-list">
            {onSelectWorkspace && currentUser && (
              <>
                <li>
                  <button
                    type="button"
                    className={`btn nav-item-btn ${workspace === WORKSPACES.STAFF ? 'is-active' : ''}`}
                    aria-current={workspace === WORKSPACES.STAFF ? 'page' : undefined}
                    onClick={() => handleNavAction(() => onSelectWorkspace(WORKSPACES.STAFF))}
                  >
                    Staff Operations
                  </button>
                </li>
                {showLeadership && (
                  <li>
                    <button
                      type="button"
                      className={`btn nav-item-btn ${workspace === WORKSPACES.LEADERSHIP ? 'is-active' : ''}`}
                      aria-current={workspace === WORKSPACES.LEADERSHIP ? 'page' : undefined}
                      onClick={() => handleNavAction(() => onSelectWorkspace(WORKSPACES.LEADERSHIP))}
                    >
                      Leadership Overview
                    </button>
                  </li>
                )}
              </>
            )}
            <li>
              <Link
                href={BRANDING.publicHref}
                className={`btn nav-item-btn ${workspace === WORKSPACES.PUBLIC ? 'is-active' : ''}`}
                aria-current={workspace === WORKSPACES.PUBLIC ? 'page' : undefined}
                onClick={() => setSidebarOpen(false)}
              >
                Public School Info
              </Link>
            </li>
            <li>
              <a href={BRANDING.noticeDeskHref} className="btn nav-item-btn">
                Notice &amp; Calendar Desk
              </a>
            </li>
            {destinations(appWorkspaces).filter(x => x.href !== '/chat').map(x => <li key={x.href}>
              <a href={x.href} className="btn nav-item-btn">{x.label}</a>
            </li>)}
          </ul>
        </nav>

        {conversations && conversations.length > 0 && (
          <div>
            <p className="nav-section-title">Recent (Session Only)</p>
            <ul className="nav-list">
              {conversations.slice(0, 8).map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`btn nav-item-btn btn-sm ${c.id === activeConversationId ? 'is-active' : ''}`}
                    onClick={() => handleNavAction(() => onSelectConversation(c.id))}
                  >
                    {c.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="sidebar-spacer" />

        <div className="session-box">
          {currentUser ? (
            <>
              <div>
                <strong>{currentUser.displayName}</strong>
                <div className="brand-sub">
                  {departments.length > 0
                    ? departments.map((d) => `${d.name} (${formatRole(d.role)})`).join(', ')
                    : 'No operational department assigned'}
                </div>
              </div>
              {departments.length > 1 && onSelectDepartmentId && (
                <label>
                  <span className="brand-sub">Active Department</span>
                  <select
                    className="item-input"
                    value={selectedDepartmentId || ''}
                    onChange={(e) => onSelectDepartmentId(e.target.value)}
                    aria-label="Select active department"
                  >
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({formatRole(d.role)})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {onSignOut && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => handleNavAction(onSignOut)}
                >
                  Sign out &amp; clear session
                </button>
              )}
            </>
          ) : (
            <div>
              <strong>{workspace === WORKSPACES.PUBLIC ? 'Public Visitor' : 'Not Signed In'}</strong>
              <div className="brand-sub">No active staff session</div>
              {workspace === WORKSPACES.PUBLIC && (
                <Link href={BRANDING.chatHref} className="btn btn-secondary btn-sm">
                  Staff Sign-In
                </Link>
              )}
            </div>
          )}
        </div>
      </aside>

      <div className="main-column" inert={sidebarOpen}>
        <header className="top-header">
          <div className="header-left">
            <button
              ref={menuBtnRef}
              type="button"
              className="btn btn-secondary btn-sm menu-toggle"
              aria-expanded={sidebarOpen}
              aria-label="Open navigation menu"
              onClick={() => setSidebarOpen((v) => !v)}
            >
              Menu
            </button>
            <h1 className="header-title">{headerTitle}</h1>
          </div>
          {currentUser ? (
            <span className={`badge ${isTestAdapter ? 'badge-fixture' : 'badge-ok'}`}>
              {isTestAdapter ? 'Test Sign-In (Synthetic Local Adapter)' : 'Connected Session'}
            </span>
          ) : (
            <span className="badge">
              {workspace === WORKSPACES.PUBLIC ? 'Public Mode' : 'Signed Out'}
            </span>
          )}
        </header>

        {currentUser && isTestAdapter && (
          <div className="notice-banner" role="note">
            Test Sign-In Active: Local synthetic test-adapter session (loopback only, not production authentication).
          </div>
        )}

        <div className="sr-only" role="status" aria-live="polite">
          {statusAnnouncement || ''}
        </div>

        {/* tabIndex 0: the pane scrolls, so it must be keyboard-focusable (axe scrollable-region-focusable) even when it holds no controls; it is also the skip-link target. */}
        <main id="main-chat" className="chat-scroll" tabIndex={0}>
          {children}
        </main>

        {composer}
      </div>
    </div>
  );
}
