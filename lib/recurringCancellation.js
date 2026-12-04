const db = require("./db");

async function cancelRecurringSeries(chatId, seriesId) {
  return db.withTransaction(async client => {
    // Используем ту же блокировку, что редактор серии и пополнение повторов.
    const { rows } = await client.query(
      "SELECT id FROM recurring_events WHERE id=$1 AND chat_id=$2 FOR UPDATE",
      [seriesId, chatId]
    );
    if (!rows.length) return null;

    const { rows: history } = await client.query(
      `UPDATE events SET remind_at=NULL WHERE recurring_id=$1 AND chat_id=$2 AND event_at < now() RETURNING id`,
      [seriesId, chatId]
    );
    const { rows: removed } = await client.query(
      `DELETE FROM events WHERE recurring_id=$1 AND chat_id=$2 AND event_at >= now() RETURNING id`,
      [seriesId, chatId]
    );
    await client.query("DELETE FROM recurring_events WHERE id=$1 AND chat_id=$2", [seriesId, chatId]);
    return { removedIds: removed.map(row => row.id), historyIds: history.map(row => row.id) };
  });
}

module.exports = { cancelRecurringSeries };
