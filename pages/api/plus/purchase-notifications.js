const { purchaseConfig } = require("../../../lib/plusPurchaseConfig");
const { receiveNotification } = require("../../../lib/plusPurchases");

export default async function handler(req, res) {
  const settings = purchaseConfig();
  if (!settings) return res.status(404).end();
  if (req.method !== "POST") return res.status(405).end();
  try {
    await receiveNotification(req.body, settings);
    return res.status(200).end();
  } catch (error) {
    console.error("Plus purchase notification failed", error.httpStatus || error.code || error.name);
    return res.status(503).end();
  }
}
