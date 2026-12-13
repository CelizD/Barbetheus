'use client';
import { useState, useRef, type FormEvent, type CSSProperties } from 'react';
type Service = {
  id: string;
  name: string;
  durationMinutes: number;
  priceMinor: number;
  currency: string;
  branchIds: readonly string[];
};
type Quote = {
  depositMinor: number;
  serviceTotalMinor: number;
  currency: 'MXN' | 'USD';
  freeCancelHours: number;
  noShowForfeit: boolean;
  testMode: true;
};
type Slot = {
  resourceId: string;
  resourceName: string;
  startAt: string;
  endAt: string;
  slotToken: string;
  depositQuote?: Quote;
};
type Result = { id: string; status: string; startAt: string; endAt: string };
export function MvpPublicBooking({
  slug,
  name,
  policy,
  timeZone,
  services,
  branchId,
  kiosk = false,
  branding,
}: {
  slug: string;
  name: string;
  policy: string;
  timeZone: string;
  services: readonly Service[];
  branchId?: string;
  kiosk?: boolean;
  branding?: { tagline: string; accentHex: string; logoUrl: string | null };
}) {
  const [service, setService] = useState('');
  const [date, setDate] = useState('');
  const [barber, setBarber] = useState('');
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const key = useRef<{ payload: string; id: string } | null>(null);
  const format = (value: string) =>
    new Intl.DateTimeFormat('es-MX', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(value),
    );
  const quote = slots.find((slot) => slot.slotToken === selected)?.depositQuote;
  const money = (value: number, currency: string) =>
    new Intl.NumberFormat('es-MX', { style: 'currency', currency }).format(value / 100);
  const endpoint = '/api/v1/public/' + encodeURIComponent(slug);
  function reset() {
    setSlots([]);
    setSelected('');
    setBarber('');
    setSearched(false);
    key.current = null;
  }
  async function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    reset();
    try {
      const r = await fetch(
        endpoint +
          '/availability?' +
          new URLSearchParams({ serviceId: service, date, ...(branchId ? { branchId } : {}) }),
        { cache: 'no-store' },
      );
      const json = await r.json();
      if (!r.ok) throw new Error(json.error?.message ?? 'No hay disponibilidad.');
      setSlots(json.data.slots);
      setSearched(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No fue posible consultar.');
    } finally {
      setBusy(false);
    }
  }
  async function reserve(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const acceptedDeposit = quote
        ? {
            depositMinor: quote.depositMinor,
            serviceTotalMinor: quote.serviceTotalMinor,
            currency: quote.currency,
            freeCancelHours: quote.freeCancelHours,
            noShowForfeit: quote.noShowForfeit,
          }
        : undefined;
      if (quote && data.get('acceptDeposit') !== 'on')
        throw new Error('Acepta las condiciones del anticipo.');
      const payload = JSON.stringify({
        ...(acceptedDeposit ? { acceptedDeposit } : {}),
        slotToken: selected,
        customerName: data.get('name'),
        customerPhone: data.get('phone'),
        customerEmail: data.get('email'),
        notifyEmail: data.get('notify') === 'on',
      });
      if (!key.current || key.current.payload !== payload)
        key.current = { payload, id: crypto.randomUUID() };
      const r = await fetch(endpoint + '/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key.current.id },
        body: payload,
      });
      const json = await r.json();
      if (!r.ok) {
        if (r.status === 409) reset();
        throw new Error(
          r.status === 409
            ? 'El horario ya no está disponible. Consulta nuevamente.'
            : (json.error?.message ?? 'No fue posible reservar.'),
        );
      }
      if (json.data?.status === 'pending' && quote && json.data.testMode === true) {
        const url = new URL(json.data.checkoutUrl);
        if (url.origin !== 'https://checkout.stripe.com' || url.username || url.password)
          throw new Error('No se recibió un enlace de pago válido.');
        window.location.assign(url.href);
        return;
      }
      if (json.data?.status !== 'confirmed' || typeof json.data?.id !== 'string')
        throw new Error('No se recibió una confirmación de la cita. Consulta con recepción.');
      setResult(json.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No fue posible reservar.');
    } finally {
      setBusy(false);
    }
  }
  const barbers = [...new Map(slots.map((s) => [s.resourceId, s.resourceName])).entries()];
  if (result)
    return (
      <main
        id="main-content"
        className="bt-shell bt-stack bt-mvp bt-booking-branded"
        style={
          branding ? ({ '--bt-booking-accent': branding.accentHex } as CSSProperties) : undefined
        }
      >
        <h1>¡Cita confirmada!</h1>
        <p>
          {name} · {format(result.startAt)}
        </p>
        <p>Folio: {result.id}</p>
        <p>
          {branchId
            ? 'Guarda este folio. Paga el servicio en la barbería.'
            : 'Guarda esta confirmación. Si solicitaste correo, se enviará mediante el servicio de notificaciones.'}
        </p>
        {kiosk && (
          <button
            className="bt-btn bt-btn-primary"
            type="button"
            onClick={() => {
              setResult(null);
              setService('');
              setDate('');
              reset();
            }}
          >
            Nueva reserva
          </button>
        )}
      </main>
    );
  return (
    <main
      id="main-content"
      className="bt-shell bt-stack bt-mvp bt-booking-branded"
      style={
        branding ? ({ '--bt-booking-accent': branding.accentHex } as CSSProperties) : undefined
      }
    >
      <header
        className="bt-card bt-stack bt-growth-preview"
        style={branding ? { borderTopColor: branding.accentHex } : undefined}
      >
        {branding?.logoUrl?.startsWith('https://') && (
          // eslint-disable-next-line @next/next/no-img-element -- validated public HTTPS logo; no server-side fetch
          <img
            src={branding.logoUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="bt-booking-logo"
          />
        )}
        <h1>
          {kiosk ? 'Autoservicio · ' : 'Reserva en '}
          {name}
        </h1>
        {branding?.tagline && <p>{branding.tagline}</p>}
      </header>
      {branchId && !searched && <p>La forma de pago se muestra al consultar los horarios.</p>}
      {branchId && searched && !slots.some((slot) => slot.depositQuote) && slots.length > 0 && (
        <p>Pago en la barbería. No se cobra anticipo en línea.</p>
      )}
      <p>Sin crear cuenta. Horario de {timeZone}.</p>
      {error && <p role="alert">{error}</p>}
      <form className="bt-card bt-stack" onSubmit={(e) => void search(e)}>
        <fieldset disabled={busy}>
          <legend>1. Servicio y fecha</legend>
          <label>
            Servicio{' '}
            <select
              required
              value={service}
              onChange={(e) => {
                setService(e.target.value);
                reset();
              }}
            >
              <option value="">Seleccionar servicio</option>
              {services.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name} · {s.durationMinutes} min ·{' '}
                  {new Intl.NumberFormat('es-MX', {
                    style: 'currency',
                    currency: s.currency,
                  }).format(s.priceMinor / 100)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fecha{' '}
            <input
              type="date"
              required
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                reset();
              }}
            />
          </label>
          <button type="submit">Consultar horarios</button>
        </fieldset>
      </form>
      {searched && (
        <section className="bt-card bt-stack">
          <h2>2. Barbero y hora</h2>
          <label>
            Barbero{' '}
            <select
              disabled={busy}
              value={barber}
              onChange={(e) => {
                setBarber(e.target.value);
                setSelected('');
              }}
            >
              <option value="">Cualquiera disponible</option>
              {barbers.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {slots.length === 0 ? (
            <p>No hay horarios para esta fecha.</p>
          ) : (
            <fieldset disabled={busy}>
              <legend>Horarios disponibles</legend>
              {slots
                .filter((s) => !barber || s.resourceId === barber)
                .map((s) => (
                  <label key={s.slotToken}>
                    <input
                      type="radio"
                      name="slot"
                      checked={selected === s.slotToken}
                      onChange={() => setSelected(s.slotToken)}
                    />
                    {format(s.startAt)} · {s.resourceName}
                  </label>
                ))}
            </fieldset>
          )}
        </section>
      )}
      {selected && (
        <form className="bt-card bt-stack" onSubmit={(e) => void reserve(e)}>
          <fieldset disabled={busy}>
            <legend>3. Tus datos</legend>
            <label>
              Nombre{' '}
              <input name="name" required minLength={2} maxLength={120} autoComplete="name" />
            </label>
            <label>
              Teléfono <input name="phone" type="tel" required autoComplete="tel" />
            </label>
            <label>
              Correo <input name="email" type="email" required autoComplete="email" />
            </label>
            {!branchId && (
              <label>
                <input type="checkbox" name="notify" defaultChecked /> Recibir confirmación y
                recordatorios de esta cita por correo.
              </label>
            )}
            <p>{policy}</p>
            <p>Los datos se usarán para gestionar esta reserva; no se autoriza marketing.</p>
            {quote && (
              <section className="bt-card bt-stack" key={selected}>
                <h3>Anticipo · Stripe en modo de prueba</h3>
                <p>
                  Total: <strong>{money(quote.serviceTotalMinor, quote.currency)}</strong>
                </p>
                <p>
                  Anticipo: <strong>{money(quote.depositMinor, quote.currency)}</strong> · Saldo en
                  la barbería: {money(quote.serviceTotalMinor - quote.depositMinor, quote.currency)}
                </p>
                <p>
                  Prueba sin dinero real. Tu cita se confirma únicamente después de verificar el
                  pago. Si necesitas cancelar, contacta con la barbería; no hay devoluciones
                  automáticas.
                </p>
                <label>
                  <input type="checkbox" name="acceptDeposit" required /> Acepto el importe y las
                  condiciones de esta prueba.
                </label>
              </section>
            )}
            <button type="submit">
              {quote ? 'Continuar a Stripe (prueba)' : 'Confirmar reserva'}
            </button>
          </fieldset>
        </form>
      )}
      {busy && <p role="status">Procesando…</p>}
    </main>
  );
}
