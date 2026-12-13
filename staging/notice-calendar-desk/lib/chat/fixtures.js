/**
 * Isolated synthetic fixtures for frontend development and UI testing.
 * Clearly labeled as development fixtures; never presented as live DB writes
 * or genuine AI inference. Zero real school records or credentials.
 */

import { getIstDateString } from './types.js';

export const FIXTURE_USERS = Object.freeze([
  {
    id: 'syn-staff-01',
    name: 'Ramesh Kumar (Synthetic)',
    role: 'Non-Teaching Staff',
    department: 'Maintenance & Housekeeping',
    workspace: 'staff'
  },
  {
    id: 'syn-teacher-01',
    name: 'Anita Sharma (Synthetic)',
    role: 'Teacher',
    department: 'Middle Wing Academics',
    workspace: 'staff'
  },
  {
    id: 'syn-admin-01',
    name: 'Vikram Singh (Synthetic)',
    role: 'Administrator',
    department: 'Operations Office',
    workspace: 'leadership'
  },
  {
    id: 'syn-principal-01',
    name: 'Dr. Meera Verma (Synthetic)',
    role: 'Principal',
    department: 'School Leadership',
    workspace: 'leadership'
  }
]);

export const PUBLIC_SUGGESTIONS = Object.freeze([
  'What are the school timings?',
  'How do admissions work?',
  'What facilities does the school have?',
  'How can I contact the school office?'
]);

export const STAFF_SUGGESTIONS = Object.freeze([
  'Aaj 12 classrooms clean kiye, library ki light repair ki aur second floor ka water cooler pending hai.',
  'Show today\'s incomplete tasks.',
  'Draft my daily classroom report.'
]);

export const LEADERSHIP_SUGGESTIONS = Object.freeze([
  'Give me today\'s school operations summary.',
  'Which departments haven\'t submitted their reports?',
  'Show today\'s incomplete tasks.'
]);

export const PUBLIC_TOPICS = Object.freeze({
  admissions: {
    title: 'Admissions Overview (Synthetic / Public Reference)',
    category: 'Admissions',
    sourceLabel: 'Public School Information Fixture · Checked 3 Dec 2026',
    url: 'https://example.org/admissions/overview',
    summary:
      'For current enrolment dates, seat availability, and fee details, please check the official admissions page or contact the school admissions office directly. This preview does not invent deadlines or fees.'
  },
  timings: {
    title: 'School Timings (Public Reference Fixture)',
    category: 'FAQ',
    sourceLabel: 'Public School FAQ Fixture · Checked 3 Dec 2026',
    url: 'https://example.org/contact-us',
    summary:
      'Regular hours listed in the public reference: Nursery to Class II (9:15 am – 2:00 pm), Classes III–V (9:15 am – 3:15 pm), Classes VI–XII (7:00 am – 1:00 pm). Always confirm temporary schedule changes with the school office.'
  },
  facilities: {
    title: 'School Facilities (Public Reference Fixture)',
    category: 'Facilities',
    sourceLabel: 'Public Facilities Fixture · Checked 3 Dec 2026',
    url: 'https://example.org/facilities/academics-facilities',
    summary:
      'Publicly listed facilities include a library, STEM and language labs, Tinkering Lab, and sports grounds (chess, swimming, football, cricket, basketball).'
  },
  notices: {
    title: 'Public Notices & School Calendar',
    category: 'Notices & Calendar',
    sourceLabel: 'Notice & Calendar Desk Boundary',
    url: '/desk.html',
    summary:
      'Published public notices and calendar items are served through the dedicated Notice & Calendar Desk. No private student or staff notices are exposed here.'
  },
  contact: {
    title: 'School Contact & Office Help',
    category: 'About & Contact',
    sourceLabel: 'Public Contact Fixture · Checked 3 Dec 2026',
    url: 'https://example.org/contact-us',
    summary:
      'You can reach the school office via the official contact page for admissions, parent-teacher meetings, and holiday confirmations. Individual staff phone numbers or student records are not available in public mode.'
  }
});

export function buildPublicFixtureReply(message) {
  const q = String(message ?? '').toLowerCase();

  if (/\b(my|child|student|marks|grades|attendance|salary|staff report|operations summary|pending task)\b/.test(q)) {
    return {
      assistantMessage:
        'Public mode only provides general school information. It cannot access student records, staff reports, or operational summaries.',
      sources: [
        {
          title: 'Public Information Boundary',
          detail: 'No authenticated student, guardian, or staff data is available here.',
          kind: 'boundary'
        }
      ],
      suggestions: PUBLIC_SUGGESTIONS
    };
  }

  if (/admi|enrol|apply|fee|प्रवेश|दाखिला/.test(q)) {
    const t = PUBLIC_TOPICS.admissions;
    return { assistantMessage: t.summary, sources: [{ title: t.title, detail: t.sourceLabel, url: t.url, kind: 'public_fixture' }], suggestions: PUBLIC_SUGGESTIONS };
  }
  if (/timing|hour|time|schedule|समय|टाइम/.test(q)) {
    const t = PUBLIC_TOPICS.timings;
    return { assistantMessage: t.summary, sources: [{ title: t.title, detail: t.sourceLabel, url: t.url, kind: 'public_fixture' }], suggestions: PUBLIC_SUGGESTIONS };
  }
  if (/facilit|lab|library|sport|transport|bus/.test(q)) {
    const t = PUBLIC_TOPICS.facilities;
    return { assistantMessage: t.summary, sources: [{ title: t.title, detail: t.sourceLabel, url: t.url, kind: 'public_fixture' }], suggestions: PUBLIC_SUGGESTIONS };
  }
  if (/notice|calendar|holiday|event|छुट्टी/.test(q)) {
    const t = PUBLIC_TOPICS.notices;
    return { assistantMessage: t.summary, sources: [{ title: t.title, detail: t.sourceLabel, url: t.url, kind: 'public_fixture' }], suggestions: PUBLIC_SUGGESTIONS };
  }
  if (/contact|phone|email|office|address|teacher|meet|संपर्क/.test(q)) {
    const t = PUBLIC_TOPICS.contact;
    return { assistantMessage: t.summary, sources: [{ title: t.title, detail: t.sourceLabel, url: t.url, kind: 'public_fixture' }], suggestions: PUBLIC_SUGGESTIONS };
  }

  return {
    assistantMessage:
      'Welcome to the School Operations Demo Public Information Assistant (Development Fixture). Ask about school timings, admissions overview, facilities, public notices, or office contact details.',
    sources: [
      {
        title: 'Fictional / Curated Development Fixture',
        detail: 'Clearly separated from verified institutional live feeds.',
        kind: 'public_fixture'
      }
    ],
    suggestions: PUBLIC_SUGGESTIONS
  };
}

export function buildSampleReportDraft(message, user) {
  const today = getIstDateString();
  const q = String(message ?? '');
  const isMaintenanceExample = /classroom|library|cooler|clean|repair|maintenance|aaj/i.test(q);

  if (isMaintenanceExample) {
    return {
      draftId: `draft-${Date.now()}`,
      expectedVersion: 1,
      reportDate: today,
      department: user?.department || 'Maintenance & Housekeeping',
      completedItems: [
        { id: 'c1', text: 'Cleaned 12 classrooms', state: 'completed' },
        { id: 'c2', text: 'Repaired library light fixture', state: 'completed' }
      ],
      pendingItems: [
        { id: 'p1', text: 'Second floor water cooler repair pending', state: 'pending' }
      ],
      followUpTasks: [
        { id: 't1', title: 'Inspect and repair second floor water cooler', dueDate: today }
      ],
      notes: 'Extracted in Development Fixture mode from Hindi/Hinglish/English input.'
    };
  }

  return {
    draftId: `draft-${Date.now()}`,
    expectedVersion: 1,
    reportDate: today,
    department: user?.department || 'General Operations',
    completedItems: [
      { id: 'c1', text: q.slice(0, 160) || 'Completed daily operational duties', state: 'completed' }
    ],
    pendingItems: [],
    followUpTasks: [],
    notes: ''
  };
}

export const FIXTURE_PENDING_TASKS = Object.freeze([
  {
    id: 'task-syn-101',
    title: 'Second floor water cooler repair',
    department: 'Maintenance & Housekeeping',
    dueDate: getIstDateString(),
    status: 'pending'
  },
  {
    id: 'task-syn-102',
    title: 'Replace projector bulb in Room 204',
    department: 'IT & AV Support',
    dueDate: getIstDateString(),
    status: 'pending'
  },
  {
    id: 'task-syn-103',
    title: 'Submit science lab inventory check',
    department: 'Middle Wing Academics',
    dueDate: getIstDateString(),
    status: 'pending'
  }
]);

export function buildLeadershipSummaryFixture() {
  const today = getIstDateString();
  return {
    reportDate: today,
    isFixture: true,
    narrative:
      `Synthetic operations summary for ${today}: 3 of 5 expected departments have submitted daily reports. 7 activities were marked completed and 3 operational tasks remain pending.`,
    metrics: {
      reportsSubmitted: 3,
      reportsOutstanding: 2,
      completedActivities: 7,
      pendingTasks: 3
    },
    departments: [
      { id: 'dept-maint', name: 'Maintenance & Housekeeping', submitted: true, reportId: 'rep-syn-001' },
      { id: 'dept-acad', name: 'Middle Wing Academics', submitted: true, reportId: 'rep-syn-002' },
      { id: 'dept-ops', name: 'Operations Office', submitted: true, reportId: 'rep-syn-003' },
      { id: 'dept-it', name: 'IT & AV Support', submitted: false, reportId: null },
      { id: 'dept-trans', name: 'Transport Desk', submitted: false, reportId: null }
    ],
    references: [
      { recordType: 'daily_report', id: 'rep-syn-001', label: 'Maintenance Report (Today)' },
      { recordType: 'daily_report', id: 'rep-syn-002', label: 'Middle Wing Report (Today)' },
      { recordType: 'daily_report', id: 'rep-syn-003', label: 'Operations Office Report (Today)' }
    ]
  };
}
