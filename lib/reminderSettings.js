const { isAtEventMoment } = require("./text");
const { offsetMinutesToPhrase } = require("./time");

// Три состояния: -1 — выключено, 0 — в момент события, >0 — за N минут.
// Старые events с remind_at=NULL уже означают «выключено», независимо от reminded.
const OFF = -1;
const AMBIGUOUS = "ambiguous";
const INTERVAL_QUESTION = "За сколько напомнить? Например: «за час тридцать минут».";
const { parseReminderInterval, unquotedText, isIntervalOnly } = require("./reminderInterval");

function commandOffset(text, options) {
  const t = reminderCorrectionText(text);
  if (/не\s+(?:надо\s+)?напомин(?:ай|ать)|не\s+напомни|без\s+напоминан|(?:отключи|убери|отмени)\s+напоминан/iu.test(t)) {
    const choice = parseReminderInterval(t, options);
    return /(?<!\p{L})(?:или|либо)(?!\p{L})/u.test(t) && (choice.ambiguous || choice.minutes !== null) ? AMBIGUOUS : OFF;
  }
  if (/^(?:(?:напомни|напоминай)\s+)?не\s+(?:за\s+|в\s+момент)/u.test(t)) return AMBIGUOUS;
  const parsed = parseReminderInterval(t, options);
  if (options?.allowBare && /(?:^|\s)в\s+\d{1,2}(?:[:.\-]\d{2}|\s*(?:утра|вечера|дня|ночи))?(?:$|\s|[.!?])/iu.test(t)) return AMBIGUOUS;
  if (parsed.ambiguous || (parsed.minutes > 0 && isAtEventMoment(t))) return AMBIGUOUS;
  if (parsed.minutes !== null) return parsed.minutes;
  if (isAtEventMoment(t)) return 0;
  if (/(?<!\p{L})(?:напомни|напоминай)(?!\p{L})/iu.test(t)) return 0;
  return undefined; // настройки не названы
}

function reminderCorrectionText(text) {
  const t = unquotedText(text).trim()
    .replace(/^(?:(?:напомни|напоминай)\s+)?не\s+(?:за\s+|в\s+момент)[^,;]+,?\s+а\s+(?=за\s+|в\s+момент)/u, "");
  const contrast = /,?\s+а\s+не\s+(?:за\s+|в\s+момент)/u.exec(t);
  if (!contrast) return t;
  const positive = t.slice(0, contrast.index);
  return isAtEventMoment(positive) || parseReminderInterval(positive).minutes !== null ? positive : t;
}

function isReminderReply(text) {
  return isIntervalOnly(reminderCorrectionText(text));
}

function parsedOffset(parsed, fallback = 60) {
  if (parsed.reminder_disabled === true) return OFF;
  return Number.isFinite(parsed.remind_offset_minutes) && parsed.remind_offset_minutes >= 0
    ? parsed.remind_offset_minutes : fallback;
}

function eventOffset(event) {
  return event.remind_at == null ? OFF : Math.max(0, Math.round(
    (new Date(event.event_at).getTime() - new Date(event.remind_at).getTime()) / 60000
  ));
}

function templateOffset(template) {
  return Number.isFinite(template.remind_offset_minutes) && template.remind_offset_minutes >= 0
    ? template.remind_offset_minutes : OFF;
}

function reminderAt(eventAt, offset) {
  return offset === OFF ? null : new Date(new Date(eventAt).getTime() - offset * 60000).toISOString();
}

function reminderLine(offset) {
  return offset === OFF ? "🔕 Напоминания отключены" : `⏰ Напомню ${offsetMinutesToPhrase(offset)}`;
}

// В API null/-1 — явное отключение, отсутствие поля — сохранить/использовать значение по умолчанию.
function apiOffset(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null || value === OFF) return OFF;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Некорректный интервал напоминания");
  return value;
}

module.exports = { OFF, AMBIGUOUS, INTERVAL_QUESTION, isIntervalOnly, isReminderReply, commandOffset, parsedOffset, eventOffset, templateOffset, reminderAt, reminderLine, apiOffset };
