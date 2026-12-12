'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mvpApi } from '@/ui/auth/mvp-api';
import { formatMinorExact, parseMinorDecimal, type CurrencyCode } from '@/shared/kernel/money';

type Session = {
  id: string;
  status: string;
  currency: CurrencyCode;
  businessDate: string;
  openingFloatMinor: string;
  expectedCashMinor: string | null;
  countedCashMinor: string | null;
  differenceMinor: string | null;
  version: number;
};
type Candidate = {
  id: string;
  customerName: string;
  startAt: string;
  version: number;
  serviceName: string;
  resourceName: string;
  totalMinor: string;
  currency: CurrencyCode;
  hasEmail: boolean;
  paid: boolean;
};
type Payment = { method: string; serviceMinor: string; tipMinor: string; count: number };
type Dashboard = {
  businessDate: string;
  timeZone: string;
  currency: CurrencyCode;
  role: string;
  active: Session | null;
  sessions: Session[];
  payments: Payment[];
  candidates: Candidate[];
  selected: Candidate | null;
  selectedTicket: Ticket | null;
  expectedOpenCashMinor: string | null;
};
type Ticket = {
  saleId: string;
  appointmentId: string;
  currency: CurrencyCode;
  totalMinor: number | string;
  tipMinor: number | string;
  collectedMinor: number | string;
  method: string;
  receiptQueued: boolean;
};
const methods: Record<string, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta externa',
  card_tokenized: 'Tarjeta externa',
  transfer: 'Transferencia',
};
export function MvpCash({ initialAppointmentId }: { initialAppointmentId: string }) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tip, setTip] = useState('0');
  const [method, setMethod] = useState<'cash' | 'card' | 'transfer'>('cash');
  const [receipt, setReceipt] = useState(false);
  const key = useRef<{ payload: string; id: string } | null>(null);
  const query = initialAppointmentId
    ? '?appointmentId=' + encodeURIComponent(initialAppointmentId)
    : '';
  useEffect(() => {
    const abort = new AbortController();
    mvpApi<Dashboard>('mvp/cash' + query, { signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) {
          setData(value);
          setSelected(value.selected);
          setTicket(value.selectedTicket);
        }
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, [query]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo realizar la operación.');
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    const value = await mvpApi<Dashboard>('mvp/cash');
    setData(value);
    setSelected((current) =>
      current ? (value.candidates.find((c) => c.id === current.id) ?? null) : null,
    );
  }
  async function mutate<T>(route: string, payload: unknown) {
    const serialized = route + ':' + JSON.stringify(payload);
    const prior = key.current;
    const id = prior && prior.payload === serialized ? prior.id : crypto.randomUUID();
    key.current = { id, payload: serialized };
    const result = await mvpApi<T>(route, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'Idempotency-Key': id },
    });
    return result;
  }
  function amount(value: FormDataEntryValue | null) {
    const parsed = parseMinorDecimal(String(value ?? ''));
    if (parsed === null) throw new Error('Ingresa un importe válido con hasta dos decimales.');
    return parsed;
  }
  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await run(async () => {
      await mutate('mvp/cash/open', { openingFloatMinor: amount(form.get('opening')) });
      await reload();
      key.current = null;
      setNotice('Caja abierta.');
    });
  }
  async function close(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data?.active) return;
    const session = data.active;
    const form = new FormData(event.currentTarget);
    await run(async () => {
      await mutate('mvp/cash/close', {
        sessionId: session.id,
        expectedVersion: session.version,
        countedCashMinor: amount(form.get('counted')),
        reason: String(form.get('reason') ?? '').trim(),
      });
      await reload();
      key.current = null;
      setNotice('Caja cerrada. No se puede reabrir.');
    });
  }
  async function checkout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data?.active || !selected) return;
    const session = data.active;
    const appointment = selected;
    const form = new FormData(event.currentTarget);
    if (form.get('received') !== 'on') return;
    await run(async () => {
      const value = await mutate<Ticket>('mvp/cash/checkout', {
        appointmentId: appointment.id,
        expectedAppointmentVersion: appointment.version,
        cashSessionId: session.id,
        expectedTotalMinor: Number(appointment.totalMinor),
        method,
        tipMinor: amount(tip),
        emailReceipt: receipt,
      });
      setTicket(value);
      setSelected(null);
      setTip('0');
      setReceipt(false);
      await reload();
      key.current = null;
      setNotice('Cobro registrado.');
    });
  }
  const active = data?.active;
  const canCharge = Boolean(
    data &&
      active &&
      active.status === 'open' &&
      active.businessDate === data.businessDate &&
      active.currency === data.currency,
  );
  const format = (value: string | number, currency: CurrencyCode = data?.currency ?? 'MXN') =>
    formatMinorExact(value, currency);
  const estimated = data?.expectedOpenCashMinor ?? null;
  const tipMinor = parseMinorDecimal(tip);
  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <h1>Caja y cobros</h1>
      <Link href={data?.role === 'receptionist' ? '/reception' : '/admin'}>Volver a agenda</Link>
      <p>Registra pagos ya recibidos. No procesa dinero ni captura números de tarjeta.</p>
      {busy && <p role="status">Cargando…</p>}
      {error && (
        <p role="alert">
          {error} Si falta configurar una comisión, solicita al dueño que la establezca.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {data && (
        <>
          <section className="bt-card bt-stack">
            <h2>Caja diaria — {data.businessDate}</h2>
            <p>
              {data.timeZone} · {data.currency}
            </p>
            {!active && (
              <form onSubmit={open}>
                <label>
                  Fondo inicial ({data.currency}){' '}
                  <input name="opening" type="text" inputMode="decimal" defaultValue="0" required />
                </label>
                <button type="submit" disabled={busy}>
                  Abrir caja
                </button>
              </form>
            )}
            {active && (
              <>
                <p>
                  Sesión: {active.businessDate} · {active.status === 'open' ? 'Abierta' : 'Cerrada'}
                </p>
                <p>Fondo: {format(active.openingFloatMinor, active.currency)}</p>
                {active.status === 'open' && !canCharge && (
                  <p role="alert">
                    Cierra la sesión del día anterior o de otra moneda antes de cobrar.
                  </p>
                )}
                <ul>
                  {data.payments.map((p) => (
                    <li key={p.method}>
                      {methods[p.method] ?? p.method}: {format(p.serviceMinor, active.currency)} ·
                      Propinas {format(p.tipMinor, active.currency)} · {p.count} cobros
                    </li>
                  ))}
                </ul>
                {estimated !== null && (
                  <p>Efectivo esperado: {format(estimated.toString(), active.currency)}</p>
                )}
                {active.status === 'closed' && (
                  <p>
                    Esperado {format(active.expectedCashMinor ?? '0', active.currency)} · Contado{' '}
                    {format(active.countedCashMinor ?? '0', active.currency)} · Diferencia{' '}
                    {format(active.differenceMinor ?? '0', active.currency)}
                  </p>
                )}
                {active.status === 'open' && data.role === 'owner' && (
                  <form onSubmit={close} className="bt-stack">
                    <label>
                      Efectivo contado ({active.currency}){' '}
                      <input name="counted" inputMode="decimal" required />
                    </label>
                    <label>
                      Motivo si existe diferencia <input name="reason" maxLength={240} />
                    </label>
                    <button type="submit" disabled={busy}>
                      Cerrar caja definitivamente
                    </button>
                  </form>
                )}
                {active.status === 'open' && data.role === 'receptionist' && (
                  <p>El dueño autoriza el cierre diario.</p>
                )}
              </>
            )}
            <h3>Cierres recientes</h3>
            {data.sessions.filter((s) => s.status === 'closed').length === 0 ? (
              <p>Sin cierres.</p>
            ) : (
              <ul>
                {data.sessions
                  .filter((s) => s.status === 'closed')
                  .map((s) => (
                    <li key={s.id}>
                      {s.businessDate} · Contado {format(s.countedCashMinor ?? '0', s.currency)} ·
                      Diferencia {format(s.differenceMinor ?? '0', s.currency)}
                    </li>
                  ))}
              </ul>
            )}
          </section>
          <section className="bt-card bt-stack">
            <h2>Citas completadas por cobrar</h2>
            {!data.candidates.length && <p>Sin citas pendientes de cobro.</p>}
            <ul>
              {data.candidates.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setSelected(c);
                      setReceipt(false);
                      setTip('0');
                      setTicket(null);
                      key.current = null;
                    }}
                  >
                    {c.customerName} · {c.serviceName} · {format(c.totalMinor, c.currency)}
                  </button>
                </li>
              ))}
            </ul>
            {selected && (
              <>
                <h3>
                  {selected.customerName} — {selected.serviceName}
                </h3>
                <p>
                  Barbero: {selected.resourceName} · Precio de la cita:{' '}
                  {format(selected.totalMinor, selected.currency)}
                </p>
                {selected.paid ? (
                  <p>Ya existe una venta para esta cita; no se permite otro cobro.</p>
                ) : (
                  <form className="bt-stack" onSubmit={checkout}>
                    <label>
                      Método{' '}
                      <select
                        value={method}
                        onChange={(e) => setMethod(e.target.value as 'cash' | 'card' | 'transfer')}
                      >
                        <option value="cash">Efectivo</option>
                        <option value="card">Tarjeta externa</option>
                        <option value="transfer">Transferencia</option>
                      </select>
                    </label>
                    <label>
                      Propina opcional ({selected.currency}){' '}
                      <input
                        value={tip}
                        onChange={(e) => setTip(e.target.value)}
                        inputMode="decimal"
                        required
                      />
                    </label>
                    {tipMinor !== null && (
                      <p>
                        Total a registrar:{' '}
                        {format(
                          (BigInt(selected.totalMinor) + BigInt(tipMinor)).toString(),
                          selected.currency,
                        )}
                      </p>
                    )}
                    <label>
                      <input
                        type="checkbox"
                        checked={receipt}
                        disabled={!selected.hasEmail}
                        onChange={(e) => setReceipt(e.target.checked)}
                      />{' '}
                      El cliente solicitó enviar recibo al correo actual de su ficha
                    </label>
                    {!selected.hasEmail && (
                      <p>Esta cita no tiene un correo de cliente disponible.</p>
                    )}
                    <label>
                      <input type="checkbox" name="received" required /> Confirmo que el pago ya fue
                      recibido.
                    </label>
                    <button
                      type="submit"
                      disabled={
                        !canCharge ||
                        busy ||
                        tipMinor === null ||
                        BigInt(selected.totalMinor) <= 0n ||
                        selected.currency !== data.currency
                      }
                    >
                      Registrar cobro único
                    </button>
                  </form>
                )}
              </>
            )}
          </section>
          {ticket && (
            <section className="bt-card bt-stack">
              <h2>Recibo no fiscal</h2>
              <p>Folio: {ticket.saleId}</p>
              <p>
                Servicio {format(ticket.totalMinor, ticket.currency)} · Propina{' '}
                {format(ticket.tipMinor, ticket.currency)}
              </p>
              <p>
                Total recibido {format(ticket.collectedMinor, ticket.currency)} ·{' '}
                {methods[ticket.method]}
              </p>
              <p>
                {ticket.receiptQueued
                  ? 'Recibo solicitado por correo; la entrega depende del servicio de mensajería.'
                  : 'Recibo no solicitado por correo.'}
              </p>
            </section>
          )}
        </>
      )}
    </main>
  );
}
