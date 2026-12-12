import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { GET as route0 } from './agenda/route';
import { GET as route1 } from './cash/route';
import { POST as route2 } from './cash/open/route';
import { POST as route3 } from './cash/close/route';
import { POST as route4 } from './cash/checkout/route';
import { GET as route5 } from './catalog/route';
import { PUT as route6 } from './catalog/route';
import { GET as route7 } from './commissions/route';
import { PUT as route8 } from './commissions/route';
import { POST as route9 } from './customers/route';
import { POST as route10 } from './customers/search/route';
import { GET as route11 } from './customers/barbers/route';
import { GET as route12 } from './customers/[customerId]/route';
import { PATCH as route13 } from './customers/[customerId]/route';
import { POST as route14 } from './customers/[customerId]/notes/route';
import { GET as route15 } from './settings/route';
import { PUT as route16 } from './settings/route';
import { GET as reports } from './reports/route';

const mocks = vi.hoisted(() => ({ actor: vi.fn(), operation: vi.fn(), pool: {} }));
vi.mock('@/adapters/postgres/client', () => ({ getAppPostgresPool: () => mocks.pool }));
vi.mock('@/modules/iam', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveRequestActor: mocks.actor,
}));
vi.mock('@/modules/booking', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMvpAgenda: mocks.operation,
}));
vi.mock('@/modules/sales', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMvpCash: mocks.operation,
  openMvpCash: mocks.operation,
  closeMvpCash: mocks.operation,
  checkoutMvpAppointment: mocks.operation,
}));
vi.mock('@/modules/catalog', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listMvpCatalog: mocks.operation,
  saveMvpService: mocks.operation,
}));
vi.mock('@/modules/commission', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMvpCommissions: mocks.operation,
  setMvpCommissionRate: mocks.operation,
}));
vi.mock('@/modules/crm', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createMvpCustomer: mocks.operation,
  searchMvpCustomers: mocks.operation,
  listMvpPreferredBarbers: mocks.operation,
  readMvpCustomer: mocks.operation,
  updateMvpCustomer: mocks.operation,
  addMvpCustomerNote: mocks.operation,
}));
vi.mock('@/modules/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMvpSettings: mocks.operation,
  writeMvpSettings: mocks.operation,
}));

vi.mock('@/modules/finance', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readMvpReport: mocks.operation,
}));

const actor = { tenantId: 'tenant-a', userId: 'actor-a', role: 'owner' };
const id = '11111111-1111-4111-8111-111111111111';
const ctx = { params: Promise.resolve({ customerId: id }) };
function request(path: string, method: string, body?: unknown) {
  return new Request('https://example.com/api/v1/mvp/' + path, {
    method,
    headers: { 'Idempotency-Key': 'test-key', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
beforeEach(() => {
  mocks.actor.mockReset().mockResolvedValue(actor);
  mocks.operation.mockReset().mockResolvedValue({ result: 'ok' });
});
describe('MVP HTTP boundaries with real request schemas', () => {
  it('GET agenda validates and forwards the verified actor', async () => {
    const response = await route0(request('agenda?days=7', 'GET', undefined));
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route0(request('agenda?days=2', 'GET', undefined));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route0(request('agenda?days=7', 'GET', undefined));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('GET cash validates and forwards the verified actor', async () => {
    const response = await route1(
      request('cash?appointmentId=11111111-1111-4111-8111-111111111111', 'GET', undefined),
    );
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route1(request('cash?appointmentId=bad', 'GET', undefined));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route1(
      request('cash?appointmentId=11111111-1111-4111-8111-111111111111', 'GET', undefined),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('POST cash/open validates and forwards the verified actor', async () => {
    const response = await route2(request('cash/open', 'POST', { openingFloatMinor: 5000 }));
    expect(response.status).toBe(201);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route2(request('cash/open', 'POST', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route2(request('cash/open', 'POST', { openingFloatMinor: 5000 }));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('POST cash/close validates and forwards the verified actor', async () => {
    const response = await route3(
      request('cash/close', 'POST', {
        sessionId: '11111111-1111-4111-8111-111111111111',
        expectedVersion: 1,
        countedCashMinor: 5000,
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route3(request('cash/close', 'POST', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route3(
      request('cash/close', 'POST', {
        sessionId: '11111111-1111-4111-8111-111111111111',
        expectedVersion: 1,
        countedCashMinor: 5000,
      }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('POST cash/checkout validates and forwards the verified actor', async () => {
    const response = await route4(
      request('cash/checkout', 'POST', {
        appointmentId: '11111111-1111-4111-8111-111111111111',
        cashSessionId: '11111111-1111-4111-8111-111111111111',
        expectedAppointmentVersion: 1,
        expectedTotalMinor: 10000,
        method: 'cash',
        tipMinor: 1000,
        emailReceipt: true,
      }),
    );
    expect(response.status).toBe(201);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route4(request('cash/checkout', 'POST', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route4(
      request('cash/checkout', 'POST', {
        appointmentId: '11111111-1111-4111-8111-111111111111',
        cashSessionId: '11111111-1111-4111-8111-111111111111',
        expectedAppointmentVersion: 1,
        expectedTotalMinor: 10000,
        method: 'cash',
        tipMinor: 1000,
        emailReceipt: true,
      }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('GET catalog validates and forwards the verified actor', async () => {
    const response = await route5(request('catalog', 'GET', undefined));
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route5(request('catalog', 'GET', undefined));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('PUT catalog validates and forwards the verified actor', async () => {
    const response = await route6(
      request('catalog', 'PUT', {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Corte',
        description: '',
        category: 'haircut',
        active: true,
        durationMinutes: 30,
        priceMinor: 10000,
        resourceIds: [],
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route6(request('catalog', 'PUT', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route6(
      request('catalog', 'PUT', {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Corte',
        description: '',
        category: 'haircut',
        active: true,
        durationMinutes: 30,
        priceMinor: 10000,
        resourceIds: [],
      }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('GET commissions validates and forwards the verified actor', async () => {
    const response = await route7(request('commissions?month=2026-12', 'GET', undefined));
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route7(request('commissions?month=bad', 'GET', undefined));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route7(request('commissions?month=2026-12', 'GET', undefined));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('PUT commissions validates and forwards the verified actor', async () => {
    const response = await route8(
      request('commissions', 'PUT', {
        resourceId: '11111111-1111-4111-8111-111111111111',
        rateBps: 3000,
        expectedVersion: 0,
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route8(request('commissions', 'PUT', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route8(
      request('commissions', 'PUT', {
        resourceId: '11111111-1111-4111-8111-111111111111',
        rateBps: 3000,
        expectedVersion: 0,
      }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('POST customers validates and forwards the verified actor', async () => {
    const response = await route9(
      request('customers', 'POST', {
        fullName: 'Ana',
        email: 'ana@example.com',
        phone: null,
        preferredResourceId: null,
      }),
    );
    expect(response.status).toBe(201);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route9(request('customers', 'POST', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route9(
      request('customers', 'POST', {
        fullName: 'Ana',
        email: 'ana@example.com',
        phone: null,
        preferredResourceId: null,
      }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('POST customers/search validates and forwards the verified actor', async () => {
    const response = await route10(request('customers/search', 'POST', { query: 'Ana' }));
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route10(request('customers/search', 'POST', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route10(request('customers/search', 'POST', { query: 'Ana' }));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('GET customers/barbers validates and forwards the verified actor', async () => {
    const response = await route11(request('customers/barbers', 'GET', undefined));
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route11(request('customers/barbers', 'GET', undefined));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('GET customers/[customerId] validates and forwards the verified actor', async () => {
    const response = await route12(request('customers/' + id + '', 'GET', undefined), ctx);
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route12(
      request('customers/' + id + '?before=bad', 'GET', undefined),
      ctx,
    );
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route12(request('customers/' + id + '', 'GET', undefined), ctx);
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('PATCH customers/[customerId] validates and forwards the verified actor', async () => {
    const response = await route13(
      request('customers/' + id + '', 'PATCH', {
        fullName: 'Ana',
        email: 'ana@example.com',
        phone: null,
        preferredResourceId: null,
        expectedVersion: 1,
      }),
      ctx,
    );
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route13(
      request('customers/' + id + '', 'PATCH', { unexpected: true }),
      ctx,
    );
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route13(
      request('customers/' + id + '', 'PATCH', {
        fullName: 'Ana',
        email: 'ana@example.com',
        phone: null,
        preferredResourceId: null,
        expectedVersion: 1,
      }),
      ctx,
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('POST customers/[customerId]/notes validates and forwards the verified actor', async () => {
    const response = await route14(
      request('customers/' + id + '/notes', 'POST', {
        body: 'Corte corto',
        purpose: 'service_preference',
        visibility: 'staff',
      }),
      ctx,
    );
    expect(response.status).toBe(201);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route14(
      request('customers/' + id + '/notes', 'POST', { unexpected: true }),
      ctx,
    );
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route14(
      request('customers/' + id + '/notes', 'POST', {
        body: 'Corte corto',
        purpose: 'service_preference',
        visibility: 'staff',
      }),
      ctx,
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('GET settings validates and forwards the verified actor', async () => {
    const response = await route15(request('settings', 'GET', undefined));
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route15(request('settings', 'GET', undefined));
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('PUT settings validates and forwards the verified actor', async () => {
    const response = await route16(
      request('settings', 'PUT', { action: 'public_booking', enabled: true }),
    );
    expect(response.status).toBe(200);
    expect(mocks.operation.mock.calls[0]?.slice(0, 2)).toEqual([mocks.pool, actor]);
    mocks.operation.mockClear();
    const invalid = await route16(request('settings', 'PUT', { unexpected: true }));
    expect(invalid.status).toBe(400);
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    const denied = await route16(
      request('settings', 'PUT', { action: 'public_booking', enabled: true }),
    );
    expect(denied.status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
  it('handles optional query parameters, malformed JSON and invalid customer IDs', async () => {
    expect((await route0(request('agenda', 'GET'))).status).toBe(200);
    expect((await route1(request('cash', 'GET'))).status).toBe(200);
    expect((await route7(request('commissions', 'GET'))).status).toBe(200);
    const invalidContext = { params: Promise.resolve({ customerId: 'invalid' }) };
    expect((await route12(request('customers/invalid', 'GET'), invalidContext)).status).toBe(400);
    expect((await route13(request('customers/invalid', 'PATCH', {}), invalidContext)).status).toBe(
      400,
    );
    expect(
      (await route14(request('customers/invalid/notes', 'POST', {}), invalidContext)).status,
    ).toBe(400);
    const malformed = () =>
      new Request('https://example.com/api/v1/mvp', { method: 'POST', body: '{' });
    expect((await route2(malformed())).status).toBe(400);
    expect((await route3(malformed())).status).toBe(400);
    expect((await route4(malformed())).status).toBe(400);
    expect((await route6(malformed())).status).toBe(400);
    expect((await route8(malformed())).status).toBe(400);
    expect((await route9(malformed())).status).toBe(400);
    expect((await route10(malformed())).status).toBe(400);
    expect((await route13(malformed(), ctx)).status).toBe(400);
    expect((await route14(malformed(), ctx)).status).toBe(400);
    expect((await route16(malformed())).status).toBe(400);
    const missingKey = new Request('https://example.com/api/v1/mvp/cash/open', {
      method: 'POST',
      body: JSON.stringify({ openingFloatMinor: 0 }),
    });
    expect((await route2(missingKey)).status).toBe(201);
    expect(mocks.operation.mock.calls.at(-1)?.[3]).toMatchObject({ idempotencyKey: '' });
  });
  it('forwards absent keys only to the service responsible for rejecting them', async () => {
    const missingKey = (body: unknown) =>
      new Request('https://example.com/api/v1/mvp', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    const contact = {
      fullName: 'Ana',
      email: 'ana@example.com',
      phone: null,
      preferredResourceId: null,
    };
    const close = { sessionId: id, expectedVersion: 1, countedCashMinor: 0 };
    const checkout = {
      appointmentId: id,
      cashSessionId: id,
      expectedAppointmentVersion: 1,
      expectedTotalMinor: 100,
      method: 'transfer',
      tipMinor: 0,
      emailReceipt: false,
    };
    const rate = { resourceId: id, expectedVersion: 0, rateBps: 0 };
    const note = { body: 'Note', purpose: 'operational', visibility: 'staff' };
    const update = { ...contact, expectedVersion: 1 };
    expect((await route3(missingKey(close))).status).toBe(200);
    expect((await route4(missingKey(checkout))).status).toBe(201);
    expect((await route8(missingKey(rate))).status).toBe(200);
    expect((await route9(missingKey(contact))).status).toBe(201);
    expect((await route13(missingKey(update), ctx)).status).toBe(200);
    expect((await route14(missingKey(note), ctx)).status).toBe(201);
  });
  it('reports reject arbitrary scope and use only the authenticated actor', async () => {
    expect((await reports(request('reports?period=month&date=2026-12-01', 'GET'))).status).toBe(
      200,
    );
    expect(mocks.operation).toHaveBeenCalledWith(mocks.pool, actor, {
      period: 'month',
      date: '2026-12-01',
    });
    mocks.operation.mockClear();
    for (const query of [
      'period=year',
      'date=2026-02-30',
      'tenantId=other',
      'branchId=other',
      'period=day&period=month',
    ]) {
      expect((await reports(request('reports?' + query, 'GET'))).status).toBe(400);
    }
    expect(mocks.operation).not.toHaveBeenCalled();
    mocks.actor.mockRejectedValueOnce(new AppError('FORBIDDEN'));
    expect((await reports(request('reports', 'GET'))).status).toBe(403);
    expect(mocks.operation).not.toHaveBeenCalled();
  });
});
