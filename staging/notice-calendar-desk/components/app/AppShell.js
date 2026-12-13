import { useEffect, useRef, useState } from 'react';
import { destinations } from '../../lib/app/workspaces.mjs';
import s from '../../styles/app.module.css';

export default function AppShell({ ws, current, onSignOut }) {
  const [open, setOpen] = useState(false);
  const menu = useRef(null);
  const close = useRef(null);
  const drawer = useRef(null);
  const shell = useRef(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; close.current?.focus(); }
    else if (wasOpen.current) { wasOpen.current = false; if (menu.current?.getClientRects().length) menu.current.focus(); }
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const siblings = [...(shell.current?.parentElement?.children ?? [])].filter(el => el !== shell.current);
    const previous = siblings.map(el => el.inert);
    siblings.forEach(el => { el.inert = true; });
    const selector = 'a[href],button:not([disabled])';
    const key = e => {
      if (e.key === 'Escape') { setOpen(false); return; }
      if (e.key !== 'Tab') return;
      const items = [...drawer.current.querySelectorAll(selector)].filter(el => el.getClientRects().length);
      if (!items.length) { e.preventDefault(); return; }
      if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0].focus(); }
    };
    const focus = e => { if (!drawer.current?.contains(e.target)) close.current?.focus(); };
    const wide = window.matchMedia('(min-width: 961px)');
    const resize = e => { if (e.matches) setOpen(false); };
    document.addEventListener('keydown', key);
    document.addEventListener('focusin', focus);
    wide.addEventListener('change', resize);
    return () => { siblings.forEach((el,i) => { el.inert = previous[i]; }); document.removeEventListener('keydown', key); document.removeEventListener('focusin', focus); wide.removeEventListener('change', resize); };
  }, [open]);
  const items = destinations(ws);
  const tenant = ws?.tenants?.length === 1 ? ws.tenants[0] : null;
  return <div ref={shell} className={s.shell}>
    <a href="#main" className={s.skip}>Skip to main content</a>
    <button ref={menu} type="button" className={s.menu} aria-expanded={open} aria-controls="app-navigation" onClick={() => setOpen(true)}>Menu</button>
    {open && <div className={s.backdrop} aria-hidden="true" onClick={() => setOpen(false)} />}
    <nav id="app-navigation" ref={drawer} className={`${s.nav} ${open ? s.open : ''}`} aria-label="Application workspaces" role={open ? 'dialog' : undefined} aria-modal={open ? 'true' : undefined}>
      {open && <button ref={close} type="button" className={s.close} onClick={() => setOpen(false)}>Close navigation</button>}
      <strong>School Operations Demo</strong>
      {items.map(item => <a key={item.href} href={item.href} className={item.href === current ? s.active : ''} aria-current={item.href === current ? 'page' : undefined}>{item.label}</a>)}
      <a href="/public">Public Info</a>
      {tenant && <span className={s.context}>Attendance / Admin: {tenant.name}</span>}
      {onSignOut && <button type="button" onClick={() => { setOpen(false); onSignOut(); }}>Sign out &amp; clear session</button>}
    </nav>
  </div>;
}
