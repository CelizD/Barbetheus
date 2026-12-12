'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';
import { formatMinorExact, parseMinorDecimal, type CurrencyCode } from '@/shared/kernel/money';

type Rate = {
  resourceId: string;
  barber: string;
  rateBps: number | null;
  currency: CurrencyCode | null;
  version: number;
};
type Total = {
  resourceId: string;
  barber: string;
  currency: CurrencyCode;
  serviceMinor: string;
  commissionMinor: string;
  tipMinor: string;
  salesCount: number;
};
type View = {
  month: string;
  timeZone: string;
  currency: CurrencyCode;
  role: string;
  totals: Total[];
  rates: Rate[];
};

export function MvpCommissions() {
  const [data, setData] = useState<View | null>(null);
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<Rate | null>(null);
  const [rate, setRate] = useState('');
  const key = useRef<{ serialized: string; id: string } | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    setBusy(true);
    setError('');
    mvpApi<View>('mvp/commissions' + (month ? '?month=' + encodeURIComponent(month) : ''), {
      signal: abort.signal,
    })
      .then((value) => {
        if (!abort.signal.aborted) setData(value);
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) {
          setError(e.message);
          setData(null);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [month]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !data) return;
    const bps = parseMinorDecimal(rate);
    if (bps === null || bps > 10000) {
      setError('Ingresa un porcentaje de 0 a 100 con hasta dos decimales.');
      return;
    }
    const payload = {
      resourceId: editing.resourceId,
      rateBps: bps,
      expectedVersion: editing.version,
    };
    const serialized = JSON.stringify(payload);
    const previous = key.current;
    const id = previous && previous.serialized === serialized ? previous.id : crypto.randomUUID();
    key.current = { serialized, id };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await mvpApi('mvp/commissions', {
        method: 'PUT',
        body: serialized,
        headers: { 'Idempotency-Key': id },
      });
      setData(await mvpApi<View>('mvp/commissions?month=' + data.month));
      key.current = null;
      setEditing(null);
      setNotice('Nueva tasa guardada; solo aplica a cobros posteriores.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }
  const format = (value: string, currency: CurrencyCode) => formatMinorExact(value, currency);
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <h1>{data?.role === 'barber' ? 'Mis comisiones' : 'Comisiones por barbero'}</h1>
      <Link href={data?.role === 'barber' ? '/barber' : '/admin'}>Volver a agenda</Link>
      <p>
        Estimación de comisiones por servicios cobrados. No es nómina ni confirma una liquidación.
        Las propinas se muestran separadas.
      </p>
      {busy && <p role="status">Cargando…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && (
        <>
          <label>
            Mes{' '}
            <input
              type="month"
              value={month || data.month}
              min="2000-01"
              max="2100-12"
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) setMonth(e.target.value);
              }}
            />
          </label>
          <section className="bt-card bt-stack">
            <h2>Comisiones estimadas — {data.month}</h2>
            <p>{data.timeZone}</p>
            {!data.totals.length ? (
              <p>No hay comisiones registradas en este mes.</p>
            ) : (
              <ul>
                {data.totals.map((total) => (
                  <li key={total.resourceId + ':' + total.currency}>
                    <strong>{total.barber}</strong>
                    <p>
                      {total.salesCount} servicios · Base{' '}
                      {format(total.serviceMinor, total.currency)} · Comisión{' '}
                      {format(total.commissionMinor, total.currency)} · Propinas{' '}
                      {format(total.tipMinor, total.currency)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {data.role === 'owner' && (
            <section className="bt-card bt-stack">
              <h2>Tasa por barbero</h2>
              <p>
                Define una tasa explícita, incluso 0 %, en {data.currency}. La tasa anterior queda
                congelada en cobros ya registrados.
              </p>
              {!data.rates.length && <p>No hay barberos activos.</p>}
              <ul>
                {data.rates.map((item) => (
                  <li key={item.resourceId}>
                    {item.barber} ·{' '}
                    {item.rateBps === null || item.currency !== data.currency
                      ? 'Sin tasa en moneda actual'
                      : (item.rateBps / 100).toFixed(2) + ' %'}{' '}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditing(item);
                        setRate(item.rateBps === null ? '' : (item.rateBps / 100).toFixed(2));
                        key.current = null;
                      }}
                    >
                      Configurar
                    </button>
                  </li>
                ))}
              </ul>
              {editing && (
                <form onSubmit={save}>
                  <h3>{editing.barber}</h3>
                  <label>
                    Porcentaje{' '}
                    <input
                      value={rate}
                      inputMode="decimal"
                      required
                      onChange={(e) => setRate(e.target.value)}
                    />
                  </label>
                  <button type="submit" disabled={busy}>
                    Guardar tasa
                  </button>
                  <button type="button" disabled={busy} onClick={() => setEditing(null)}>
                    Cancelar
                  </button>
                </form>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
