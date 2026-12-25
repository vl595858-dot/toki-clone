const { AsyncLocalStorage } = require("node:async_hooks");
const { Pool } = require("pg");

const writeGuard = new AsyncLocalStorage();

function guardWrites(beforeWrite, handle) {
  return writeGuard.run(beforeWrite, handle);
}

async function checkWrite() {
  const guard = writeGuard.getStore();
  if (guard) await guard(botDatabase.directQuery);
}

function database(connectionString, ssl = { rejectUnauthorized: false }) {
  let pool;
  function getPool() {
    if (!pool) pool = new Pool({ connectionString: connectionString(), connectionTimeoutMillis: 5_000, ssl });
    return pool;
  }

  const directQuery = (text, params) => getPool().query(text, params);

  async function query(text, params) {
    if (!/^\s*SELECT\b/i.test(text)) await checkWrite();
    return directQuery(text, params);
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
  return { query, withTransaction, directQuery };
}

const botDatabase = database(() => process.env.DATABASE_URL);
module.exports = { query: botDatabase.query, withTransaction: botDatabase.withTransaction, guardWrites, database };
