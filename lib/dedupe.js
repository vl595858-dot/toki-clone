const db = require("./db");

async function claim(updateId) {
  const { rows: [row] } = await db.query(
    `INSERT INTO processed_updates (update_id, state)
     VALUES ($1, 'processing')
     ON CONFLICT (update_id) DO UPDATE SET state = 'processing', created_at = statement_timestamp()
     WHERE processed_updates.state = 'retryable' OR
           (processed_updates.state = 'processing' AND processed_updates.created_at < now() - interval '2 minutes')
     RETURNING created_at::text AS receipt`, [updateId]
  );
  if (row) return row;
  await db.query(
    "UPDATE processed_updates SET state='needs_review' WHERE update_id=$1 AND state='applying' AND created_at < now() - interval '2 minutes'",
    [updateId]);
  const { rows: [existing] } = await db.query("SELECT state FROM processed_updates WHERE update_id=$1", [updateId]);
  return { state: existing?.state };
}

async function processUpdate(updateId, handle) {
  const { receipt, state } = await claim(updateId);
  if (!receipt) {
    if (state === "completed" || state === "needs_review") return { kind: state, duplicate: true };
    return { kind: "busy" };
  }

  let applying = false;
  const key = [updateId, receipt];
  try {
    await db.guardWrites(async query => {
      if (applying) return;
      const { rowCount } = await query(
        `UPDATE processed_updates SET state = 'applying'
         WHERE update_id=$1 AND created_at=$2::timestamptz AND state='processing'`, key);
      if (!rowCount) throw new Error("Update receipt expired before write");
      applying = true;
    }, handle);
  } catch (error) {
    // A write may have committed before an error or timeout. Replaying that
    // command could apply it twice. Only failures before writes are replayable.
    const kind = applying ? "needs_review" : "retryable";
    await db.query(
      "UPDATE processed_updates SET state=$3 WHERE update_id=$1 AND created_at=$2::timestamptz",
      [...key, kind]);
    return { kind, error };
  }

  await db.query(
    "UPDATE processed_updates SET state='completed' WHERE update_id=$1 AND created_at=$2::timestamptz", key);
  if (Math.random() < 0.02) {
    await db.query("DELETE FROM processed_updates WHERE created_at < now() - interval '7 days'")
      .catch(error => console.error("update receipt cleanup failed", error.code || error.name));
  }
  return { kind: "completed" };
}

module.exports = { processUpdate };
