const { requireTelegramUser } = require("../_auth");
const { toUtcIso, todayInOffset, isValidDate, dateTimeError } = require("../../../../lib/time");
const { getTzOffset } = require("../../../../lib/settings");
const db = require("../../../../lib/db");
const { createEvents } = require("../../../../lib/plusPlans");
const { limitMessages } = require("../../../../lib/plusPlanLimits");

const { apiOffset, eventOffset, reminderAt } = require("../../../../lib/reminderSettings");

const REQUEST_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

export default async function handler(req, res) {
  const chatId = requireTelegramUser(req, res);
  if (!chatId) return;

  if (req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    const { from, to } = req.query;
    const fromIso = from || new Date(Date.now() - 3 * 86400000).toISOString();
    const toIso = to || new Date(Date.now() + 90 * 86400000).toISOString();

    if (![fromIso, toIso].every(value => typeof value === "string" && isValidDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value))) ||
        Date.parse(fromIso) > Date.parse(toIso)) {
      res.status(400).json({ error: "Уточни корректные даты начала и конца периода." });
      return;
    }

    const { rows } = await db.query(
      `SELECT id, title, emoji, event_at, remind_at, recurring_id, done_at FROM events
       WHERE chat_id=$1 AND event_at >= $2 AND event_at <= $3
       ORDER BY event_at ASC LIMIT 500`,
      [chatId, fromIso, toIso]
    );
    res.status(200).json({
      events: rows.map((e) => ({
        id: e.id,
        title: e.title,
        emoji: e.emoji || "📌",
        eventAt: e.event_at,
        hasReminder: !!e.remind_at,
        remindOffsetMinutes: eventOffset(e),
        recurring: !!e.recurring_id,
        seriesId: e.recurring_id ?? null,
        done: !!e.done_at,
        doneAt: e.done_at || null,
      })),
    });
    return;
  }

  if (req.method === "POST") {
    const { title, emoji, date, time, remindOffsetMinutes } = req.body || {};
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "Нужно название дела" });
      return;
    }
    const tz = await getTzOffset(chatId);
    const dateStr = date || todayInOffset(tz);
    const timeStr = time || "12:00"; // без времени — полдень, как и в боте
    const invalid = dateTimeError(dateStr, timeStr);
    if (invalid) { res.status(400).json({ error: invalid }); return; }
    const eventAtIso = toUtcIso(dateStr, timeStr, tz);
    const eventMs = new Date(eventAtIso).getTime();

    const requestId = req.headers?.["idempotency-key"];
    if (requestId !== undefined && (typeof requestId !== "string" || !REQUEST_ID.test(requestId))) {
      return res.status(400).json({ error: "Некорректный ключ запроса." });
    }

    let offsetMin;
    try {
      offsetMin = apiOffset(remindOffsetMinutes, 60);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const save = async client => {
      if (requestId) {
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [chatId]);
        const { rows: [saved] } = await client.query(
          "SELECT event_id, event_at FROM calendar_event_requests WHERE chat_id=$1 AND request_id=$2",
          [chatId, requestId]);
        if (saved) return { status: 200, body: { id: saved.event_id, eventAt: saved.event_at } };
      }
      if (eventMs <= Date.now()) {
        return { status: 400, body: { error: time
          ? "⚠️ Это время уже прошло — выбери другое."
          : "⚠️ Время не указано, а 12:00 этого дня уже прошло — укажи время или другой день." } };
      }

      let remindAtIso = reminderAt(eventAtIso, offsetMin);
      if (remindAtIso !== null && Date.parse(remindAtIso) <= Date.now()) remindAtIso = eventAtIso;
      const ins = await createEvents(chatId, 1, tx => tx.query(
        `INSERT INTO events (chat_id, title, emoji, event_at, remind_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [chatId, title.trim(), emoji || "📌", eventAtIso, remindAtIso]
      ), client);
      if (!ins) return { status: 409, body: { error: limitMessages.event } };
      const id = ins.rows[0].id;
      if (requestId) {
        await client.query(
          "INSERT INTO calendar_event_requests (chat_id, request_id, event_id, event_at) VALUES ($1,$2,$3,$4)",
          [chatId, requestId, id, eventAtIso]);
      }
      return { status: 200, body: { id, eventAt: eventAtIso } };
    };
    const result = requestId ? await db.withTransaction(save) : await save();
    res.status(result.status).json(result.body);
    return;
  }

  res.status(405).end();
}
