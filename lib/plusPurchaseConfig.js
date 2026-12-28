const { getAppOrigin } = require("./appOrigin");

function mode(env = process.env) {
  return ["test", "live"].includes(env.PLUS_PURCHASE_MODE) ? env.PLUS_PURCHASE_MODE : null;
}

function purchaseConfig(env = process.env) {
  const paymentMode = mode(env);
  const origin = getAppOrigin(env);
  const { PLUS_PURCHASE_BOT: bot, PLUS_PURCHASE_ALLOWED_CHAT_ID: userId,
    YOOKASSA_SHOP_ID: shopId, YOOKASSA_SECRET_KEY: key,
    YOOKASSA_RECEIPT_VAT_CODE: vatCode, YOOKASSA_RECEIPT_PAYMENT_SUBJECT: subject } = env;
  if (!paymentMode || !origin || !/^\d+$/.test(shopId || "")) return null;
  if (!/^[a-zA-Z0-9_]{5,32}$/.test(bot || "")) return null;
  if (env.PLUS_PLANS_ENABLED !== "1" || env.PLUS_PURCHASE_ACCESS !== "1") return null;
  if (!new RegExp(`^${paymentMode}_[A-Za-z0-9_-]+$`).test(key || "")) return null;
  if (paymentMode === "test" && !userId) return null;
  if (userId && !/^[1-9]\d{0,15}$/.test(userId)) return null;
  if (!/^(?:[1-9]|1[0-2])$/.test(vatCode || "")) return null;
  if (!["service", "intellectual_activity"].includes(subject)) return null;
  if (paymentMode === "live" && ![env.PLUS_SELLER_NAME, env.PLUS_SELLER_INN,
    env.PLUS_SELLER_OGRNIP, env.PLUS_SUPPORT_EMAIL].every(Boolean)) return null;
  return { mode: paymentMode, origin, bot, userId, shopId, key, vatCode: Number(vatCode), subject };
}

function checkoutEnabled(env = process.env) {
  const settings = purchaseConfig(env);
  return env.PLUS_PURCHASE_ENABLED === "1" && Boolean(settings) &&
    (settings.mode === "test" || Boolean(privacyPolicy(env)));
}

function privacyPolicy(env = process.env) {
  try {
    const url = new URL(env.PLUS_PRIVACY_POLICY_URL);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // The test checkout can run before a policy is published.
  }
  return null;
}

function canLink(settings, chat, user) {
  const id = String(user?.id);
  return settings && chat?.type === "private" && id === String(chat.id) &&
    /^[1-9]\d{0,15}$/.test(id) && (!settings.userId || settings.userId === id);
}

module.exports = { mode, purchaseConfig, checkoutEnabled, privacyPolicy, canLink };
