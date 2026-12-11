export type ScannedCodeResult =
  | {
      readonly ok: true;
      readonly kind: 'appointment_checkin';
      readonly appointmentId: string;
    }
  | {
      readonly ok: true;
      readonly kind: 'product_barcode';
      readonly code: string;
    }
  | {
      readonly ok: false;
      readonly reason: 'empty' | 'invalid_format';
    };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SKU_RE = /^[A-Z0-9][A-Z0-9_-]{1,59}$/;
const NUMERIC_BARCODE_RE = /^[0-9]{8,14}$/;

/**
 * Pure parser for BARBETHEUS QR check-in codes and retail product barcodes.
 * Supported formats:
 * - Appointment QR: `BT:APPT:<uuid>`
 * - Product QR:     `BT:SKU:<sku>`
 * - Retail barcode: EAN-8 / UPC-A / EAN-13 / GTIN-14 (8 to 14 digits)
 */
export function parseScannedCode(rawInput: string): ScannedCodeResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty' };
  }

  if (trimmed.toUpperCase().startsWith('BT:APPT:')) {
    const appointmentId = trimmed.slice('BT:APPT:'.length).trim();
    if (UUID_RE.test(appointmentId)) {
      return {
        ok: true,
        kind: 'appointment_checkin',
        appointmentId: appointmentId.toLowerCase(),
      };
    }
    return { ok: false, reason: 'invalid_format' };
  }

  if (trimmed.toUpperCase().startsWith('BT:SKU:')) {
    const sku = trimmed.slice('BT:SKU:'.length).trim().toUpperCase();
    if (SKU_RE.test(sku)) {
      return {
        ok: true,
        kind: 'product_barcode',
        code: sku,
      };
    }
    return { ok: false, reason: 'invalid_format' };
  }

  if (NUMERIC_BARCODE_RE.test(trimmed)) {
    return {
      ok: true,
      kind: 'product_barcode',
      code: trimmed,
    };
  }

  return { ok: false, reason: 'invalid_format' };
}

export function buildAppointmentCheckinQrPayload(appointmentId: string): string {
  const normalized = appointmentId.trim().toLowerCase();
  if (!UUID_RE.test(normalized)) {
    throw new Error('Invalid appointment UUID for QR payload.');
  }
  return `BT:APPT:${normalized}`;
}
