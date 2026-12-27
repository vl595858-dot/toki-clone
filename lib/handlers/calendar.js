// Команда /calendar — присылает кнопку, которая открывает Mini App «Календарь».
// Telegram не даёт открыть приложение прямо из команды, только по нажатию кнопки.
const { sendMessage } = require("../telegram");
const { getMiniAppUrl } = require("../appOrigin");

async function handleCalendar(chatId) {
  const url = getMiniAppUrl("/calendar");
  if (!url) {
    await sendMessage(chatId, "Календарь пока недоступен. Попробуй позже.");
    return;
  }
  await sendMessage(chatId, "🗓 Твой календарь:", {
    replyMarkup: {
      inline_keyboard: [[{ text: "🗓 Открыть календарь", web_app: { url } }]],
    },
  });
}

module.exports = { handleCalendar };

