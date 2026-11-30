const { AsyncLocalStorage } = require("node:async_hooks");
const { Pool } = require("pg");

let pool;
const writeGuard = new AsyncLocalStorage();

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5_000,
      ssl: { rejectUnauthorized: false },
    });
  }
  return pool;
}

function guardWrites(beforeWrite, handle) {
  return writeGuard.run(beforeWrite, handle);
}

async function checkWrite() {
  const guard = writeGuard.getStore();
  if (guard) await guard((text, params) => getPool().query(text, params));
}

async function query(text, params) {
  if (!/^\s*SELECT\b/i.test(text)) await checkWrite();
  return getPool().query(text, params);
}

async function withTransaction(fn) {
  await checkWrite();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("transaction rollback failed", rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { query, withTransaction, guardWrites };
