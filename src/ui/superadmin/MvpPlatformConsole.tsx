'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { clearActiveSession, loadActiveSession } from '@/ui/auth/session-store';

type Shop = {
  tenantId: string;
  name: string;
  slug: string;
  status: string;
  subscriptionStatus: string | null;
  manualValidUntil: string;
};
type Listing = { items: Shop[]; nextOffset: number | null };
type Entry = {
  id: string;
  actorUserId: string;
  action: string;
  outcome: string;
  occurredAt: string;
  requestId: string;
};
const actionLabels: Record<string, string> = {
  'iam.tenant.private_created': 'Alta privada',
  'iam.tenant.invite': 'Enlace de acceso',
  'iam.tenant.set_access': 'Suspensión',
  'iam.tenant.activate': 'Activación o renovación',
};

async function platformRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const context = loadActiveSession();
  if (!context || context.roleCode !== 'volantius_support' || context.bearerToken)
    throw new Error('Inicia sesión como operador Volantius.');
  const headers = new Headers(init?.headers);
  headers.set('X-Tenant-Id', context.tenantId);
  if (init?.body) headers.set('Content-Type', 'application/json');
  const response = await fetch('/api/v1/' + path, { ...init, headers, cache: 'no-store' });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error?.code ?? 'Operación no disponible.');
  return payload.data as T;
}

function dateInput(value: FormDataEntryValue | null) {
  const date = new Date(String(value));
  if (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())
    throw new Error('Selecciona una vigencia futura.');
  return date.toISOString();
}

function planLabel(shop: Shop) {
  if (shop.status !== 'active') return 'Suspendido';
  if (Date.parse(shop.manualValidUntil) <= Date.now() || shop.subscriptionStatus !== 'active')
    return 'Vencido';
  return 'Activo';
}

export function MvpPlatformConsole() {
  const [listing, setListing] = useState<Listing | null>(null);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [audit, setAudit] = useState<{ shop: string; items: Entry[] } | null>(null);
  const [selected, setSelected] = useState<Shop | null>(null);

  async function load(page: number) {
    setListing(null);
    setAudit(null);
    setSelected(null);
    setOffset(page);
    setListing(await platformRequest<Listing>('superadmin/tenants?offset=' + page));
  }
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Operación no disponible.';
      if (
        [
          'UNAUTHORIZED',
          'FORBIDDEN',
          'MFA_REQUIRED',
          'Inicia sesión como operador Volantius.',
        ].includes(message)
      ) {
        setListing(null);
        setSelected(null);
        setAudit(null);
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    platformRequest<Listing>('superadmin/tenants?offset=0', { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setListing(data);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);

  async function action(body: Record<string, unknown>) {
    const result = await platformRequest<{ delivery?: string }>('superadmin/tenants', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setNotice(
      result.delivery === 'failed'
        ? 'Operación guardada, pero el correo no se entregó. Reenvía el enlace.'
        : result.delivery === 'sent'
          ? 'Enlace enviado al propietario.'
          : 'Operación registrada.',
    );
    await load(offset);
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(() =>
      action({
        action: 'create',
        businessName: data.get('businessName'),
        slug: data.get('slug'),
        ownerName: data.get('ownerName'),
        ownerEmail: data.get('ownerEmail'),
        branchName: data.get('branchName'),
        branchCode: 'principal',
        timeZone: data.get('timeZone'),
        currency: data.get('currency'),
        maxStaff: Number(data.get('maxStaff')),
        validUntil: dateInput(data.get('validUntil')),
      }),
    );
  }

  function reauth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    form.reset();
    void run(async () => {
      await platformRequest('iam/reauth', {
        method: 'POST',
        body: JSON.stringify({ password: data.get('password'), totpCode: data.get('totpCode') }),
      });
      setNotice('Identidad verificada. Puedes realizar operaciones administrativas.');
    });
  }

  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <header className="bt-header">
        <div>
          <h1>Volantius · Administración SaaS</h1>
          <p>Contratos manuales y acceso de propietarios.</p>
        </div>
        <div className="bt-row">
          <Link href="/login">Iniciar sesión</Link>
          <Link href="/security">Seguridad MFA</Link>
          {listing && (
            <button
              className="bt-btn"
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await platformRequest('iam/logout', { method: 'POST' });
                  clearActiveSession();
                  setListing(null);
                  setAudit(null);
                  setSelected(null);
                  window.location.replace('/login');
                })
              }
            >
              Cerrar sesión
            </button>
          )}
        </div>
      </header>
      {error && <p role="alert">{error} · Verifica tu acceso, MFA o reautenticación.</p>}
      {notice && <p role="status">{notice}</p>}
      {busy && <p role="status">Procesando…</p>}
      {!listing ? (
        <button
          type="button"
          className="bt-btn"
          disabled={busy}
          onClick={() => void run(() => load(0))}
        >
          Verificar acceso
        </button>
      ) : (
        <>
          <form className="bt-card bt-stack" onSubmit={reauth}>
            <h2>Confirmar identidad para cambios</h2>
            <p>Las acciones administrativas requieren contraseña y autenticador recientes.</p>
            <label>
              Contraseña{' '}
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            <label>
              Código de autenticador{' '}
              <input
                name="totpCode"
                inputMode="numeric"
                pattern="[0-9]{6}"
                autoComplete="one-time-code"
                required
              />
            </label>
            <button className="bt-btn" type="submit" disabled={busy}>
              Reautenticar
            </button>
          </form>
          <form className="bt-card bt-stack" onSubmit={create}>
            <h2>Crear barbería e invitar al dueño</h2>
            <div className="bt-grid">
              {[
                ['businessName', 'Nombre de la barbería', 'text'],
                ['slug', 'Enlace (slug)', 'text'],
                ['ownerName', 'Nombre del dueño', 'text'],
                ['ownerEmail', 'Correo del dueño', 'email'],
                ['branchName', 'Ubicación', 'text'],
                ['timeZone', 'Zona horaria IANA', 'text'],
                ['validUntil', 'Vigencia (hora local del operador)', 'datetime-local'],
              ].map(([name, label, type]) => (
                <label key={name}>
                  {label}
                  <input
                    className="bt-input"
                    name={name}
                    type={type}
                    required
                    defaultValue={
                      name === 'branchName'
                        ? 'Principal'
                        : name === 'timeZone'
                          ? 'America/Tijuana'
                          : undefined
                    }
                  />
                </label>
              ))}
              <label>
                Moneda{' '}
                <select name="currency" defaultValue="MXN">
                  <option>MXN</option>
                  <option>USD</option>
                </select>
              </label>
              <label>
                Límite de equipo (incluye dueño){' '}
                <input name="maxStaff" type="number" min={1} max={1000} defaultValue={5} required />
              </label>
            </div>
            <button type="submit" className="bt-btn bt-btn-primary" disabled={busy}>
              Crear y enviar invitación
            </button>
          </form>
          <section className="bt-card bt-stack">
            <h2>Barberías contratadas</h2>
            <p>Se muestran hasta 50 contratos manuales por página.</p>
            {listing.items.length === 0 && <p>No hay barberías contratadas en esta página.</p>}
            {listing.items.map((shop) => (
              <article key={shop.tenantId} className="bt-card bt-stack">
                <h3>{shop.name}</h3>
                <p>
                  {shop.slug} · {planLabel(shop)} · Vigencia hasta{' '}
                  {new Date(shop.manualValidUntil).toLocaleString('es-MX')}
                </p>
                <div className="bt-row">
                  <button
                    type="button"
                    className="bt-btn"
                    disabled={busy}
                    onClick={() => setSelected(shop)}
                  >
                    Administrar {shop.name}
                  </button>
                  <button
                    type="button"
                    className="bt-btn"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const result = await platformRequest<{ items: Entry[] }>(
                          'superadmin/audit?tenantId=' + encodeURIComponent(shop.tenantId),
                        );
                        setAudit({ shop: shop.name, items: result.items });
                      })
                    }
                  >
                    Auditoría de {shop.name}
                  </button>
                </div>
              </article>
            ))}
            <div className="bt-row">
              <button
                type="button"
                className="bt-btn"
                disabled={busy || offset === 0}
                onClick={() => void run(() => load(Math.max(0, offset - 50)))}
              >
                Anterior
              </button>
              <button
                type="button"
                className="bt-btn"
                disabled={busy || listing.nextOffset === null}
                onClick={() => void run(() => load(listing.nextOffset ?? 0))}
              >
                Siguiente
              </button>
            </div>
          </section>
          {selected && (
            <section className="bt-card bt-stack" aria-label="Administrar barbería">
              <h2>Administrar {selected.name}</h2>
              <p>
                Suspender o cambiar la vigencia revoca sesiones y enlaces anteriores. No elimina
                datos.
              </p>
              <button
                type="button"
                className="bt-btn"
                disabled={busy || planLabel(selected) !== 'Activo'}
                onClick={() =>
                  void run(() => action({ action: 'invite', tenantId: selected.tenantId }))
                }
              >
                Reenviar enlace de acceso del dueño
              </button>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(() =>
                    action({
                      action: 'set_access',
                      tenantId: selected.tenantId,
                      status: 'suspended',
                    }),
                  );
                }}
              >
                <label>
                  <input type="checkbox" required /> Confirmo la suspensión de esta barbería
                </label>
                <button
                  type="submit"
                  className="bt-btn"
                  disabled={busy || selected.status === 'suspended'}
                >
                  Suspender
                </button>
              </form>
              <form
                className="bt-stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  void run(() =>
                    action({
                      action: 'activate',
                      tenantId: selected.tenantId,
                      validUntil: dateInput(data.get('renewUntil')),
                    }),
                  );
                }}
              >
                <label>
                  Nueva vigencia <input name="renewUntil" type="datetime-local" required />
                </label>
                <label>
                  <input type="checkbox" required /> Confirmo el cambio de vigencia y cierre de
                  sesiones
                </label>
                <button type="submit" className="bt-btn" disabled={busy}>
                  Renovar o reactivar
                </button>
              </form>
              <button type="button" className="bt-btn" onClick={() => setSelected(null)}>
                Cerrar administración
              </button>
            </section>
          )}
          {audit && (
            <section className="bt-card bt-stack">
              <h2>Auditoría de {audit.shop}</h2>
              <p>Últimas 100 operaciones administrativas. Sin datos de clientes ni credenciales.</p>
              {audit.items.length === 0 && <p>No hay operaciones registradas.</p>}
              {audit.items.map((entry) => (
                <article key={entry.id}>
                  <strong>
                    {actionLabels[entry.action] ?? entry.action} · {entry.outcome}
                  </strong>
                  <p>
                    {new Date(entry.occurredAt).toLocaleString('es-MX')} · Operador{' '}
                    {entry.actorUserId}
                  </p>
                  <p>Referencia: {entry.requestId}</p>
                </article>
              ))}
              <button type="button" className="bt-btn" onClick={() => setAudit(null)}>
                Cerrar auditoría
              </button>
            </section>
          )}
        </>
      )}
    </main>
  );
}
