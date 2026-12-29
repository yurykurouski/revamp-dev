/**
 * Deterministic rules for what counts as a phone and as opening hours (REV-313). The page only collects
 * candidate texts; these pure functions decide. When unsure, the field stays empty.
 */

/** A line break ends a candidate, so callers must not collapse line breaks */
const PHONE_CANDIDATE = /(?<![\p{L}\d])(?:\+|00)?\(?\d(?:[ \u00a0.()\-–/]{0,3}\d){6,14}(?!\d)/gu;

/** A spaced slash or dash between two whole numbers separates them; inside one number it stays */
const NUMBER_SEPARATOR =
  /(?<=(?:\d[ \u00a0.()-]{0,3}){6}\d)[ \u00a0][/\-–][ \u00a0](?=\+?\(?(?:\d[ \u00a0.()-]{0,3}){6}\d)/g;

/** Labels of company, tax and bank numbers */
const NOT_A_PHONE_LABEL = /(?<!\p{L})(?:NIP|REGON|KRS|VAT|PVM|IBAN|kodas|ИНН|УНП)(?!\p{L})/iu;
const LABEL_WINDOW = 20;

const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0?[1-9]|1[0-2])';
const YEAR = '(?:19|20)\\d\\d';
const SEP = '[-./ ]';
const DATE = new RegExp(
  `(?<!\\d)(?:${DAY}${SEP}${MONTH}${SEP}${YEAR}|${MONTH}${SEP}${DAY}${SEP}${YEAR}|${YEAR}${SEP}${MONTH}${SEP}${DAY})(?!\\d)`,
);
const YEAR_RANGE = new RegExp(`(?<!\\d)${YEAR} ?[-–] ?${YEAR}(?!\\d)`);
const CLOCK = '(?:[01]?\\d|2[0-4])[.:][0-5]\\d';
const CLOCK_RANGE = new RegExp(`(?<!\\d)${CLOCK} ?[-–] ?${CLOCK}(?!\\d)`);

export function looksLikePhone(value: string): boolean {
  const text = value.replace(/\s+/g, ' ');
  const digits = text.replace(/\D/g, '').length;
  if (digits < 7 || digits > 18) return false;
  return !DATE.test(text) && !YEAR_RANGE.test(text) && !CLOCK_RANGE.test(text);
}

const isInternational = (phone: string): boolean => /^\(?(?:\+|00)/.test(phone);

function phonesIn(text: string): string[] {
  const found: string[] = [];
  for (const part of text.split(NUMBER_SEPARATOR)) {
    for (const match of part.matchAll(PHONE_CANDIDATE)) {
      const before = part.slice(Math.max(0, match.index - LABEL_WINDOW), match.index);
      if (NOT_A_PHONE_LABEL.test(before) || !looksLikePhone(match[0])) continue;
      found.push(match[0].replace(/\s+/g, ' ').trim());
    }
  }
  return found;
}

/** `marked`: texts of elements marked as a phone; `general`: contact, footer and header texts, in that order */
export function findPhone(texts: { marked: string[]; general: string[] }): string | undefined {
  const marked = texts.marked.flatMap(phonesIn);
  // Loose text holds prices and counters, so a local number there must be long
  const general = texts.general
    .flatMap(phonesIn)
    .filter((phone) => isInternational(phone) || phone.replace(/\D/g, '').length >= 9);
  return marked.find(isInternational) ?? marked[0] ?? general.find(isInternational) ?? general[0];
}

/** Weekday words in en, pl, lt, ru and be, full and short */
const WEEKDAYS = [
  'mon(?:days?)?',
  'tue(?:s(?:days?)?)?',
  'wed(?:s|nesdays?)?',
  'thu(?:rs?(?:days?)?)?',
  'fri(?:days?)?',
  'sat(?:urdays?)?',
  'sun(?:days?)?',
  'poniedziałek',
  'wtorek',
  'środa',
  'czwartek',
  'piątek',
  'sobota',
  'niedziela',
  'pon',
  'pn',
  'wt',
  'śr',
  'czw',
  'pt',
  'sob',
  'niedz',
  'ndz',
  'nd',
  'pirmadien\\p{L}*',
  'antradien\\p{L}*',
  'trečiadien\\p{L}*',
  'ketvirtadien\\p{L}*',
  'penktadien\\p{L}*',
  'šeštadien\\p{L}*',
  'sekmadien\\p{L}*',
  'pr',
  // "an" is also an English article
  'an(?=[.\\-–])',
  'tr',
  'kt',
  'št',
  'sk',
  'понедельник',
  'вторник',
  'среда',
  'четверг',
  'пятница',
  'суббота',
  'воскресенье',
  'панядзелак',
  'аўторак',
  'серада',
  'чацвер',
  'пятніца',
  'субота',
  'нядзеля',
  'пн',
  'вт',
  'аў',
  'ср',
  'чт',
  'чц',
  'пт',
  'сб',
  'вс',
  'нд',
];
const WEEKDAY = new RegExp(`(?<!\\p{L})(?:${WEEKDAYS.join('|')})(?!\\p{L})`, 'iu');

const AM_PM = '(?: ?[ap]\\.?m\\.?(?!\\p{L}))';
const SIDE = `(?:[01]?\\d|2[0-4])(?:[.:][0-5]\\d)?${AM_PM}?`;
/** Not a part of a date, a longer number or a time with seconds */
const TIME_RANGE = new RegExp(
  `(?<![\\d.:/\\-])(${SIDE}) ?[-–—] ?(${SIDE})(?![\\d/\\-]|[.:]\\d)`,
  'giu',
);
const MINUTES_OR_AM_PM = /[.:]\d\d|[ap]\.?m/i;
const AROUND_THE_CLOCK = /(?<![\d/])24\/7(?![\d/])/;

export function looksLikeOpeningHours(value: string): boolean {
  const text = value.replace(/\s+/g, ' ');
  if (AROUND_THE_CLOCK.test(text)) return true;
  const ranges = [...text.matchAll(TIME_RANGE)];
  if (ranges.some((r) => MINUTES_OR_AM_PM.test(r[1]!) || MINUTES_OR_AM_PM.test(r[2]!))) return true;
  return ranges.length > 0 && WEEKDAY.test(text);
}
