const test = require("node:test");
const assert = require("node:assert/strict");
const db = require("../lib/db");
const purchases = require("../lib/plusPurchases");
const { purchaseConfig, checkoutEnabled, canLink } = require("../lib/plusPurchaseConfig");

const ORDER_ID = "cefbe0a5-25ab-46d2-8f5a-22e9fde9437d";
const PAYMENT_ID = "299e7a1b-000f-5000-8000-126628f15141";
const FIRST_REFUND = "5bd309a7-b260-4c57-b839-6be427b6fecd";
const SECOND_REFUND = "7afecf8c-bbff-433d-b3c7-6155d9340198";
const settings = { mode: "live", origin: "https://checkout.example.com", shopId: "81", key: "live_example", vatCode: 1, subject: "service" };

function fixture(t) {
  const order = {
    id: ORDER_ID, mode: "live", shop_id: "81", amount_kop: 29000, access_days: 30,
    return_url: "https://checkout.example.com/plus#plans", receipt_vat_code: 1, receipt_subject: "service",
    telegram_user_id: "22", status: "pending", payment_id: null, checkout_started_at: null,
  };
  const payment = {
    id: PAYMENT_ID, status: "pending", paid: false, test: false,
    recipient: { account_id: "81" }, amount: { value: "290.00", currency: "RUB" },
    metadata: { order_id: ORDER_ID }, confirmation: { confirmation_url: "https://yookassa.ru/confirm" },
  };
  const requests = [];
  const refunds = new Map();
  const completedRefunds = new Map();
  const query = async (sql, args) => {
    if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
    if (sql.startsWith("SELECT paid_at")) return { rows: order.status === "succeeded" ? [{ ...order }] : [] };
    if (sql.startsWith("SELECT *")) return { rows: order.checkout_started_at ? [{ ...order }] : [] };
    if (sql.includes("coalesce(checkout_started_at")) {
      order.checkout_started_at ||= new Date();
      order.receipt_email ||= args[1];
      return { rows: [{ ...order }] };
    }
    if (sql.includes("INSERT INTO plus_purchase_refunds")) {
      if (!completedRefunds.has(args[0])) completedRefunds.set(args[0], args[2]);
      return { rows: [] };
    }
    if (sql.includes("sum(amount_kop)")) return { rows: [{ total: [...completedRefunds.values()].reduce((a, b) => a + b, 0) }] };
    assert.match(sql, /UPDATE plus_purchase_orders/);
    assert.equal(args[0], order.id);
    order.payment_id = args[1];
    order.status = args[2];
    order.receipt_email = null;
    if (sql.includes("paid_at = coalesce")) order.paid_at ||= new Date();
    return { rows: [] };
  };
  t.mock.method(db, "query", query);
  t.mock.method(db, "withTransaction", async fn => fn({ query }));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    const body = url.includes("/refunds/") ? refunds.get(url.split("/").at(-1)) : payment;
    return { ok: true, json: async () => ({ ...body }) };
  });
  return { order, payment, requests, refunds };
}

test("the public checkout requires a matching merchant key and verified receipt settings", () => {
  const env = {
    APP_URL: "https://checkout.example.com", PLUS_PLANS_ENABLED: "1", PLUS_PURCHASE_ACCESS: "1",
    PLUS_PURCHASE_ENABLED: "1", PLUS_PURCHASE_MODE: "live", PLUS_PURCHASE_BOT: "example_bot",
    YOOKASSA_SHOP_ID: "81", YOOKASSA_SECRET_KEY: "live_example", YOOKASSA_RECEIPT_VAT_CODE: "1",
    YOOKASSA_RECEIPT_PAYMENT_SUBJECT: "service", PLUS_SELLER_NAME: "Example", PLUS_SELLER_INN: "ИНН",
    PLUS_SELLER_OGRNIP: "ОГРНИП", PLUS_SUPPORT_EMAIL: "support@example.com",
    PLUS_PRIVACY_POLICY_URL: "https://checkout.example.com/privacy",
  };
  assert.equal(checkoutEnabled(env), true);
  assert.equal(checkoutEnabled({ ...env, PLUS_PURCHASE_ENABLED: "0" }), false);
  assert.equal(checkoutEnabled({ ...env, PLUS_PRIVACY_POLICY_URL: "" }), false);
  assert.equal(purchaseConfig({ ...env, YOOKASSA_SECRET_KEY: "test_example" }), null);
  assert.equal(purchaseConfig({ ...env, YOOKASSA_RECEIPT_VAT_CODE: "" }), null);
  assert.equal(canLink(settings, { type: "private", id: 22 }, { id: 22 }), true);
  assert.equal(canLink({ ...settings, userId: "11" }, { type: "private", id: 22 }, { id: 22 }), false);
  assert.equal(canLink(settings, { type: "group", id: 22 }, { id: 22 }), false);
});

test("checkout fixes the amount, groups retries by order id, and sends receipt fields only to YooKassa", async t => {
  const { order, requests } = fixture(t);
  assert.equal(await purchases.checkout({ ...order }, "invalid", settings), null);
  assert.equal(requests.length, 0);
  assert.equal(await purchases.checkout({ ...order }, "buyer@example.com", settings), "https://yookassa.ru/confirm");
  const [{ options }] = requests;
  const body = JSON.parse(options.body);
  assert.equal(options.headers["Idempotence-Key"], ORDER_ID);
  assert.equal(body.amount.value, "290.00");
  assert.equal(body.receipt.customer.email, "buyer@example.com");
  assert.equal(body.receipt.items[0].payment_subject, "service");
  assert.deepEqual(body.metadata, { order_id: ORDER_ID });
  assert.equal(order.receipt_email, null);
  await purchases.checkout({ ...order }, null, settings);
  assert.equal(requests[1].options.method, "GET");
});

test("test or mismatched payments cannot activate live Plus, and a verified payment activates it once", async t => {
  const { order, payment } = fixture(t);
  await purchases.checkout({ ...order }, "buyer@example.com", settings);
  payment.status = "succeeded";
  payment.paid = true;
  const success = { type: "notification", event: "payment.succeeded", object: { ...payment } };
  payment.test = true;
  await purchases.receiveNotification(success, settings);
  assert.equal(await purchases.paidAccess(db, "22", "live"), null);
  payment.test = false;
  payment.recipient = { account_id: "different" };
  await purchases.receiveNotification(success, settings);
  assert.equal(order.status, "pending");
  payment.recipient = { account_id: "81" };
  await purchases.receiveNotification(success, settings);
  const expiry = await purchases.paidAccess(db, "22", "live");
  assert.equal(expiry.getTime() - order.paid_at.getTime(), 30 * 86400000);
  await purchases.receiveNotification(success, settings);
  assert.deepEqual(await purchases.paidAccess(db, "22", "live"), expiry);
});

test("duplicated partial refunds do not revoke access, but a verified full total does", async t => {
  const { order, payment, refunds } = fixture(t);
  await purchases.checkout({ ...order }, "buyer@example.com", settings);
  payment.status = "succeeded";
  payment.paid = true;
  await purchases.receiveNotification({ type: "notification", event: "payment.succeeded", object: payment }, settings);
  for (const id of [FIRST_REFUND, SECOND_REFUND]) {
    refunds.set(id, { id, payment_id: PAYMENT_ID, status: "succeeded", amount: { value: "145.00", currency: "RUB" } });
  }
  const notification = id => ({ type: "notification", event: "refund.succeeded", object: { id, payment_id: PAYMENT_ID } });
  await purchases.receiveNotification(notification(FIRST_REFUND), settings);
  await purchases.receiveNotification(notification(FIRST_REFUND), settings);
  assert.equal(order.status, "succeeded");
  await purchases.receiveNotification(notification(SECOND_REFUND), settings);
  assert.equal(order.status, "refunded");
  assert.equal(await purchases.paidAccess(db, "22", "live"), null);
});
