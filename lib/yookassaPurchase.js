const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function amountValue(kopecks) {
  return (kopecks / 100).toFixed(2);
}

async function request(settings, path, body, orderId) {
  const response = await fetch(`https://api.yookassa.ru/v3/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Basic ${Buffer.from(`${settings.shopId}:${settings.key}`).toString("base64")}`,
      ...(body && { "Content-Type": "application/json", "Idempotence-Key": orderId }),
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const error = new Error(`ЮKassa API HTTP ${response.status}`);
    error.httpStatus = response.status;
    throw error;
  }
  return response.json();
}

function createPayment(order, settings) {
  const amount = { value: amountValue(order.amount_kop), currency: "RUB" };
  const description = `Мои делишки — Плюс на ${order.access_days} дней`;
  return request(settings, "payments", {
    amount, capture: true, description,
    confirmation: { type: "redirect", return_url: order.return_url },
    receipt: { customer: { email: order.receipt_email }, items: [{
      description, quantity: "1.00", amount, vat_code: order.receipt_vat_code,
      payment_mode: "full_payment", payment_subject: order.receipt_subject,
    }] },
    metadata: { order_id: order.id },
  }, order.id);
}

function getPayment(settings, id) {
  return request(settings, `payments/${id}`);
}

function getRefund(settings, id) {
  return request(settings, `refunds/${id}`);
}

function matches(payment, order, settings) {
  return UUID.test(payment?.id || "") && payment.test === (order.mode === "test") &&
    String(payment.recipient?.account_id) === settings.shopId &&
    payment.amount?.value === amountValue(order.amount_kop) && payment.amount?.currency === "RUB" &&
    payment.metadata?.order_id === order.id && (!order.payment_id || order.payment_id === payment.id);
}

function fullyRefunded(payment, order) {
  return payment.refunded_amount?.currency === "RUB" && payment.refunded_amount?.value === amountValue(order.amount_kop);
}

function refundKopecks(refund) {
  if (refund.amount?.currency !== "RUB" || !/^\d{1,7}\.\d{2}$/.test(refund.amount.value || "")) return null;
  return Number(refund.amount.value.replace(".", "")) || null;
}

function confirmationUrl(payment) {
  try {
    const url = new URL(payment.confirmation?.confirmation_url);
    if (url.protocol === "https:" && !url.username && !url.password && (url.port === "" || url.port === "443") &&
        ["yoomoney.ru", "yookassa.ru"].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) return url.href;
  } catch {
    // Finalized payments may have no confirmation URL.
  }
  return null;
}

module.exports = { UUID, createPayment, getPayment, getRefund, matches, fullyRefunded, refundKopecks, confirmationUrl };
