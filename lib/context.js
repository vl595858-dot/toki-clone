const db = require("./db");

const TTL_MINUTES = 60;
const REVISION = Symbol("context revision");

async function loadContext(chatId) {
  const { rows: [row] } = await db.query(
    `SELECT CASE WHEN updated_at >= now() - interval '${TTL_MINUTES} minutes'
                 THEN context ELSE '{}'::jsonb END AS context, updated_at::text AS revision
     FROM chat_context WHERE chat_id = $1`,
    [chatId]
  );
  return { ...row?.context, [REVISION]: row?.revision ?? null };
}

// Медленный запрос не может записать свой снимок поверх более свежего состояния.
async function saveContext(chatId, ctx) {
  const revision = ctx[REVISION];
  if (revision === undefined) throw new Error("Chat context must be loaded before saving");
  const payload = JSON.stringify(ctx);
  const { rows: [row] } = revision === null
    ? await db.query(
      `INSERT INTO chat_context (chat_id, context, updated_at)
       VALUES ($1, $2::jsonb, statement_timestamp())
       ON CONFLICT (chat_id) DO NOTHING RETURNING updated_at::text AS revision`,
      [chatId, payload])
    : await db.query(
      `UPDATE chat_context SET context = $2::jsonb,
              updated_at = greatest(statement_timestamp(), updated_at + interval '1 microsecond')
       WHERE chat_id = $1 AND updated_at = $3::timestamptz RETURNING updated_at::text AS revision`,
      [chatId, payload, revision]);
  if (!row) return false;
  ctx[REVISION] = row.revision;
  return true;
}

module.exports = { loadContext, saveContext, TTL_MINUTES };
