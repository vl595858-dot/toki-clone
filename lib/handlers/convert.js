// Команда /convert — присылает кнопку, которая открывает Mini App «Конвертация».
const { sendMessage } = require("../telegram");
const { getMiniAppUrl } = require("../appOrigin");

async function handleConvert(chatId) {
  const url = getMiniAppUrl("/convert");
  if (!url) {
    await sendMessage(chatId, "Конвертер пока недоступен. Попробуй позже.");
    return;
  }
  await sendMessage(chatId, "💱 Конвертация валют:", {
    replyMarkup: {
      inline_keyboard: [[{ text: "💱 Открыть конвертер", web_app: { url } }]],
    },
  });
}

module.exports = { handleConvert };

