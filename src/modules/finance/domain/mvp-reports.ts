import { z } from 'zod';
import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';

export const mvpReportQuerySchema = z
  .object({
    period: z.enum(['day', 'week', 'month']).default('day'),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((value) => {
        const time = Date.parse(value + 'T00:00:00Z');
        return (
          value >= '2000-01-01' &&
          value <= '2100-12-31' &&
          Number.isFinite(time) &&
          new Date(time).toISOString().slice(0, 10) === value
        );
      })
      .optional(),
  })
  .strict();

export type MvpReportQuery = z.infer<typeof mvpReportQuerySchema>;

export type MvpReportSale = {
  currency: CurrencyCode;
  totalMinor: string;
  tipMinor: string;
  commissionMinor: string;
  method: 'cash' | 'card_tokenized' | 'transfer';
  serviceId: string;
  serviceName: string;
  resourceId: string;
  barberName: string;
  valid: boolean;
};

type Totals = {
  salesCount: number;
  serviceMinor: bigint;
  tipMinor: bigint;
  commissionMinor: bigint;
};

function blank(): Totals {
  return { salesCount: 0, serviceMinor: 0n, tipMinor: 0n, commissionMinor: 0n };
}

function add(target: Totals, sale: MvpReportSale) {
  target.salesCount++;
  target.serviceMinor += BigInt(sale.totalMinor);
  target.tipMinor += BigInt(sale.tipMinor);
  target.commissionMinor += BigInt(sale.commissionMinor);
}

function serialize(total: Totals) {
  return {
    salesCount: total.salesCount,
    serviceMinor: total.serviceMinor.toString(),
    tipMinor: total.tipMinor.toString(),
    commissionMinor: total.commissionMinor.toString(),
    collectedMinor: (total.serviceMinor + total.tipMinor).toString(),
  };
}

type NamedTotals = Totals & { id: string; name: string };
type Group = {
  total: Totals;
  methods: Map<string, NamedTotals>;
  services: Map<string, NamedTotals>;
  barbers: Map<string, NamedTotals>;
};

function addGroup(map: Map<string, NamedTotals>, id: string, name: string, sale: MvpReportSale) {
  const total = map.get(id) ?? { ...blank(), id, name };
  total.name = name;
  add(total, sale);
  map.set(id, total);
}

function namedRows(map: Map<string, NamedTotals>) {
  return [...map.values()]
    .sort((a, b) => b.salesCount - a.salesCount || a.id.localeCompare(b.id))
    .map((row) => ({ id: row.id, name: row.name, ...serialize(row) }));
}

/** All input rows must be independently reconciled paid MVP sales, never legacy records. */
export function summarizeMvpReportSales(sales: readonly MvpReportSale[]) {
  if (sales.length > 10_000) {
    throw new AppError('RULE_VIOLATION', {
      details: [{ issue: 'Too many sales; choose a shorter period.' }],
    });
  }
  const groups = new Map<CurrencyCode, Group>();
  for (const sale of sales) {
    if (!sale.valid) {
      throw new AppError('RULE_VIOLATION', {
        details: [{ issue: 'Financial records do not reconcile. Report unavailable.' }],
      });
    }
    const group = groups.get(sale.currency) ?? {
      total: blank(),
      methods: new Map(),
      services: new Map(),
      barbers: new Map(),
    };
    add(group.total, sale);
    addGroup(group.methods, sale.method, sale.method, sale);
    addGroup(group.services, sale.serviceId, sale.serviceName, sale);
    addGroup(group.barbers, sale.resourceId, sale.barberName, sale);
    groups.set(sale.currency, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, group]) => ({
      currency,
      ...serialize(group.total),
      methods: namedRows(group.methods),
      services: namedRows(group.services),
      barbers: namedRows(group.barbers),
    }));
}

export interface MvpReport {
  period: MvpReportQuery['period'];
  date: string;
  localStart: string;
  localEndExclusive: string;
  periodStartUtc: string;
  periodEndUtc: string;
  asOfUtc: string;
  timeZone: string;
  status: 'snapshot';
  appointments: {
    total: number;
    completed: number;
    clientsAttended: number;
    completedWithoutClient: number;
    statuses: { status: string; count: number }[];
    daily: { date: string; count: number }[];
  };
  financial: ReturnType<typeof summarizeMvpReportSales>;
  reconciled: true;
}
