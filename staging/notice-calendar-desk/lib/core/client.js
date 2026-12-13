// Browser-side client for /api/core/* and session routes.
// Zero durable browser storage is used.

let onExpired = () => {};
export function setAdminExpired(fn) { onExpired = fn; }

async function parse(res) {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) onExpired();
    const err = new Error(body?.error?.message ?? 'The request failed. Please try again.');
    err.status = res.status;
    err.code = body?.error?.code ?? 'request_failed';
    err.fields = body?.error?.fields;
    throw err;
  }
  return body;
}

function post(path, body) {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(body)
  }).then(parse);
}

export const coreApi = {
  workspace: () => fetch('/api/core/workspace', { credentials: 'same-origin', cache: 'no-store' }).then(parse),
  read: (action, input = {}) => post('/api/core/read', { action, input }),
  write: (action, input = {}, clientRequestId) =>
    post('/api/core/write', { action, input, ...(clientRequestId && { clientRequestId }) }),
  attOverview: (campusId) => post('/api/att/x', { action: 'overview', input: { campusId } }),
  auth: {
    me: () => fetch('/api/ops/session', { credentials: 'same-origin', cache: 'no-store' }).then(parse),
    login: (email, password) => post('/api/ops/session', { action: 'login', email, password }),
    logout: () => post('/api/ops/session', { action: 'logout' })
  }
};

export const newId = () => crypto.randomUUID();
export const todayIst = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const formatIst = iso => {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(new Date(iso));
  } catch { return String(iso); }
};

export const SYNTHETIC_BANNER =
  'SYNTHETIC DEMONSTRATION — Fictional institution, staff, and configuration records only. Not connected to live school systems.';

export const CATEGORY_LABELS = {
  teaching: 'Teaching',
  administration: 'Administration',
  support: 'Support',
  transport: 'Transport'
};

export const ROLE_LABELS = {
  institution_admin: 'Institution Administrator',
  dept_reviewer: 'Department Reviewer',
  hr_reviewer: 'HR Reviewer',
  schedule_admin: 'Schedule Administrator',
  leadership_reviewer: 'Leadership Reviewer',
  product_admin: 'Product Administrator'
};

export const REGISTRY_STATUS_LABELS = {
  implemented: 'Available',
  contract_only: 'Not yet supported',
  engineering_only: 'Engineering-only (Read-only)'
};

export const KNOWN_DEPARTMENT_NAMES = {
  'd0000000-0000-4000-8000-000000000011': 'Teaching (fictional)',
  'd0000000-0000-4000-8000-000000000012': 'Administration (fictional)',
  'd0000000-0000-4000-8000-000000000013': 'Support (fictional)',
  'd0000000-0000-4000-8000-000000000014': 'Transport (fictional)',
  'd0000000-0000-4000-8000-000000000015': 'Second Campus Staff (fictional)'
};

export function adminCapsOf(ws) {
  const tenants = ws?.tenants ?? [];
  if (tenants.length !== 1) return { tenants, singleTenant: null, campuses: [], hasAny: false };
  const t = tenants[0];
  const tCaps = new Set(t.capabilities ?? []);
  const campuses = (t.campuses ?? []).map(c => {
    const cCaps = new Set((c.grants ?? []).flatMap(g => g.capabilities ?? []));
    const roles = [...new Set((c.grants ?? []).map(g => g.role))];
    const canAdminCampus =
      tCaps.has('tenant.grants.manage') ||
      tCaps.has('tenant.assignments.manage') ||
      tCaps.has('tenant.audit.read') ||
      tCaps.has('tenant.config.read') ||
      cCaps.has('schedule.read') ||
      cCaps.has('campus.read') ||
      cCaps.has('dept.read');
    return { ...c, cCaps, roles, canAdminCampus };
  }).filter(c => c.canAdminCampus);
  const hasAny = tCaps.size > 0 || campuses.length > 0;
  return { tenants, singleTenant: t, tCaps, campuses, hasAny };
}
