'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { CustomerAppointment } from '@/modules/booking/application/customer-portal';
import type { PublicPortalCatalog } from '@/modules/core';

const statuses: Record<string, string> = {
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  checked_in: 'En recepción',
  in_service: 'En servicio',
  completed: 'Completada',
  cancelled: 'Cancelada',
  no_show: 'No asistió',
};
async function api<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(
    url,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
        }
      : { cache: 'no-store' },
  );
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const code = (payload?.error?.code || '') as string;
    throw new Error(
      res.status === 401
        ? 'UNAUTHORIZED'
        : res.status === 503
          ? 'El servicio de correo no está disponible. Consulta con la barbería.'
          : res.status === 400
            ? 'Revisa los datos. La contraseña debe tener al menos 10 caracteres y no ser común ni repetitiva.'
            : res.status === 429
              ? 'Demasiados intentos. Intenta más tarde.'
              : code === 'RULE_VIOLATION'
                ? 'La cita ya no admite esta operación. Consulta con recepción.'
                : 'No se pudo completar la operación. Intenta de nuevo.',
    );
  }
  return (await res.json()).data as T;
}
const message = (e: unknown) =>
  e instanceof Error ? e.message : 'No se pudo completar la operación.';
export function VerifiedCustomerPortal({ slug, name }: { slug: string; name: string }) {
  const endpoint = '/api/v1/public/' + encodeURIComponent(slug) + '/customer';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verification, setVerification] = useState('');
  const [mode, setMode] = useState<'login' | 'request' | 'verify'>('login');
  const [history, setHistory] = useState<CustomerAppointment[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [checkin, setCheckin] = useState('');
  const [cancelId, setCancelId] = useState('');
  const [reviewId, setReviewId] = useState('');
  const [rating, setRating] = useState('');
  const [comment, setComment] = useState('');
  const refresh = useCallback(async () => {
    setHistory(await api<CustomerAppointment[]>(endpoint));
  }, [endpoint]);
  useEffect(() => {
    refresh()
      .catch((e) => {
        if (message(e) !== 'UNAUTHORIZED') setError(message(e));
      })
      .finally(() => setBusy(false));
  }, [refresh]);
  async function execute(
    action: () => Promise<void>,
    authError = 'Tu sesión caducó. Inicia sesión de nuevo.',
  ) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (e) {
      if (message(e) === 'UNAUTHORIZED') {
        setHistory(null);
        setCheckin('');
        setError(authError);
      } else setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="bt-shell bt-stack bt-mvp" id="main-content">
      <header className="bt-card bt-stack">
        <span className="bt-label">{name}</span>
        <h1>Mis citas</h1>
        <Link className="bt-btn bt-btn-secondary" href={'/book/' + encodeURIComponent(slug)}>
          Reservar una cita
        </Link>
      </header>
      {error && (
        <p className="bt-card" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="bt-card" role="status">
          {notice}
        </p>
      )}
      {history === null ? (
        <section className="bt-card bt-stack">
          <h2>
            {mode === 'login'
              ? 'Accede con tu correo'
              : mode === 'request'
                ? 'Crea o recupera tu cuenta'
                : 'Verifica tu correo'}
          </h2>
          {mode === 'request' && (
            <p>
              Te enviaremos un código de un solo uso. Utiliza el correo que proporcionaste al
              reservar.
            </p>
          )}
          {mode === 'verify' && (
            <p>
              Copia el código que recibiste y elige una contraseña segura de al menos 10 caracteres.
            </p>
          )}
          <form
            className="bt-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void execute(
                async () => {
                  if (mode === 'request') {
                    await api(endpoint, { action: 'request', email });
                    setMode('verify');
                    setNotice('Revisa tu correo. El código caduca en 15 minutos.');
                  } else {
                    await api(
                      endpoint,
                      mode === 'login'
                        ? { action: 'login', email, password }
                        : { action: 'verify', token: verification.trim(), password },
                    );
                    setPassword('');
                    setVerification('');
                    setMode('login');
                    await refresh();
                  }
                },
                mode === 'verify'
                  ? 'Código inválido, vencido o usado. Solicita uno nuevo.'
                  : 'Correo o contraseña incorrectos.',
              );
            }}
          >
            {mode !== 'verify' && (
              <label className="bt-field">
                <span className="bt-label">Correo electrónico</span>
                <input
                  className="bt-input"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  maxLength={254}
                />
              </label>
            )}
            {mode === 'verify' && (
              <label className="bt-field">
                <span className="bt-label">Código de verificación</span>
                <input
                  className="bt-input"
                  value={verification}
                  type="password"
                  required
                  autoComplete="one-time-code"
                  minLength={43}
                  maxLength={43}
                  onChange={(e) => setVerification(e.target.value)}
                />
              </label>
            )}
            {mode !== 'request' && (
              <label className="bt-field">
                <span className="bt-label">Contraseña</span>
                <input
                  className="bt-input"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  minLength={mode === 'verify' ? 10 : 1}
                  maxLength={128}
                />
              </label>
            )}
            <button className="bt-btn bt-btn-primary" disabled={busy}>
              {mode === 'login'
                ? 'Iniciar sesión'
                : mode === 'request'
                  ? 'Enviar código de acceso'
                  : 'Verificar y guardar contraseña'}
            </button>
          </form>
          <button
            className="bt-btn"
            disabled={busy}
            onClick={() => {
              setMode(mode === 'login' ? 'request' : 'login');
              setPassword('');
              setVerification('');
              setError('');
              setNotice('');
            }}
          >
            {mode === 'login' ? 'Crear cuenta o recuperar contraseña' : 'Volver a iniciar sesión'}
          </button>
          {mode === 'verify' && (
            <button
              className="bt-btn"
              disabled={busy}
              onClick={() => {
                setMode('request');
                setPassword('');
                setVerification('');
                setError('');
                setNotice('');
              }}
            >
              Solicitar otro código
            </button>
          )}
        </section>
      ) : (
        <>
          <div className="bt-row">
            <button
              className="bt-btn"
              disabled={busy}
              onClick={() =>
                void execute(async () => {
                  setCheckin('');
                  await refresh();
                })
              }
            >
              Actualizar citas
            </button>
            <button
              className="bt-btn"
              disabled={busy}
              onClick={() =>
                void execute(async () => {
                  await api(endpoint, { action: 'logout' });
                  setHistory(null);
                  setCheckin('');
                  setCancelId('');
                })
              }
            >
              Cerrar sesión
            </button>
          </div>
          {checkin && (
            <section className="bt-card bt-stack">
              <h2>Código de llegada</h2>
              <p>Válido por 5 minutos y de un solo uso. Pégalo en el kiosco de la sucursal.</p>
              <code style={{ overflowWrap: 'anywhere' }}>{checkin}</code>
              <button className="bt-btn" onClick={() => setCheckin('')}>
                Ocultar código
              </button>
            </section>
          )}
          {history.length === 0 ? (
            <p className="bt-card">
              No hay citas asociadas a este correo. Si ya reservaste, consulta con la barbería.
            </p>
          ) : (
            <>
              <h2>Historial (hasta 100 citas)</h2>
              {history.map((a) => (
                <article className="bt-card bt-stack" key={a.id}>
                  <div className="bt-row">
                    <h3>{a.services.join(' · ') || 'Cita'}</h3>
                    <strong>{statuses[a.status] || a.status}</strong>
                  </div>
                  <p>
                    {new Date(a.startAt).toLocaleString('es-MX', {
                      timeZone: a.timeZone,
                      dateStyle: 'long',
                      timeStyle: 'short',
                    })}{' '}
                    · {a.branch}
                  </p>
                  <span className="bt-label">Folio {a.folio}</span>
                  {a.canReview &&
                    (reviewId === a.id ? (
                      <form
                        className="bt-stack"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void execute(async () => {
                            await api(endpoint, {
                              action: 'review',
                              appointmentId: a.id,
                              rating: Number(rating),
                              comment,
                            });
                            setReviewId('');
                            setRating('');
                            setComment('');
                            await refresh();
                            setNotice('Gracias por compartir tu experiencia.');
                          });
                        }}
                      >
                        <label className="bt-field">
                          ¿Cómo fue tu visita?
                          <select
                            className="bt-select"
                            required
                            value={rating}
                            onChange={(e) => setRating(e.target.value)}
                          >
                            <option value="">Selecciona</option>
                            {[5, 4, 3, 2, 1].map((n) => (
                              <option key={n} value={n}>
                                {n}/5
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="bt-field">
                          Comentario opcional
                          <textarea
                            className="bt-input"
                            rows={3}
                            maxLength={1000}
                            value={comment}
                            onChange={(e) => setComment(e.target.value)}
                          />
                        </label>
                        <p>Tu opinión es privada y la podrá consultar la barbería.</p>
                        <button className="bt-btn bt-btn-primary" disabled={busy || !rating}>
                          Enviar opinión
                        </button>
                        <button type="button" className="bt-btn" onClick={() => setReviewId('')}>
                          Cerrar
                        </button>
                      </form>
                    ) : (
                      <button
                        className="bt-btn"
                        disabled={busy}
                        onClick={() => {
                          setReviewId(a.id);
                          setRating('');
                          setComment('');
                        }}
                      >
                        Calificar mi visita
                      </button>
                    ))}
                  {a.canCheckIn && (
                    <button
                      className="bt-btn bt-btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void execute(async () => {
                          setCheckin(
                            (
                              await api<{ token: string }>(endpoint, {
                                action: 'checkin',
                                appointmentId: a.id,
                              })
                            ).token,
                          );
                        })
                      }
                    >
                      Generar código de llegada
                    </button>
                  )}
                  {a.canCancel &&
                    (cancelId === a.id ? (
                      <div className="bt-stack">
                        <p>¿Confirmas que deseas cancelar esta cita?</p>
                        <button
                          className="bt-btn"
                          disabled={busy}
                          onClick={() =>
                            void execute(async () => {
                              await api(endpoint, { action: 'cancel', appointmentId: a.id });
                              setCancelId('');
                              setCheckin('');
                              await refresh();
                              setNotice('Cita cancelada.');
                            })
                          }
                        >
                          Sí, cancelar cita
                        </button>
                        <button className="bt-btn" disabled={busy} onClick={() => setCancelId('')}>
                          Conservar cita
                        </button>
                      </div>
                    ) : (
                      <button className="bt-btn" disabled={busy} onClick={() => setCancelId(a.id)}>
                        Cancelar cita
                      </button>
                    ))}
                  {a.status === 'confirmed' && !a.canCancel && (
                    <p>Para cancelar esta cita, contacta a recepción.</p>
                  )}
                </article>
              ))}
            </>
          )}
        </>
      )}
      {busy && <p role="status">Procesando…</p>}
    </main>
  );
}
export function CustomerCheckin({ catalog }: { catalog: PublicPortalCatalog }) {
  const [branch, setBranch] = useState(catalog.branches[0]?.id || '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  return (
    <section className="bt-card bt-shell bt-stack" aria-label="Registro de llegada">
      <h1>Registra tu llegada</h1>
      <p>
        Genera tu código en Mis citas desde tu teléfono. Puedes registrarte desde 30 minutos antes
        de la cita hasta su hora de finalización.
      </p>
      <form
        className="bt-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setStatus('');
          setError('');
          try {
            const result = await api<{ folio: string }>(
              '/api/v1/public/' + encodeURIComponent(catalog.tenantSlug) + '/check-in',
              { branchId: branch, token: token.trim() },
            );
            setStatus('Llegada registrada. Folio ' + result.folio + '. Espera tu turno.');
            setToken('');
          } catch (e) {
            setError(
              message(e) === 'UNAUTHORIZED' ? 'Código inválido, vencido o utilizado.' : message(e),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="bt-field">
          <span className="bt-label">Sucursal</span>
          <select
            className="bt-input"
            value={branch}
            onChange={(e) => {
              setBranch(e.target.value);
              setStatus('');
              setError('');
            }}
          >
            {catalog.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="bt-field">
          <span className="bt-label">Código de llegada</span>
          <input
            className="bt-input"
            type="password"
            required
            autoComplete="off"
            spellCheck={false}
            value={token}
            minLength={43}
            maxLength={43}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        <button className="bt-btn bt-btn-primary" disabled={busy || !branch}>
          Registrar llegada
        </button>
      </form>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
