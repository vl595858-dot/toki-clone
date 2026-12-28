const { sendMessage, answerCallbackQuery, editMessageText } = require("../telegram");
const { purchaseConfig, canLink } = require("../plusPurchaseConfig");
const { linkOrder } = require("../plusPurchases");
const { UUID } = require("../yookassaPurchase");

async function handlePurchaseStart(message, orderId) {
  const settings = purchaseConfig();
  if (!canLink(settings, message.chat, message.from) || !UUID.test(orderId)) return;
  await sendMessage(message.chat.id, "Подтвердить этот Telegram-аккаунт для заказа, который ты начал на сайте «Мои делишки»?", {
    replyMarkup: { inline_keyboard: [[{ text: "Подтвердить аккаунт", callback_data: `purchase:${orderId}` }]] },
  });
}

async function handlePurchaseLink(callback) {
  const id = callback.data.slice("purchase:".length);
  const settings = purchaseConfig();
  const chat = callback.message?.chat;
  if (!canLink(settings, chat, callback.from) || !UUID.test(id)) {
    await answerCallbackQuery(callback.id, "Заказ недоступен.");
    return;
  }
  const linked = await linkOrder(id, callback.from.id, settings);
  const text = linked ? "Аккаунт подтверждён. Вернись во вкладку сайта." : "Ссылка больше недоступна.";
  await answerCallbackQuery(callback.id, text);
  await editMessageText(chat.id, callback.message.message_id, text);
}

module.exports = { handlePurchaseStart, handlePurchaseLink };
