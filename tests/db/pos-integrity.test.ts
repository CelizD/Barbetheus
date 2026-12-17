import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { ROLE_PERMISSION_TEMPLATES, type VerifiedActorContext } from '@/modules/iam';
import {
  captureSalePayment,
  createSale,
  getTenantTaxSetting,
  refundSale,
  updateTenantTaxSetting,
  type CreateSaleInput,
} from '@/modules/sales';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import {
  createRequestId,
  parseBranchId,
  parseTenantId,
  parseUserId,
  type TenantId,
} from '@/shared/kernel/ids';
import { deleteCatalogForTenant, insertCatalogService } from './support/catalog';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const hasDb = Boolean(process.env.DATABASE_URL);

interface Fixture {
  readonly tenantId: TenantId;
  readonly userId: ReturnType<typeof parseUserId>;
  readonly branchId: ReturnType<typeof parseBranchId>;
  readonly versionId: string;
  readonly actor: VerifiedActorContext;
}

const key = (prefix: string) => `${prefix}-${randomUUID()}`;
const meta = (idempotencyKey?: string) => ({
  requestId: createRequestId(),
  ...(idempotencyKey ? { idempotencyKey } : {}),
});

async function expectAppError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe.skipIf(!hasDb)(
  'POS integrity: catalog prices, discounts, prepaid redemption, refunds',
  () => {
    let pool: Pool;
    let a: Fixture;
    let b: Fixture;
    const originalDbUrl = process.env.DATABASE_URL;

    async function makeFixture(label: string, permissions: readonly string[]): Promise<Fixture> {
      const tenantId = parseTenantId(randomUUID());
      const userId = parseUserId(randomUUID());
      const branchId = parseBranchId(randomUUID());
      await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, $3)`, [
        tenantId,
        `posi-${label}-${tenantId.slice(0, 8)}`,
        `POS Integrity ${label}`,
      ]);
      await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, $2)`, [
        userId,
        `Owner ${label}`,
      ]);
      await pool.query(
        `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'main', 'Principal')`,
        [branchId, tenantId],
      );
      const versionId = await insertCatalogService(pool, {
        tenantId,
        branchId,
        name: `Corte ${label}`,
        priceMinor: 35_000,
      });
      return {
        tenantId,
        userId,
        branchId,
        versionId,
        actor: {
          sessionId: randomUUID(),
          userId,
          tenantId,
          role: 'owner',
          permissions: new Set(permissions),
          mfaVerifiedAt: new Date(),
          reauthenticatedAt: new Date(),
        },
      };
    }

    const serviceSale = (f: Fixture, over: Partial<CreateSaleInput> = {}): CreateSaleInput => ({
      branchId: f.branchId,
      currency: 'MXN',
      orderDiscountMinor: 0,
      lines: [
        {
          itemType: 'service',
          serviceVersionId: f.versionId,
          quantity: 1,
          lineDiscountMinor: 0,
        },
      ],
      ...over,
    });

    async function openSession(f: Fixture, branchId: string = f.branchId, status = 'open') {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO sales.cash_sessions (id, tenant_id, branch_id, drawer_code, status, currency, opening_float_minor, opened_by_user_id)
       VALUES ($1, $2, $3, $4, 'open', 'MXN', 0, $5)`,
        [id, f.tenantId, branchId, `d-${id.slice(0, 8)}`, f.userId],
      );
      if (status !== 'open') {
        await pool.query(
          `UPDATE sales.cash_sessions SET status = 'closed', expected_cash_minor = 0, counted_cash_minor = 0,
           difference_minor = 0, closed_by_user_id = $2, closed_at = now() WHERE id = $1`,
          [id, f.userId],
        );
      }
      return id;
    }

    async function newGiftCard(
      f: Fixture,
      over: {
        balance?: number;
        currency?: string;
        expiresAt?: string | null;
        status?: string;
      } = {},
    ) {
      const id = randomUUID();
      const balance = over.balance ?? 15_000;
      await pool.query(
        `INSERT INTO sales.gift_cards (id, tenant_id, code, initial_amount_minor, balance_minor, currency, status, expires_at)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7)`,
        [
          id,
          f.tenantId,
          `GC-${id.slice(0, 10).toUpperCase()}`,
          balance,
          over.currency ?? 'MXN',
          over.status ?? 'active',
          over.expiresAt ?? null,
        ],
      );
      return id;
    }

    async function newCustomer(f: Fixture) {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO crm.customers (id, tenant_id, full_name) VALUES ($1, $2, 'Cliente Prueba')`,
        [id, f.tenantId],
      );
      return id;
    }

    async function newMembership(f: Fixture, customerId: string, credits = 2) {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO crm.client_memberships (id, tenant_id, customer_id, plan_name, monthly_credits, remaining_credits, price_minor, currency)
       VALUES ($1, $2, $3, 'Plan VIP', 4, $4, 100000, 'MXN')`,
        [id, f.tenantId, customerId, credits],
      );
      return id;
    }

    const row = async <T extends Record<string, unknown>>(sql: string, params: unknown[]) =>
      (await pool.query<T>(sql, params)).rows[0];

    beforeAll(async () => {
      process.env.DATABASE_URL = TEST_DB_URL;
      resetEnvCacheForTesting();
      pool = createPostgresPool(TEST_DB_URL, { max: 10 });
      await runMigrations(pool);
      a = await makeFixture('a', ROLE_PERMISSION_TEMPLATES.owner);
      b = await makeFixture('b', ROLE_PERMISSION_TEMPLATES.owner);
    });

    afterAll(async () => {
      await closeAppPostgresPool();
      const ids = [a.tenantId, b.tenantId];
      const immutable = [
        'audit.events',
        'sales.refunds',
        'sales.cash_movements',
        'sales.gift_card_transactions',
        'crm.client_membership_usages',
        'crm.client_membership_credit_restorations',
      ];
      for (const t of immutable) await pool.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
      try {
        for (const t of [
          'audit.idempotency_keys',
          'audit.outbox_events',
          'audit.events',
          'sales.gift_card_transactions',
          'sales.refunds',
          'sales.cash_movements',
          'sales.payments',
          'sales.sale_lines',
          'sales.sales',
          'sales.cash_sessions',
          'sales.gift_cards',
          'crm.client_membership_credit_restorations',
          'crm.client_membership_usages',
          'crm.client_memberships',
          'crm.customers',
          'core.settings',
        ]) {
          await pool.query(`DELETE FROM ${t} WHERE tenant_id = ANY($1::uuid[])`, [ids]);
        }
      } finally {
        for (const t of immutable) await pool.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
      }
      for (const id of ids) await deleteCatalogForTenant(pool, id);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
        [a.userId, b.userId],
      ]);
      await pool.end();
      if (originalDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    });

    describe('createSale: catalog price and idempotency (BR-030, SEC-006)', () => {
      it('ignores client-supplied prices for services and uses the catalog price and name', async () => {
        const sale = await createSale(
          pool,
          a.actor,
          serviceSale(a, {
            lines: [
              {
                itemType: 'service',
                serviceVersionId: a.versionId,
                description: 'Gratis, confía en mí',
                unitPriceMinor: 1,
                quantity: 2,
                lineDiscountMinor: 0,
              },
            ],
          }),
          meta(key('sale')),
        );
        expect(sale.totalMinor).toBe(70_000);
        const line = await row<{ unit_price_minor: string; description: string }>(
          `SELECT unit_price_minor::text, description FROM sales.sale_lines WHERE sale_id = $1`,
          [sale.id],
        );
        expect(line?.unit_price_minor).toBe('35000');
        expect(line?.description).toBe('Corte a');
      });

      it('requires an Idempotency-Key and replays the original sale without duplicating it', async () => {
        await expectAppError(createSale(pool, a.actor, serviceSale(a), meta()), 'VALIDATION_ERROR');
        const k = key('replay');
        const first = await createSale(pool, a.actor, serviceSale(a), meta(k));
        const second = await createSale(pool, a.actor, serviceSale(a), meta(k));
        expect(first.replayed).toBe(false);
        expect(second.replayed).toBe(true);
        expect(second.id).toBe(first.id);
        const count = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit.idempotency_keys
         WHERE tenant_id = $1 AND idempotency_key = $2`,
          [a.tenantId, k],
        );
        expect(count?.n).toBe('1');
        await expectAppError(
          createSale(
            pool,
            a.actor,
            serviceSale(a, { orderDiscountMinor: 100, discountReason: 'x1' }),
            meta(k),
          ),
          'IDEMPOTENCY_MISMATCH',
        );
      });

      it('rejects a service version that belongs to another tenant', async () => {
        const input = serviceSale(a, {
          lines: [
            {
              itemType: 'service',
              serviceVersionId: b.versionId,
              quantity: 1,
              lineDiscountMinor: 0,
            },
          ],
        });
        await expectAppError(createSale(pool, a.actor, input, meta(key('x'))), 'RULE_VIOLATION');
      });

      it('rejects a catalog currency different from the sale currency', async () => {
        await expectAppError(
          createSale(pool, a.actor, serviceSale(a, { currency: 'USD' }), meta(key('usd'))),
          'RULE_VIOLATION',
        );
      });

      it('rejects a service explicitly disabled for the branch', async () => {
        const versionId = await insertCatalogService(pool, {
          tenantId: a.tenantId,
          branchId: a.branchId,
          name: 'Servicio apagado',
          priceMinor: 10_000,
        });
        await pool.query(
          `UPDATE catalog.service_branches SET enabled = false
         WHERE tenant_id = $1 AND service_id = (SELECT service_id FROM catalog.service_versions WHERE id = $2)`,
          [a.tenantId, versionId],
        );
        await expectAppError(
          createSale(
            pool,
            a.actor,
            serviceSale(a, {
              lines: [
                {
                  itemType: 'service',
                  serviceVersionId: versionId,
                  quantity: 1,
                  lineDiscountMinor: 0,
                },
              ],
            }),
            meta(key('off')),
          ),
          'RULE_VIOLATION',
        );
      });

      it('keeps manual prices for product lines', async () => {
        const sale = await createSale(
          pool,
          a.actor,
          serviceSale(a, {
            lines: [
              {
                itemType: 'product',
                description: 'Pomada',
                unitPriceMinor: 12_345,
                quantity: 2,
                lineDiscountMinor: 0,
              },
            ],
          }),
          meta(key('prod')),
        );
        expect(sale.totalMinor).toBe(24_690);
      });

      it('requires an open cash session of the same branch', async () => {
        const closed = await openSession(a, a.branchId, 'closed');
        await expectAppError(
          createSale(pool, a.actor, serviceSale(a, { cashSessionId: closed }), meta(key('cs'))),
          'RULE_VIOLATION',
        );
        const otherBranch = parseBranchId(randomUUID());
        await pool.query(
          `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'sec', 'Secundaria')`,
          [otherBranch, a.tenantId],
        );
        const wrongBranch = await openSession(a, otherBranch);
        await expectAppError(
          createSale(
            pool,
            a.actor,
            serviceSale(a, { cashSessionId: wrongBranch }),
            meta(key('cs2')),
          ),
          'RULE_VIOLATION',
        );
      });
    });

    describe('createSale: manual discounts (BR-032)', () => {
      it('allows up to 20 % with a reason and stores it', async () => {
        const sale = await createSale(
          pool,
          a.actor,
          serviceSale(a, { orderDiscountMinor: 7_000, discountReason: 'Cliente frecuente' }),
          meta(key('d20')),
        );
        expect(sale.discountMinor).toBe(7_000);
        const stored = await row<{ manual_discount_reason: string }>(
          `SELECT manual_discount_reason FROM sales.sales WHERE id = $1`,
          [sale.id],
        );
        expect(stored?.manual_discount_reason).toBe('Cliente frecuente');
      });

      it('requires a reason for any manual discount', async () => {
        await expectAppError(
          createSale(pool, a.actor, serviceSale(a, { orderDiscountMinor: 100 }), meta(key('nr'))),
          'VALIDATION_ERROR',
        );
      });

      it('needs sales.discount above 20 % and allows it with the permission', async () => {
        const cashier: VerifiedActorContext = {
          ...a.actor,
          permissions: new Set(
            ROLE_PERMISSION_TEMPLATES.owner.filter((p) => p !== 'sales.discount'),
          ),
        };
        const input = serviceSale(a, {
          orderDiscountMinor: 7_001,
          discountReason: 'Amigo del dueño',
        });
        await expectAppError(createSale(pool, cashier, input, meta(key('d21'))), 'FORBIDDEN');
        const sale = await createSale(pool, a.actor, input, meta(key('d21b')));
        expect(sale.discountMinor).toBe(7_001);
      });

      it('counts line discounts together with the order discount', async () => {
        const cashier: VerifiedActorContext = {
          ...a.actor,
          permissions: new Set(
            ROLE_PERMISSION_TEMPLATES.owner.filter((p) => p !== 'sales.discount'),
          ),
        };
        await expectAppError(
          createSale(
            pool,
            cashier,
            serviceSale(a, {
              orderDiscountMinor: 4_000,
              discountReason: 'Promo manual',
              lines: [
                {
                  itemType: 'service',
                  serviceVersionId: a.versionId,
                  quantity: 1,
                  lineDiscountMinor: 4_000,
                },
              ],
            }),
            meta(key('mix')),
          ),
          'FORBIDDEN',
        );
      });
    });

    describe('captureSalePayment: concurrency and cash (BR-038, SEC-006)', () => {
      it('does not double-charge when the same key is sent concurrently', async () => {
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('c')));
        const session = await openSession(a);
        const k = key('conc');
        const input = {
          method: 'cash' as const,
          amountMinor: 35_000,
          tipMinor: 0,
          currency: 'MXN' as const,
          cashSessionId: session,
        };
        const results = await Promise.all(
          Array.from({ length: 5 }, () =>
            captureSalePayment(pool, a.actor, sale.id, input, meta(k)),
          ),
        );
        expect(new Set(results.map((r) => r.paymentId)).size).toBe(1);
        expect(results.filter((r) => !r.replayed)).toHaveLength(1);
        const n = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM sales.payments WHERE sale_id = $1`,
          [sale.id],
        );
        expect(n?.n).toBe('1');
      });

      it('lets two actors reuse the same client key without a 500 (per-actor storage key)', async () => {
        const other: VerifiedActorContext = { ...a.actor, userId: parseUserId(randomUUID()) };
        await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Otro')`, [
          other.userId,
        ]);
        const s1 = await createSale(pool, a.actor, serviceSale(a), meta(key('s1')));
        const s2 = await createSale(pool, other, serviceSale(a), meta(key('s2')));
        const session = await openSession(a);
        const shared = key('shared');
        const input = {
          method: 'cash' as const,
          amountMinor: 35_000,
          tipMinor: 0,
          currency: 'MXN' as const,
          cashSessionId: session,
        };
        await captureSalePayment(pool, a.actor, s1.id, input, meta(shared));
        await captureSalePayment(pool, other, s2.id, input, meta(shared));
        await pool
          .query('DELETE FROM iam.users_profile WHERE id = $1', [other.userId])
          .catch(() => undefined);
      });

      it('requires an open session for cash payments', async () => {
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('nocash')));
        await expectAppError(
          captureSalePayment(
            pool,
            a.actor,
            sale.id,
            { method: 'cash', amountMinor: 35_000, tipMinor: 0, currency: 'MXN' },
            meta(key('p')),
          ),
          'RULE_VIOLATION',
        );
        const closed = await openSession(a, a.branchId, 'closed');
        await expectAppError(
          captureSalePayment(
            pool,
            a.actor,
            sale.id,
            {
              method: 'cash',
              amountMinor: 35_000,
              tipMinor: 0,
              currency: 'MXN',
              cashSessionId: closed,
            },
            meta(key('p2')),
          ),
          'RULE_VIOLATION',
        );
      });
    });

    describe('gift card redemption (BR-056)', () => {
      it('debits the card, records a redeem transaction and is idempotent', async () => {
        const card = await newGiftCard(a, { balance: 50_000 });
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('gc')));
        const k = key('gcpay');
        const input = {
          method: 'gift_card' as const,
          amountMinor: 35_000,
          tipMinor: 0,
          currency: 'MXN' as const,
          giftCardId: card,
        };
        const first = await captureSalePayment(pool, a.actor, sale.id, input, meta(k));
        const replay = await captureSalePayment(pool, a.actor, sale.id, input, meta(k));
        expect(first.saleStatus).toBe('paid');
        expect(replay.replayed).toBe(true);
        const gc = await row<{ balance_minor: string; status: string }>(
          `SELECT balance_minor::text, status FROM sales.gift_cards WHERE id = $1`,
          [card],
        );
        expect(gc).toEqual({ balance_minor: '15000', status: 'active' });
        const tx = await row<{ n: string; amount: string }>(
          `SELECT count(*)::text AS n, sum(amount_minor)::text AS amount
         FROM sales.gift_card_transactions WHERE gift_card_id = $1 AND tx_type = 'redeem'`,
          [card],
        );
        expect(tx).toEqual({ n: '1', amount: '35000' });
      });

      it('marks the card redeemed at zero balance and rejects further use', async () => {
        const card = await newGiftCard(a, { balance: 35_000 });
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('gc0')));
        await captureSalePayment(
          pool,
          a.actor,
          sale.id,
          {
            method: 'gift_card',
            amountMinor: 35_000,
            tipMinor: 0,
            currency: 'MXN',
            giftCardId: card,
          },
          meta(key('p')),
        );
        const gc = await row<{ status: string }>(
          `SELECT status FROM sales.gift_cards WHERE id = $1`,
          [card],
        );
        expect(gc?.status).toBe('redeemed');
        const sale2 = await createSale(pool, a.actor, serviceSale(a), meta(key('gc0b')));
        await expectAppError(
          captureSalePayment(
            pool,
            a.actor,
            sale2.id,
            { method: 'gift_card', amountMinor: 1, tipMinor: 0, currency: 'MXN', giftCardId: card },
            meta(key('p2')),
          ),
          'RULE_VIOLATION',
        );
      });

      it('rejects insufficient balance, expired, void, wrong currency, tips and unknown cards', async () => {
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('gcx')));
        const pay = (giftCardId: string, extra: Record<string, unknown> = {}) =>
          captureSalePayment(
            pool,
            a.actor,
            sale.id,
            {
              method: 'gift_card',
              amountMinor: 10_000,
              tipMinor: 0,
              currency: 'MXN',
              giftCardId,
              ...extra,
            },
            meta(key('p')),
          );
        await expectAppError(pay(await newGiftCard(a, { balance: 5_000 })), 'RULE_VIOLATION');
        await expectAppError(
          pay(await newGiftCard(a, { expiresAt: new Date(Date.now() - 1000).toISOString() })),
          'RULE_VIOLATION',
        );
        await expectAppError(pay(await newGiftCard(a, { status: 'void' })), 'RULE_VIOLATION');
        await expectAppError(pay(await newGiftCard(a, { currency: 'USD' })), 'RULE_VIOLATION');
        await expectAppError(pay(randomUUID()), 'NOT_FOUND');
        const untouched = await row<{ paid_minor: string }>(
          `SELECT paid_minor::text FROM sales.sales WHERE id = $1`,
          [sale.id],
        );
        expect(untouched?.paid_minor).toBe('0');
      });

      it('cannot redeem a gift card that belongs to another tenant', async () => {
        const foreignCard = await newGiftCard(b);
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('gcf')));
        await expectAppError(
          captureSalePayment(
            pool,
            a.actor,
            sale.id,
            {
              method: 'gift_card',
              amountMinor: 1_000,
              tipMinor: 0,
              currency: 'MXN',
              giftCardId: foreignCard,
            },
            meta(key('p')),
          ),
          'NOT_FOUND',
        );
        const gc = await row<{ balance_minor: string }>(
          `SELECT balance_minor::text FROM sales.gift_cards WHERE id = $1`,
          [foreignCard],
        );
        expect(gc?.balance_minor).toBe('15000');
      });

      it('never overdraws a card under concurrent redemptions', async () => {
        const card = await newGiftCard(a, { balance: 35_000 });
        const sales = await Promise.all(
          [1, 2, 3].map((i) => createSale(pool, a.actor, serviceSale(a), meta(key(`gcc${i}`)))),
        );
        const settled = await Promise.allSettled(
          sales.map((s) =>
            captureSalePayment(
              pool,
              a.actor,
              s.id,
              {
                method: 'gift_card',
                amountMinor: 35_000,
                tipMinor: 0,
                currency: 'MXN',
                giftCardId: card,
              },
              meta(key('p')),
            ),
          ),
        );
        expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const gc = await row<{ balance_minor: string }>(
          `SELECT balance_minor::text FROM sales.gift_cards WHERE id = $1`,
          [card],
        );
        expect(gc?.balance_minor).toBe('0');
      });
    });

    describe('membership credit redemption (BR-058)', () => {
      it('consumes exactly one credit and records the usage', async () => {
        const customer = await newCustomer(a);
        const membership = await newMembership(a, customer, 2);
        const sale = await createSale(
          pool,
          a.actor,
          serviceSale(a, { customerId: customer }),
          meta(key('cr')),
        );
        const k = key('crpay');
        const input = {
          method: 'credit' as const,
          amountMinor: 35_000,
          tipMinor: 0,
          currency: 'MXN' as const,
          membershipId: membership,
        };
        const first = await captureSalePayment(pool, a.actor, sale.id, input, meta(k));
        const replay = await captureSalePayment(pool, a.actor, sale.id, input, meta(k));
        expect(first.saleStatus).toBe('paid');
        expect(replay.replayed).toBe(true);
        const m = await row<{ remaining_credits: number }>(
          `SELECT remaining_credits FROM crm.client_memberships WHERE id = $1`,
          [membership],
        );
        expect(m?.remaining_credits).toBe(1);
        const usages = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM crm.client_membership_usages WHERE membership_id = $1`,
          [membership],
        );
        expect(usages?.n).toBe('1');
      });

      it('rejects other customers, missing customer, no credits, inactive and product-only sales', async () => {
        const customer = await newCustomer(a);
        const stranger = await newCustomer(a);
        const membership = await newMembership(a, customer, 1);
        const empty = await newMembership(a, customer, 0);
        const cancelled = await newMembership(a, customer, 3);
        await pool.query(`UPDATE crm.client_memberships SET status = 'cancelled' WHERE id = $1`, [
          cancelled,
        ]);
        const pay = (saleId: string, membershipId: string) =>
          captureSalePayment(
            pool,
            a.actor,
            saleId,
            { method: 'credit', amountMinor: 35_000, tipMinor: 0, currency: 'MXN', membershipId },
            meta(key('p')),
          );
        const strangerSale = await createSale(
          pool,
          a.actor,
          serviceSale(a, { customerId: stranger }),
          meta(key('s1')),
        );
        await expectAppError(pay(strangerSale.id, membership), 'RULE_VIOLATION');
        const anonSale = await createSale(pool, a.actor, serviceSale(a), meta(key('s2')));
        await expectAppError(pay(anonSale.id, membership), 'RULE_VIOLATION');
        const ownSale = await createSale(
          pool,
          a.actor,
          serviceSale(a, { customerId: customer }),
          meta(key('s3')),
        );
        await expectAppError(pay(ownSale.id, empty), 'RULE_VIOLATION');
        await expectAppError(pay(ownSale.id, cancelled), 'RULE_VIOLATION');
        const productSale = await createSale(
          pool,
          a.actor,
          serviceSale(a, {
            customerId: customer,
            lines: [
              {
                itemType: 'product',
                description: 'Pomada',
                unitPriceMinor: 35_000,
                quantity: 1,
                lineDiscountMinor: 0,
              },
            ],
          }),
          meta(key('s4')),
        );
        await expectAppError(pay(productSale.id, membership), 'RULE_VIOLATION');
        const m = await row<{ remaining_credits: number }>(
          `SELECT remaining_credits FROM crm.client_memberships WHERE id = $1`,
          [membership],
        );
        expect(m?.remaining_credits).toBe(1);
      });
    });

    describe('tenant-configured tax (ADR-018)', () => {
      const saleTax = async (f: Fixture, extraLine: Record<string, unknown> = {}) => {
        const input = serviceSale(f);
        const line = { ...input.lines[0]!, ...extraLine } as CreateSaleInput['lines'][number];
        return createSale(pool, f.actor, { ...input, lines: [line] }, meta(key('tax')));
      };

      it('defaults to no tax, ignores client-sent rates and applies the tenant rate', async () => {
        expect(await getTenantTaxSetting(pool, a.actor)).toEqual({
          rateBps: 0,
          mode: 'exclusive',
        });
        const untaxed = await saleTax(a, { taxRateBps: 1_600, taxMode: 'inclusive' });
        expect(untaxed.taxMinor).toBe(0);

        const saved = await updateTenantTaxSetting(
          pool,
          a.actor,
          { rateBps: 1_600, mode: 'exclusive' },
          { requestId: randomUUID() as never },
        );
        expect(saved).toEqual({ rateBps: 1_600, mode: 'exclusive' });
        const taxed = await saleTax(a, { taxRateBps: 0 });
        expect(taxed.taxMinor).toBe(5_600);
        expect(taxed.totalMinor).toBe(40_600);

        await updateTenantTaxSetting(
          pool,
          a.actor,
          { rateBps: 1_600, mode: 'inclusive' },
          { requestId: randomUUID() as never },
        );
        const inclusive = await saleTax(a);
        expect(inclusive.totalMinor).toBe(35_000);
        expect(inclusive.taxMinor).toBeGreaterThan(0);
      });

      it('isolates tenants, requires tenant.manage and audits the change', async () => {
        expect((await getTenantTaxSetting(pool, b.actor)).rateBps).toBe(0);
        expect((await saleTax(b)).taxMinor).toBe(0);
        const reception = {
          ...a.actor,
          permissions: new Set(['sales.read', 'sales.write']),
        };
        await expectAppError(
          updateTenantTaxSetting(
            pool,
            reception,
            { rateBps: 0, mode: 'exclusive' },
            { requestId: randomUUID() as never },
          ),
          'FORBIDDEN',
        );
        const audited = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit.events
           WHERE tenant_id = $1 AND action = 'sales.tax_setting.updated'`,
          [a.tenantId],
        );
        expect(Number(audited?.n)).toBeGreaterThanOrEqual(2);
      });
    });

    describe('refundSale (BR-036, BR-037)', () => {
      async function paidCashSale(f: Fixture) {
        const session = await openSession(f);
        const sale = await createSale(pool, f.actor, serviceSale(f), meta(key('rs')));
        const paid = await captureSalePayment(
          pool,
          f.actor,
          sale.id,
          {
            method: 'cash',
            amountMinor: 35_000,
            tipMinor: 0,
            currency: 'MXN',
            cashSessionId: session,
          },
          meta(key('rp')),
        );
        return { sale, session, paymentId: paid.paymentId };
      }

      it('is idempotent, capped per payment and keeps the cash drawer consistent', async () => {
        const { sale, session, paymentId } = await paidCashSale(a);
        const k = key('refund');
        const input = {
          paymentId,
          amountMinor: 10_000,
          reason: 'Cliente inconforme',
          cashSessionId: session,
        };
        const first = await refundSale(pool, a.actor, sale.id, input, meta(k));
        const replay = await refundSale(pool, a.actor, sale.id, input, meta(k));
        expect(first.saleStatus).toBe('partially_refunded');
        expect(replay.replayed).toBe(true);
        expect(replay.refundId).toBe(first.refundId);
        const refunds = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM sales.refunds WHERE sale_id = $1`,
          [sale.id],
        );
        expect(refunds?.n).toBe('1');
        const out = await row<{ total: string }>(
          `SELECT COALESCE(sum(amount_minor), 0)::text AS total FROM sales.cash_movements
         WHERE cash_session_id = $1 AND movement_type = 'refund_cash'`,
          [session],
        );
        expect(out?.total).toBe('-10000');
        await expectAppError(
          refundSale(pool, a.actor, sale.id, { ...input, amountMinor: 25_001 }, meta(key('over'))),
          'RULE_VIOLATION',
        );
        const second = await refundSale(
          pool,
          a.actor,
          sale.id,
          { ...input, amountMinor: 25_000 },
          meta(key('rest')),
        );
        expect(second.saleStatus).toBe('refunded');
        await expectAppError(
          refundSale(pool, a.actor, sale.id, { ...input, amountMinor: 1 }, meta(key('late'))),
          'CONFLICT',
        );
      });

      it('requires a paid sale and an open session for cash', async () => {
        const open = await createSale(pool, a.actor, serviceSale(a), meta(key('open')));
        const fakePayment = randomUUID();
        await expectAppError(
          refundSale(
            pool,
            a.actor,
            open.id,
            { paymentId: fakePayment, amountMinor: 1, reason: 'no pagada' },
            meta(key('r1')),
          ),
          'CONFLICT',
        );

        const { sale, session, paymentId } = await paidCashSale(a);
        await pool.query(
          `UPDATE sales.cash_sessions SET status = 'closed', expected_cash_minor = 0, counted_cash_minor = 0,
           difference_minor = 0, closed_by_user_id = $2, closed_at = now() WHERE id = $1`,
          [session, a.userId],
        );
        await expectAppError(
          refundSale(
            pool,
            a.actor,
            sale.id,
            { paymentId, amountMinor: 100, reason: 'caja cerrada' },
            meta(key('r2')),
          ),
          'RULE_VIOLATION',
        );
      });

      it('restores gift card balance with a compensating ledger row (BR-056)', async () => {
        const card = await newGiftCard(a, { balance: 35_000 });
        const gcSale = await createSale(pool, a.actor, serviceSale(a), meta(key('gcr')));
        const gcPay = await captureSalePayment(
          pool,
          a.actor,
          gcSale.id,
          {
            method: 'gift_card',
            amountMinor: 35_000,
            tipMinor: 0,
            currency: 'MXN',
            giftCardId: card,
          },
          meta(key('p')),
        );
        const gc = () =>
          row<{ balance_minor: string; status: string }>(
            `SELECT balance_minor::text, status FROM sales.gift_cards WHERE id = $1`,
            [card],
          );
        expect(await gc()).toEqual({ balance_minor: '0', status: 'redeemed' });
        const k = key('gcref');
        const input = { paymentId: gcPay.paymentId, amountMinor: 10_000, reason: 'tarjeta regalo' };
        const first = await refundSale(pool, a.actor, gcSale.id, input, meta(k));
        const replay = await refundSale(pool, a.actor, gcSale.id, input, meta(k));
        expect(replay.replayed).toBe(true);
        expect(replay.refundId).toBe(first.refundId);
        expect(await gc()).toEqual({ balance_minor: '10000', status: 'active' });
        const tx = await row<{ n: string; amount: string }>(
          `SELECT count(*)::text AS n, sum(amount_minor)::text AS amount
           FROM sales.gift_card_transactions WHERE gift_card_id = $1 AND tx_type = 'refund'`,
          [card],
        );
        expect(tx).toEqual({ n: '1', amount: '10000' });
        await expectAppError(
          refundSale(
            pool,
            a.actor,
            gcSale.id,
            { ...input, amountMinor: 25_001 },
            meta(key('gcover')),
          ),
          'RULE_VIOLATION',
        );
        expect((await gc())?.balance_minor).toBe('10000');
      });

      it('refuses to restore a void gift card and rolls back the refund', async () => {
        const card = await newGiftCard(a, { balance: 35_000 });
        const sale = await createSale(pool, a.actor, serviceSale(a), meta(key('gcv')));
        const pay = await captureSalePayment(
          pool,
          a.actor,
          sale.id,
          {
            method: 'gift_card',
            amountMinor: 35_000,
            tipMinor: 0,
            currency: 'MXN',
            giftCardId: card,
          },
          meta(key('gcvp')),
        );
        await pool.query(`UPDATE sales.gift_cards SET status = 'void' WHERE id = $1`, [card]);
        await expectAppError(
          refundSale(
            pool,
            a.actor,
            sale.id,
            { paymentId: pay.paymentId, amountMinor: 100, reason: 'tarjeta anulada' },
            meta(key('gcvr')),
          ),
          'RULE_VIOLATION',
        );
        const n = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM sales.refunds WHERE sale_id = $1`,
          [sale.id],
        );
        expect(n?.n).toBe('0');
      });

      it('restores exactly one membership credit, only for a full refund (BR-058)', async () => {
        const customer = await newCustomer(a);
        const membership = await newMembership(a, customer, 2);
        const sale = await createSale(
          pool,
          a.actor,
          serviceSale(a, { customerId: customer }),
          meta(key('crr')),
        );
        const pay = await captureSalePayment(
          pool,
          a.actor,
          sale.id,
          {
            method: 'credit',
            amountMinor: 35_000,
            tipMinor: 0,
            currency: 'MXN',
            membershipId: membership,
          },
          meta(key('crrp')),
        );
        const credits = async () =>
          (
            await row<{ remaining_credits: number }>(
              `SELECT remaining_credits FROM crm.client_memberships WHERE id = $1`,
              [membership],
            )
          )?.remaining_credits;
        expect(await credits()).toBe(1);
        await expectAppError(
          refundSale(
            pool,
            a.actor,
            sale.id,
            { paymentId: pay.paymentId, amountMinor: 1_000, reason: 'parcial' },
            meta(key('crpart')),
          ),
          'RULE_VIOLATION',
        );
        expect(await credits()).toBe(1);
        const k = key('crfull');
        const input = {
          paymentId: pay.paymentId,
          amountMinor: 35_000,
          reason: 'servicio no prestado',
        };
        const first = await refundSale(pool, a.actor, sale.id, input, meta(k));
        const replay = await refundSale(pool, a.actor, sale.id, input, meta(k));
        expect(first.saleStatus).toBe('refunded');
        expect(replay.replayed).toBe(true);
        expect(await credits()).toBe(2);
        const r = await row<{ n: string }>(
          `SELECT count(*)::text AS n FROM crm.client_membership_credit_restorations WHERE membership_id = $1`,
          [membership],
        );
        expect(r?.n).toBe('1');
      });

      it('does not let tenant B refund a tenant A sale', async () => {
        const { sale, paymentId } = await paidCashSale(a);
        await expectAppError(
          refundSale(
            pool,
            b.actor,
            sale.id,
            { paymentId, amountMinor: 100, reason: 'intento cruzado' },
            meta(key('x')),
          ),
          'NOT_FOUND',
        );
      });
    });
  },
);
