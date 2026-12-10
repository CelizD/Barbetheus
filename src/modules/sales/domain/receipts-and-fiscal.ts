import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';

export interface ReceiptLineItem {
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly lineTotalMinor: number;
}

export interface EscPosReceiptInput {
  readonly businessName: string;
  readonly branchName: string;
  readonly saleId: string;
  readonly issuedAtIso: string;
  readonly currency: CurrencyCode;
  readonly widthMm: 58 | 80;
  readonly lines: readonly ReceiptLineItem[];
  readonly subtotalMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
}

export interface EscPosReceiptOutput {
  readonly widthMm: 58 | 80;
  readonly columns: 32 | 48;
  readonly plainText: string;
  readonly escPosBase64: string;
}

export interface Cfdi40DraftInput {
  readonly folio: string;
  readonly issuedAtIso: string;
  readonly currency: CurrencyCode;
  readonly issuerRfc: string;
  readonly issuerName: string;
  readonly issuerFiscalRegime: string;
  readonly expeditionPostalCode: string;
  readonly recipientRfc: string;
  readonly recipientName: string;
  readonly recipientPostalCode: string;
  readonly recipientFiscalRegime: string;
  readonly cfdiUse: string;
  readonly lines: readonly ReceiptLineItem[];
  readonly subtotalMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
}

const RFC_PATTERN = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const POSTAL_PATTERN = /^\d{5}$/;
const REGIME_PATTERN = /^\d{3}$/;

/**
 * Formats integer minor units as exact decimal string (e.g. 35050 -> "350.50") without floating-point drift.
 */
export function formatMinorDecimal(amountMinor: number): string {
  const sign = amountMinor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(amountMinor));
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${cents}`;
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function padRow(left: string, right: string, cols: number): string {
  const maxLeft = Math.max(1, cols - right.length - 1);
  const clippedLeft = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, cols - clippedLeft.length - right.length);
  return `${clippedLeft}${' '.repeat(spaces)}${right}`;
}

/**
 * Generates an ESC/POS 58mm (32-col) or 80mm (48-col) thermal POS ticket + raw ESC/POS bytes.
 */
export function buildEscPosReceipt(input: EscPosReceiptInput): EscPosReceiptOutput {
  const columns: 32 | 48 = input.widthMm === 58 ? 32 : 48;
  const divider = '-'.repeat(columns);
  const rows: string[] = [
    input.businessName.slice(0, columns),
    input.branchName.slice(0, columns),
    `Ticket: ${input.saleId.slice(0, 8).toUpperCase()}`,
    `Fecha: ${input.issuedAtIso.slice(0, 19).replace('T', ' ')}Z`,
    divider,
  ];

  for (const line of input.lines) {
    const label = `${line.quantity}x ${line.description}`;
    const price = `${input.currency} ${formatMinorDecimal(line.lineTotalMinor)}`;
    rows.push(padRow(label, price, columns));
  }

  rows.push(divider);
  rows.push(
    padRow('SUBTOTAL', `${input.currency} ${formatMinorDecimal(input.subtotalMinor)}`, columns),
  );
  rows.push(
    padRow('IMPUESTOS', `${input.currency} ${formatMinorDecimal(input.taxMinor)}`, columns),
  );
  rows.push(padRow('TOTAL', `${input.currency} ${formatMinorDecimal(input.totalMinor)}`, columns));
  rows.push(divider);
  rows.push('Gracias por tu visita - BARBETHEUS');

  const plainText = rows.join('\n');

  // ESC @ (init), UTF-8 text body, LF x 3, GS V 0 (full cut)
  const initBytes = Buffer.from([0x1b, 0x40]);
  const bodyBytes = Buffer.from(`${plainText}\n\n\n`, 'utf8');
  const cutBytes = Buffer.from([0x1d, 0x56, 0x00]);
  const escPosBase64 = Buffer.concat([initBytes, bodyBytes, cutBytes]).toString('base64');

  return {
    widthMm: input.widthMm,
    columns,
    plainText,
    escPosBase64,
  };
}

/**
 * Validates fiscal fields and builds a standards-aligned CFDI 4.0 XML draft ready for PAC stamping.
 */
export function buildCfdi40DraftXml(input: Cfdi40DraftInput): string {
  if (!RFC_PATTERN.test(input.issuerRfc)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'issuerRfc', issue: 'Invalid Mexican RFC format.' }],
    });
  }
  if (!RFC_PATTERN.test(input.recipientRfc)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'recipientRfc', issue: 'Invalid Mexican RFC format.' }],
    });
  }
  if (
    !POSTAL_PATTERN.test(input.expeditionPostalCode) ||
    !POSTAL_PATTERN.test(input.recipientPostalCode)
  ) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'postalCode', issue: 'Postal code must be 5 numeric digits.' }],
    });
  }
  if (
    !REGIME_PATTERN.test(input.issuerFiscalRegime) ||
    !REGIME_PATTERN.test(input.recipientFiscalRegime)
  ) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'fiscalRegime', issue: 'Fiscal regime must be a 3-digit SAT code.' }],
    });
  }
  if (input.lines.length === 0) {
    throw new AppError('RULE_VIOLATION', {
      details: [{ field: 'lines', issue: 'At least one concept is required for CFDI 4.0.' }],
    });
  }

  const fecha = input.issuedAtIso.slice(0, 19);
  const conceptsXml = input.lines
    .map(
      (line) =>
        `    <cfdi:Concepto ClaveProdServ="85121800" Cantidad="${line.quantity}" ClaveUnidad="E48" Descripcion="${escapeXml(line.description)}" ValorUnitario="${formatMinorDecimal(line.unitPriceMinor)}" Importe="${formatMinorDecimal(line.lineTotalMinor)}" ObjetoImp="02" />`,
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Folio="${escapeXml(input.folio)}" Fecha="${escapeXml(fecha)}" SubTotal="${formatMinorDecimal(input.subtotalMinor)}" Moneda="${input.currency}" Total="${formatMinorDecimal(input.totalMinor)}" TipoDeComprobante="I" Exportacion="01" LugarExpedicion="${input.expeditionPostalCode}">`,
    `  <cfdi:Emisor Rfc="${input.issuerRfc}" Nombre="${escapeXml(input.issuerName)}" RegimenFiscal="${input.issuerFiscalRegime}" />`,
    `  <cfdi:Receptor Rfc="${input.recipientRfc}" Nombre="${escapeXml(input.recipientName)}" DomicilioFiscalReceptor="${input.recipientPostalCode}" RegimenFiscalReceptor="${input.recipientFiscalRegime}" UsoCFDI="${escapeXml(input.cfdiUse)}" />`,
    '  <cfdi:Conceptos>',
    conceptsXml,
    '  </cfdi:Conceptos>',
    `  <cfdi:Impuestos TotalImpuestosTrasladados="${formatMinorDecimal(input.taxMinor)}" />`,
    '</cfdi:Comprobante>',
  ].join('\n');
}
