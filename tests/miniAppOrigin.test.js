const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/mockServices');

async function openMiniApps(env) {
  const bot = fixture({ env });
  await bot.send('/calendar', {});
  await bot.send('/convert', {});
  return bot.sent;
}

function miniAppUrls(messages) {
  return messages.map(message => message.options?.replyMarkup?.inline_keyboard[0][0].web_app.url);
}

test('calendar and converter open on the configured HTTPS host after a move', async () => {
  const messages = await openMiniApps({
    APP_URL: 'https://planner.example/',
    VERCEL_PROJECT_PRODUCTION_URL: 'old.example',
  });
  assert.deepEqual(miniAppUrls(messages), ['https://planner.example/calendar', 'https://planner.example/convert']);
});

test('calendar and converter keep their current links without an explicit app host', async () => {
  const current = await openMiniApps({});
  assert.deepEqual(miniAppUrls(current), ['https://toki-clone.vercel.app/calendar', 'https://toki-clone.vercel.app/convert']);

  const vercel = await openMiniApps({ VERCEL_PROJECT_PRODUCTION_URL: 'production.example' });
  assert.deepEqual(miniAppUrls(vercel), ['https://production.example/calendar', 'https://production.example/convert']);
});

test('invalid app configuration does not send stale or untrusted Mini App links', async () => {
  const messages = await openMiniApps({ APP_URL: 'http://planner.example', VERCEL_PROJECT_PRODUCTION_URL: 'old.example' });
  assert.deepEqual(miniAppUrls(messages), [undefined, undefined]);
  assert.match(messages[0].text, /Календарь пока недоступен/);
  assert.match(messages[1].text, /Конвертер пока недоступен/);
});
