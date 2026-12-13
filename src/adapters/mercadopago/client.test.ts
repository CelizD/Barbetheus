import { describe, expect, it, vi } from 'vitest';
import { createMercadoPagoPreference, minorToMajorDecimal } from './client';

describe('Mercado Pago Adapter (Wave 5)', () => {
  it('converts integer minor units to exact decimal major units', () => {
    expect(minorToMajorDecimal(35_000)).toBe(350);
    expect(minorToMajorDecimal(8_750)).toBe(87.5);
    expect(() => minorToMajorDecimal(0)).toThrow();
    expect(() => minorToMajorDecimal(-100)).toThrow();
  });

  it('fails closed instead of simulating a payment when unconfigured', async () => {
    const fetchMock = vi.fn();
    await expect(
      createMercadoPagoPreference(
        {
          title: 'Anticipo Corte Clásico',
          amountMinor: 8_750,
          currency: 'MXN',
          externalReference: 'bk-100',
          backUrl: 'https://barbetheus.app/book/example',
        },
        { accessToken: '', fetchImpl: fetchMock },
      ),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('calls Mercado Pago Preferences API when access token is provided and handles errors', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'pref-live-1',
          init_point: 'https://www.mercadopago.com.mx/checkout/v1/redirect?pref_id=pref-live-1',
        }),
        { status: 201 },
      ),
    );
    const live = await createMercadoPagoPreference(
      {
        title: 'Corte Clásico',
        amountMinor: 35_000,
        currency: 'MXN',
        externalReference: 'bk-200',
        backUrl: 'https://barbetheus.app/book/roma',
      },
      { accessToken: 'test-mp-token', fetchImpl: fetchMock },
    );
    expect(live.mode).toBe('live');
    expect(live.preferenceId).toBe('pref-live-1');

    const failFetch = vi.fn().mockResolvedValueOnce(new Response('Bad Request', { status: 400 }));
    await expect(
      createMercadoPagoPreference(
        {
          title: 'Corte',
          amountMinor: 35_000,
          currency: 'MXN',
          externalReference: 'bk-201',
          backUrl: 'https://barbetheus.app/book/roma',
        },
        { accessToken: 'test-mp-token', fetchImpl: failFetch },
      ),
    ).rejects.toThrow();
  });
});
