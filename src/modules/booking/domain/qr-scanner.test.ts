import { describe, expect, it } from 'vitest';
import { buildAppointmentCheckinQrPayload, parseScannedCode } from './qr-scanner';

describe('QR Check-in & Barcode Parser', () => {
  it('parses valid appointment QR payloads', () => {
    const id = '123e4567-e89b-12d3-a456-426614174000';
    const payload = buildAppointmentCheckinQrPayload(id);
    expect(payload).toBe(`BT:APPT:${id}`);
    expect(parseScannedCode(payload)).toEqual({
      ok: true,
      kind: 'appointment_checkin',
      appointmentId: id,
    });
  });

  it('parses BARBETHEUS SKU QR and standard EAN-13 numeric barcodes', () => {
    expect(parseScannedCode('BT:SKU:POMADA-MATE-01')).toEqual({
      ok: true,
      kind: 'product_barcode',
      code: 'POMADA-MATE-01',
    });
    expect(parseScannedCode('7501055300075')).toEqual({
      ok: true,
      kind: 'product_barcode',
      code: '7501055300075',
    });
  });

  it('rejects empty, malformed, and XSS-like payloads', () => {
    expect(parseScannedCode('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseScannedCode('BT:APPT:not-a-uuid')).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(parseScannedCode('<script>alert(1)</script>')).toEqual({
      ok: false,
      reason: 'invalid_format',
    });
    expect(() => buildAppointmentCheckinQrPayload('bad-id')).toThrow();
  });
});
