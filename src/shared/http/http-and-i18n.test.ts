import { describe, expect, it } from 'vitest';
import { formatMoney, resolveLocale } from '@/shared/i18n/messages';
import { createRequestId } from '@/shared/kernel/ids';
import { createMoney } from '@/shared/kernel/money';
import { AppError } from './errors';
import { extractRequestContext, jsonError, jsonList, jsonSuccess } from './response';

describe('HTTP envelopes and i18n (API_SPECIFICATION.md §2-§3, NFR-007)', () => {
  it('negotiates Accept-Language between es and en with es default', () => {
    expect(resolveLocale(undefined)).toBe('es');
    expect(resolveLocale('fr-FR,de;q=0.8')).toBe('es');
    expect(resolveLocale('en-US,en;q=0.9')).toBe('en');
    expect(resolveLocale('es-MX,en;q=0.8')).toBe('es');
  });

  it('formats integer minor-unit money with Intl', () => {
    const formattedMxn = formatMoney(createMoney(12500, 'MXN'), 'es');
    const formattedUsd = formatMoney(createMoney(2550, 'USD'), 'en');
    expect(formattedMxn).toContain('125.00');
    expect(formattedUsd).toContain('25.50');
  });

  it('builds uniform success, cursor list, and localized error responses', async () => {
    const req = new Request('http://localhost/api/v1/health', {
      headers: {
        'x-request-id': 'req_abcd1234',
        'accept-language': 'en-US',
      },
    });
    const ctx = extractRequestContext(req);
    expect(ctx.requestId).toBe('req_abcd1234');
    expect(ctx.locale).toBe('en');

    const okRes = jsonSuccess({ ok: true }, { requestId: ctx.requestId, status: 201 });
    expect(okRes.status).toBe(201);
    expect(okRes.headers.get('X-Request-Id')).toBe('req_abcd1234');
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');
    expect(await okRes.json()).toEqual({
      data: { ok: true },
      meta: { requestId: 'req_abcd1234' },
    });

    const listRes = jsonList(
      [{ id: '1' }],
      { nextCursor: null, hasMore: false },
      { requestId: ctx.requestId },
    );
    expect(await listRes.json()).toEqual({
      data: [{ id: '1' }],
      page: { nextCursor: null, hasMore: false },
      meta: { requestId: 'req_abcd1234' },
    });

    const errRes = jsonError(
      new AppError('VALIDATION_ERROR', { details: [{ field: 'email', issue: 'invalid' }] }),
      { requestId: createRequestId('req_err12345'), locale: 'en' },
    );
    expect(errRes.status).toBe(400);
    const errBody = await errRes.json();
    expect(errBody.error.code).toBe('VALIDATION_ERROR');
    expect(errBody.error.message).toBe('The request contains invalid data.');
    expect(errBody.error.details).toEqual([{ field: 'email', issue: 'invalid' }]);

    const unknownRes = jsonError(new Error('raw database stack'), {
      requestId: createRequestId('req_unk12345'),
      locale: 'es',
    });
    expect(unknownRes.status).toBe(500);
    const unknownBody = await unknownRes.json();
    expect(unknownBody.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(unknownBody)).not.toContain('raw database stack');
  });
});
