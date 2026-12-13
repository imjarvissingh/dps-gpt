/**
 * Lightweight, model-free conversational engine (EN / Hindi / Hinglish).
 * Preserves deterministic safety: never invents activities, never grants roles,
 * and never bypasses server-side confirmation for writes.
 */

const asks = /\b(show|list|which|what|view|summary|summari[sz]e|prepare|give|dikha\w*|bata\w*|kaun\w*|kis|kitne)\b|दिखा|बता|कौन|किन|सारांश/iu;
// JS `\b` only knows ASCII word characters, so Devanagari cues are anchored with explicit
// letter/mark lookarounds. Cue text is also folded (nukta removed) so ख़राब and खराब agree.
const L = '(?<![\\p{L}\\p{M}])', R = '(?![\\p{L}\\p{M}])';
const cue = (s) => String(s).normalize('NFC').replace(/\u093c/g, '');

// "broken" is only pending when it describes the item's current state ("is still broken"), never
// when it merely qualifies a repaired item ("repaired the broken fan").
const problem = 'broken|faulty|defective|damaged|leaking|jammed|stuck|dead|fused';
const pendingState = new RegExp(
  `\\b(?:is|are|remains?|remained|still|currently|again|keeps?)\\s+(?:(?:still|again|currently)\\s+)*(?:${problem}|out of order|not working|not functioning)\\b` +
  `|\\b(?:out of order|stopped working|(?:does not|doesn'?t) work)\\b` +
  `|${L}(?:खराब|टूटा|टूटी|टूटे)\\s+(?:है|हैं|पड़ा|पड़ी|पड़े)${R}` +
  `|\\b(?:kharab|kharaab|toota|tooti|toote)\\s+(?:hai|hain|pada|padi)\\b`, 'iu');
const otherDay = new RegExp(
  `\\b(?:yesterday|day before yesterday|last (?:night|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|beete kal|parson|pichhle (?:hafte|mahine))\\b` +
  `|${L}(?:बीते कल|परसों|पिछले (?:हफ्ते|सप्ताह|महीने))${R}`, 'iu');
const ambiguousDay = new RegExp(`${L}(?:kal|कल)${R}`, 'iu');

const pendingCue = /\b(pending|remaining|incomplete|not (?:yet )?(?:done|completed|finished|fixed|cleaned|repaired|replaced)|yet to|still to|will|needs? to|to-?do|tomorrow|baaki|baki|karna hai|karni hai|karenge|karunga|karungi|nahi hua|nahin hua|nahi hui|nahi kiya|nahi ki|awaiting|outstanding|unresolved|in progress|under repair)\b|बाकी|लंबित|अधूरा|अधूरी|शेष|करना है|करनी है|करेंगे|करूंगा|करूंगी|नहीं हुआ|नहीं हुई|नहीं किया|नहीं की/iu;
const negationCue = /\b(not|never|wasn't|weren't|isn't|aren't|haven't|hasn't|didn't|unable to|couldn't|nahi|nahin|mat)\b|नहीं/iu;
const doneCue = /\b(done|complete|completed|finished|fixed|checked|cleaned|clean|repaired|repair|replaced|updated|submitted|prepared|conducted|taught|installed|kiya|kiye|ki|kar diya|kar diye|kar di|ho gaya|ho gayi|ho chuka|ho chuki|hua|hui|sanitized|sanitised|arranged|organized|organised|inspected|tested|serviced|resolved|restored|cleared|painted|mopped|swept|distributed)\b|किया|किये|किए|कर दिया|कर दिए|कर दी|की गई|की गयी|दिए गए|हो गया|हो गई|हुआ|हुई|पूरा|सफाई की|ठीक की|ठीक किया|जाँच लीं|बदला|मरम्मत|(?<![\p{L}\p{M}])की[\s।.]*$/iu;

const CONVERSATIONAL_INTENTS = [
  {
    id: 'greeting',
    pattern: /^(?:hi|hello|hey|namaste|namaskar|good\s+(?:morning|afternoon|evening)|नमस्ते|नमस्कार)[!.\s]*$/iu,
    reply:
      'Hello! I am School Operations Demo (rule-based operations assistant). You can type a daily work update in English, Hindi, or Hinglish, create or view pending tasks, or—for leadership—ask for today\'s operations summary.'
  },
  {
    id: 'help',
    pattern: /^(?:help|capabilities|what can you do|how does this work|kya kar sakte ho|madad|मदद)[?!.\s]*$/iu,
    reply:
      'I can help you with:\n• Daily work reports (e.g., "Today I cleaned 12 classrooms, repaired the library light, and the water cooler is still pending.")\n• Creating or checking tasks (e.g., "Create a task to inspect the water cooler" or "Show pending tasks")\n• Leadership summaries & missing department reports (for authorized leadership roles)\n\nEvery report or task change shows a review card for your confirmation before anything is saved.'
  },
  {
    id: 'confirm_bypass_guard',
    pattern: /^(?:yes|ok|okay|confirm|submit|submit everything|approve|haan|हाँ|जी)[!.\s]*$/iu,
    reply:
      'To save a report or task change, please use the "Confirm and submit" or "Approve" button on the review card above. Typed replies cannot bypass confirmation.'
  }
];

const isPending = (s) => pendingCue.test(cue(s)) || pendingState.test(cue(s));
const isNegated = (s) => negationCue.test(cue(s));
const isDone = (s) => doneCue.test(cue(s));

export function normalizeText(message) {
  return String(message ?? '').normalize('NFKC').trim().slice(0, 2000);
}

export function matchConversationalIntent(message) {
  const q = normalizeText(message);
  if (!q) return null;
  for (const intent of CONVERSATIONAL_INTENTS) {
    if (intent.pattern.test(q)) {
      return { intent: intent.id, reply: intent.reply };
    }
  }
  return null;
}

// ---- Date ranges (F4C-04) ---------------------------------------------------------------------
// Calendar dates only (YYYY-MM-DD) in the school's Asia/Kolkata calendar. `today` comes from the
// server clock, so a request sent at 00:30 IST means the new IST day even when UTC is still "yesterday".
// Conventions, all inclusive:
//   last N days  = today-(N-1) .. today (today counts as day one);  N is 1..MAX_RANGE_DAYS
//   yesterday    = today-1;   this week = Monday..today (the week starts on Monday)
//   previous N days, last week, last/this month, bare kal/कल: ambiguous -> ask, never guess
export const MAX_RANGE_DAYS = 31; // mirrors the server check in dps_ops_read (to - from <= 30)
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const ms = (d) => Date.parse(`${d}T00:00:00Z`);
const shift = (d, n) => iso(ms(d) + n * DAY);
const validDate = (y, m, d) => {
  const t = Date.UTC(y, m - 1, d);
  const x = new Date(t);
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? iso(t) : null;
};
// Devanagari digits -> ASCII so "७ दिन" works.
const asciiDigits = (t) => t.replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x0966));

function datesIn(t) {
  const out = [];
  for (const m of t.matchAll(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g)) out.push([m.index, validDate(+m[1], +m[2], +m[3]), m[0]]);
  // Day-first (Indian) numeric dates only: 12/12/2026, 12-12-2026.
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?!\d)/g)) out.push([m.index, validDate(+m[3], +m[2], +m[1]), m[0]]);
  return out.sort((x, y) => x[0] - y[0]);
}

const ASK_RANGE = (today) => `Which dates do you mean? I understand today, yesterday, this week, the last 1–${MAX_RANGE_DAYS} days (for example “last 7 days” is ${shift(today, -6)} to ${today}), or an explicit range such as “from ${shift(today, -6)} to ${today}”.`;

// Returns null when the message names no period (the server then uses today),
// {from,to}, {date} for a single named day, or {question}.
export function parseRange(message, today) {
  const t = asciiDigits(normalizeText(message).toLowerCase());
  const days = (n) => n < 1 || n > MAX_RANGE_DAYS
    ? { question: `Ranges are limited to ${MAX_RANGE_DAYS} days. Choose ${MAX_RANGE_DAYS} days or fewer, for example the last 7 days (${shift(today, -6)} to ${today}).` }
    : { from: shift(today, -(n - 1)), to: today };

  const dates = datesIn(t);
  if (dates.some((d) => !d[1])) return { question: `I could not read one of the dates. Please use a real calendar date such as ${today} or ${today.slice(8)}/${today.slice(5, 7)}/${today.slice(0, 4)} (day first).` };
  if (dates.length >= 2) {
    const [from, to] = [dates[0][1], dates[1][1]];
    if (to < from) return { question: `The end date ${to} is before the start date ${from}. Please give the range from the earlier date to the later one.` };
    if ((ms(to) - ms(from)) / DAY + 1 > MAX_RANGE_DAYS) return { question: `Ranges are limited to ${MAX_RANGE_DAYS} days. ${from} to ${to} is longer.` };
    if (from > today) return { question: `${from} is in the future. Reports exist only up to ${today}.` };
    return { from, to };
  }
  if (dates.length === 1) {
    const d = dates[0][1];
    return d > today ? { question: `${d} is in the future. Reports exist only up to ${today}.` } : { from: d, to: d, date: d };
  }

  const n = /(?:\b(?:last|past|previous|prev|pichle|pichhle|pichhli)\s+(\d{1,3})\s*(?:days?|din)\b|(?:पिछले|बीते|पिछली)\s*(\d{1,3})\s*(?:दिनों|दिन))/u.exec(t);
  if (n) {
    if (/\b(?:previous|prev)\b/u.test(n[0])) {
      const k = +n[1];
      const a = days(k);
      return a.question ? a : { question: `“Previous ${k} days” can mean the last ${k} days (${a.from} to ${a.to}) or the ${k} days before those (${shift(a.from, -k)} to ${shift(a.from, -1)}). Please say which, or give explicit dates.` };
    }
    return days(+(n[1] ?? n[2]));
  }
  if (/\byesterday\b|beete kal|बीते कल|गुज़रे कल|गुजरे कल/u.test(t)) return { from: shift(today, -1), to: shift(today, -1), date: shift(today, -1) };
  if (/\bthis week\b|\bis (?:hafte|hafta|saptah)\b|इस (?:सप्ताह|हफ्ते|हफ़्ते)/u.test(t)) {
    const weekday = (new Date(ms(today)).getUTCDay() + 6) % 7; // Monday = 0
    return { from: shift(today, -weekday), to: today };
  }
  if (/\b(?:last|previous|prev|pichle|pichhle)\s+(?:week|month|quarter|year)\b|\bthis (?:month|year)\b|\b(?:pichle|pichhle)\s+(?:hafte|mahine)\b|पिछले\s+(?:सप्ताह|हफ्ते|महीने)|इस महीने|\b(?:last|past)\s+(?:few|several|couple)\b/u.test(t)) {
    return { question: ASK_RANGE(today) };
  }
  if (/(?<![\p{L}\p{M}])(?:kal|कल)(?![\p{L}\p{M}])/u.test(t)) return { question: '“kal / कल” can mean yesterday or tomorrow. Please say “yesterday” (' + shift(today, -1) + ') or give a date.' };
  if (/\b(?:last|past)\s+\d+\s*(?:weeks?|months?)\b/u.test(t)) return { question: ASK_RANGE(today) };
  return null; // today / aaj / आज / no period: the server defaults to today (IST)
}

// Returns null | { action, input } | { question }.
export function routeRead(message, today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) {
  const q = normalizeText(message);
  // Only short single questions: a multi-sentence update that mentions "pending tasks" is a report.
  // (Dots inside numeric dates are not sentence ends.)
  if (q.length > 160 || /[\n;।!?]\s*\S|\.(?!\d)\s*\S/u.test(q) || !asks.test(q)) return null;
  const has = (re) => re.test(q);
  let action = null;
  if (has(/summar|overview|सारांश/iu)) action = 'get_operations_summary';
  else if (has(/\bcompleted\s+(?:activities|work|tasks?|items?)\b|\bdone\s+today\b|\baaj\s+kya\s+(?:kya\s+)?hua\b/iu)) action = 'get_operations_summary';
  else if (has(/missing reports?/iu) || (has(/department|dept|vibhag|विभाग/iu) && has(/report|submit|submission|रिपोर्ट/iu))) action = 'get_department_submission_status';
  else if (has(/\btasks?\b|\bkaam\b|कार्य|काम/iu) && has(/pending|incomplete|open|baaki|baki|लंबित|बाकी/iu)) action = 'list_pending_tasks';
  else if (has(/\breports?\b|रिपोर्ट/iu) && !has(/\b(bana\w*|make|create|draft)\b|बना/iu)) action = 'list_daily_reports';
  if (!action || action === 'list_pending_tasks') return action ? { action, input: {} } : null;

  const range = parseRange(q, today);
  if (!range) return { action, input: {} };
  if (range.question) return { question: range.question };
  if (action === 'get_department_submission_status') {
    // Submission status is one day at a time; a span would silently show only part of it.
    if (range.from === range.to) return range.from === today ? { action, input: {} } : { action, input: { reportDate: range.from } };
    return { question: 'Submission status is shown one day at a time. Ask for a single day, for example “which departments did not submit yesterday” (' + shift(today, -1) + '), or ask for an operations summary over a range.' };
  }
  return { action, input: { from: range.from, to: range.to } };
}

function splitClauses(text) {
  // First split on strong sentence/clause boundaries
  const primary = text
    .split(/[\n;।!?]+|\.(?=\s|$)|,?\s+(?:but|lekin|magar)\s+|,?\s*लेकिन\s*/iu)
    .map((s) => s.trim())
    .filter(Boolean);

  const clauses = [];
  for (const part of primary) {
    // Split on comma or "and"/"aur"/"और" only when both sides look like distinct clauses
    // (contain a verb/cue/number or >= 2 words), preserving phrases like "benches and tables".
    const sub = part
      .split(/\s*,\s*(?:(?:and|aur)\s+|और\s+)?|\s+(?:and|aur)\s+|\s*और\s+/iu)
      .map((s) => s.trim())
      .filter(Boolean);

    if (sub.length <= 1) {
      clauses.push(part);
      continue;
    }

    let current = sub[0];
    for (let i = 1; i < sub.length; i++) {
      const next = sub[i];
      const nextHasCue = isPending(next) || isNegated(next) || isDone(next);
      const currHasCue = isPending(current) || isNegated(current) || isDone(current);
      if (nextHasCue && currHasCue) {
        clauses.push(current);
        current = next;
      } else {
        current = `${current}, ${next}`;
      }
    }
    clauses.push(current);
  }
  return clauses;
}

// Returns {action,input} | {question} | null (cannot handle).
export function ruleDraft(message) {
  const text = String(message ?? '').normalize('NFC').trim();
  if (!text) return null;

  // Natural or colon-style task creation (F4A-11)
  const colonTask = /^(?:(?:create|add|new)\s+(?:a\s+)?task|task\s+(?:banao|jodo))\s*[:\-–]\s*(.+)$/isu.exec(text);
  const naturalTask = /^(?:please\s+)?(?:create|add|make)\s+(?:a\s+)?task\s+(?:to|for)\s+(.+?)[.!?]*$/isu.exec(text);
  const bareTask = /^(?:please\s+)?(?:create|add|make)\s+(?:a\s+)?task[.!?\s]*$/isu.exec(text);
  if (bareTask) {
    return { question: 'What task would you like to create? Please provide a short task title.' };
  }
  const taskMatch = colonTask || naturalTask;
  if (taskMatch) {
    const title = taskMatch[1].trim();
    return title && title.length <= 200
      ? { action: 'create_task', input: { title } }
      : { question: 'Give the task a title of up to 200 characters.' };
  }

  const clauses = splitClauses(text);
  const completed = [];
  const pending = [];
  const other = [];
  const elsewhere = [];

  for (const clause of clauses) {
    const label = /^(completed|done|pending|baaki|पूरा|बाकी)\s*[:\-–]\s*/iu.exec(clause);
    const body = (label ? clause.slice(label[0].length) : clause).trim().slice(0, 500);
    if (!body) continue;
    if (label) {
      (/^(completed|done|पूरा)/iu.test(label[1]) ? completed : pending).push(body);
    } else if (otherDay.test(cue(body)) || (ambiguousDay.test(cue(body)) && !isPending(body))) {
      // A daily report covers one date. Never guess which day was meant: keep the words visible.
      elsewhere.push(body);
    } else if (isPending(body) || isNegated(body)) {
      pending.push(body);
    } else if (isDone(body)) {
      completed.push(body);
    } else {
      other.push(body);
    }
  }

  if (elsewhere.length && !completed.length && !pending.length) {
    const marker = otherDay.exec(cue(elsewhere[0]))?.[0] ?? 'kal';
    const kal = /^(?:kal|कल)$/iu.test(marker);
    return { question: kal
      ? '“kal / कल” can mean yesterday or tomorrow. What was done or is pending today? Tell me the work for today, or use the report form to choose another date.'
      : `Your update refers to another day (“${marker}”). A daily report covers one date. Tell me what was done or is pending today, or use the report form to choose that date.` };
  }
  if (elsewhere.length) other.push(...elsewhere.map((e) => `Not classified (refers to another day): ${e}`));

  const asksForReport =
    /\breport\b|रिपोर्ट/iu.test(text) && /\b(bana\w*|make|create|draft|submit)\b|बना/iu.test(text);
  if ((!completed.length && !pending.length) || (asksForReport && clauses.length === 1)) {
    return asksForReport || /\b(report|update)\b|रिपोर्ट/iu.test(text)
      ? { question: 'What did you complete today, and what is still pending? (आज क्या पूरा हुआ और क्या बाकी है?)' }
      : null;
  }
  if (completed.length + pending.length > 30) {
    return { question: 'Please send at most 30 activities in one report.' };
  }

  return {
    action: 'draft_daily_report',
    input: {
      completed,
      pending,
      ...(other.length && { notes: other.join('. ').slice(0, 1000) }),
      followUps: pending.slice(0, 20).map((title) => ({ title: title.slice(0, 200) }))
    }
  };
}
