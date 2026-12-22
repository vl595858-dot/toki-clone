const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/mockServices');
const { weatherServices } = require('./helpers/weatherServices');
const { eventOffset } = require('../lib/reminderSettings');

const NOW = '2026-11-30T07:15:00Z';
const TITLE = 'выслать партнёрам ДС';
const EVENT = {
  intent: 'create_event', title: 'сделать декомпозицию',
  event_date: '2026-11-30', event_time: '14:00', remind_offset_minutes: 60,
};

function setup() {
  const f = fixture({ now: NOW });
  f.tz = '+05:00';
  return f;
}

test('a named 15-00 move asks which matching event to move and resumes with the saved clock and offset', async () => {
  const f = setup();
  const first = seed(f);
  const second = seed(f, TITLE, '2026-11-30T08:00:00.000Z');
  f.parseFailure = true;
  await f.send('выслать партнерам ДС перенеси на 15-00 и напомни за 30 минут', {});
  assert.equal(f.ctx.pending.type, 'choose_event');
  assert.match(f.replies.at(-1), /Какое дело выбрать/);
  assert.equal(second.event_at, '2026-11-30T08:00:00.000Z');
  await f.send('2', {});
  assert.equal(first.event_at, '2026-11-30T07:00:00.000Z');
  assert.equal(second.event_at, '2026-11-30T10:00:00.000Z');
  assert.equal(eventOffset(second), 30);
});

test('15-00 is also accepted as a time reply after pressing Перенос', async () => {
  const f = setup();
  const selected = seed(f);
  await f.callback('rem:move:' + selected.id);
  f.parseFailure = true;
  await f.send('на 15-00 и напомни в момент события', {});
  assert.equal(selected.event_at, '2026-11-30T10:00:00.000Z');
  assert.equal(selected.remind_at, selected.event_at);
});

function seed(f, title = TITLE, at = '2026-11-30T07:00:00.000Z') {
  const event = f.seed(60);
  event.title = title;
  event.event_at = at;
  event.remind_at = new Date(Date.parse(at) - 3600000).toISOString();
  return event;
}

for (const voice of [false, true]) {
  const mode = voice ? 'voice' : 'text';
  test(mode + ': named move with 15-00 updates the named event and its reminder in one turn', async () => {
    for (const command of [
      'выслать партнерам ДС перенеси на 15-00 и напомни в момент события',
      'перенеси «выслать партнёрам ДС» на 15-00 и напомни в момент события',
    ]) {
      const f = setup();
      const selected = seed(f);
      const other = seed(f, 'купить кофе', '2026-11-30T13:00:00.000Z');
      const before = { ...other };
      await f.callback('rem:move:' + other.id);
      await f.send(command, { intent: 'reschedule_event', event_date: '2026-12-01', event_time: '16:00' }, voice);
      assert.equal(selected.event_at, '2026-11-30T10:00:00.000Z', f.replies.at(-1));
      assert.equal(selected.remind_at, selected.event_at);
      assert.deepEqual(other, before);
      assert.equal(f.ctx.pending, null);
      assert.match(f.replies.at(-1), /30 ноября в 15:00[\s\S]*Напомню в момент события/);
    }
  });

  test(mode + ': plain напомни overrides a model interval and explicit correction applies within ten minutes', async () => {
    const f = setup();
    const other = seed(f, 'купить кофе');
    await f.send('напомни сегодня в 14 - сделать декомпозицию', EVENT, voice);
    const created = f.events.at(-1);
    assert.equal(created.event_at, '2026-11-30T09:00:00.000Z');
    assert.equal(created.remind_at, created.event_at);

    f.advance(9);
    f.parseFailure = true;
    await f.send('нет, в 15:30', { intent: 'create_event' }, voice);
    assert.equal(created.event_at, '2026-11-30T10:30:00.000Z');
    assert.equal(created.remind_at, created.event_at);
    await f.send('не за час, а за 30 минут', { intent: 'unknown' }, voice);
    assert.equal(eventOffset(created), 30);
    await f.send('напомни в момент события а не за час', { intent: 'unknown' }, voice);
    assert.equal(eventOffset(created), 0);
    assert.equal(eventOffset(other), 60);
    assert.equal(f.events.length, 2);
  });

  test(mode + ': the Перенос button pins the selected event before asking and accepts напомни через три часа', async () => {
    const f = setup();
    const selected = seed(f);
    const other = seed(f, 'купить кофе', '2026-11-30T13:00:00.000Z');
    f.onSend = message => {
      if (message.includes('На когда перенести')) assert.equal(f.ctx.pending.selection.id, selected.id);
    };
    await f.callback('rem:move:' + selected.id);
    f.parseFailure = true;
    await f.send('напомни через три часа', { intent: 'set_reminder', title: 'через три часа' }, voice);
    assert.equal(selected.event_at, '2026-11-30T10:15:00.000Z');
    assert.equal(selected.remind_at, selected.event_at);
    assert.equal(other.event_at, '2026-11-30T13:00:00.000Z');
    assert.equal(f.ctx.pending, null);
    assert.match(f.replies.at(-1), /15:15/);
  });

  test(mode + ': «перенеси на завтра на 12» moves only the selected occurrence', async () => {
    const f = setup();
    const selected = seed(f, 'найти деньги для кредитов');
    const other = seed(f, 'собрание по маркетингу', '2026-11-30T08:00:00.000Z');
    const duplicate = seed(f, other.title, '2026-12-02T08:00:00.000Z');
    other.reminded = false;
    f.ctx.last_event_id = duplicate.id;
    await f.callback('rem:move:' + selected.id);
    assert.equal((await f.cron()).sent, 1);
    const unrelatedBefore = [{ ...other }, { ...duplicate }];
    assert.equal(f.ctx.pending.selection.id, selected.id);
    f.parseFailure = true;
    await f.send('перенеси на завтра на 12', {}, voice);
    assert.equal(selected.event_at, '2026-12-01T07:00:00.000Z');
    assert.deepEqual([other, duplicate], unrelatedBefore);
    assert.match(f.replies.at(-1), /найти деньги для кредитов/);
    assert.equal(f.ctx.pending, null);
  });
}

test('an unrecognized date reply keeps the selection and makes no edit', async () => {
  const f = setup();
  const selected = seed(f);
  const other = seed(f, 'купить кофе', '2026-11-30T13:00:00.000Z');
  const before = f.events.map(event => ({ ...event }));
  f.ctx.last_event_id = other.id;
  await f.callback('rem:move:' + selected.id);
  f.parseFailure = true;
  await f.send('перенеси на завтра часиков на 12', {});
  assert.equal(f.ctx.pending.selection.id, selected.id);
  assert.deepEqual(f.events, before);
  assert.match(f.replies.at(-1), /На какое время перенести/);
});

test('a stale reminder prompt cannot change the remembered event', async () => {
  const f = setup();
  const other = seed(f, 'купить кофе');
  const before = { ...other };
  f.ctx.last_event_id = other.id;
  f.ctx.pending = { type: 'reminder_offset', expires_at: Date.parse(NOW) + 60_000 };
  await f.send('за 30 минут', {});
  assert.deepEqual(other, before);
  assert.match(f.replies.at(-1), /для какого дела/);
});

test('the Done button updates only its own occurrence when titles match', async () => {
  const f = setup();
  const selected = seed(f);
  const sameTitle = seed(f, selected.title, '2026-11-30T13:00:00.000Z');
  const foreign = seed(f, selected.title, '2026-11-30T13:30:00.000Z');
  foreign.chat_id = 2;
  f.ctx.last_event_id = sameTitle.id;
  await f.callback('rem:done:' + selected.id);
  await f.callback('rem:done:' + foreign.id);
  assert.equal(selected.done_at, new Date(NOW).toISOString());
  assert.equal(sameTitle.done_at, null);
  assert.equal(foreign.done_at, null);
});

test('a time-only move keeps the original reminder interval', async () => {
  const f = setup();
  const selected = seed(f);
  await f.callback('rem:move:' + selected.id);
  await f.send('через три часа', {});
  assert.equal(selected.event_at, '2026-11-30T10:15:00.000Z');
  assert.equal(eventOffset(selected), 60);
});

test('the last confirmation is saved before it invites a reply, and its deadline is not extended by listing events', async () => {
  const f = setup();
  f.onSend = message => {
    if (message.includes('10 минут можно поправить')) assert.equal(f.ctx.recent_event.id, f.events.at(-1).id);
  };
  await f.send('Запиши сегодня в 14 сделать декомпозицию', EVENT);
  const created = f.events[0];
  const before = { ...created };
  f.advance(9);
  await f.send('какие дела сегодня', { intent: 'list_events', list_scope: 'today' });
  f.advance(1);
  await f.send('нет, в 16:00', { ...EVENT, event_time: '16:00' });
  await f.send('напомни в момент события а не за час', { intent: 'set_reminder' });
  assert.deepEqual(created, before);
  assert.equal(f.events.length, 1);
  assert.match(f.replies.at(-1), /Уточни, для какого дела/);
});

test('a saved move keeps the target through a bad date, an explicit reminder correction and a second time answer', async () => {
  const f = setup();
  const selected = seed(f);
  await f.callback('rem:move:' + selected.id);
  await f.send('30 февраля в 13:00', {});
  assert.match(f.replies.at(-1), /календарной даты нет/);
  assert.equal(f.ctx.pending.selection.id, selected.id);
  await f.send('напомни в момент события а не за час', {});
  assert.equal(f.ctx.pending.selection.id, selected.id);
  assert.equal(eventOffset(selected), 60);
  await f.send('завтра в шесть вечера', {});
  assert.equal(selected.event_at, '2026-12-01T13:00:00.000Z');
  assert.equal(eventOffset(selected), 0);
});

test('a new named reminder during a move creates a new task, and follow-up edits go to that task', async () => {
  const f = setup();
  const selected = seed(f);
  await f.callback('rem:move:' + selected.id);
  await f.send('напомни через три часа купить кофе', {
    intent: 'create_event', title: 'купить кофе', event_relative_minutes: 180,
  });
  const coffee = f.events.at(-1);
  assert.notEqual(coffee.id, selected.id);
  assert.equal(f.ctx.pending, null);
  f.parseFailure = true;
  await f.send('нет, название: купить кофе и молоко', {});
  assert.equal(coffee.title, 'купить кофе и молоко');
  assert.equal(selected.title, TITLE);
  assert.equal(selected.event_at, '2026-11-30T07:00:00.000Z');
});

test('a failed new task does not leave short corrections attached to an older task', async () => {
  const f = setup();
  await f.send('Запиши сегодня в 14 сделать декомпозицию', EVENT);
  const created = f.events[0];
  const before = { ...created };
  f.parseFailure = true;
  await f.send('Напомни сегодня в 17 позвонить партнёрам', {});
  await f.send('нет, в 18:00', {});
  assert.deepEqual(created, before);
  assert.match(f.replies.at(-1), /Уточни, какое дело/);
});

test('expired, cancelled or missing button selections never move another event', async () => {
  for (const reason of ['expired', 'cancelled', 'missing', 'calendar', 'missing-selection']) {
    const f = setup();
    const selected = seed(f);
    const other = seed(f, 'купить кофе', '2026-11-30T13:00:00.000Z');
    const before = { ...other };
    await f.callback('rem:move:' + selected.id);
    if (reason === 'expired') f.advance(10);
    if (reason === 'cancelled') await f.send('отмена', {});
    if (reason === 'missing') f.events.shift();
    if (reason === 'calendar') await f.send('/calendar', {});
    if (reason === 'missing-selection') {
      delete f.ctx.pending.selection;
      f.ctx.last_event_id = other.id;
    }
    await f.send('перенеси на завтра на 12', { intent: 'reschedule_event', event_date: '2026-12-01', event_time: '12:00' });
    assert.deepEqual(other, before, reason);
    assert.equal(selected.event_at, '2026-11-30T07:00:00.000Z', reason);
    assert.equal(f.ctx.pending, null);
  }
});

test('the document reminder button accepts the same relative wording and only moves the reminder', async () => {
  const f = setup();
  const selected = seed(f, 'Собеседование', '2026-11-30T13:00:00.000Z');
  await f.callback('rem:later:' + selected.id);
  f.parseFailure = true;
  await f.send('напомни через три часа', {});
  assert.equal(selected.event_at, '2026-11-30T13:00:00.000Z');
  assert.equal(selected.remind_at, '2026-11-30T10:15:00.000Z');
});

test('the most recent event or weather question owns its short follow-up', async () => {
  const f = weatherServices(false, false);
  await f.say('Какая погода в Перми?');
  assert.equal(f.forecasts.length, 1);
  await f.send('Запиши на 27 ноября сделать декомпозицию', { ...EVENT, event_date: '2026-11-27' });
  await f.send('а завтра?', { intent: 'weather' });
  assert.equal(f.events[0].event_at, '2026-11-25T14:00:00.000Z');
  assert.equal(f.forecasts.length, 1);

  await f.callback('rem:move:' + f.events[0].id);
  await f.send('а послезавтра?', { intent: 'weather' });
  assert.equal(f.events[0].event_at, '2026-11-26T14:00:00.000Z');
  assert.equal(f.forecasts.length, 1);

  await f.callback('rem:move:' + f.events[0].id);
  await f.say('Какая погода в Перми?');
  assert.equal(f.ctx.pending, null);
  assert.match(await f.say('А завтра?'), /Пермь[\s\S]*завтра/);
  assert.equal(f.forecasts.length, 3);
  assert.equal(f.events[0].event_at, '2026-11-26T14:00:00.000Z');
});

test('навсегда keeps the recurring series selected by the button', async () => {
  const f = setup();
  await f.send('Запиши встречу каждый понедельник в 18:00', {
    intent: 'create_recurring_event', title: 'Встреча', recurring_frequency: 'weekly', weekday: 'monday', event_time: '18:00',
  });
  const series = f.templates[0];
  const selected = f.events[0];
  await f.callback('rem:move:' + selected.id);
  f.parseFailure = true;
  await f.send('на вторник в 17:30 навсегда', { intent: 'unknown' });
  assert.equal(series.weekday, 2);
  assert.equal(series.time, '17:30');
  assert.ok(f.events.every(event => event.recurring_id === series.id));
  assert.equal(f.ctx.pending, null);
});

test('a calendar time move preserves the reminder interval and converts both timestamps in the chat timezone', async () => {
  const f = setup();
  const selected = seed(f, TITLE, '2026-11-30T17:40:00.000Z');
  const {status} = await f.api('PATCH', { date: '2026-12-01', time: '01:40' }, selected.id);
  assert.equal(status, 200);
  assert.equal(selected.event_at, '2026-11-30T20:40:00.000Z');
  assert.equal(selected.remind_at, '2026-11-30T19:40:00.000Z');
});

test('a late create cannot overwrite the selection saved by a newer move button', async () => {
  const f = setup();
  const selected = seed(f);
  let ready, finish;
  const started = new Promise(resolve => { ready = resolve; });
  const response = new Promise(resolve => { finish = resolve; });
  f.parseHook = () => { ready(); return response; };

  const earlier = f.send('Запиши завтра в 17 отправить отчёт', {});
  await started;
  await f.callback('rem:move:' + selected.id);
  finish({ intent: 'create_event', title: 'Отправить отчёт', event_date: '2026-12-01', event_time: '17:00' });
  await earlier;

  assert.equal(f.ctx.pending.selection.id, selected.id);
  await f.send('на 18:00', {});
  assert.equal(selected.event_at, '2026-11-30T13:00:00.000Z');
  assert.equal(f.events.find(item => item.id !== selected.id).event_at, '2026-12-01T12:00:00.000Z');
});

test('an ambiguous hyphenated destination asks for clarification and keeps the selection', async () => {
  const f = setup();
  const selected = seed(f);
  await f.callback('rem:move:' + selected.id);
  await f.send('нет, на 15-05', {});
  assert.match(f.replies.at(-1), /15:05 или 15 мая/);
  assert.equal(f.ctx.pending.selection.id, selected.id);
  assert.equal(selected.event_at, '2026-11-30T07:00:00.000Z');
  await f.send('15:05', {});
  assert.equal(selected.event_at, '2026-11-30T10:05:00.000Z');
});

test('two cron runs fill each recurring slot once', async () => {
  const f = setup();
  f.templates.push({ id: 500, chat_id: 1, title: 'Повтор', frequency: 'daily', time: '12:00', remind_offset_minutes: 0 });
  const runs = await Promise.all([f.cron(), f.cron()]);
  assert.equal(f.events.length, 8);
  assert.equal(new Set(f.events.map(item => item.event_at)).size, 8);
  assert.equal(runs.reduce((sum, run) => sum + run.regenerated, 0), 8);
});

test('a failed series move rolls back the template and its old instances', async () => {
  const f = setup();
  const tpl = { id: 500, chat_id: 1, title: 'Встреча с командой', time: '12:00', frequency: 'daily', remind_offset_minutes: 60 };
  f.templates.push(tpl);
  const previous = f.seed(-1);
  previous.recurring_id = tpl.id;
  previous.title = tpl.title;
  const snapshot = { ...previous };
  f.failInsert = 1;
  await assert.rejects(f.send('перенеси встречу с командой на 16:30 навсегда', {}), /Mock insert failed/);
  assert.equal(f.templates[0].time, '12:00');
  assert.deepEqual(f.events, [snapshot]);
});

test('calendar retries return the same event and a move into the past leaves it unchanged', async () => {
  const f = setup();
  const headers = { 'idempotency-key': 'c591b20e-79c1-46d4-98b5-fc425d841c9d' };
  const draft = { title: 'Отправить отчёт', date: '2026-12-01', time: '16:00' };
  const [first, retry] = await Promise.all([
    f.api('POST', draft, undefined, {}, headers),
    f.api('POST', draft, undefined, {}, headers),
  ]);
  assert.equal(first.status, 200);
  assert.deepEqual(retry.response, first.response);
  assert.equal(f.events.length, 1);
  const moved = await f.api('PATCH', { date: '2026-11-29' }, first.response.id);
  assert.equal(moved.status, 400);
  assert.equal(f.events[0].event_at, first.response.eventAt);
});
