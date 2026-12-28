const { purchaseConfig, checkoutEnabled } = require("../../../lib/plusPurchaseConfig");
const { COOKIE, createOrder, browserOrder, checkout, paidAccess } = require("../../../lib/plusPurchases");
const db = require("../../../lib/db");

async function orderStatus(order, settings) {
  if (!order) return { status: "new" };
  if (order.status === "succeeded") {
    return { status: "succeeded", accessUntil: await paidAccess(db, order.telegram_user_id, settings.mode) };
  }
  if (order.status !== "pending") return { status: order.status };
  if (order.payment_id || order.can_retry) return { status: "payment_pending" };
  if (!order.can_link) return { status: "expired" };
  if (order.telegram_user_id) return { status: "linked" };
  return { status: "unlinked", telegramUrl: `https://t.me/${settings.bot}?start=purchase_${order.id}` };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const settings = purchaseConfig();
  if (!settings) return res.status(404).end();
  if (!["GET", "POST"].includes(req.method)) return res.status(405).end();
  if (req.method === "POST" && req.headers.origin !== settings.origin) return res.status(403).end();

  try {
    const token = req.cookies[COOKIE];
    const order = await browserOrder(token, settings);
    if (req.method === "POST") {
      if (req.body?.action === "start" && checkoutEnabled()) {
        if (!order || order.status !== "pending" || (!order.can_link && !order.can_retry && !order.payment_id)) {
          const created = await createOrder(settings);
          res.setHeader("Set-Cookie", `${COOKIE}=${created}; Max-Age=86400; Path=/api/plus/purchase; HttpOnly; Secure; SameSite=Lax`);
          return res.status(201).json({ started: true });
        }
      } else if (req.body?.action === "checkout" && (checkoutEnabled() || order?.payment_id)) {
        if (!order?.telegram_user_id || order.status !== "pending") return res.status(409).end();
        const paymentUrl = await checkout(order, req.body.email, settings);
        return res.status(200).json({ paymentUrl });
      } else {
        return res.status(400).end();
      }
    }
    return res.status(200).json(await orderStatus(order, settings));
  } catch (error) {
    console.error("Plus purchase failed", error.httpStatus || error.code || error.name);
    return res.status(502).end();
  }
}
