const { parseSelector } = require("./targetQuery");
const { parseReminderInterval, unquotedText } = require("./reminderInterval");
const { MONTHS_GEN } = require("./constants");
const { dateInputError } = require("./dateInput");
const { isValidDate, shiftCalendarDate, todayInOffset } = require("./time");

const WINDOW_MS = 10 * 60_000;
const CORRECTION = /^(?:(?:нет|ой|поправка|точнее|лучше|исправь(?:\s+время)?)[,:\s]+)+/u;
const MOVE = /^(?:перенеси|передвинь|поставь)(?:\s+(?:его|ее|это))?\s+/u;
const REMIND = /^(?:напомни|напоминай)(?:\s+мне)?\s+/u;
const SERIES = /(?:^|\s)(?:навсегда|насовсем)$/u;
const CANCEL = /^(?:отмена|отмени|не надо|стоп)[.!?]*$/iu;

function eventDialog(fields) {
  return { ...fields, expires_at: Date.now() + WINDOW_MS };
}

function rememberEvent(patch, id) {
  patch.last_event_id = id;
  patch.recent_event = id == null ? null : eventDialog({ id });
}

function correctionText(text) {
  return String(text).toLowerCase().replace(/ё/g, "е").trim().replace(CORRECTION, "");
}

// Ответ на вопрос о времени содержит только дату или время, без названия нового дела.
function eventTimeReply(text, tz) {
  if (/[«»"“”„']/u.test(text)) return null;
  let t = correctionText(text).replace(/[.!?]+$/u, "").trim();
  const commanded = MOVE.test(t);
  t = t.replace(MOVE, "");
  const remindAtEvent = REMIND.test(t);
  t = t.replace(REMIND, "");
  const series = SERIES.test(t);
  t = t.replace(SERIES, "").trim();
  t = t.replace(/^не\s+(?:в|на)\s+\d{1,2}(?:[:.\-]\d{2})?,?\s+а\s+(?=в\s|на\s)/u, "");
  const [, when, reminder] = /^(.+?)(?:\s*[,;]\s*|\s+)(?:и\s+)?(напомни(?:\s+(?:за\s|в\s+момент).+)?|не\s+напоминай|без\s+напоминаний)$/u.exec(t) || [];
  if (when) t = when;
  // «15-05» допустимо и как часы, и как 15 мая.
  const ambiguous = /^(?:на\s+)?(\d{1,2})-(0[1-9]|1[0-2])$/u.exec(t);
  if (ambiguous && +ambiguous[1] >= 1 && +ambiguous[1] <= 23 &&
      isValidDate(`2000-${ambiguous[2]}-${ambiguous[1].padStart(2, "0")}`)) {
    const clock = ambiguous[1].padStart(2, "0") + ":" + ambiguous[2];
    return { ambiguous: true, commanded, error: `Уточни, пожалуйста: ${clock} или ${+ambiguous[1]} ${MONTHS_GEN[+ambiguous[2] - 1]}?` };
  }
  const relative = /^через\s+(.+)$/u.exec(t);
  if (relative) {
    const { minutes } = parseReminderInterval(relative[1], { allowBare: true });
    if (minutes > 0) return { time: { event_relative_minutes: minutes }, series, commanded, reminder, remindAtEvent };
    return null;
  }

  t = t.replace(/(?<!\p{L})в\s+полночь(?!\p{L})/u, "в 00:00").replace(/(?<!\p{L})в\s+полдень(?!\p{L})/u, "в 12:00");
  t = t.replace(/(?<!\p{L})в\s+([\p{L}]+)\s+(утра|дня|вечера|ночи)(?!\p{L})/gu, (value, hour, part) => {
    const { minutes } = parseReminderInterval(hour + " часов", { allowBare: true });
    return minutes >= 60 && minutes <= 720 ? "в " + minutes / 60 + " " + part : value;
  });
  t = t.replace(/^на\s+(\d{1,2})(?:\s+(утра|дня|вечера|ночи))?$/u, (_, hour, part) => "в " + hour + (part ? " " + part : ""));
  const selector = parseSelector(t, tz, true);
  if (selector.title) {
    if (/^(?:(?:на|в)\s+)?\d{1,2}[:\-]\d{2}$/u.test(t)) {
      return { error: "Уточни время: от 00:00 до 23:59.", commanded };
    }
    return null;
  }
  const { date, monthDay, weekday, time, conflict } = selector;
  if (!date && !monthDay && weekday === undefined && !time) return null;
  if (conflict) return { error: "Уточни одну дату и время для переноса.", commanded };
  const today = todayInOffset(tz);
  const invalid = dateInputError(t, date, tz);
  if (invalid) return { error: invalid, commanded };
  let destination = date;
  if (!destination && monthDay) {
    let year = Number(today.slice(0, 4));
    destination = year + "-" + monthDay;
    while (destination < today || !isValidDate(destination)) destination = ++year + "-" + monthDay;
  }
  if (weekday !== undefined) {
    const day = new Date(today + "T12:00:00Z").getUTCDay();
    if (destination && new Date(destination + "T12:00:00Z").getUTCDay() !== weekday) {
      return { error: "Дата и день недели не совпадают. Уточни дату.", commanded };
    }
    destination ||= shiftCalendarDate(today, (weekday - day + 7) % 7);
  }
  return { time: { event_date: destination, event_time: time }, series, commanded, reminder, remindAtEvent };
}

// A calendar day in a new task takes precedence over the model's interpretation.
function explicitRelativeEventSchedule(text, tz) {
  const plain = unquotedText(text).trim();
  const [day, otherDay] = plain.matchAll(/(?<![\p{L}\d])(?:сегодня|завтра|послезавтра|вчера)(?![\p{L}\d])/gu);
  if (!day || otherDay) return null;

  const before = plain.slice(0, day.index).trim();
  const after = plain.slice(day.index + day[0].length);
  if (/(?:^|\s)(?:до|после|с|к|про|о|об)$/u.test(before)) return null;

  const clock = /^\s*,?\s+в\s+(\d{1,2}|(?:двадцать\s+)?\p{L}+)(?:[:.\-](\d{2}))?(?![\p{L}\d-]|[:./]\d)(?:\s+(утра|дня|вечера|ночи)(?!\p{L}))?/u.exec(after);
  let time;
  if (clock) {
    const [, word, minute = "00", part] = clock;
    const hourInMinutes = /^\d/u.test(word) ? Number(word) * 60
      : parseReminderInterval(word + " часов", { allowBare: true }).minutes;
    if (word === "полдень") time = "12:00";
    else if (word === "полночь") time = "00:00";
    else if (hourInMinutes !== null && hourInMinutes % 60 === 0 && hourInMinutes <= 23 * 60 && +minute < 60) {
      let hour = hourInMinutes / 60;
      if (hour < 12 && (part === "дня" || part === "вечера")) hour += 12;
      if (hour === 12 && (part === "утра" || part === "ночи")) hour = 0;
      time = `${String(hour).padStart(2, "0")}:${minute}`;
    }
  }

  const atStart = /^(?:пожалуйста[, ]+)?(?:(?:запиши|запомни|создай|добавь|напомни|напоминай)(?:\s+мне)?\s*)?(?:на)?$/u.test(before);
  if (!atStart && !time && !/^[.!?\s]*$/u.test(after)) return null;
  const { date, monthDay, weekday, conflict } = parseSelector(plain, tz);
  if (!date || monthDay || weekday !== undefined || conflict) return null;
  return { date, time };
}

module.exports = { CANCEL, eventDialog, rememberEvent, correctionText, eventTimeReply, explicitRelativeEventSchedule };
