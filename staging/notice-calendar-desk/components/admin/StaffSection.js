import React, { useMemo, useState } from 'react';
import s from '../../styles/admin.module.css';
import { CATEGORY_LABELS, KNOWN_DEPARTMENT_NAMES, coreApi, newId, todayIst } from '../../lib/core/client.js';

const PAGE_SIZE = 50;

export default function StaffSection({ campus, canManage, overview, assignments, onRefresh, announce }) {
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [includeEnded, setIncludeEnded] = useState(false);
  const [page, setPage] = useState(0);

  // Create fictional employee form
  const [empCode, setEmpCode] = useState('');
  const [empName, setEmpName] = useState('');
  const [empCategory, setEmpCategory] = useState('teaching');
  const [empDept, setEmpDept] = useState('');
  const [empFrom, setEmpFrom] = useState(() => todayIst());

  // Assign / transfer staff form
  const [assignEmpId, setAssignEmpId] = useState('');
  const [assignDeptId, setAssignDeptId] = useState('');
  const [assignFrom, setAssignFrom] = useState(() => todayIst());

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const departments = useMemo(() => {
    const map = new Map();
    for (const d of overview?.departments ?? []) {
      map.set(d.id, d.name);
    }
    for (const a of assignments ?? []) {
      if (a.departmentId && !map.has(a.departmentId)) {
        map.set(a.departmentId, KNOWN_DEPARTMENT_NAMES[a.departmentId] ?? a.departmentId);
      }
    }
    if (map.size === 0) {
      for (const [id, name] of Object.entries(KNOWN_DEPARTMENT_NAMES)) {
        map.set(id, name);
      }
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [overview, assignments]);

  const deptName = id => departments.find(d => d.id === id)?.name ?? KNOWN_DEPARTMENT_NAMES[id] ?? id;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (assignments ?? []).filter(a => {
      if (!includeEnded && a.effectiveTo && a.effectiveTo < todayIst()) return false;
      if (deptFilter && a.departmentId !== deptFilter) return false;
      if (q && !a.displayName.toLowerCase().includes(q) && !a.employeeCode.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [assignments, includeEnded, deptFilter, search]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visibleRows = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const uniqueActiveEmployees = useMemo(() => {
    const seen = new Map();
    for (const a of assignments ?? []) {
      if (!a.effectiveTo || a.effectiveTo >= todayIst()) {
        seen.set(a.employeeId, `${a.displayName} (${a.employeeCode})`);
      }
    }
    return [...seen.entries()].map(([id, label]) => ({ id, label }));
  }, [assignments]);

  async function handleCreateEmployee(e) {
    e.preventDefault();
    if (busy) return;
    const dept = empDept || departments[0]?.id || '';
    if (!empCode.trim() || !empName.trim() || !dept || !empFrom) {
      setError('Enter employee code, fictional name, department, and effective date.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await coreApi.write(
        'create_employee',
        {
          employeeCode: empCode.trim().toUpperCase(),
          displayName: empName.trim(),
          category: empCategory,
          campusId: campus.campusId,
          departmentId: dept,
          effectiveFrom: empFrom
        },
        newId()
      );
      setNotice(`Created fictional employee record (${res.employee?.employeeId ?? 'saved'}). No login account was provisioned.`);
      announce('Fictional employee created.');
      setEmpCode('');
      setEmpName('');
      await onRefresh(includeEnded);
    } catch (err) {
      setError(err.message);
      announce(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignEmployee(e) {
    e.preventDefault();
    if (busy) return;
    const empId = assignEmpId || uniqueActiveEmployees[0]?.id || '';
    const dept = assignDeptId || departments[0]?.id || '';
    if (!empId || !dept || !assignFrom) {
      setError('Select an employee, target department, and effective date.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await coreApi.write(
        'assign_employee',
        {
          employeeId: empId,
          campusId: campus.campusId,
          departmentId: dept,
          effectiveFrom: assignFrom
        },
        newId()
      );
      setNotice(
        `Updated staff assignment (${res.assignment?.assignmentId ?? 'saved'}). Prior assignment closed without altering history.`
      );
      announce('Staff assignment updated.');
      await onRefresh(includeEnded);
    } catch (err) {
      setError(err.message);
      announce(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleEnded(checked) {
    setIncludeEnded(checked);
    setPage(0);
    await onRefresh(checked);
  }

  return (
    <div className={s.form}>
      <section className={s.card} aria-labelledby="staff-list-heading">
        <h2 id="staff-list-heading">Staff &amp; Department Assignments</h2>
        <p className={s.muted}>
          Department creation, editing, and deactivation are engineering-controlled (read-only in this release).
        </p>

        {error && (
          <div className={s.alert} role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className={`${s.alert} ${s.alertOk}`} role="status">
            {notice}
          </div>
        )}

        <div className={s.grid}>
          <div className={s.field}>
            <label htmlFor="staff-search">Search name or code</label>
            <input
              id="staff-search"
              type="search"
              className={s.input}
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(0); }}
              placeholder="e.g. TCH-001 or Sample"
            />
          </div>
          <div className={s.field}>
            <label htmlFor="staff-dept-filter">Filter by department</label>
            <select
              id="staff-dept-filter"
              className={s.input}
              value={deptFilter}
              onChange={e => { setDeptFilter(e.target.value); setPage(0); }}
            >
              <option value="">All departments</option>
              {departments.map(d => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <div className={s.field}>
            <label htmlFor="staff-include-ended">
              <input
                id="staff-include-ended"
                type="checkbox"
                checked={includeEnded}
                onChange={e => handleToggleEnded(e.target.checked)}
              />{' '}
              Include ended historical assignments
            </label>
          </div>
        </div>

        <p className={s.muted}>
          Showing {visibleRows.length} of {filtered.length} matching assignment(s) (page {safePage + 1} of {pageCount}).
        </p>

        {visibleRows.length === 0 ? (
          <p className={s.muted}>No staff assignments match the current filter.</p>
        ) : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Fictional Name</th>
                  <th scope="col">Category</th>
                  <th scope="col">Department</th>
                  <th scope="col">Effective</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map(a => {
                  const ended = Boolean(a.effectiveTo && a.effectiveTo < todayIst());
                  return (
                    <tr key={a.assignmentId}>
                      <td><code>{a.employeeCode}</code></td>
                      <td>{a.displayName}</td>
                      <td>{CATEGORY_LABELS[a.category] ?? a.category}</td>
                      <td>{deptName(a.departmentId)}</td>
                      <td>{a.effectiveFrom}{a.effectiveTo ? ` → ${a.effectiveTo}` : ' → present'}</td>
                      <td>
                        <span className={`${s.badge} ${ended ? '' : s.badgeOk}`}>
                          {ended ? 'Historical' : 'Current'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pageCount > 1 && (
          <div className={s.actions}>
            <button type="button" className={`${s.btn} ${s.btnSecondary}`} disabled={safePage === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>
              Previous
            </button>
            <button type="button" className={`${s.btn} ${s.btnSecondary}`} disabled={safePage >= pageCount - 1} onClick={() => setPage(p => Math.min(pageCount - 1, p + 1))}>
              Next
            </button>
          </div>
        )}
      </section>

      {canManage && (
        <div className={s.grid}>
          <section className={s.card} aria-labelledby="create-emp-heading">
            <h3 id="create-emp-heading">Create Fictional Staff Record</h3>
            <p className={s.muted}>
              Creates a synthetic employee record and initial campus assignment. Login account provisioning is not implemented.
            </p>
            <form className={s.form} onSubmit={handleCreateEmployee}>
              <div className={s.field}>
                <label htmlFor="new-emp-code">Employee Code (fictional)</label>
                <input
                  id="new-emp-code"
                  className={s.input}
                  value={empCode}
                  onChange={e => setEmpCode(e.target.value)}
                  placeholder="e.g. TCH-901"
                  maxLength={24}
                  required
                />
              </div>
              <div className={s.field}>
                <label htmlFor="new-emp-name">Fictional Display Name</label>
                <input
                  id="new-emp-name"
                  className={s.input}
                  value={empName}
                  onChange={e => setEmpName(e.target.value)}
                  placeholder="e.g. Sample Teacher Nine (fictional)"
                  maxLength={80}
                  required
                />
              </div>
              <div className={s.field}>
                <label htmlFor="new-emp-cat">Category</label>
                <select id="new-emp-cat" className={s.input} value={empCategory} onChange={e => setEmpCategory(e.target.value)}>
                  {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor="new-emp-dept">Department</label>
                <select
                  id="new-emp-dept"
                  className={s.input}
                  value={empDept || departments[0]?.id || ''}
                  onChange={e => setEmpDept(e.target.value)}
                >
                  {departments.map(d => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor="new-emp-from">Effective From</label>
                <input id="new-emp-from" type="date" className={s.input} value={empFrom} onChange={e => setEmpFrom(e.target.value)} required />
              </div>
              <div className={s.actions}>
                <button type="submit" className={s.btn} disabled={busy}>
                  {busy ? 'Saving…' : 'Create fictional employee'}
                </button>
              </div>
            </form>
          </section>

          <section className={s.card} aria-labelledby="assign-emp-heading">
            <h3 id="assign-emp-heading">Assign or Transfer Staff</h3>
            <p className={s.muted}>
              Starts a new effective-dated assignment. Previous assignments remain preserved in history.
            </p>
            <form className={s.form} onSubmit={handleAssignEmployee}>
              <div className={s.field}>
                <label htmlFor="assign-emp">Fictional Employee</label>
                <select
                  id="assign-emp"
                  className={s.input}
                  value={assignEmpId || uniqueActiveEmployees[0]?.id || ''}
                  onChange={e => setAssignEmpId(e.target.value)}
                >
                  {uniqueActiveEmployees.map(emp => (
                    <option key={emp.id} value={emp.id}>{emp.label}</option>
                  ))}
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor="assign-dept">Target Department</label>
                <select
                  id="assign-dept"
                  className={s.input}
                  value={assignDeptId || departments[0]?.id || ''}
                  onChange={e => setAssignDeptId(e.target.value)}
                >
                  {departments.map(d => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div className={s.field}>
                <label htmlFor="assign-from">Effective From</label>
                <input id="assign-from" type="date" className={s.input} value={assignFrom} onChange={e => setAssignFrom(e.target.value)} required />
              </div>
              <div className={s.actions}>
                <button type="submit" className={s.btn} disabled={busy || uniqueActiveEmployees.length === 0}>
                  {busy ? 'Updating…' : 'Update assignment'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
