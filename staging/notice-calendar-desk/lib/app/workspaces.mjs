// Navigation hints only. Every destination checks its own authorization.
export function canUseAssistant(ws) {
  const tenants = ws?.tenants ?? [];
  if (tenants.length !== 1) return false;
  const campuses = tenants[0].campuses ?? [];
  const caps = new Set(campuses.flatMap(c => (c.grants ?? []).flatMap(g => g.capabilities ?? [])));
  return campuses.some(c => c.employee) || caps.has('schedule.read') || caps.has('campus.read');
}

export function destinations(ws) {
  const tenants = ws?.tenants ?? [];
  const campuses = tenants.length === 1 ? tenants[0].campuses ?? [] : [];
  const caps = new Set(campuses.flatMap(c => (c.grants ?? []).flatMap(g => g.capabilities ?? [])));
  const tenantCaps = new Set(tenants.length === 1 ? tenants[0].capabilities ?? [] : []);
  const attendance = campuses.some(c => c.employee);
  const hr = ['dept.read', 'campus.read', 'schedule.read', 'month.read'].some(c => caps.has(c));
  const admin = hr || [...tenantCaps].some(c => c.startsWith('tenant.'));
  const leadership = campuses.some(c => (c.grants ?? []).some(g => g.role === 'leadership_reviewer' && (g.capabilities ?? []).includes('campus.read')));
  const assistant = canUseAssistant(ws);
  return [
    ...(ws?.modules?.operations ? [{ href:'/chat', label:'Operations' }] : []),
    ...(assistant ? [{ href:'/assistant', label:'Assistant' }] : []),
    ...(attendance ? [{ href:'/attendance', label:'My Attendance' }] : []),
    ...(hr ? [{ href:'/hr-attendance', label:'HR Attendance' }] : []),
    ...(admin ? [{ href:'/admin', label:'Control Centre' }] : []),
    ...(leadership ? [{ href:'/leadership', label:'Leadership' }] : []),
  ];
}

export function landingFor(ws) {
  const paths = new Set(destinations(ws).map(x => x.href));
  if (paths.has('/leadership')) return '/leadership';
  if (paths.has('/admin') && (ws?.tenants?.[0]?.capabilities ?? []).some(c => c.startsWith('tenant.'))) return '/admin';
  for (const path of ['/hr-attendance', '/attendance', '/chat', '/admin']) {
    if (paths.has(path)) return path;
  }
  return null;
}
