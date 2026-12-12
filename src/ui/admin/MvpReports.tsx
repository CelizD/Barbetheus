'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { MvpReport } from '@/modules/finance';
import { formatMinorExact } from '@/shared/kernel/money';
import { mvpApi } from '@/ui/auth/mvp-api';

const statuses: Record<string, string> = {
  hold: 'Apartada',
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  checked_in: 'Llegó',
  in_service: 'En servicio',
  completed: 'Completada',
  cancelled: 'Cancelada',
  no_show: 'No asistió',
  expired: 'Vencida',
};

const paymentLabels: Record<string, string> = {
  cash: 'Efectivo',
  card_tokenized: 'Tarjeta externa',
  transfer: 'Transferencia',
};

type Financial = MvpReport['financial'][number];
type Row = Financial['services'][number];

function FinancialTable({
  title,
  rows,
  currency,
  kind,
}: {
  title: string;
  rows: Row[];
  currency: Financial['currency'];
  kind: 'methods' | 'services' | 'barbers';
}) {
  return (
    <section className="bt-stack">
      <h3>{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <caption className="sr-only">
            {title} — {currency}
          </caption>
          <thead>
            <tr>
              <th scope="col">Nombre</th>
              <th scope="col">Cobros</th>
              <th scope="col">Servicios</th>
              <th scope="col">Propinas</th>
              {kind === 'barbers' && <th scope="col">Comisión estimada</th>}
              {kind === 'methods' && <th scope="col">Total recibido</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  {kind === 'methods' ? (paymentLabels[row.id] ?? row.name) : row.name}
                </th>
                <td>{row.salesCount}</td>
                <td>{formatMinorExact(row.serviceMinor, currency)}</td>
                <td>{formatMinorExact(row.tipMinor, currency)}</td>
                {kind === 'barbers' && <td>{formatMinorExact(row.commissionMinor, currency)}</td>}
                {kind === 'methods' && <td>{formatMinorExact(row.collectedMinor, currency)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function MvpReports() {
  const [period, setPeriod] = useState<MvpReport['period']>('day');
  const [date, setDate] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<MvpReport | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    setData(null);
    const params = new URLSearchParams({ period });
    if (date) params.set('date', date);
    mvpApi<MvpReport>('mvp/reports?' + params, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [period, date, refresh]);

  return (
    <main id="main-content" className="bt-shell bt-stack bt-mvp">
      <h1>Reportes de la barbería</h1>
      <Link href="/admin">Volver a agenda</Link>
      <p>
        Solo el dueño puede consultar estos reportes. Las citas se cuentan por inicio y las ventas
        por la fecha de cobro; no son un cierre fiscal.
      </p>
      <div className="bt-row">
        <label>
          Periodo{' '}
          <select
            value={period}
            onChange={(event) => setPeriod(event.target.value as MvpReport['period'])}
          >
            <option value="day">Día</option>
            <option value="week">Semana (lunes a domingo)</option>
            <option value="month">Mes</option>
          </select>
        </label>
        <label>
          Fecha{' '}
          <input
            type="date"
            min="2000-01-01"
            max="2100-12-31"
            value={date || data?.date || ''}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        <button type="button" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>
          Actualizar
        </button>
      </div>
      {busy && <p role="status">Consultando reportes…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <section className="bt-card bt-stack">
            <h2>Periodo consultado</h2>
            <p>
              Desde {data.localStart} hasta {data.localEndExclusive} (fecha final excluida).
            </p>
            <p>
              Zona horaria: {data.timeZone}. Actualizado:{' '}
              {new Intl.DateTimeFormat('es-MX', {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: data.timeZone,
              }).format(new Date(data.asOfUtc))}
              . Estado: consulta provisional.
            </p>
            <p>Integridad verificada: venta, pago, comisión, caja y asiento conciliados.</p>
          </section>
          <section className="bt-card bt-stack">
            <h2>Citas y clientes</h2>
            <dl>
              <dt>Citas totales</dt>
              <dd>{data.appointments.total}</dd>
              <dt>Citas completadas</dt>
              <dd>{data.appointments.completed}</dd>
              <dt>Clientes únicos atendidos</dt>
              <dd>{data.appointments.clientsAttended}</dd>
              <dt>Citas completadas sin cliente vinculado</dt>
              <dd>{data.appointments.completedWithoutClient}</dd>
            </dl>
            {data.appointments.total === 0 ? (
              <p>Sin citas registradas para este periodo.</p>
            ) : (
              <>
                <h3>Estados de citas</h3>
                <ul>
                  {data.appointments.statuses.map((item) => (
                    <li key={item.status}>
                      {statuses[item.status] ?? item.status}: {item.count}
                    </li>
                  ))}
                </ul>
                <h3>Citas por fecha</h3>
                <ul>
                  {data.appointments.daily.map((item) => (
                    <li key={item.date}>
                      {item.date}: {item.count}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
          {data.financial.length === 0 && (
            <section className="bt-card">
              <h2>Ventas del periodo</h2>
              <p>No hay cobros MVP registrados.</p>
            </section>
          )}
          {data.financial.map((group) => (
            <section className="bt-card bt-stack" key={group.currency}>
              <h2>Ventas y comisiones — {group.currency}</h2>
              <dl>
                <dt>Cobros registrados</dt>
                <dd>{group.salesCount}</dd>
                <dt>Importe de servicios (sin propinas)</dt>
                <dd>{formatMinorExact(group.serviceMinor, group.currency)}</dd>
                <dt>Propinas</dt>
                <dd>{formatMinorExact(group.tipMinor, group.currency)}</dd>
                <dt>Total recibido</dt>
                <dd>{formatMinorExact(group.collectedMinor, group.currency)}</dd>
                <dt>Comisiones estimadas (no liquidadas)</dt>
                <dd>{formatMinorExact(group.commissionMinor, group.currency)}</dd>
              </dl>
              <FinancialTable
                title="Métodos de pago"
                rows={group.methods}
                currency={group.currency}
                kind="methods"
              />
              <FinancialTable
                title="Servicios más vendidos"
                rows={group.services}
                currency={group.currency}
                kind="services"
              />
              <FinancialTable
                title="Ingresos y comisiones por barbero"
                rows={group.barbers}
                currency={group.currency}
                kind="barbers"
              />
            </section>
          ))}
          <p>Los importes de monedas distintas nunca se suman.</p>
        </>
      )}
    </main>
  );
}
