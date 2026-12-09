import { describe, expect, it, vi } from 'vitest';
import { InProcessEventBus, type DomainEvent } from './events';
import { createRequestId, parseBranchId, parseTenantId, parseUserId } from './ids';

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';

describe('IDs and DomainEventBus (ADR-001)', () => {
  it('validates branded UUIDs and generates/accepts safe RequestIds', () => {
    expect(parseTenantId(VALID_UUID)).toBe(VALID_UUID);
    expect(parseBranchId(VALID_UUID)).toBe(VALID_UUID);
    expect(parseUserId(VALID_UUID)).toBe(VALID_UUID);
    expect(() => parseTenantId('not-a-uuid')).toThrow();

    expect(createRequestId('req_12345678')).toBe('req_12345678');
    // Unsafe or short candidates are replaced with a server-generated UUID
    const generated = createRequestId('bad id!');
    expect(generated).not.toBe('bad id!');
    expect(generated).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('publishes and unsubscribes domain events in order', async () => {
    const bus = new InProcessEventBus();
    const received: string[] = [];
    const handler = vi.fn((event: DomainEvent<'booking.created', { slot: string }>) => {
      received.push(event.payload.slot);
    });

    const unsubscribe = bus.subscribe('booking.created', handler);
    const event: DomainEvent<'booking.created', { slot: string }> = {
      id: VALID_UUID,
      type: 'booking.created',
      occurredAt: '2026-12-08T18:00:00.000Z',
      tenantId: parseTenantId(VALID_UUID),
      requestId: createRequestId('req_12345678'),
      payload: { slot: '10:00' },
    };

    await bus.publish(event);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(received).toEqual(['10:00']);

    unsubscribe();
    await bus.publish(event);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
