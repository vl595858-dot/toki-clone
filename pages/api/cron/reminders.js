const { sendMessage } = require("../../../lib/telegram");
const { formatDateHuman, utcIsoToLocalParts, nextNOccurrencesUtcIso } = require("../../../lib/time");
const db = require("../../../lib/db");
const { getTzOffset } = require("../../../lib/settings");
const { loadContext, saveContext } = require("../../../lib/context");
const { reminderKeyboard } = require("../../../lib/handlers/reminderButtons");
const { sendDayBeforeReminders } = require("../../../lib/dayBefore");

const { deliverReminder } = require("../../../lib/reminderDelivery");

const { reminderAt, templateOffset } = require("../../../lib/reminderSettings");

const { cleanupOldEvents } = require("../../../lib/eventCleanup");

const { RECURRING_BUFFER_SIZE } = require("../../../lib/constants");
const STALE_AFTER_MS = 2 * 60 * 60 * 1000; // напоминания о делах, прошедших больше 2 часов назад, не отправляем

export default async function handler(req, res) {
  const auth = req.headers.authorization;
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  // Run on every authorized invocation: a missed Sunday window or a failed
  // reminder must not postpone retention for another week.
  let cleaned = 0;
  let cleanupFailed = false;
  try {
    cleaned = await cleanupOldEvents();
  } catch {
    cleanupFailed = true;
    console.error("event cleanup failed; will retry on next cron invocation");
  }

  const tzCache = new Map();
  const tzFor = async (chatId) => {
    if (!tzCache.has(chatId)) tzCache.set(chatId, await getTzOffset(chatId));
    return tzCache.get(chatId);
  };

  try {
    // Кандидатов проверяем повторно под блокировкой непосредственно перед отправкой.
    const { rows: candidates } = await db.query(
      `SELECT * FROM events
       WHERE reminded = FALSE AND done_at IS NULL AND remind_at <= now()
         AND event_at >= now() - interval '2 hours'
       ORDER BY remind_at LIMIT 50`
    );
    const rows = candidates;

    // у дней рождения (серии с двумя напоминаниями) кнопок «Сделано» и «Перенос» нет — только текст
    const recIds = Array.from(new Set(rows.map((r) => r.recurring_id).filter(Boolean)));
    const noButtons = new Set();
    if (recIds.length) {
      const { rows: bd } = await db.query(`SELECT id FROM recurring_events WHERE day_before = TRUE AND id = ANY($1)`, [recIds]);
      bd.forEach((r) => noButtons.add(r.id));
    }

    let sent = 0;
    let skipped = 0;
    let failed = 0;
    for (const ev of rows) {
      try {
        let attempted = false;
        const delivered = await deliverReminder(ev.id, "reminded", async (current) => {
          // Время или состояние дела могли измениться после чтения кандидатов.
          if (new Date(current.remind_at).getTime() > Date.now() ||
              new Date(current.event_at).getTime() < Date.now() - STALE_AFTER_MS) {
            return false;
          }
          const tz = await tzFor(current.chat_id);
          const { dateStr, timeStr } = utcIsoToLocalParts(current.event_at, tz);
          const text =
            `⏰ Напоминание: ${current.emoji || "📌"} ${current.title}\n` +
            `🗓 Событие: ${formatDateHuman(dateStr, timeStr)}`;
          attempted = true;
          return sendMessage(
            current.chat_id,
            text,
            noButtons.has(current.recurring_id) ? {} : { replyMarkup: reminderKeyboard(current.id, current.is_doc === true) }
          );
        });
        if (!delivered) {
          if (attempted) failed += 1;
          else skipped += 1;
          continue;
        }
        sent += 1;
      } catch (e) {
        failed += 1;
        console.error("reminder send failed for", ev.id, e);
        continue;
      }
      // Ошибка контекста после доставки не должна приводить к повторной отправке.
      try {
        const ctx = await loadContext(ev.chat_id);
        if (!ctx.pending) await saveContext(ev.chat_id, { ...ctx, last_event_id: ev.id });
      } catch (e) {
        console.error("reminder context failed for", ev.id, e);
      }
    }

    let dayBefore = 0;
    let dayBeforeFailed = 0;
    try {
      dayBefore = await sendDayBeforeReminders(tzFor, () => { dayBeforeFailed += 1; });
    } catch (error) {
      dayBeforeFailed += 1;
      console.error("day-before scan failed", error.code || error.name);
    }

    let regenerated = 0;
    let seriesFailed = 0;
    try {
      const { rows: templates } = await db.query("SELECT * FROM recurring_events");
      for (const template of templates) {
        try {
          const tz = await tzFor(template.chat_id);
          regenerated += await db.withTransaction(async client => {
            // The editor uses the same row lock. Re-read both the schedule and the
            // future instances only after acquiring it.
            const { rows: [tpl] } = await client.query(
              "SELECT * FROM recurring_events WHERE id=$1 FOR UPDATE SKIP LOCKED", [template.id]);
            if (!tpl) return 0;
            const { rows: future } = await client.query(
              `SELECT event_at FROM events WHERE recurring_id=$1 AND event_at >= now() ORDER BY event_at DESC`,
              [tpl.id]
            );
            const missing = RECURRING_BUFFER_SIZE - future.length;
            if (missing <= 0) return 0;
            const occurrences = nextNOccurrencesUtcIso(tpl, tz, missing, future[0]?.event_at);
            for (const eventAt of occurrences) {
              await client.query(
                `INSERT INTO events (chat_id, title, emoji, event_at, remind_at, recurring_id) VALUES ($1,$2,$3,$4,$5,$6)`,
                [tpl.chat_id, tpl.title, tpl.emoji, eventAt, reminderAt(eventAt, templateOffset(tpl)), tpl.id]
              );
            }
            return occurrences.length;
          });
        } catch (error) {
          seriesFailed += 1;
          console.error("recurring replenishment failed for", template.id, error.code || error.name);
        }
      }
    } catch (error) {
      seriesFailed += 1;
      console.error("recurring scan failed", error.code || error.name);
    }

    try {
      await db.query("DELETE FROM calendar_event_requests WHERE created_at < now() - interval '7 days'");
    } catch (error) {
      console.error("calendar request cleanup failed", error.code || error.name);
    }

    if (process.env.PLUS_PURCHASE_ACCESS === "1") {
      try {
        await db.query(`UPDATE plus_purchase_orders SET receipt_email = NULL WHERE receipt_email IS NOT NULL
          AND checkout_started_at <= statement_timestamp() - interval '23 hours'`);
      } catch (error) {
        console.error("purchase receipt email cleanup failed", error.code || error.name);
      }
    }

    res.status(200).json({
      checked: rows.length, processed: sent, sent, failed, skipped, regenerated, seriesFailed,
      dayBefore, dayBeforeFailed, cleaned, cleanupFailed,
    });
  } catch (e) {
    console.error("cron reminders error", e);
    res.status(500).json({ error: String(e) });
  }
}
