const { createHash, randomBytes, randomUUID } = require("node:crypto");
const db = require("./db");
const { price, durationDays } = require("./plusPricing");
const provider = require("./yookassaPurchase");

const COOKIE = "plus_purchase";
const browserToken = /^[A-Za-z0-9_-]{43}$/;
const EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/u;
const orderColumns = `*, created_at > statement_timestamp() - interval '20 minutes' AS can_link,
  checkout_started_at > statement_timestamp() - interval '23 hours' AS can_retry`;

function hash(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function createOrder(settings) {
  const token = randomBytes(32).toString("base64url");
  await db.query(`INSERT INTO plus_purchase_orders
    (id, browser_token_hash, mode, shop_id, amount_kop, access_days, return_url, receipt_vat_code, receipt_subject)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [randomUUID(), hash(token), settings.mode, settings.shopId,
    price * 100, durationDays, `${settings.origin}/plus#plans`, settings.vatCode, settings.subject]);
  return token;
}

async function browserOrder(token, settings) {
  if (typeof token !== "string" || !browserToken.test(token)) return null;
  const { rows: [order] } = await db.query(`SELECT ${orderColumns} FROM plus_purchase_orders
    WHERE browser_token_hash = $1 AND mode = $2 AND shop_id = $3`, [hash(token), settings.mode, settings.shopId]);
  return order || null;
}

async function linkOrder(id, userId, settings) {
  const { rowCount } = await db.query(`UPDATE plus_purchase_orders SET telegram_user_id = $2
    WHERE id = $1 AND mode = $3 AND shop_id = $4 AND status = 'pending'
    AND created_at > statement_timestamp() - interval '20 minutes'
    AND (telegram_user_id IS NULL OR telegram_user_id = $2)`, [id, userId, settings.mode, settings.shopId]);
  return rowCount === 1;
}

async function beginCheckout(order, email) {
  if (!order.checkout_started_at && (typeof email !== "string" || email.length > 254 || !EMAIL.test(email))) return null;
  const { rows: [started] } = await db.query(`UPDATE plus_purchase_orders
    SET checkout_started_at = coalesce(checkout_started_at, statement_timestamp()),
        receipt_email = coalesce(receipt_email, $2)
    WHERE id = $1 AND status = 'pending' AND payment_id IS NULL AND telegram_user_id IS NOT NULL
      AND ((checkout_started_at IS NULL AND created_at > statement_timestamp() - interval '20 minutes')
        OR checkout_started_at > statement_timestamp() - interval '23 hours')
    RETURNING *`, [order.id, email || null]);
  return started || null;
}

async function savePayment(payment, order, settings, refund) {
  return db.withTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [order.telegram_user_id]);
    const { rows: [current] } = await client.query("SELECT * FROM plus_purchase_orders WHERE id = $1 FOR UPDATE", [order.id]);
    if (!current || !provider.matches(payment, current, settings) || !current.checkout_started_at) return false;
    if (current.status === "refunded" || current.status === "canceled") return true;
    if (payment.status === "succeeded" && payment.paid === true) {
      let refunded = provider.fullyRefunded(payment, current);
      if (refund && !refunded) {
        await client.query(`INSERT INTO plus_purchase_refunds (id, order_id, amount_kop) VALUES ($1, $2, $3)
          ON CONFLICT (id) DO NOTHING`, [refund.id, current.id, refund.amount]);
        const { rows: [{ total }] } = await client.query(`SELECT coalesce(sum(amount_kop), 0)::int AS total
          FROM plus_purchase_refunds WHERE order_id = $1`, [current.id]);
        refunded = total >= current.amount_kop;
      }
      await client.query(`UPDATE plus_purchase_orders SET payment_id = $2, status = $3,
        paid_at = coalesce(paid_at, statement_timestamp()), receipt_email = NULL WHERE id = $1`,
      [current.id, payment.id, refunded ? "refunded" : "succeeded"]);
    } else if (current.status === "pending" && ["pending", "canceled"].includes(payment.status)) {
      await client.query(`UPDATE plus_purchase_orders SET payment_id = $2, status = $3, receipt_email = NULL WHERE id = $1`,
        [current.id, payment.id, payment.status]);
    }
    return true;
  });
}

async function checkout(order, email, settings) {
  if (!order?.telegram_user_id || order.status !== "pending") return null;
  if (settings.userId && String(order.telegram_user_id) !== settings.userId) return null;
  let payment;
  if (order.payment_id) {
    payment = await provider.getPayment(settings, order.payment_id);
  } else {
    const started = await beginCheckout(order, email);
    if (!started?.receipt_email) return null;
    payment = await provider.createPayment(started, settings);
  }
  if (!provider.matches(payment, order, settings) || !(await savePayment(payment, order, settings))) {
    throw new Error("ЮKassa: платёж не соответствует заказу");
  }
  return payment.status === "pending" ? provider.confirmationUrl(payment) : null;
}

async function receiveNotification(notification, settings) {
  if (notification?.type !== "notification") return;
  const { event, object } = notification;
  if (!["payment.succeeded", "payment.canceled", "refund.succeeded"].includes(event) || !provider.UUID.test(object?.id || "")) return;
  const isRefund = event === "refund.succeeded";
  const paymentId = isRefund ? object.payment_id : object.id;
  if (!provider.UUID.test(paymentId || "")) return;

  const { rows: [order] } = await db.query(`SELECT * FROM plus_purchase_orders
    WHERE mode = $1 AND shop_id = $2 AND checkout_started_at IS NOT NULL
      AND (payment_id = $3 OR (payment_id IS NULL AND id::text = $4))`,
  [settings.mode, settings.shopId, paymentId, object?.metadata?.order_id || ""]);
  if (!order?.telegram_user_id || (settings.userId && String(order.telegram_user_id) !== settings.userId)) return;

  let verifiedRefund;
  if (isRefund) {
    const refund = await provider.getRefund(settings, object.id);
    const amount = provider.refundKopecks(refund);
    if (refund.id !== object.id || refund.payment_id !== paymentId || refund.status !== "succeeded" || !amount) return;
    verifiedRefund = { id: refund.id, amount };
  }
  const payment = await provider.getPayment(settings, paymentId);
  if (payment?.id !== paymentId || !provider.matches(payment, order, settings)) return;
  if (!isRefund && (`payment.${payment.status}` !== event || (payment.status === "succeeded" && payment.paid !== true))) {
    throw new Error("ЮKassa: статус платежа ещё не подтверждён");
  }
  await savePayment(payment, order, settings, verifiedRefund);
}

async function paidAccess(client, chatId, mode) {
  const { rows } = await client.query(`SELECT paid_at, access_days FROM plus_purchase_orders
    WHERE telegram_user_id = $1 AND mode = $2 AND status = 'succeeded' ORDER BY paid_at, id`, [chatId, mode]);
  let expires = 0;
  for (const order of rows) {
    expires = Math.max(expires, new Date(order.paid_at).getTime()) + order.access_days * 86400000;
  }
  return expires > Date.now() ? new Date(expires) : null;
}

module.exports = { COOKIE, createOrder, browserOrder, linkOrder, checkout, receiveNotification, paidAccess };
