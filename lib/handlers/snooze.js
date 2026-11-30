// «⏰ Напомнить позже»: сдвигает только напоминание, само событие остаётся на месте.
const db = require("../db");
const { commandOffset, OFF, AMBIGUOUS, INTERVAL_QUESTION } = require("../reminderSettings");
const { handleCancelReminder } = require("./reminders");
const { sendMessage } = require("../telegram");
const { saveContext } = require("../context");
const { eventTimeReply, rememberEvent } = require("../eventFollowUp");
const { isAtEventMoment } = require("../text");
const { parseReminderInterval } = require("../reminderInterval");
const { todayInOffset, toUtcIso, formatDateHuman, utcIsoToLocalParts } = require("../time");

// когда напомнить (мс) по словам человека; null — не похоже на время
function resolveRemindTime(text, eventMs, tz, answer) {
  if (isAtEventMoment(text)) return eventMs;
  const off = parseReminderInterval(text).minutes;
  if (off !== null) return eventMs - off * 60000;
  if (!answer?.time) return null;
  const { event_relative_minutes: relative, event_date: date, event_time: time } = answer.time;
  if (relative) return Date.now() + relative * 60000;
  let ms = new Date(toUtcIso(date || todayInOffset(tz), time || "09:00", tz)).getTime();
  if (!date && ms <= Date.now()) ms += 86400000; // «в 9:00», когда 9:00 сегодня уже прошло — завтра
  return ms;
}

async function handleSnoozeReply(chatId, text, ctx, tz, answer = eventTimeReply(text, tz)) {
  const p = ctx.pending;
  if (!p || p.type !== "snooze") return false;
  if (answer?.error) {
    await sendMessage(chatId, answer.error);
    return true;
  }
  const { rows } = await db.query(`SELECT * FROM events WHERE id=$1 AND chat_id=$2`, [p.event_id, chatId]);
  const ev = rows[0];
  if (!ev) {
    await sendMessage(chatId, "Этого дела уже нет.");
    await saveContext(chatId, { ...ctx, pending: null });
    return true;
  }
  const offset = commandOffset(text, { allowBare: p.interval_reply === true });
  if (offset === AMBIGUOUS) {
    await sendMessage(chatId, INTERVAL_QUESTION);
    await saveContext(chatId, { ...ctx, pending: { ...p, interval_reply: true } });
    return true;
  }
  if (offset === OFF) {
    const patch = { pending: null };
    await handleCancelReminder(chatId, { refers_to_last: true }, { ...ctx, last_event_id: ev.id }, patch, tz);
    await saveContext(chatId, { ...ctx, ...patch });
    return true;
  }
  const eventMs = new Date(ev.event_at).getTime();
  const remindMs = p.interval_reply && Number.isFinite(offset) && !answer ? eventMs - offset * 60000
    : resolveRemindTime(text, eventMs, tz, answer);
  if (remindMs === null) return false; // не про время — пусть разберёт обычный разбор фразы

  if (remindMs <= Date.now()) {
    await sendMessage(chatId, "Это время уже прошло. Назови другое, например «через час» или «завтра в 9:00».");
    return true;
  }
  if (remindMs > eventMs) {
    await sendMessage(chatId, "Это уже после самого события. Назови время до него, например «за час до события».");
    return true;
  }

  await db.query(`UPDATE events SET remind_at=$1, reminded=FALSE,
    reminded2=CASE WHEN remind_at IS NULL THEN FALSE ELSE reminded2 END WHERE id=$2`, [new Date(remindMs).toISOString(), ev.id]);
  const rl = utcIsoToLocalParts(new Date(remindMs).toISOString(), tz);
  const el = utcIsoToLocalParts(ev.event_at, tz);
  await sendMessage(
    chatId,
    `⏰ Хорошо, напомню ${formatDateHuman(rl.dateStr, rl.timeStr)}.\n${ev.emoji || "📌"} ${ev.title} — ${formatDateHuman(el.dateStr, el.timeStr)}`
  );
  const next = { ...ctx, pending: null };
  rememberEvent(next, ev.id);
  await saveContext(chatId, next);
  return true;
}

module.exports = { handleSnoozeReply };
