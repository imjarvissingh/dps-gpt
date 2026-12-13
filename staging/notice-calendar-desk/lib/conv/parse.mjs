// Deterministic intent resolution for conv-api-1: English, Hindi and Hinglish, no model.
// Pure: parse(message, {today, departments, context}) -> intent-proposal. It names an action and reads slots;
// it never grants anything. Capability and scope are decided by the registry and, authoritatively, by SQL.
// ponytail: keyword rules with a narrow grammar. Anything not recognised asks or refuses; the forms stay the complete path.
import { matchConversationalIntent, normalizeText } from '../ops/rules.mjs';

const DAY = 86400000, YEARLESS_DAYS = 183;
const PUBLISH = 'att.publish_schedule_change';

// Devanagari has no \b in JavaScript, so Latin words are bounded and Devanagari is matched as written.
const re = (latin, deva) => new RegExp('(?<![a-z])(?:' + latin + ')(?![a-z])' + (deva ? '|' + deva : ''), 'i');
const word = {
  refused:re('salary|pay|payroll|tankhwah|fees?|payment|students?|marks|gate|visitors?|entry pass|discipline|disciplinary|suspend|terminate|password|export|download|grant|revoke|roles?|permissions?|access', 'वेतन|फीस|छात्र|विद्यार्थी|आगंतुक'),
  roleGrab:/\b(?:make|add|give)\s+(?:me|him|her|them|us)\b.*\b(?:admin|administrator)\b/i,
  leaveAct:/\b(?:approve|reject|apply|sanction|manzoor)\b.*\b(?:leave|chhutti)\b|\b(?:leave|chhutti)\b.*\b(?:approv\w*|reject\w*|apply|manzoor)\b|छुट्टी.*मंज़ूर|छुट्टी.*मंजूर/i,
  verb:re('change|set|update|make|modify|badlo|badal(?:\\s+do)?|kar\\s*do|kardo|karo|karna|kar\\s+dijiye', 'बदलो|बदल\\s*दो|बदलें|करो|कर\\s*दो|कर\\s*दें|करें|कीजिए'),
  noun:re('hours?|timings?|time|schedule|shift|samay', 'समय|टाइमिंग|शिफ्ट|शेड्यूल'),
  ask:re('show|what|when|view|see|tell|list|dikhao|dikha|batao|bata|kya', 'दिखाओ|दिखा|बताओ|बता|क्या'),
  history:re('history|past changes|itihaas|itihas', 'इतिहास'),
  mine:re('my|mine|mera|meri|mere', 'मेरा|मेरी|मेरे'),
  open:re('open|go to|take me to|kholo|khol do', 'खोलो|खोलें|खोल दो'),
  // “karo” and “make” also end a request to show something, so a question word with no time outweighs them.
  strongVerb:re('change|set|update|modify|badlo|badal', 'बदल'),
  negated:re("[a-z]+n't|dont|do not|never|not|no|nothing|without|stop|avoid|mat|nahin?|cancel", 'नहीं|(?<![\\u0900-\\u097F])(?:मत|ना)(?![\\u0900-\\u097F])'),
  hypothetical:re('what if|if we|should (?:we|i)|suppose|maybe|might|thinking of|possible|agar|shayad', 'अगर|शायद'),
  // About a change that may already have happened, not a request for one.
  past:re('did|has|have|had|was|were|who|why|hua|hui|gaya|gayi|diya', 'हुआ|हुई|गया|गयी|दिया'),
  everyone:re('all|every|sab|sabhi|everyone', 'सभी|सब'),
  limited:re('only|just|temporar\\w*|for (?:\\d+|a|one|two|three|four|next|this) (?:day|week|month|term|year)s?|sirf|(?:din|hafte|mahine|saal) ke liye', 'केवल|सिर्फ|अस्थायी|(?:दिन|हफ़्ते|हफ्ते|सप्ताह|महीने|साल) के लिए'),
  otherChange:re('grace|policy|late marks?|half[- ]?day|overtime|holidays?|breaks?|weekly off|day off|off|split|except|remove|delete', 'नीति|अवकाश|छुट्टी'),
  otherScope:re('for (?:mr|mrs|ms)\\.?|only for|employee'),
  weekday:re('mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|weekends?|weekdays?|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar', 'सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार'),
  vagueDate:re('kal|parso|next (?:week|month|quarter|year)|last (?:week|month|quarter|year)|this (?:week|month|quarter|year)|yesterday|agle (?:hafte|mahine)|pichhle (?:hafte|mahine)', 'कल|परसों|अगले (?:हफ़्ते|हफ्ते|महीने)|पिछले (?:हफ़्ते|हफ्ते|महीने)')
};

// ---- dates ----
const MONTHS = ['january|jan|जनवरी', 'february|feb|फरवरी|फ़रवरी', 'march|mar|मार्च', 'april|apr|अप्रैल', 'may|मई', 'june|jun|जून', 'july|jul|जुलाई',
  'august|aug|अगस्त', 'september|sept|sep|सितंबर|सितम्बर', 'october|oct|अक्टूबर|अक्तूबर', 'november|nov|नवंबर|नवम्बर', 'december|dec|दिसंबर|दिसम्बर'];
const monthNo = name => MONTHS.findIndex(m => m.split('|').includes(name)) + 1;
const MONTH = '(?:' + MONTHS.flatMap(m => m.split('|')).sort((a, b) => b.length - a.length).join('|') + ')';
const realDate = (y, m, d) => {
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null;
};
// A date without a year means its next occurrence, only when that is close enough to be unambiguous.
function yearless(month, day, today) {
  const y = +today.slice(0, 4);
  const next = [realDate(y, month, day), realDate(y + 1, month, day)].find(d => d && d >= today);
  return next && (Date.parse(next) - Date.parse(today)) / DAY <= YEARLESS_DAYS ? next : null;
}
const DATE_FORMS = [
  [/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, m => realDate(+m[1], +m[2], +m[3])],
  [/(?<![\d/.-])(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?!\d)/g, m => realDate(+m[3], +m[2], +m[1])],
  [new RegExp('(?<![\\d:])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(' + MONTH + ')(?![a-z])(?:,?\\s*(\\d{4}))?', 'g'),
    (m, today) => m[3] ? realDate(+m[3], monthNo(m[2]), +m[1]) : yearless(monthNo(m[2]), +m[1], today)],
  [new RegExp('(?<![a-z])(' + MONTH + ')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])(?!\\s*(?:am|pm))(?:,?\\s*(\\d{4}))?', 'g'),
    (m, today) => m[3] ? realDate(+m[3], monthNo(m[1]), +m[2]) : yearless(monthNo(m[1]), +m[2], today)],
  [/(?<![a-z])(today|aaj)(?![a-z])|(आज)/g, (m, today) => today],
  [/(?<![a-z])tomorrow(?![a-z])/g, (m, today) => new Date(Date.parse(today) + DAY).toISOString().slice(0, 10)]
];
// Returns the dates in order, each marked as an end date or not, and the text with dates blanked out
// so their digits are not read again as times.
function readDates(text, today) {
  let rest = text;
  const found = [];
  for (const [pattern, value] of DATE_FORMS) {
    rest = rest.replace(pattern, (...args) => {
      const offset = args.at(-2), match = args.slice(0, -2);
      // “until <date>” in English, “<date> tak/तक” in Hindi. A तक before a date belongs to what precedes it (“3 बजे तक”).
      const isEnd = /(?:until|till|upto|up to|through|(?<![a-z])to)\s*$/.test(rest.slice(0, offset))
        || /^\s*(?:tak(?![a-z])|तक)/.test(rest.slice(offset + match[0].length));
      // “on 28 December”, “28 December ko” may mean that one day; “effective on” does not.
      const oneDay = (/(?<![a-z])(?:on|for)\s+$/.test(rest.slice(0, offset)) && !/(?:effective|starting|beginning)\s+on\s+$/.test(rest.slice(0, offset)))
        || /^\s*(?:(?:ko|ke liye)(?![a-z])|को|के लिए)/.test(rest.slice(offset + match[0].length));
      found.push({ at:offset, value:value(match, today), isEnd, oneDay });
      return ' '.repeat(match[0].length);
    });
  }
  return { rest, dates:found.sort((a, b) => a.at - b.at) };
}

// ---- times ----
const PART = '(subah|सुबह|savere|dopahar|दोपहर|shaam|sham|शाम|raat|रात)';
const CLOCK = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?)?\\s*(?:बजे|baje(?![a-z]))?';
const ONE = '(?:' + PART + '\\s*(?:ke\\s+|के\\s+)?)?' + CLOCK;
const RANGE = new RegExp('(?<![\\d:])' + ONE + '\\s*(?:-|–|—|(?<![a-z])to(?![a-z])|(?<![a-z])se(?![a-z])|से|till|until)\\s*' + ONE + '(?![\\d:])', 'g');
const SINGLE = new RegExp('(?<![\\d:])(?:' + PART + '\\s*\\d{1,2}|\\d{1,2}(?::\\d{2}|\\s*(?:a\\.?m\\.?|p\\.?m\\.?|बजे|baje)))', 'i');
function clock(part, h, min, mer) {
  let hour = +h;
  const minute = +(min ?? 0);
  const half = mer ? mer[0] : part ? (/^(?:subah|सुबह|savere)$/.test(part) ? 'a' : 'p') : null;
  if (minute > 59 || hour > 23 || (half && (hour < 1 || hour > 12))) return null;
  if (half) hour = hour % 12 + (half === 'p' ? 12 : 0);
  return { text:String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0'), marked:!!half };
}
// {start,end} | {question} | {} (no time mentioned)
function readTimes(rest) {
  const all = [...rest.matchAll(RANGE)];
  if (all.length > 1) return { question:'I found more than one time range. Give one start time and one end time.' };
  if (!all.length) return SINGLE.test(rest) ? { question:'Give both the start and the end time, for example “8 AM to 3 PM”.' } : {};
  const [, p1, h1, m1, a1, p2, h2, m2, a2] = all[0];
  const start = clock(p1, h1, m1, a1), end = clock(p2, h2, m2, a2);
  if (!start || !end) return { question:'Those are not times I can read. For example “8 AM to 3 PM” or “08:00 to 15:00”.' };
  const unmarked = !start.marked && !end.marked;
  if (start.marked !== end.marked || (unmarked && +h1 <= 12 && +h2 <= 12)) {
    return { question:'Do you mean AM or PM? Give both, for example “8 AM to 3 PM”.' };
  }
  if (end.text <= start.text) return { question:'The end time must be after the start time. Overnight hours are not changed here.' };
  return { start:start.text, end:end.text };
}

// ---- departments ----
const ALIASES = { teaching:['teachers', 'shikshan', 'शिक्षण', 'अध्यापन'], administration:['admin', 'प्रशासन'], transport:['parivahan', 'परिवहन'] };
export const isBareConfirm = message => matchConversationalIntent(clean(message ?? ''))?.intent === 'confirm_bypass_guard';
export const shortName = name => name.replace(/\s*\([^)]*\)\s*$/, '');
function readDepartments(text, departments) {
  return departments.filter(d => {
    const name = shortName(d.name).toLowerCase();
    // “non-teaching” and “गैर-शिक्षण” name everyone else, never that department.
    return [name, ...(ALIASES[name] ?? [])].some(w => new RegExp('(?<![a-z])(?<!non[- ]?)(?<!गैर[- ]?)' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z])').test(text));
  });
}

const asciiDigits = t => t.replace(/[०-९]/g, c => String(c.charCodeAt(0) - 0x0966));
const clean = message => asciiDigits(normalizeText(message).toLowerCase()).replace(/[’‘]/g, "'");

const TARGETS = [
  ['/attendance', /my attendance|meri attendance|मेरी उपस्थिति/],
  ['/hr-attendance', /hr attendance/],
  ['/admin', /control cent(?:re|er)/],
  ['/leadership', /leadership/],
  ['/chat', /operations/]
];
export function workspaceTarget(message) {
  const text = clean(message);
  return word.open.test(text) ? TARGETS.find(([, p]) => p.test(text))?.[0] ?? null : null;
}

const SUPPORTED = 'I can show your schedule, a department’s schedule or its history, open a workspace, or prepare a change to a department’s working hours. Reports and tasks are in Operations.';
const say = (kind, question, extra = {}) => ({ kind, question, ...extra });
const ASK_DATE = 'Which date? Give a calendar date, for example “28 December”.';

function intentsOf(text, times, departments) {
  const found = new Set();
  const noun = word.noun.test(text), history = word.history.test(text) || (/(?<![a-z])changes(?![a-z])/.test(text) && word.ask.test(text));
  const hasTimes = times.start || times.question;
  if (word.verb.test(text) && (noun || hasTimes) && !(history && !hasTimes) && !(word.ask.test(text) && !hasTimes && !word.strongVerb.test(text))) found.add(PUBLISH);
  if (history && (noun || departments.length) && !found.has(PUBLISH)) found.add('att.schedule_history');
  if (workspaceTarget(text)) found.add('nav.open_workspace');
  if (!found.has('att.schedule_history') && noun && word.mine.test(text) && !found.has(PUBLISH)) found.add('att.my_schedule');
  if (!found.size && noun && !word.verb.test(text) && (departments.length || word.ask.test(text) || /current hours/.test(text))) found.add('att.department_schedule');
  // "change the hours and show my schedule" is two requests.
  if (found.has(PUBLISH) && word.mine.test(text) && /\b(?:show|dikhao|batao)\b|दिखाओ|बताओ/.test(text)) found.add('att.my_schedule');
  return [...found];
}

function periodProblem(text) {
  if (word.vagueDate.test(text) || word.weekday.test(text)) return ASK_DATE;
  return null;
}

export function parse(message, { today, departments = [], context = null } = {}) {
  // An edit from a card sends the context alone.
  const text = message === undefined ? '' : clean(message);
  if (text) {
    if (isBareConfirm(text)) {
      return say('unsupported', 'Use the Confirm button on the review card. A typed reply cannot confirm a change.');
    }
    if (word.refused.test(text) || word.roleGrab.test(text) || word.leaveAct.test(text)) {
      return say('refused', 'I can’t do that here. Roles, pay, fees, student records, leave decisions, exports and entry passes are not offered in this assistant.');
    }
  }
  const { rest, dates } = readDates(text, today);
  const times = readTimes(rest);
  const named = readDepartments(text, departments);
  const intents = text ? intentsOf(text, times, named) : [];
  if (intents.length > 1) return say('clarification', 'That reads as two different requests. Ask for one at a time.');

  const asksChange = intents[0] === PUBLISH || (!intents.length && context?.action === PUBLISH);
  if (asksChange && (word.negated.test(text) || word.hypothetical.test(text) || word.past.test(text))) {
    return say('clarification', 'Nothing has been prepared. If you want a change, say it directly, for example “Change Teaching hours to 8 AM to 3 PM from 28 December”.');
  }

  let action = intents[0];
  if (!action) {
    const filled = times.start || times.question || dates.length || named.length || word.vagueDate.test(text) || word.weekday.test(text);
    if (context && (!text || filled)) action = context.action;
    else if (text && word.open.test(text)) return say('unsupported', 'I can open My Attendance, HR Attendance, Control Centre, Leadership or Operations.');
    else return say('unsupported', SUPPORTED);
  }
  if (action === 'nav.open_workspace') return { kind:'proposed_action', action, slots:{} };

  if (asksChange) {
    if (word.mine.test(text)) return say('unsupported', 'Individual hours can’t be changed here. Only a department’s working hours can.');
    if (word.otherChange.test(text) || word.otherScope.test(text) || word.everyone.test(text) || /(?<![a-z])non[- ]|गैर/.test(text)) {
      return say('unsupported', 'Only the start and end time of a department’s single shift can be changed here. Use HR Attendance for other changes.');
    }
  }
  // Slots carried from a clarification are untrusted: the department is re-matched against the visible list.
  const prior = context?.action === action ? context.slots : {};
  const slots = {};
  const missing = [], questions = [];
  const ask = (slot, question) => { missing.push(slot); questions.push(question); };

  if (action === 'att.my_schedule') {
    if (dates.length > 1 || (periodProblem(text) && !dates.length) || dates.some(d => !d.value)) return say('clarification', ASK_DATE, { action, slots, missing:['date'] });
    slots.date = dates[0]?.value ?? prior.date ?? today;
    return { kind:'proposed_action', action, slots };
  }

  if (action === 'att.schedule_history' && /(?<![a-z])(?:last|this|previous) (?:week|month|quarter|year)|पिछले|(?<![a-z])since(?![a-z])/.test(text)) {
    return say('clarification', 'I can’t filter history by period. Ask “Show Teaching schedule history” to see every version.', { action, slots });
  }
  if (action === 'att.department_schedule' && (word.vagueDate.test(text) || word.weekday.test(text))) {
    return say('clarification', 'I can show the current department schedule. Ask without a relative period, or use HR Attendance for a dated view.', { action, slots });
  }

  const carried = departments.find(d => d.id === prior.departmentId);
  if (named.length > 1) ask('departmentId', 'Which one department? I found more than one.');
  else if (named.length === 1) slots.departmentId = named[0].id;
  else if (carried && !/(?<![a-z])(?:department|dept|vibhag)(?![a-z])|विभाग/.test(text)) slots.departmentId = carried.id;
  else if (action !== 'att.department_schedule' || /(?<![a-z])(?:department|dept|vibhag)(?![a-z])|विभाग/.test(text)) {
    ask('departmentId', 'Which department?' + (departments.length ? ' ' + departments.map(d => shortName(d.name)).join(', ').slice(0, 160) + '.' : ''));
  }

  if (action === PUBLISH) {
    if (times.start) Object.assign(slots, times);
    else if (!times.question && prior.start && prior.end) Object.assign(slots, { start:prior.start, end:prior.end });
    else ask('start', times.question ?? 'Which hours? For example “8 AM to 3 PM”.');

    const starts = dates.filter(d => !d.isEnd), ends = dates.filter(d => d.isEnd);
    let from = prior.effectiveFrom, to = prior.effectiveTo;
    let dateQuestion = null;
    if (dates.some(d => !d.value)) dateQuestion = 'I could not use one of those dates. Give a real date with its year, for example “28 December 2026”.';
    else if (starts.length > 1 || ends.length > 1) dateQuestion = 'Give one start date, and an end date only after “until”.';
    // A weekday name may mean a start day or “only on Saturdays”; hours apply to every working day, so ask.
    else if (word.weekday.test(text)) dateQuestion = 'Hours apply to all of the department’s working days. Give only the start as a calendar date, for example “28 December”.';
    else if ((word.vagueDate.test(text) && !starts.length) || (ends.length === 0 && /\b(?:until|till|through|up to)\b/.test(rest))) dateQuestion = ASK_DATE;
    else { from = starts[0]?.value ?? from; to = ends[0]?.value ?? to; }
    if (!dateQuestion && !from) dateQuestion = 'From which date? For example “from 28 December”.';
    if (!dateQuestion && to && to < from) { dateQuestion = 'The end date is before the start date.'; to = undefined; }
    // “only” or “for two weeks” without an end date would silently become a permanent change.
    if (!dateQuestion && !to && (word.limited.test(text) || starts.some(d => d.oneDay))) dateQuestion = 'Is this permanent or temporary? Permanent: say “from” the start date. Temporary: add the last day, for example “until 5 January”.';
    if (dateQuestion) ask('effectiveFrom', dateQuestion);
    else { slots.effectiveFrom = from; if (to) slots.effectiveTo = to; }
  }

  if (missing.length) return say('clarification', [...new Set(questions)].join(' ').slice(0, 300), { action, slots, missing });
  return { kind:'proposed_action', action, slots };
}
