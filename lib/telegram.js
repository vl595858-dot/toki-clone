const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const API = `https://api.telegram.org/bot${TOKEN}`;
const FILE_API = `https://api.telegram.org/file/bot${TOKEN}`;

async function sendMessage(chatId, text, options = {}) {
  const body = { chat_id: chatId, text };
  if (options.replyMarkup) body.reply_markup = options.replyMarkup;
  if (options.parseMode) body.parse_mode = options.parseMode;
  const res = await fetch(`${API}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json();
  if (!res.ok || data.ok !== true) {
    console.error("sendMessage failed", res.status, data.error_code);
    return false;
  }
  return true;
}

/* Подтверждает Telegram, что нажатие кнопки обработано (убирает "часики" на кнопке) */
async function answerCallbackQuery(callbackQueryId, text) {
  const res = await fetch(`${API}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) console.error("answerCallbackQuery failed", res.status, res.statusText);
  return res.ok;
}

/* Меняет текст уже отправленного сообщения; без replyMarkup кнопки под ним исчезают */
async function editMessageText(chatId, messageId, text) {
  const res = await fetch(`${API}/editMessageText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: { inline_keyboard: [] },
    }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) console.error("editMessageText failed", res.status, res.statusText);
  return res.ok;
}

async function getFileUrl(fileId, signal = AbortSignal.timeout(6_000)) {
  const res = await fetch(`${API}/getFile?file_id=${encodeURIComponent(fileId)}`, { signal });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error("Telegram getFile HTTP " + res.status);
  return `${FILE_API}/${data.result.file_path}`;
}

async function downloadFile(url, signal = AbortSignal.timeout(10_000)) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Не удалось скачать файл: ${res.status}`);
  const buf = await res.arrayBuffer();
  return Buffer.from(buf);
}

async function setWebhook(url) {
  const res = await fetch(`${API}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json();
  return res.ok && data.ok === true;
}

module.exports = { sendMessage, answerCallbackQuery, editMessageText, getFileUrl, downloadFile, setWebhook };
