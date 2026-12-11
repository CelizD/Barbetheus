import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { calculateLeaveDays, calculateWorkedMinutes } from '@/modules/core';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';

export const attendanceActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('clock_in'),
    branchId: z.string().uuid(),
    staffName: z.string().trim().min(2).max(120),
  }),
  z.object({
    action: z.literal('clock_out'),
    logId: z.string().uuid(),
    breakMinutes: z.number().int().min(0).max(480).default(0),
  }),
]);

export const leaveRequestActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('request'),
    branchId: z.string().uuid(),
    staffName: z.string().trim().min(2).max(120),
    leaveType: z.enum(['vacation', 'sick', 'personal']).default('vacation'),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string().trim().max(300).default(''),
  }),
  z.object({
    action: z.literal('review'),
    requestId: z.string().uuid(),
    decision: z.enum(['approved', 'rejected']),
  }),
]);

export const operatingExpenseSchema = z.object({
  branchId: z.string().uuid(),
  category: z.enum(['rent', 'supplies', 'utilities', 'payroll', 'marketing', 'other']),
  description: z.string().trim().min(2).max(240),
  amountMinor: z.number().int().positive(),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  expenseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  receiptRef: z.string().trim().max(120).default(''),
});

export const purchaseOrderActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    branchId: z.string().uuid(),
    supplierName: z.string().trim().min(2).max(160),
    orderCode: z.string().trim().min(3).max(40),
    itemsSummary: z.string().trim().min(2).max(400),
    totalCostMinor: z.number().int().min(0),
    currency: z.enum(['MXN', 'USD']).default('MXN'),
  }),
  z.object({
    action: z.literal('receive'),
    orderId: z.string().uuid(),
  }),
]);

export async function listAttendanceLogs(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly branch_id: string;
        readonly staff_name: string;
        readonly clock_in_at: Date;
        readonly clock_out_at: Date | null;
        readonly break_minutes: number;
        readonly worked_minutes: number;
        readonly status: 'clocked_in' | 'clocked_out';
      }>(
        `SELECT id, branch_id, staff_name, clock_in_at, clock_out_at, break_minutes, worked_minutes, status
         FROM core.staff_attendance_logs
         ORDER BY clock_in_at DESC
         LIMIT 100`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        staffName: r.staff_name,
        clockInAt: r.clock_in_at.toISOString(),
        clockOutAt: r.clock_out_at ? r.clock_out_at.toISOString() : null,
        breakMinutes: r.break_minutes,
        workedMinutes: r.worked_minutes,
        status: r.status,
      }));
    },
  );
}

export async function processAttendanceAction(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof attendanceActionSchema>,
) {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.action === 'clock_in') {
        const res = await client.query<{ readonly id: string; readonly clock_in_at: Date }>(
          `INSERT INTO core.staff_attendance_logs (tenant_id, branch_id, user_id, staff_name, status)
           VALUES ($1, $2, $3, $4, 'clocked_in')
           RETURNING id, clock_in_at`,
          [actor.tenantId, input.branchId, actor.userId, input.staffName],
        );
        return {
          id: res.rows[0]!.id,
          branchId: input.branchId,
          staffName: input.staffName,
          clockInAt: res.rows[0]!.clock_in_at.toISOString(),
          clockOutAt: null,
          workedMinutes: 0,
          status: 'clocked_in' as const,
        };
      }

      const logRes = await client.query<{
        readonly id: string;
        readonly clock_in_at: Date;
        readonly status: string;
      }>(
        `SELECT id, clock_in_at, status FROM core.staff_attendance_logs WHERE id = $1 FOR UPDATE`,
        [input.logId],
      );
      const row = logRes.rows[0];
      if (!row) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Attendance log not found.' }] });
      }
      const clockOutIso = new Date().toISOString();
      const duration = calculateWorkedMinutes({
        clockInIso: row.clock_in_at.toISOString(),
        clockOutIso,
        breakMinutes: input.breakMinutes,
      });

      await client.query(
        `UPDATE core.staff_attendance_logs
         SET clock_out_at = $1, break_minutes = $2, worked_minutes = $3, status = 'clocked_out'
         WHERE id = $4`,
        [clockOutIso, duration.breakMinutes, duration.netWorkedMinutes, row.id],
      );

      return {
        id: row.id,
        clockOutAt: clockOutIso,
        breakMinutes: duration.breakMinutes,
        workedMinutes: duration.netWorkedMinutes,
        formatted: duration.formatted,
        status: 'clocked_out' as const,
      };
    },
  );
}

export async function listLeaveRequests(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly branch_id: string;
        readonly staff_name: string;
        readonly leave_type: 'vacation' | 'sick' | 'personal';
        readonly start_date: Date;
        readonly end_date: Date;
        readonly reason: string;
        readonly status: 'pending' | 'approved' | 'rejected';
      }>(
        `SELECT id, branch_id, staff_name, leave_type, start_date, end_date, reason, status
         FROM core.staff_leave_requests
         ORDER BY created_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        staffName: r.staff_name,
        leaveType: r.leave_type,
        startDate: r.start_date.toISOString().slice(0, 10),
        endDate: r.end_date.toISOString().slice(0, 10),
        reason: r.reason,
        status: r.status,
      }));
    },
  );
}

export async function processLeaveRequestAction(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof leaveRequestActionSchema>,
) {
  if (input.action === 'review') {
    assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  } else {
    assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.action === 'request') {
        const days = calculateLeaveDays(input.startDate, input.endDate);
        const res = await client.query<{ readonly id: string }>(
          `INSERT INTO core.staff_leave_requests (
             tenant_id, branch_id, user_id, staff_name, leave_type, start_date, end_date, reason, status
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')
           RETURNING id`,
          [
            actor.tenantId,
            input.branchId,
            actor.userId,
            input.staffName,
            input.leaveType,
            input.startDate,
            input.endDate,
            input.reason,
          ],
        );
        return { id: res.rows[0]!.id, ...input, days, status: 'pending' as const };
      }

      const upd = await client.query<{ readonly id: string }>(
        `UPDATE core.staff_leave_requests
         SET status = $1, reviewed_by = $2, reviewed_at = now()
         WHERE id = $3
         RETURNING id`,
        [input.decision, actor.userId, input.requestId],
      );
      if (upd.rows.length === 0) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Leave request not found.' }] });
      }
      return { id: input.requestId, status: input.decision };
    },
  );
}

export async function listOperatingExpenses(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'report.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly branch_id: string;
        readonly category: 'rent' | 'supplies' | 'utilities' | 'payroll' | 'marketing' | 'other';
        readonly description: string;
        readonly amount_minor: string;
        readonly currency: 'MXN' | 'USD';
        readonly expense_date: Date;
        readonly receipt_ref: string;
      }>(
        `SELECT id, branch_id, category, description, amount_minor, currency, expense_date, receipt_ref
         FROM finance.operating_expenses
         ORDER BY expense_date DESC, created_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        category: r.category,
        description: r.description,
        amountMinor: Number(r.amount_minor),
        currency: r.currency,
        expenseDate: r.expense_date.toISOString().slice(0, 10),
        receiptRef: r.receipt_ref,
      }));
    },
  );
}

export async function createOperatingExpense(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof operatingExpenseSchema>,
) {
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const expenseDate = input.expenseDate ?? new Date().toISOString().slice(0, 10);
      const res = await client.query<{ readonly id: string }>(
        `INSERT INTO finance.operating_expenses (
           tenant_id, branch_id, category, description, amount_minor, currency, expense_date, receipt_ref, recorded_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          actor.tenantId,
          input.branchId,
          input.category,
          input.description,
          input.amountMinor,
          input.currency,
          expenseDate,
          input.receiptRef,
          actor.userId,
        ],
      );
      return { id: res.rows[0]!.id, ...input, expenseDate };
    },
  );
}

export async function listPurchaseOrders(pool: Pool, actor: VerifiedActorContext) {
  assertAuthorized(actor, { action: 'inventory.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        readonly id: string;
        readonly branch_id: string;
        readonly supplier_name: string;
        readonly order_code: string;
        readonly items_summary: string;
        readonly total_cost_minor: string;
        readonly currency: 'MXN' | 'USD';
        readonly status: 'draft' | 'ordered' | 'received' | 'cancelled';
        readonly ordered_at: Date;
        readonly received_at: Date | null;
      }>(
        `SELECT id, branch_id, supplier_name, order_code, items_summary, total_cost_minor, currency, status, ordered_at, received_at
         FROM inventory.purchase_orders
         ORDER BY ordered_at DESC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        supplierName: r.supplier_name,
        orderCode: r.order_code,
        itemsSummary: r.items_summary,
        totalCostMinor: Number(r.total_cost_minor),
        currency: r.currency,
        status: r.status,
        orderedAt: r.ordered_at.toISOString(),
        receivedAt: r.received_at ? r.received_at.toISOString() : null,
      }));
    },
  );
}

export async function processPurchaseOrderAction(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof purchaseOrderActionSchema>,
) {
  assertAuthorized(actor, { action: 'inventory.write', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.action === 'create') {
        const res = await client.query<{ readonly id: string }>(
          `INSERT INTO inventory.purchase_orders (
             tenant_id, branch_id, supplier_name, order_code, items_summary, total_cost_minor, currency, status, created_by
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'ordered', $8)
           RETURNING id`,
          [
            actor.tenantId,
            input.branchId,
            input.supplierName,
            input.orderCode,
            input.itemsSummary,
            input.totalCostMinor,
            input.currency,
            actor.userId,
          ],
        );
        return { id: res.rows[0]!.id, ...input, status: 'ordered' as const };
      }

      const upd = await client.query<{ readonly id: string }>(
        `UPDATE inventory.purchase_orders
         SET status = 'received', received_at = now()
         WHERE id = $1
         RETURNING id`,
        [input.orderId],
      );
      if (upd.rows.length === 0) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Purchase order not found.' }] });
      }
      return { id: input.orderId, status: 'received' as const };
    },
  );
}
