export interface ThermalReceiptLine {
  readonly label: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
}

export interface ThermalReceiptInput {
  readonly shopName: string;
  readonly branchName: string;
  readonly ticketNumber: string;
  readonly issuedAtIso: string;
  readonly currency: 'MXN' | 'USD';
  readonly items: readonly ThermalReceiptLine[];
  readonly tipMinor?: number | undefined;
  readonly paymentMethod: string;
  readonly paperWidthChars?: 32 | 48 | undefined;
}

function formatMinorExact(minor: number, currency: 'MXN' | 'USD'): string {
  const safe = Math.trunc(minor);
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}$${whole}.${cents} ${currency}`;
}

function padColumns(left: string, right: string, width: number): string {
  const cleanLeft = left.slice(0, Math.max(1, width - right.length - 1));
  const spaces = Math.max(1, width - cleanLeft.length - right.length);
  return `${cleanLeft}${' '.repeat(spaces)}${right}`;
}

/**
 * Generates an ESC/POS binary command payload (Uint8Array + base64 + plain text preview)
 * compatible with 58mm (32 cols) and 80mm (48 cols) USB/Bluetooth thermal receipt printers.
 */
export function buildEscPosReceipt(input: ThermalReceiptInput): {
  readonly textPreview: string;
  readonly bytes: Uint8Array;
  readonly base64: string;
} {
  const width = input.paperWidthChars ?? 32;
  const divider = '-'.repeat(width);
  const lines: string[] = [
    input.shopName.trim().toUpperCase(),
    input.branchName.trim(),
    divider,
    `Ticket: ${input.ticketNumber}`,
    `Fecha:  ${input.issuedAtIso.slice(0, 16).replace('T', ' ')} UTC`,
    divider,
  ];

  let subtotalMinor = 0;
  for (const item of input.items) {
    const qty = Math.max(1, Math.trunc(item.quantity));
    const lineTotal = qty * Math.trunc(item.unitPriceMinor);
    subtotalMinor += lineTotal;
    lines.push(
      padColumns(
        `${qty}x ${item.label.trim()}`,
        formatMinorExact(lineTotal, input.currency),
        width,
      ),
    );
  }

  const tipMinor = Math.max(0, Math.trunc(input.tipMinor ?? 0));
  const totalMinor = subtotalMinor + tipMinor;

  lines.push(divider);
  lines.push(padColumns('SUBTOTAL', formatMinorExact(subtotalMinor, input.currency), width));
  if (tipMinor > 0) {
    lines.push(padColumns('PROPINA', formatMinorExact(tipMinor, input.currency), width));
  }
  lines.push(padColumns('TOTAL', formatMinorExact(totalMinor, input.currency), width));
  lines.push(padColumns('PAGO', input.paymentMethod.trim().toUpperCase(), width));
  lines.push(divider);
  lines.push('Gracias por su visita — BARBETHEUS');

  const textPreview = lines.join('\n');

  // ESC @ (init) + text bytes + LF LF LF + GS V 66 0 (partial cut)
  const encoder = new TextEncoder();
  const bodyBytes = encoder.encode(`${textPreview}\n\n\n`);
  const initCmd = new Uint8Array([0x1b, 0x40]);
  const cutCmd = new Uint8Array([0x1d, 0x56, 0x42, 0x00]);
  const bytes = new Uint8Array(initCmd.length + bodyBytes.length + cutCmd.length);
  bytes.set(initCmd, 0);
  bytes.set(bodyBytes, initCmd.length);
  bytes.set(cutCmd, initCmd.length + bodyBytes.length);

  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const base64 = btoa(binary);
  return { textPreview, bytes, base64 };
}
