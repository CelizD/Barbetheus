'use client';

import { useState } from 'react';
import {
  computeRevenueBarHeights,
  findPeakHour,
  rankBranchesByRevenue,
  type BranchComparisonRow,
  type DailyRevenuePoint,
  type HourlyOccupancyPoint,
} from '@/modules/finance/domain/analytics-series';
import { formatMinorMoney } from '@/ui/admin/api-client';
import { Badge } from '@/ui/components/Badge';

const DEMO_REVENUE_7D: readonly DailyRevenuePoint[] = [
  { label: 'Lun', revenueMinor: 420_000, visits: 11 },
  { label: 'Mar', revenueMinor: 510_000, visits: 14 },
  { label: 'Mié', revenueMinor: 480_000, visits: 13 },
  { label: 'Jue', revenueMinor: 640_000, visits: 17 },
  { label: 'Vie', revenueMinor: 890_000, visits: 24 },
  { label: 'Sáb', revenueMinor: 1_120_000, visits: 30 },
  { label: 'Dom', revenueMinor: 590_000, visits: 16 },
];

const DEMO_HOURLY: readonly HourlyOccupancyPoint[] = [
  { hourLabel: '10:00', occupancyPercent: 52 },
  { hourLabel: '12:00', occupancyPercent: 78 },
  { hourLabel: '14:00', occupancyPercent: 64 },
  { hourLabel: '16:00', occupancyPercent: 86 },
  { hourLabel: '18:00', occupancyPercent: 94 },
  { hourLabel: '19:00', occupancyPercent: 71 },
];

const DEMO_BRANCHES: readonly BranchComparisonRow[] = [
  {
    branchId: 'b-roma',
    branchName: 'Sucursal Roma Norte',
    revenueMinor: 4_650_000,
    visits: 125,
    occupancyPercent: 87,
    averageTicketMinor: 37_200,
  },
  {
    branchId: 'b-condesa',
    branchName: 'Sucursal Condesa',
    revenueMinor: 3_420_000,
    visits: 96,
    occupancyPercent: 79,
    averageTicketMinor: 35_625,
  },
  {
    branchId: 'b-polanco',
    branchName: 'Sucursal Polanco',
    revenueMinor: 2_980_000,
    visits: 74,
    occupancyPercent: 74,
    averageTicketMinor: 40_270,
  },
];

export interface AnalyticsChartsProps {
  readonly locale: 'es' | 'en';
  readonly currency: 'MXN' | 'USD';
  readonly isLive?: boolean;
  readonly activeBranchName?: string;
}

export function AnalyticsCharts({
  locale,
  currency,
  isLive = false,
  activeBranchName = 'Sucursal Principal',
}: AnalyticsChartsProps) {
  const isEs = locale === 'es';
  const [period, setPeriod] = useState<'7d' | '30d'>('7d');
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(5);

  const rawPoints = isLive
    ? DEMO_REVENUE_7D.map((p) => ({ ...p, revenueMinor: 0, visits: 0 }))
    : period === '30d'
      ? DEMO_REVENUE_7D.map((p) => ({
          ...p,
          revenueMinor: p.revenueMinor * 4,
          visits: p.visits * 4,
        }))
      : DEMO_REVENUE_7D;

  const bars = computeRevenueBarHeights(rawPoints);
  const selectedDay = bars[selectedDayIdx] ?? bars[0];

  const hourly = isLive ? DEMO_HOURLY.map((h) => ({ ...h, occupancyPercent: 0 })) : DEMO_HOURLY;
  const peak = findPeakHour(hourly);

  const branches = isLive
    ? [
        {
          branchId: 'b-live',
          branchName: activeBranchName,
          revenueMinor: 0,
          visits: 0,
          occupancyPercent: 0,
          averageTicketMinor: 0,
        },
      ]
    : DEMO_BRANCHES;
  const rankedBranches = rankBranchesByRevenue(branches);

  return (
    <div className="bt-stack" style={{ marginTop: '20px' }}>
      <div className="bt-grid-2">
        <article
          className="bt-card bt-stack"
          aria-label={isEs ? 'Gráfico de ingresos diarios' : 'Daily revenue chart'}
        >
          <div className="bt-row" style={{ justifyContent: 'space-between' }}>
            <div>
              <h2 className="bt-section-title">{isEs ? 'Ingresos diarios' : 'Daily revenue'}</h2>
              {selectedDay ? (
                <p className="bt-tagline" style={{ margin: 0 }}>
                  {selectedDay.label}:{' '}
                  <strong>{formatMinorMoney(selectedDay.revenueMinor, currency, locale)}</strong> ·{' '}
                  {selectedDay.visits} {isEs ? 'citas' : 'visits'}
                </p>
              ) : null}
            </div>
            <div
              className="bt-row"
              role="group"
              aria-label={isEs ? 'Periodo del gráfico' : 'Chart period'}
            >
              <button
                type="button"
                className={period === '7d' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                onClick={() => setPeriod('7d')}
              >
                7d
              </button>
              <button
                type="button"
                className={period === '30d' ? 'bt-btn bt-btn-primary' : 'bt-btn'}
                onClick={() => setPeriod('30d')}
              >
                30d
              </button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
              gap: '10px',
              alignItems: 'end',
              height: '160px',
              paddingTop: '12px',
            }}
          >
            {bars.map((bar, idx) => {
              const isSelected = idx === selectedDayIdx;
              return (
                <button
                  key={bar.label}
                  type="button"
                  onClick={() => setSelectedDayIdx(idx)}
                  aria-label={`${bar.label}: ${formatMinorMoney(bar.revenueMinor, currency, locale)}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    gap: '6px',
                    height: '100%',
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  <div
                    style={{
                      width: '100%',
                      maxWidth: '38px',
                      height: `${bar.heightPercent}%`,
                      borderRadius: '8px 8px 4px 4px',
                      background: isSelected ? 'var(--bt-brand-brass)' : 'var(--bt-ink-950)',
                      transition: 'height 200ms ease, background-color 150ms ease',
                    }}
                  />
                  <span style={{ fontSize: '0.78rem', fontWeight: isSelected ? 700 : 500 }}>
                    {bar.label}
                  </span>
                </button>
              );
            })}
          </div>
        </article>

        <article
          className="bt-card bt-stack"
          aria-label={isEs ? 'Ocupación por hora' : 'Hourly occupancy'}
        >
          <div className="bt-row" style={{ justifyContent: 'space-between' }}>
            <h2 className="bt-section-title">
              {isEs ? 'Ocupación por hora del día' : 'Hourly occupancy'}
            </h2>
            {peak && peak.occupancyPercent > 0 ? (
              <Badge tone="success">
                {isEs ? `Hora pico: ${peak.hourLabel}` : `Peak: ${peak.hourLabel}`}
              </Badge>
            ) : null}
          </div>

          <div className="bt-stack" style={{ gap: '10px' }}>
            {hourly.map((h) => (
              <div
                key={h.hourLabel}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '52px 1fr 44px',
                  gap: '10px',
                  alignItems: 'center',
                }}
              >
                <span className="bt-code" style={{ fontSize: '0.8rem' }}>
                  {h.hourLabel}
                </span>
                <div
                  style={{
                    height: '12px',
                    borderRadius: '999px',
                    background: 'var(--bt-slate-100)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${h.occupancyPercent}%`,
                      height: '100%',
                      borderRadius: '999px',
                      background:
                        h.occupancyPercent >= 85 ? 'var(--bt-brand-brass)' : 'var(--bt-ink-950)',
                    }}
                  />
                </div>
                <span className="bt-code" style={{ fontSize: '0.78rem', textAlign: 'right' }}>
                  {h.occupancyPercent}%
                </span>
              </div>
            ))}
          </div>
        </article>
      </div>

      <article
        className="bt-card bt-stack"
        aria-label={isEs ? 'Comparativa multi-sucursal' : 'Multi-branch comparison'}
      >
        <div className="bt-row" style={{ justifyContent: 'space-between' }}>
          <h2 className="bt-section-title">
            {isEs ? 'Comparativa multi-sucursal' : 'Multi-branch benchmarking'}
          </h2>
          <Badge tone="neutral">
            {rankedBranches.length} {isEs ? 'sucursal(es)' : 'branch(es)'}
          </Badge>
        </div>

        <div className="bt-table-wrap">
          <table className="bt-table">
            <thead>
              <tr>
                <th>#</th>
                <th>{isEs ? 'Sucursal' : 'Branch'}</th>
                <th className="bt-num">{isEs ? 'Ingresos' : 'Revenue'}</th>
                <th className="bt-num">{isEs ? 'Citas' : 'Visits'}</th>
                <th className="bt-num">{isEs ? 'Ocupación' : 'Occupancy'}</th>
                <th className="bt-num">{isEs ? 'Participación' : 'Share'}</th>
              </tr>
            </thead>
            <tbody>
              {rankedBranches.map((b) => (
                <tr key={b.branchId}>
                  <td className="bt-code">#{b.rank}</td>
                  <td>
                    <strong>{b.branchName}</strong>
                  </td>
                  <td className="bt-num">{formatMinorMoney(b.revenueMinor, currency, locale)}</td>
                  <td className="bt-num">{b.visits}</td>
                  <td className="bt-num">{b.occupancyPercent}%</td>
                  <td className="bt-num">{b.revenueSharePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}
