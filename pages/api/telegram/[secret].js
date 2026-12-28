const { sendMessage } = require("../../../lib/telegram");
const { transcribeVoice, parseMessage } = require("../../../lib/ai");
const { loadContext, saveContext } = require("../../../lib/context");
const { getTzOffset } = require("../../../lib/settings");
const { stripContextWords, hasForeverWord, stripForeverWord, parseRename, isBirthday, extractExplicitEventTime, mentionsMidnight } = require("../../../lib/text");
const { buildContextText } = require("../../../lib/contextText");
const { handleWeather, shouldHandleWeather, isWeatherCommand } = require("../../../lib/handlers/weather");
const { handleCallbackQuery, handleTimezoneCityReply, handleTimezoneCommand, askCityIfNew } = require("../../../lib/handlers/timezone");
const { handleCreateRecurringEvent, handleDeleteRecurringEvent } = require("../../../lib/handlers/recurring");
const { selectedTarget } = require("../../../lib/handlers/eventTarget");
const { handleCancelReminder, handleSetReminder } = require("../../../lib/handlers/reminders");
const { handleDeleteEvent, handleRescheduleEvent } = require("../../../lib/handlers/eventsEdit");
const { handleCreateEvent, handleListEvents } = require("../../../lib/handlers/events");
const { handleChooseEvent } = require("../../../lib/handlers/choose");
const { handleHelp } = require("../../../lib/handlers/help");
const { handleStart } = require("../../../lib/handlers/start");
const { handleConvert } = require("../../../lib/handlers/convert");
const { handlePhoto, handleDocText } = require("../../../lib/handlers/docs");
const { handleDocButton } = require("../../../lib/handlers/docButtons");
const { handleSnoozeReply } = require("../../../lib/handlers/snooze");
const { handleCalendar } = require("../../../lib/handlers/calendar");
const { handleSearchEvents } = require("../../../lib/handlers/search");
const { handleReminderButton } = require("../../../lib/handlers/reminderButtons");
const { handleRescheduleRecurring, handleRenameEvent } = require("../../../lib/handlers/recurringEdit");
const { prepareTarget, isNewCommand, parseSelector, splitReschedule } = require("../../../lib/targetQuery");
const { commandOffset, OFF, AMBIGUOUS, INTERVAL_QUESTION, isReminderReply } = require("../../../lib/reminderSettings");
const { unquotedText } = require("../../../lib/reminderInterval");
const { dateInputError } = require("../../../lib/dateInput");
const { historicalListScope, utcIsoToLocalParts } = require("../../../lib/time");
const { CANCEL, eventDialog, correctionText, eventTimeReply, explicitRelativeEventSchedule } = require("../../../lib/eventFollowUp");
const { handlePlusCommand, handlePlusLink, handlePromo, handlePromoDuration } = require("../../../lib/handlers/plus");
const { handlePurchaseStart, handlePurchaseLink } = require("../../../lib/handlers/plusPurchase");
const { charge, release } = require("../../../lib/plusPlans");
const { limitMessages } = require("../../../lib/plusPlanLimits");
const { processUpdate } = require("../../../lib/dedupe");


export const config = {
  api: { bodyParser: true },
};
export const maxDuration = 30; // чтение картинки моделью занимает до ~10–15 секунд

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(200).send("ok");
    return;
  }
  if (!process.env.TELEGRAM_WEBHOOK_SECRET || req.query.secret !== process.env.TELEGRAM_WEBHOOK_SECRET) {
    res.status(403).end();
    return;
  }
  const update = req.body;
  if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) {
    return res.status(400).json({ ok: false, error: "invalid_update" });
  }

  let outcome;
  try {
    outcome = await processUpdate(update.update_id, async () => {
      if (!update.callback_query) return handleUpdate(update);
      const cq = update.callback_query;
      const data = String(cq.data || "");
      if (data.startsWith("rem:")) await handleReminderButton(cq);
      else if (data.startsWith("doc:")) await handleDocButton(cq);
      else if (data.startsWith("promo:")) await handlePromoDuration(cq);
      else if (data.startsWith("plus:")) await handlePlusLink(cq);
      else if (data.startsWith("purchase:")) await handlePurchaseLink(cq);
      else await handleCallbackQuery(cq);
    });
  } catch (error) {
    console.error("update receipt unavailable", update.update_id, error.code || error.name);
    return res.status(503).json({ ok: false, error: "update_receipt_unavailable" });
  }
  if (outcome.error) {
    console.error("telegram update", update.update_id, outcome.kind, outcome.error.code || outcome.error.name);
  }
  if (outcome.kind === "retryable" || outcome.kind === "busy") {
    return res.status(503).json({ ok: false, retry: true });
  }
  if (outcome.kind === "needs_review") {
    // The receipt prevents replay after an uncertain write. Make the problem
    // visible without urging the person to run a potentially applied command again.
    const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
    if (!outcome.duplicate && chatId) {
      try {
        await sendMessage(chatId, "Не удалось подтвердить результат команды. Проверь дело в списке перед повтором.");
      } catch {
        console.error("failed to notify about unconfirmed update", update.update_id);
      }
    }
    return res.status(outcome.duplicate ? 200 : 500).json({ ok: false, needsReview: true });
  }
  return res.status(200).json({ ok: true, ...(outcome.duplicate && { duplicate: true }) });
}

function isCityDialog(pending) {
  return ["timezone_city", "weather_region"].includes(pending?.type) ||
    (pending?.type === "doc" && pending.step === "city");
}

const EVENT_DIALOGS = new Set(["reschedule_time", "choose_event", "reminder_interval", "reminder_offset", "snooze"]);

async function handleUpdate(update) {
  const message = update.message;
  if (!message) return;
  const chatId = message.chat.id;
  const leaveDialog = async () => {
    const context = await loadContext(chatId);
    if (isCityDialog(context.pending) || EVENT_DIALOGS.has(context.pending?.type)) {
      await saveContext(chatId, {...context, pending:null});
    }
  };
  const plusStart = /^\/start(?:@\w+)? plus_(\S+)$/.exec(message.text?.trim() || "");
  if (plusStart || /^\/plus(?:@\w+)?$/.test(message.text?.trim() || "")) {
    await leaveDialog();
    await handlePlusCommand(message, plusStart?.[1]);
    return;
  }

  const purchaseStart = /^\/start(?:@\w+)? purchase_(\S+)$/.exec(message.text?.trim() || "");
  if (purchaseStart) {
    await handlePurchaseStart(message, purchaseStart[1]);
    return;
  }

  const sharedPromo = /^\/start(?:@\w+)? promo_(PLUS-[A-F0-9]{24})$/i.exec(message.text?.trim() || "");
  if (sharedPromo) {
    await leaveDialog();
    await handlePromo(message, "promo", sharedPromo[1]);
    return;
  }
  const promo = /^\/(promo|promogive|promocampaign|myid)(?:@\w+)?(?:\s+([^\n]+))?$/.exec(message.text?.trim() || "");
  if (promo) {
    await leaveDialog();
    await handlePromo(message, promo[1], promo[2]);
    return;
  }

  // картинка (скриншот билета, талона, счёта): разбор документа; PDF и другие файлы не принимаем
  if (message.photo || message.document) {
    await handlePhoto(message, await getTzOffset(chatId));
    return;
  }

  let text = message.text;

  if (!text && message.voice) {
    const quota = process.env.PLUS_PLANS_ENABLED === "1" ? await charge(chatId, "voice") : { allowed: true };
    if (!quota.allowed) {
      await sendMessage(chatId, limitMessages.voice);
      return;
    }
    let errorText = "Не расслышал голосовое — попробуй ещё раз, покороче и чётче.";
    try {
      text = await transcribeVoice(message.voice.file_id);
    } catch (e) {
      console.error("transcribe error", e);
      errorText = "Не получилось распознать голосовое. Попробуй текстом.";
    }
    if (!text) {
      if (quota.id) await release(chatId, quota.id);
      await sendMessage(chatId, errorText);
      return;
    }
  }

  if (!text) return;

  let ctx = await loadContext(chatId);
  const patch = { pending: null };

  // Standalone commands leave the city chooser, including commands that return early.
  const cancelCity = /^(?:отмена|отмени|стоп)[.!?]*$/iu.test(text.trim());
  const explicitWeather = isWeatherCommand(text);
  const moveCommand = splitReschedule(text);
  const standalone = !cancelCity && (isNewCommand(text) || explicitWeather || Boolean(moveCommand) ||
    /^(?:какие\s+(?:дела|события)|что\s+у\s+меня|список\s+дел|когда\s+|(?:(?:завтра|сегодня|послезавтра)\s+)?(?:встреча|звонок|при[её]м|тренировка|стрижка|оплатить)\s+)/iu.test(text.trim()));
  if (isCityDialog(ctx.pending) && standalone) {
    ctx = { ...ctx, pending: null };
    await saveContext(chatId, ctx);
  }

  const pendingAction = EVENT_DIALOGS.has(ctx.pending?.type) ? ctx.pending : null;
  const actionExpired = pendingAction?.expires_at <= Date.now();
  if (pendingAction && CANCEL.test(text.trim())) {
    await saveContext(chatId, { ...ctx, pending: null });
    await sendMessage(chatId, "Хорошо, ничего не меняю.");
    return;
  }
  if (pendingAction && (actionExpired || text.trim().startsWith("/"))) {
    ctx = { ...ctx, pending: null };
    await saveContext(chatId, ctx);
  }

  if (/^\/help(@\w+)?$/.test(text.trim())) {
    await handleHelp(chatId);
    return;
  }

  if (/^\/calendar(@\w+)?$/.test(text.trim())) {
    await handleCalendar(chatId);
    return;
  }

  if (/^\/convert(@\w+)?$/.test(text.trim())) {
    await handleConvert(chatId);
    return;
  }

  if (/^\/start(@\w+)?$/.test(text.trim())) {
    await handleStart(chatId);
    await askCityIfNew(chatId);
    return;
  }

  const timezone = /^\/timezone(?:@\w+)?(?:\s+(.+))?$/iu.exec(text.trim());
  if (timezone) {
    if (timezone[1]) {
      await handleTimezoneCityReply(chatId, timezone[1], {...ctx, pending:{type:"timezone_city"}}, patch);
    } else await handleTimezoneCommand(chatId, ctx, patch);
    return;
  }
  if (ctx.pending?.type === "timezone_city") {
    await handleTimezoneCityReply(chatId, text, ctx, patch);
    return;
  }
  const docReply = ctx.pending?.type === "doc" && !standalone;
  const eventReplyExpected = Boolean(pendingAction || ctx.recent_event);
  const implicitWeather = !docReply && !eventReplyExpected && shouldHandleWeather(text, ctx);
  if (explicitWeather || implicitWeather || ctx.pending?.type === "weather_region") {
    await handleWeather(chatId, ctx, patch, text);
    await saveContext(chatId, {...ctx, ...patch, recent_event: null});
    return;
  }

  const tz = await getTzOffset(chatId);
  const apply = async (parsed, sourceText = text) => {
    let confirmation;
    await dispatch(chatId, parsed, ctx, patch, tz, sourceText, message => { confirmation = message; });
    await saveContext(chatId, { ...ctx, ...patch });
    if (confirmation) await sendMessage(chatId, confirmation);
  };
  const timeReply = eventTimeReply(text, tz);
  const moveTime = moveCommand && eventTimeReply(moveCommand.destination, tz);
  const moveSource = moveCommand && parseSelector(moveCommand.source, tz);
  const correction = correctionText(text);
  const reminderReply = isReminderReply(correction);

  // У нового дела есть собственный контекст, даже если его фраза содержит подходящую для документа дату.
  if (ctx.pending?.type === "doc") {
    if ((!standalone || timeReply || reminderReply) && await handleDocText(chatId, text, ctx, tz)) return;
    ctx = { ...ctx, pending: null };
    await saveContext(chatId, ctx);
  }

  const unnamedMove = moveSource && !moveSource.title;
  if (actionExpired && (timeReply || reminderReply || (pendingAction.type === "reschedule_time" && unnamedMove) ||
      (pendingAction.type === "choose_event" &&
      /^(?:\d+|перв\p{L}+|втор\p{L}+|трет\p{L}+|четверт\p{L}+|пят\p{L}+)[.!?)]*$/iu.test(text.trim())))) {
    await sendMessage(chatId, "Прошло 10 минут. Выбери дело снова или укажи его название.");
    return;
  }

  // «Напомнить позже» под напоминанием: ждём, когда напомнить
  if (ctx.pending && ctx.pending.type === "snooze") {
    if ((!standalone || timeReply || reminderReply) && await handleSnoozeReply(chatId, text, ctx, tz, timeReply)) return;
    ctx = { ...ctx, pending: null };
    await saveContext(chatId, ctx);
  }

  // бот спросил «какое из нескольких дел?» — ждём номер
  if (ctx.pending && ctx.pending.type === "choose_event") {
    if (!standalone && await handleChooseEvent(chatId, text, ctx, patch, tz)) return;
    ctx = { ...ctx, pending: null }; // новая команда отменяет прежнее ожидающее действие
    await saveContext(chatId, ctx);
  }

  // Ответ на уточнение выполняет сохранённое действие, а не новую догадку модели.
  if (["reminder_interval", "reminder_offset"].includes(ctx.pending?.type)) {
    const pending = ctx.pending;
    if (standalone && !reminderReply) {
      ctx = { ...ctx, pending: null };
      await saveContext(chatId, ctx);
    } else {
      const offset = commandOffset(correction, { allowBare: true });
      if (offset === undefined || offset === AMBIGUOUS) {
        await sendMessage(chatId, INTERVAL_QUESTION);
        return;
      }
      if (!pending.parsed && !pending.selection) {
        await saveContext(chatId, { ...ctx, pending: null });
        await sendMessage(chatId, "Уточни, для какого дела изменить напоминание.");
        return;
      }
      const saved = pending.parsed || { intent: "set_reminder", _selection: pending.selection };
      const parsed = { ...saved, reminder_ambiguous: false, reminder_disabled: offset === OFF,
        remind_offset_minutes: offset === OFF ? null : offset };
      await apply(parsed, pending.text || text);
      return;
    }
  }

  if (moveTime?.ambiguous) {
    await sendMessage(chatId, moveTime.error);
    return;
  }

  // При переносе на указанные часы дату берём из записи выбранного дела.
  if (moveSource?.title && moveTime?.time?.event_time && !moveTime.time.event_date) {
    const invalid = dateInputError(text, null, tz);
    if (invalid) { await sendMessage(chatId, invalid); return; }
    const offset = commandOffset(text);
    await apply({
      intent: hasForeverWord(text) ? "reschedule_recurring_event" : "reschedule_event",
      target: moveSource,
      title: moveSource.title,
      event_time: moveTime.time.event_time,
      reminder_disabled: offset === OFF,
      remind_offset_minutes: Number.isFinite(offset) && offset !== OFF ? offset : null,
      reminder_ambiguous: offset === AMBIGUOUS,
    });
    return;
  }

  const pendingMove = ctx.pending?.type === "reschedule_time" ? ctx.pending : null;
  const recent = ctx.recent_event;
  const recentSelection = recent?.expires_at > Date.now() ? { kind: "event", id: recent.id } : null;
  const selection = pendingMove ? pendingMove.selection : recentSelection;

  if (timeReply) {
    if (timeReply.error) {
      await sendMessage(chatId, timeReply.error);
      return;
    }
    if (!selection) {
      if (pendingMove) await saveContext(chatId, { ...ctx, pending: null });
      await sendMessage(chatId, "Уточни, какое дело перенести. Назови его или нажми «Перенос».");
      return;
    }
    const seriesId = timeReply.series && selection.kind === "event" &&
      (await selectedTarget(chatId, selection)).target?.recurring_id;
    if (timeReply.series && selection.kind === "event" && !seriesId) {
      await sendMessage(chatId, "У выбранного дела нет действующей серии. Уточни, какое дело перенести.");
      return;
    }
    const target = seriesId ? { kind: "template", id: seriesId } : selection;
    let { time } = timeReply;
    if (target.kind === "template" && Number.isFinite(time.event_relative_minutes)) {
      const local = utcIsoToLocalParts(new Date(Date.now() + time.event_relative_minutes * 60_000).toISOString(), tz);
      time = { event_date: local.dateStr, event_time: local.timeStr };
    }
    const savedReminder = pendingMove?.reminder_disabled || Number.isFinite(pendingMove?.remind_offset_minutes);
    const offset = timeReply.reminder ? commandOffset(timeReply.reminder) : timeReply.remindAtEvent && !savedReminder ? 0 : undefined;
    const parsed = {
      ...time,
      intent: target.kind === "template" ? "reschedule_recurring_event" : "reschedule_event",
      _selection: target,
      reminder_disabled: offset === undefined ? pendingMove?.reminder_disabled : offset === OFF,
      remind_offset_minutes: offset === undefined ? pendingMove?.remind_offset_minutes : Number.isFinite(offset) && offset !== OFF ? offset : null,
      reminder_ambiguous: offset === AMBIGUOUS,
    };
    await apply(parsed);
    return;
  }
  const askMoveTime = () => sendMessage(chatId, "На какое время перенести дело? Например: «завтра в 11:00» или «через три часа».");
  if (pendingMove && unnamedMove) {
    await askMoveTime();
    return;
  }
  if (pendingMove && reminderReply) {
    const offset = commandOffset(correction, { allowBare: true });
    if (!Number.isFinite(offset)) {
      await sendMessage(chatId, "Сначала уточни, на какое время перенести дело.");
      return;
    }
    await saveContext(chatId, { ...ctx, pending: {
      ...pendingMove, reminder_disabled: offset === OFF, remind_offset_minutes: offset === OFF ? null : offset,
    } });
    await sendMessage(chatId, "Учту эту настройку. На какое время перенести дело?");
    return;
  }
  if (recent && reminderReply) {
    const offset = commandOffset(correction, { allowBare: true });
    if (!recentSelection) {
      await sendMessage(chatId, "Уточни, для какого дела изменить напоминание.");
      return;
    }
    if (offset !== undefined) {
      const parsed = {
        intent: offset === OFF ? "cancel_reminder" : "set_reminder", _selection: recentSelection,
        remind_offset_minutes: Number.isFinite(offset) ? offset : null, reminder_ambiguous: offset === AMBIGUOUS,
      };
      await apply(parsed);
      return;
    }
  }
  const rename = parseRename(text);
  const titleCorrection = /^(?:(?:нет|ой|поправка|точнее)[,:\s]+)*(?:название|назови\s+его|назови\s+это)\s*[:—-]\s*(.+)$/iu.exec(text.trim());
  if (!pendingMove && recent && (rename?.refers_to_last || titleCorrection)) {
    if (!recentSelection) {
      await sendMessage(chatId, "Уточни, какое дело переименовать.");
      return;
    }
    await apply({
      intent: "rename_event", _selection: recentSelection, new_title: rename?.new_title || titleCorrection?.[1],
    });
    return;
  }
  const newTask = /^(?:а\s+)?(?:пожалуйста[, ]+)?(?:создай|добавь|запиши|запомни|напомни|напоминай)(?!\p{L})/iu.test(text.trim());
  if (newTask && (pendingMove || recent)) {
    ctx = { ...ctx, pending: null, recent_event: null };
    await saveContext(chatId, ctx);
  }

  let parsed;
  let contextText = "";
  try {
    contextText = await buildContextText(chatId, ctx, tz);
    parsed = await parseMessage(text, tz, contextText);
  } catch (e) {
    console.error("parse error", e);
    await sendMessage(chatId, "Не разобрал сообщение. Попробуй сформулировать иначе.");
    return;
  }

  // кодовые слова решает код, а не модель:
  // «переименуй X в Y» — новое название; «навсегда» вместе с «перенеси» — перенос всей серии повторов
  if (rename) {
    parsed = { ...parsed, ...rename, intent: "rename_event" };
  } else if (hasForeverWord(text) && parsed.intent === "reschedule_event") {
    parsed.intent = "reschedule_recurring_event";
    parsed.title = stripForeverWord(parsed.title);
  } else if (parsed.intent === "delete_event" &&
      /(?<!\p{L})(?:навсегда|насовсем|все\s+(?:будущие\s+)?повторы)(?!\p{L})/iu.test(unquotedText(text))) {
    parsed.intent = "delete_recurring_event";
  }

  const schedule = parsed.intent === "create_event" ? explicitRelativeEventSchedule(text, tz) : null;
  if (schedule) {
    parsed.event_date = schedule.date;
    parsed.event_relative_minutes = null;
  }
  if (/^(?:create_|reschedule_)/.test(parsed.intent)) {
    const invalid = dateInputError(text, parsed.event_date, tz);
    if (invalid) { await sendMessage(chatId, invalid); return; }
  }
  if (/^reschedule_/.test(parsed.intent) && moveTime?.time?.event_time) {
    parsed.event_time = moveTime.time.event_time;
    parsed.event_relative_minutes = null;
  }
  if (parsed.intent === "list_events") parsed.list_scope = historicalListScope(text) || parsed.list_scope;

  prepareTarget(parsed, text, tz);
  if (pendingMove && (parsed.refers_to_last || (!standalone && (!parsed.intent || parsed.intent === "unknown")))) {
    await askMoveTime();
    return;
  }
  if (/^reschedule_/.test(parsed.intent) && parsed.refers_to_last) {
    if (selection) await askMoveTime();
    else await sendMessage(chatId, "Уточни, какое дело перенести. Назови его или нажми «Перенос».");
    return;
  }
  if (pendingMove && standalone && ctx.pending) {
    ctx = { ...ctx, pending: null };
    await saveContext(chatId, ctx);
  }
  const creating = parsed.intent === "create_event" || parsed.intent === "create_recurring_event";
  if (creating) patch.recent_event = null;

  // Состояние напоминания берём только из текущей команды, не из памяти модели.
  if (creating || ["reschedule_event", "reschedule_recurring_event", "set_reminder"].includes(parsed.intent)) {
    const offset = commandOffset(text);
    parsed.reminder_ambiguous = offset === AMBIGUOUS;
    parsed.reminder_disabled = offset === OFF;
    parsed.remind_offset_minutes = Number.isFinite(offset) && offset !== OFF ? offset : null;
    if (parsed.intent === "set_reminder" && offset === OFF) parsed.intent = "cancel_reminder";
    if (parsed.intent === "create_recurring_event" && isBirthday(text)) {
      parsed.is_birthday = true;
      if (offset === undefined) parsed.remind_offset_minutes = 10080;
    }
  }

  // модель иногда подмешивает в название нового дела слова из памяти диалога — убираем их
  if (creating && parsed.title) {
    parsed.title = stripContextWords(parsed.title, text, contextText);
  }

  if (creating) {
    const explicitTime = schedule?.time || extractExplicitEventTime(text);
    if (explicitTime) {
      parsed.event_time = explicitTime;
      parsed.event_relative_minutes = null;
    } else if (parsed.event_time === "00:00" && !mentionsMidnight(text)) {
      // Модель иногда подставляет полночь, когда пользователь указал только дату.
      parsed.event_time = null;
    }
  }

  await apply(parsed);
}

async function dispatch(chatId, parsed, ctx, patch, tz, text, confirm) {
  if (parsed.reminder_ambiguous) {
    await sendMessage(chatId, INTERVAL_QUESTION);
    patch.pending = eventDialog({ type: "reminder_interval", parsed: { ...parsed }, text });
    return;
  }
  if (parsed.intent === "weather") {
    await handleWeather(chatId, ctx, patch, text);
    return;
  }
  if (parsed.intent === "list_events") {
    await handleListEvents(chatId, parsed.list_scope, tz);
    return;
  }
  if (parsed.intent === "rename_event") {
    await handleRenameEvent(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "reschedule_recurring_event") {
    await handleRescheduleRecurring(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "search_events") {
    await handleSearchEvents(chatId, parsed, tz);
    return;
  }
  if (parsed.intent === "delete_event") {
    await handleDeleteEvent(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "reschedule_event") {
    await handleRescheduleEvent(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "cancel_reminder") {
    await handleCancelReminder(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "set_reminder") {
    await handleSetReminder(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "create_recurring_event" && parsed.title) {
    await handleCreateRecurringEvent(chatId, parsed, patch, tz, confirm);
    return;
  }
  if (parsed.intent === "delete_recurring_event") {
    await handleDeleteRecurringEvent(chatId, parsed, ctx, patch, tz);
    return;
  }
  if (parsed.intent === "create_event" && parsed.title) {
    await handleCreateEvent(chatId, parsed, patch, tz, confirm);
    return;
  }

  await sendMessage(
    chatId,
    "Не понял, о чём речь 🤔 Можешь переформулировать? Например: «Позвонить маме завтра в 12:00, напомни за 30 минут»."
  );
}


