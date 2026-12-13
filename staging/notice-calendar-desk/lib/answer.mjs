const TIME_ZONE = 'Asia/Kolkata';
const office = { title:'Sample School school office', url:'https://example.org/contact-us' };
function todayInIndia(now) {
  const pieces = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
    timeZone:TIME_ZONE, year:'numeric', month:'2-digit', day:'2-digit'
  }).formatToParts(now).map(({type,value})=>[type,value]));
  return [pieces.year,pieces.month,pieces.day].join('-');
}
function addDays(date, days) {
  const stamp = new Date(date + 'T00:00:00Z');
  stamp.setUTCDate(stamp.getUTCDate()+days);
  return stamp.toISOString().slice(0,10);
}
export function validDate(date) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  try { return addDays(date,0)===date; } catch { return false; }
}
const unknown = (answer) => ({answer, sources:[office]});
const checks = {
  holiday: /\b(holidays?|closed|open|chhutti|chutti|band)\b|छुट्टी|अवकाश|बंद|खुल/u,
  timing: /\b(time|timings?|hours|schedule|samay)\b|समय|टाइमिंग/u,
  admissions: /\b(admissions?|enrol\w*|registrations?|apply|dakhila)\b|प्रवेश|दाखिला|एडमिशन/u,
  general: /\b(notices?|circulars?|updates?|announcements?|calendar)\b|सूचना|कैलेंडर/u
};
const month = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/;
const otherDate = /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|yesterday|upcoming|(?:this|next|last) (?:week|month|year)|day after tomorrow|day before yesterday|\d+\s+(?:days?|weeks?|months?|years?)\b|\d{1,4}[/.\-]\d{1,2}|\d{1,2}(?:st|nd|rd|th))\b|परसों|आगामी|अगले सप्ताह/u;
export function interpretQuestion(question, now=new Date()) {
  const q = question.normalize('NFKC').toLowerCase().trim().replace(/[०-९]/gu, digit => String(digit.charCodeAt(0)-0x0966));
  const date = todayInIndia(now);
  const iso = /\b\d{4}-\d{2}-\d{2}\b/g;
  const dates = q.match(iso) ?? [];
  const tomorrow = /\b(tomorrow|kal)\b|कल/u.test(q);
  const sameDay = /\btoday\b|आज/u.test(q);
  if (dates.length > 1 || (tomorrow && sameDay) || (dates.length && (tomorrow || sameDay)) || (dates.length && !validDate(dates[0]))) {
    return { fallback:unknown('Which date should I check? Please give one date in YYYY-MM-DD format.') };
  }
  const remainder = q.replace(iso,'');
  if (otherDate.test(remainder) || (month.test(remainder) && /\b\d+\b/.test(remainder))) {
    return { fallback:unknown('Please give the exact date as YYYY-MM-DD, so I check the right school day.') };
  }
  const requested = dates[0] ?? (tomorrow ? addDays(date,1) : date);
  const topics = Object.entries(checks).filter(([,re])=>re.test(q)).map(([name])=>name);
  if (!topics.length) return { fallback:unknown('I can check approved school notices about holidays, timings and admissions. Try “Is school open tomorrow?” or “What are today’s school timings?”') };
  const broad = topics.length === 1 && topics[0] === 'general';
  return { requested, categories:broad ? null : topics };
}
export function answerNotice(question, notices, now=new Date()) {
  return formatAnswer(interpretQuestion(question,now),notices);
}
export function formatAnswer(query, notices, hasMore = false) {
  if (query.fallback) return query.fallback;
  const { requested, categories } = query;
  const matching = notices.filter(n=>(!categories || categories.includes(n.category)) && n.start<=requested && n.end>=requested).slice(0,4);
  if (!matching.length) return unknown('I don’t have a confirmed notice for ' + requested + ' (India time). That doesn’t mean school is open or closed. Please check with the school office.');
  const introduction = matching.length > 1 ? 'I found multiple approved notices for ' : 'Approved notice for ';
  const paragraphs = [introduction + requested + ' (India time):', ...matching.map(n => n.title + '\n' + n.body)];
  if (hasMore) paragraphs.push('Showing ' + matching.length + ' notices. More approved notices match.');
  if (matching.length > 1) paragraphs.push('If the notices differ or don’t cover your class, check with the school office.');
  return {
    answer:paragraphs.join('\n\n'),
    sources:matching.map(n=>({title:n.title,url:n.sourceUrl || '/?'+new URLSearchParams({notice:n.id,revision:n.revision})+'#notice-'+encodeURIComponent(n.id)}))
  };
}
