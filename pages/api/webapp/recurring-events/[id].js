const { requireTelegramUser } = require("../_auth");
const { cancelRecurringSeries } = require("../../../../lib/recurringCancellation");

export default async function handler(req, res) {
  const chatId = requireTelegramUser(req, res);
  if (!chatId) return;
  if (req.method !== "DELETE") return res.status(405).end();

  const id = Number(req.query.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    return res.status(400).json({ error: "Некорректный номер серии" });
  }

  const result = await cancelRecurringSeries(chatId, id);
  res.status(200).json({ ok: true, ...(result ?? { removedIds: [], historyIds: [] }) });
}
