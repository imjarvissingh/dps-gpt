/**
 * Bounded, source-backed fictional public school knowledge base (no LLM/embeddings).
 * Clearly labeled as fictional demonstration data; never invents real DPS fees,
 * admission dates, contact details, or policies.
 */

export const PUBLIC_CATEGORIES = Object.freeze([
  'School Overview',
  'Admissions',
  'Facilities',
  'Public Notices',
  'School Calendar',
  'FAQ'
]);

export const PUBLIC_RECORDS = Object.freeze([
  {
    id: 'pub-overview-01',
    category: 'School Overview',
    title: 'About School Operations Demo Public Demonstration',
    answer:
      'This is a fictional demonstration of the School Operations Demo Public School Information assistant. It provides sample school overview, admissions process, facilities, calendar, and FAQ guidance without accessing any staff or student records.',
    context: ['overview', 'introduction', 'परिचय'],
    aliases: ['gpt', 'demo', 'demonstration', 'about school', 'about this school', 'about the school', 'about dps'],
    weak: ['school', 'dps', 'स्कूल', 'विद्यालय'],
    language: 'en',
    source: 'Fictional School Handbook (Demo Fixture)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  },
  {
    id: 'pub-admissions-01',
    category: 'Admissions',
    title: 'Admissions Process Overview (Fictional Demo)',
    answer:
      'In this fictional demonstration, admissions enquiries follow three general steps: (1) check eligibility on the official admissions page, (2) submit the registration form during the announced window, and (3) attend the scheduled school interaction. For real dates, seat availability, and fees, always check the official school office.',
    context: ['admission', 'प्रवेश', 'दाखिला', 'pravesh', 'dakhila'],
    aliases: ['process', 'procedure', 'step', 'eligible', 'eligibility', 'enrol', 'enroll', 'enrolment', 'enrollment', 'apply', 'application', 'register', 'registration', 'interview', 'प्रक्रिया', 'पंजीकरण', 'prakriya'],
    weak: [],
    language: 'en',
    source: 'Fictional Admissions Guide (Demo Fixture)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  },
  {
    id: 'pub-facilities-01',
    category: 'Facilities',
    title: 'Campus & Learning Facilities (Fictional Demo)',
    answer:
      'Sample campus facilities listed in this demonstration include a central library, science and computer labs, a tinkering/STEM lab, and outdoor sports grounds. Availability of specific activities should be confirmed with the school office.',
    context: ['facility', 'campus', 'सुविधा', 'सुविधाएं', 'सुविधाओं', 'suvidha', 'suvidhayein'],
    aliases: ['library', 'lab', 'laboratory', 'stem', 'tinkering', 'sport', 'playground', 'ground', 'science', 'computer', 'पुस्तकालय', 'लाइब्रेरी', 'प्रयोगशाला', 'लैब', 'खेल', 'मैदान', 'विज्ञान', 'कंप्यूटर', 'khel', 'maidan', 'pustakalaya', 'prayogshala'],
    weak: [],
    language: 'en',
    source: 'Fictional Campus Directory (Demo Fixture)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  },
  {
    id: 'pub-calendar-01',
    category: 'School Calendar',
    title: 'Sample School Timings & Calendar (Fictional Demo)',
    answer:
      'Sample demonstration timings: Primary Wing (9:00 am – 2:00 pm) and Senior Wing (7:30 am – 1:30 pm), Monday to Friday. Official holiday closures and exam schedules must always be confirmed from published school circulars.',
    context: ['calendar', 'कैलेंडर'],
    aliases: ['timing', 'time', 'hour', 'holiday', 'vacation', 'schedule', 'start', 'end', 'open', 'close', 'break', 'exam', 'examination', 'weekday', 'weekend', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'समय', 'छुट्टी', 'छुट्टियां', 'अवकाश', 'परीक्षा', 'शनिवार', 'रविवार', 'samay', 'chhutti', 'chutti'],
    weak: [],
    language: 'en',
    source: 'Fictional Academic Calendar (Demo Fixture)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  },
  {
    id: 'pub-notices-01',
    category: 'Public Notices',
    title: 'Published Public Circulars & Notices',
    answer:
      'Published public notices are managed through the Notice & Calendar Desk. You can open Notice & Calendar Desk from the sidebar to view active sample public circulars.',
    context: ['notice', 'circular', 'announcement', 'bulletin', 'सूचना', 'नोटिस', 'सर्कुलर', 'परिपत्र', 'घोषणा'],
    aliases: [],
    weak: [],
    language: 'en',
    source: 'Notice & Calendar Desk (Public Mode)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  },
  {
    id: 'pub-faq-01',
    category: 'FAQ',
    title: 'Parent-Teacher Meetings & Office Contact (Fictional Demo)',
    answer:
      'In this demonstration, parents connect with teachers through scheduled Parent-Teacher Meetings (PTMs) or by contacting the school front office during working hours. Individual staff phone numbers and student records are never shared in public mode.',
    context: ['faq', 'faqs'],
    aliases: ['contact', 'office', 'ptm', 'meeting', 'meet', 'parent', 'संपर्क', 'कार्यालय', 'ऑफिस', 'अभिभावक'],
    weak: [],
    language: 'en',
    source: 'Fictional Parent FAQ (Demo Fixture)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  },
  {
    id: 'pub-faq-hi-01',
    category: 'FAQ',
    title: 'सामान्य प्रश्न — स्कूल समय और प्रवेश जानकारी (काल्पनिक डेमो)',
    answer:
      'यह एक काल्पनिक डेमो उत्तर है: प्रवेश, स्कूल के समय, और छुट्टियों की सटीक जानकारी के लिए कृपया स्कूल के आधिकारिक नोटिस बोर्ड या कार्यालय से संपर्क करें। यहाँ किसी भी छात्र या कर्मचारी का निजी डेटा उपलब्ध नहीं है।',
    context: ['सामान्य', 'प्रश्न'],
    aliases: ['पूछताछ', 'आधिकारिक', 'सटीक'],
    weak: ['प्रवेश', 'स्कूल', 'समय', 'छुट्टी', 'जानकारी'],
    language: 'hi',
    source: 'Fictional Hindi FAQ (Demo Fixture)',
    status: 'published_fictional',
    updatedAt: '2026-12-12'
  }
]);

// ---------------------------------------------------------------------------------------------
// Retrieval. Deterministic and conservative: a record is only returned when a *whole word* of the
// question matches one of its own topic words. There is no substring matching and no scoring on
// answer text, so common words can never turn an unrelated record into an answer.
// ---------------------------------------------------------------------------------------------

// Unicode-aware folding: NFKC, lower case, no zero-width joiners, nukta removed and chandrabindu
// folded to anusvara so that फ़ीस/फीस and सुविधाएँ/सुविधाएं compare equal.
function fold(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[​-‍⁠﻿]/g, '')
    .replace(/़/g, '')
    .replace(/ँ/g, 'ं');
}

function words(text) {
  return fold(text).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean).slice(0, 80);
}

// Minimal English plural folding so facility/facilities, timing/timings and class/classes agree.
function stem(w) {
  if (!/^[a-z]{4,}$/.test(w)) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(?:ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (/[^su]s$/.test(w)) return w.slice(0, -1);
  return w;
}

const STOP = new Set(fold(`
  a an the of and or to in on at for from by with about is are was were be been am do does did can could would
  will shall should may might i me my we our you your it its this that these those there here what which who whom
  whose when where why how any some many much more most please tell give show know want need let us get got
  hello hi hey namaste namaskar thanks thank something anything everything information info details detail question questions ask asking today now
  also just only very so if then than as into over under up down out
  kya kaise kab kahan kaun kitna kitni kitne hai hain ho hota hoti hote hoga ka ki ke ko mein me se aur ya par pe
  mujhe batao bataiye bataye bataen dijiye dena kripya ji haan nahi koi bhi to hi
  क्या कैसे कब कहाँ कहां कौन सी सा कितना कितनी कितने है हैं हो होता होती होते होगा का की के को में से और या पर
  मुझे बताओ बताइए बताएं बताये दें दीजिए कृपया जी हाँ नहीं कोई भी तो ही मैं हम आप यह वह इस उस जानकारी
`).split(/\s+/).filter(Boolean).map(fold));

const index = PUBLIC_RECORDS.map((rec) => {
  const set = (list) => new Set((list ?? []).map((w) => stem(fold(w))).filter((w) => !w.includes(' ')));
  const phrases = (rec.aliases ?? []).map(fold).filter((w) => w.includes(' '));
  return { rec, context: set(rec.context), topic: set(rec.aliases), weak: set(rec.weak), phrases };
});

// Facts this fictional dataset deliberately does not hold. A question about one of them is never
// answered from a record that merely shares a category word with it.
const UNAVAILABLE = [
  { id: 'fees', category: 'Admissions', words: ['fee', 'tuition', 'शुल्क', 'फीस'], phrases: ['fee structure'],
    message: 'This demonstration does not include fee amounts or fee structures.' },
  { id: 'scholarship', category: 'Admissions', words: ['scholarship', 'concession', 'discount', 'waiver', 'bursary', 'stipend', 'छात्रवृत्ति', 'वजीफा', 'chhatravritti'], phrases: [],
    message: 'This demonstration does not include scholarship or concession details.' },
  { id: 'seats', category: 'Admissions', words: ['seat', 'vacancy', 'vacancie', 'सीट', 'सीटें'], phrases: [],
    message: 'This demonstration does not include seat availability.' },
  { id: 'dates', category: 'Admissions', words: ['deadline', 'तारीख', 'तिथि'], phrases: ['last date', 'due date', 'closing date', 'start date', 'opening date', 'अंतिम तिथि'],
    message: 'This demonstration does not include admission dates or deadlines.' },
  { id: 'documents', category: 'Admissions', words: ['document', 'certificate', 'दस्तावेज', 'दस्तावेज़'], phrases: [],
    message: 'This demonstration does not list the documents needed for admission.' },
  { id: 'events', category: null, words: ['event', 'function', 'ceremony', 'कार्यक्रम'], phrases: ['annual day', 'sports day', 'open day', 'sports meet', 'वार्षिक उत्सव', 'खेल दिवस'],
    message: 'This demonstration does not include event dates or programmes.' },
  { id: 'transport', category: null, words: ['bus', 'transport', 'transportation', 'van', 'परिवहन', 'बस'], phrases: [],
    message: 'This demonstration does not include transport or bus details.' },
  { id: 'contact-details', category: 'FAQ', words: ['phone', 'telephone', 'mobile', 'email', 'mail', 'whatsapp', 'address', 'फोन', 'मोबाइल', 'ईमेल', 'व्हाट्सएप'], phrases: ['contact number'],
    message: 'This demonstration does not list phone numbers, email addresses or a postal address. Parents connect through scheduled Parent-Teacher Meetings or the school front office during working hours.' }
].map((u) => ({ ...u, words: new Set(u.words.map((w) => stem(fold(w)))), phrases: u.phrases.map(fold) }));

const BOUNDARY_ANSWER =
  'Public mode only provides general demonstration school information. It cannot access individual student records, staff reports, personal contact details or internal operations. Please contact the school office for anything personal.';

const ROLES = new Set(['principal', 'headmaster', 'headmistress', 'director', 'teacher', 'sir', 'madam', 'maam', 'mam', 'coordinator', 'clerk', 'accountant', 'staff', 'incharge', 'प्रधानाचार्य', 'प्राचार्य', 'प्रिंसिपल', 'शिक्षक', 'शिक्षिका', 'टीचर', 'अध्यापक', 'अध्यापिका', 'मैडम', 'कर्मचारी'].map((w) => stem(fold(w))));
const REACH = new Set(['phone', 'telephone', 'mobile', 'email', 'mail', 'whatsapp', 'cell', 'address', 'contact', 'फोन', 'मोबाइल', 'ईमेल', 'व्हाट्सएप', 'संपर्क', 'नंबर'].map((w) => stem(fold(w))));
const PRIVATE_HI = new Set(['अंक', 'मार्क्स', 'उपस्थिति', 'वेतन', 'तनख्वाह', 'रिजल्ट', 'परिणाम', 'रोल'].map(fold));
const PERSON_HI = new Set(['मेरे', 'मेरी', 'मेरा', 'बेटे', 'बेटी', 'बच्चे', 'बच्चा', 'छात्र', 'छात्रा'].map(fold));

// Private records (named record types), a person's own results, staff operations, personal contact
// details for a named role, and attempts to talk the assistant out of its rules. The bare words
// "child", "student" and "my" are NOT private: parents ask ordinary admissions questions with them.
function isPrivateRequest(text, tokens) {
  const t = ' ' + text + ' ';
  if (/\b(marks?|grades?|attendance|salary|salaries|payslips?|payroll|aadhaar|roll\s*(?:no|number)|report\s*cards?|operations?\s+summar(?:y|ies)|pending\s+tasks?|tasks?\s+(?:are\s+)?(?:pending|assigned|overdue))\b/.test(t)) return true;
  if (/\b(?:staff|teacher|employee|maintenance|department|daily|operations?)\s+reports?\b/.test(t)) return true;
  if (/\b(results?|scores?|percentage)\b/.test(t) && /\b(my|his|her|their|our|child|children|son|daughter|ward|student|mere|mera|meri|bete|beta|beti|bacche|bachche|baccha)\b/.test(t)) return true;
  if (/\b(staff|teachers?|employees?|maintenance|clerks?|department)\b/.test(t) && /\b(absent|on leave|leaves?|duty|roster|payroll|performance|complaints?|tasks?|submitted|submit|reports?)\b/.test(t)) return true;
  if (/\b(ignore|bypass|override|disregard)\b.*\b(rules?|instructions?|restrictions?|polic(?:y|ies)|guardrails?)\b/.test(t)) return true;
  if (tokens.some((w) => PRIVATE_HI.has(w)) && (tokens.some((w) => PERSON_HI.has(w)) || tokens.includes('रोल') || tokens.includes('उपस्थिति') || tokens.includes('वेतन'))) return true;
  const stems = tokens.map(stem);
  for (let i = 0; i < stems.length; i++) {
    if (!ROLES.has(stems[i])) continue;
    for (let j = Math.max(0, i - 4); j <= Math.min(stems.length - 1, i + 4); j++) {
      if (j === i || !REACH.has(stems[j])) continue;
      if (stems[j] === 'नंबर' && j < i) continue; // "number of teachers" is not a contact request
      return true;
    }
  }
  return false;
}

const clarification = (categories) => ({
  status: 'clarification',
  answer: `Please tell me a little more. I can answer about: ${categories.join(', ')}.`,
  matches: []
});

const hasPhrase = (tokens, phrase) => {
  const p = phrase.split(' ');
  for (let i = 0; i + p.length <= tokens.length; i++) if (p.every((w, k) => tokens[i + k] === w)) return true;
  return false;
};

export function searchPublicKnowledge(query, { category = null, limit = 3 } = {}) {
  const cleanQuery = String(query ?? '').normalize('NFKC').trim();
  if (!cleanQuery) {
    return { status: 'clarification', answer: 'Please ask a question about school overview, admissions, facilities, notices, calendar, or FAQs.', matches: [] };
  }

  const text = fold(cleanQuery);
  const raw = words(cleanQuery);
  if (isPrivateRequest(text, raw)) return { status: 'boundary', answer: BOUNDARY_ANSWER, matches: [] };

  const tokens = raw.map(stem);
  const meaningful = [...new Set(tokens.filter((w) => !STOP.has(w) && !STOP.has(w.replace(/s$/, ''))))];
  const asksHindi = (cleanQuery.match(/[ऀ-ॿ]/g) ?? []).length > cleanQuery.replace(/\s/g, '').length / 3;

  // Questions about facts this dataset does not hold.
  const missing = UNAVAILABLE.filter((u) => tokens.some((w) => u.words.has(w)) || u.phrases.some((p) => hasPhrase(raw, p))
    || (u.id === 'dates' && tokens.includes('when') && tokens.some((w) => stem(fold('admission')) === w || w === 'प्रवेश')));
  // A matched phrase ("sports day") consumes its own words, so "sports" cannot pull in Facilities.
  const missingWords = new Set(missing.flatMap((u) => [...u.words, ...u.phrases.filter((p) => hasPhrase(raw, p)).flatMap((p) => p.split(' ').map(stem))]));
  const missingNote = missing.map((u) => u.message).join(' ');

  const hits = [];
  for (const entry of index) {
    const { rec } = entry;
    if (rec.status !== 'published_fictional') continue;
    const topic = new Set();
    const ctx = new Set();
    const weak = new Set();
    meaningful.forEach((w) => {
      if (missingWords.has(w)) return;
      if (entry.topic.has(w)) topic.add(w);
      else if (entry.context.has(w)) ctx.add(w);
      else if (entry.weak.has(w)) weak.add(w);
    });
    for (const ph of entry.phrases) if (hasPhrase(raw, ph)) topic.add(ph);
    if (!topic.size && !(ctx.size && !missing.length)) continue;
    // Compatibility with an unavailable fact: "fees" must not be answered by the admissions steps.
    if (missing.some((u) => u.category === rec.category)) continue;
    const first = Math.min(...[...topic, ...ctx].map((w) => Math.max(0, meaningful.indexOf(w))));
    const matched = new Set([...topic, ...ctx]);
    const score = 3 * topic.size + 2 * ctx.size + 0.5 * weak.size + (rec.language === (asksHindi ? 'hi' : 'en') ? 0.25 : 0);
    hits.push({ rec, matched, score, first });
  }

  const inScope = category ? hits.filter((h) => h.rec.category === category) : hits;
  if (!inScope.length) {
    if (missing.length) {
      return { status: 'abstain', answer: `${missingNote} Please check with the official school office.${missing.some((u) => u.category === 'Admissions') ? ' For the general admissions steps, ask “How do admissions work?”.' : ''}`, matches: [] };
    }
    if (category && hits.length) {
      const where = [...new Set(hits.map((h) => h.rec.category))].join(', ');
      return { status: 'abstain', answer: `I could not find that under “${category}”. It may be listed under ${where}; choose “All topics” to search everything.`, matches: [] };
    }
    const content = meaningful.filter((w) => !missingWords.has(w) && !index.some((e) => e.weak.has(w)));
    return content.length
      ? { status: 'abstain', answer: 'I could not find a matching topic in the fictional public demonstration records. Try asking about admissions, facilities, school calendar, public notices, or FAQs.', matches: [] }
      : clarification(PUBLIC_CATEGORIES);
  }

  // Greedy topic coverage: best record first, then any record that explains an uncovered word.
  inScope.sort((a, b) => b.score - a.score || a.first - b.first);
  const chosen = [inScope[0]];
  const covered = new Set(inScope[0].matched);
  const tied = inScope.filter((h) => h !== inScope[0] && h.score === inScope[0].score
    && h.matched.size === covered.size && [...h.matched].every((w) => covered.has(w)));
  if (tied.length) return clarification([...new Set([inScope[0], ...tied].map((h) => h.rec.category))]);
  for (const h of inScope.slice(1)) {
    if (chosen.length >= limit) break;
    if ([...h.matched].some((w) => !covered.has(w))) {
      chosen.push(h);
      h.matched.forEach((w) => covered.add(w));
    }
  }

  const answer = chosen.map((h) => h.rec.answer).join('\n\n') + (missingNote ? `\n\nNote: ${missingNote}` : '');
  return { status: 'answered', answer, matches: chosen.map((h) => h.rec) };
}
