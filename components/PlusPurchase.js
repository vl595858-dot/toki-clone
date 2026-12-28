import { useEffect, useState } from 'react';

async function request(action, email) {
  const response = await fetch('/api/plus/purchase', action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, email }),
  } : { cache: 'no-store' });
  if (!response.ok) throw new Error('Заказ недоступен');
  return response.json();
}

export default function PlusPurchase({ mode, price, privacyUrl }) {
  const [order, setOrder] = useState(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = order?.status;
  const test = mode === 'test';

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const result = await request();
        if (active) setOrder(result);
      } catch {
        if (active) setError('Не удалось проверить заказ. Обновите страницу.');
      }
    }
    refresh();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!['unlinked', 'payment_pending'].includes(status)) return;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const result = await request();
        if (active) setOrder(result);
      } catch {
        if (active) setError('Не удалось проверить заказ. Попробуйте ещё раз.');
      }
    }, 3500);
    return () => { active = false; clearInterval(timer); };
  }, [status]);

  async function submit(action) {
    setBusy(true);
    setError('');
    try {
      const result = await request(action, action === 'checkout' ? email.trim() || undefined : undefined);
      if (result.paymentUrl) {
        window.location.assign(result.paymentUrl);
      } else {
        setOrder(await request());
      }
    } catch {
      setError('Не удалось обработать заказ. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="purchase">
      {test && <p>Тестовая оплата. Используйте тестовую карту ЮKassa.</p>}
      {!order && !error && <p role="status">Проверяем заказ…</p>}
      {status === 'expired' && <p>Время подтверждения истекло.</p>}
      {status === 'canceled' && <p>ЮKassa отменила платёж.</p>}
      {status === 'refunded' && <p>ЮKassa подтвердила возврат платежа.</p>}
      {status === 'succeeded' && <p role="status">{order.accessUntil
        ? `Плюс активен до ${new Date(order.accessUntil).toLocaleDateString('ru-RU', { timeZone: 'Asia/Yekaterinburg' })}.`
        : 'Оплата подтверждена.'}</p>}
      {['new', 'expired', 'canceled', 'refunded', 'succeeded'].includes(status) && (
        <button type="button" disabled={busy} onClick={() => submit('start')}>Оформить Плюс</button>
      )}
      {status === 'unlinked' && (
        <p><a href={order.telegramUrl} target="_blank" rel="noreferrer">Подтвердить аккаунт в Telegram</a>. Затем вернитесь на эту страницу.</p>
      )}
      {status === 'linked' && (
        <form onSubmit={event => { event.preventDefault(); submit('checkout'); }}>
          <label htmlFor="plus-receipt-email">Электронная почта для чека</label>
          <input id="plus-receipt-email" type="email" autoComplete="email" maxLength={254}
            required value={email} onChange={event => setEmail(event.target.value)} />
          <p>Нажимая «Оплатить», вы принимаете <a href="#terms-title">условия оферты</a>.</p>
          {privacyUrl && <p><a href={privacyUrl} target="_blank" rel="noreferrer">Политика обработки персональных данных</a></p>}
          <button type="submit" disabled={busy}>Оплатить {price} ₽ через ЮKassa</button>
        </form>
      )}
      {status === 'payment_pending' && <>
        <p role="status">Ждём подтверждения платежа.</p>
        <button type="button" disabled={busy} onClick={() => submit('checkout')}>Проверить или продолжить оплату</button>
      </>}
      {error && <p role="alert">{error}</p>}
      <style jsx>{`
        .purchase, form { display: grid; gap: .65rem; }
        label { display: block; font-weight: 600; }
        input { width: 100%; padding: .65rem; font: inherit; border: 1px solid #8997ae; border-radius: .5rem; }
        p { margin: 0; }
        a { color: #183eaf; }
        button { font: inherit; font-weight: 700; color: #fff; background: #244dcc; border: 0; border-radius: .8rem; padding: .65rem .9rem; cursor: pointer; }
        button:disabled { opacity: .65; cursor: wait; }
      `}</style>
    </div>
  );
}
