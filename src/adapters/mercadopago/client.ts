import { AppError } from '@/shared/http/errors';

export interface MercadoPagoCheckoutInput {
  readonly title: string;
  readonly amountMinor: number;
  readonly currency: 'MXN' | 'USD';
  readonly externalReference: string;
  readonly backUrl: string;
}

export interface MercadoPagoCheckoutResult {
  readonly preferenceId: string;
  readonly initPointUrl: string;
  readonly mode: 'live';
}

/**
 * Converts integer minor units (centavos/cents) into exact major-unit number
 * with 2 decimals for Mercado Pago Preference API without binary float drift.
 */
export function minorToMajorDecimal(amountMinor: number): number {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'amountMinor', issue: 'Must be a positive integer.' }],
    });
  }
  const whole = Math.floor(amountMinor / 100);
  const cents = String(amountMinor % 100).padStart(2, '0');
  return Number(`${whole}.${cents}`);
}

/**
 * Creates a Mercado Pago Checkout Pro preference for online deposits or full prepayments.
 * Refuses checkout when MERCADOPAGO_ACCESS_TOKEN is unset.
 */
export async function createMercadoPagoPreference(
  input: MercadoPagoCheckoutInput,
  options?: { readonly accessToken?: string; readonly fetchImpl?: typeof fetch },
): Promise<MercadoPagoCheckoutResult> {
  const token = options?.accessToken ?? process.env.MERCADOPAGO_ACCESS_TOKEN;
  const unitPrice = minorToMajorDecimal(input.amountMinor);

  if (!token?.trim()) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Mercado Pago is not configured.' }],
    });
  }

  const doFetch = options?.fetchImpl ?? fetch;
  const res = await doFetch('https://api.mercadopago.com/checkout/preferences', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      items: [
        {
          title: input.title,
          quantity: 1,
          currency_id: input.currency,
          unit_price: unitPrice,
        },
      ],
      external_reference: input.externalReference,
      back_urls: {
        success: input.backUrl,
        failure: input.backUrl,
        pending: input.backUrl,
      },
      auto_return: 'approved',
    }),
  });

  if (!res.ok) {
    throw new AppError('INTERNAL_ERROR', {
      details: [{ issue: `Mercado Pago preference creation failed with HTTP ${res.status}.` }],
    });
  }

  const json = (await res.json()) as { id?: unknown; init_point?: unknown };
  if (typeof json.id !== 'string' || !json.id || typeof json.init_point !== 'string') {
    throw new AppError('SERVICE_UNAVAILABLE');
  }
  try {
    if (new URL(json.init_point).protocol !== 'https:') throw new Error();
  } catch {
    throw new AppError('SERVICE_UNAVAILABLE');
  }
  return {
    preferenceId: json.id,
    initPointUrl: json.init_point,
    mode: 'live',
  };
}
