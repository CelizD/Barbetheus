export type BillingNotificationKind =
  | 'payment_failed'
  | 'payment_reminder_3d'
  | 'payment_final_warning'
  | 'suspended'
  | 'canceled'
  | 'reactivated'
  | 'trial_ending'
  | 'purge_warning';

export interface BillingEmailContext {
  readonly tenantName: string;
  readonly billingUrl: string;
  readonly periodEnd: Date | null;
  readonly retentionUntil: Date | null;
}

export interface RenderedBillingEmail {
  readonly subject: string;
  readonly textBody: string;
}

const date = (d: Date | null, locale: string): string =>
  d ? new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(d) : '—';

/** Strips control characters so a tenant name can never inject headers/lines into the e-mail. */
function safeName(name: string): string {
  return name
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 80);
}

interface Copy {
  readonly subject: string;
  readonly body: readonly string[];
}

function copyFor(kind: BillingNotificationKind, ctx: BillingEmailContext, l: 'es' | 'en'): Copy {
  const loc = l === 'es' ? 'es-MX' : 'en-US';
  const end = date(ctx.periodEnd, loc);
  const keep = date(ctx.retentionUntil, loc);
  const es = l === 'es';
  switch (kind) {
    case 'payment_failed':
      return es
        ? {
            subject: 'No pudimos cobrar tu suscripción de BARBETHEUS',
            body: [
              'No pudimos procesar el último pago de tu suscripción.',
              'Tu cuenta sigue funcionando durante 7 días; actualiza tu método de pago para evitar la suspensión.',
            ],
          }
        : {
            subject: 'We could not charge your BARBETHEUS subscription',
            body: [
              'We could not process the latest payment for your subscription.',
              'Your account keeps working for 7 days; update your payment method to avoid suspension.',
            ],
          };
    case 'payment_reminder_3d':
      return es
        ? {
            subject: 'Recordatorio: pago pendiente de tu suscripción',
            body: [
              'Tu pago sigue pendiente. Quedan unos 4 días antes de que la cuenta se suspenda.',
            ],
          }
        : {
            subject: 'Reminder: your subscription payment is still due',
            body: [
              'Your payment is still pending. About 4 days remain before the account is suspended.',
            ],
          };
    case 'payment_final_warning':
      return es
        ? {
            subject: 'Último aviso: tu cuenta se suspenderá mañana',
            body: [
              'Si no se regulariza el pago, tu cuenta se suspenderá en aproximadamente 24 horas.',
              'Podrás seguir consultando y exportando tus datos, pero no registrar nuevas operaciones.',
            ],
          }
        : {
            subject: 'Final notice: your account will be suspended tomorrow',
            body: [
              'If payment is not settled, your account will be suspended in about 24 hours.',
              'You will still be able to view and export your data, but not record new operations.',
            ],
          };
    case 'suspended':
      return es
        ? {
            subject: 'Tu cuenta de BARBETHEUS está suspendida',
            body: [
              'Tu cuenta quedó suspendida. Tus datos están a salvo y puedes consultarlos y exportarlos.',
              `Se conservarán hasta el ${keep}. Elige un plan para reactivarla.`,
            ],
          }
        : {
            subject: 'Your BARBETHEUS account is suspended',
            body: [
              'Your account is suspended. Your data is safe and you can still view and export it.',
              `It will be kept until ${keep}. Choose a plan to reactivate it.`,
            ],
          };
    case 'canceled':
      return es
        ? {
            subject: 'Tu suscripción de BARBETHEUS fue cancelada',
            body: [
              'Tu suscripción fue cancelada. No borramos tus datos: se conservan hasta el ' +
                keep +
                '.',
              'Puedes reactivarla cuando quieras desde Plan y facturación.',
            ],
          }
        : {
            subject: 'Your BARBETHEUS subscription was canceled',
            body: [
              `Your subscription was canceled. Your data is not deleted: it is kept until ${keep}.`,
              'You can reactivate it any time from Plan & billing.',
            ],
          };
    case 'reactivated':
      return es
        ? {
            subject: 'Tu cuenta de BARBETHEUS está activa de nuevo',
            body: ['Recibimos tu pago y tu cuenta volvió a estar activa. ¡Gracias!'],
          }
        : {
            subject: 'Your BARBETHEUS account is active again',
            body: ['We received your payment and your account is active again. Thank you!'],
          };
    case 'purge_warning':
      return es
        ? {
            subject: 'Aviso: tus datos personales se eliminarán pronto',
            body: [
              `Tu cuenta sigue inactiva. El ${keep} eliminaremos de forma definitiva los datos personales de tu negocio (clientes, personal, mensajes y credenciales).`,
              'Antes de esa fecha puedes exportar tu información, o reactivar tu cuenta eligiendo un plan.',
              'Los registros financieros y fiscales se conservan sin datos personales legibles.',
            ],
          }
        : {
            subject: 'Notice: your personal data will be erased soon',
            body: [
              `Your account is still inactive. On ${keep} we will permanently erase your business's personal data (customers, staff, messages and credentials).`,
              'Before then you can export your information, or reactivate your account by choosing a plan.',
              'Financial and tax records are kept without readable personal data.',
            ],
          };
    case 'trial_ending':
      return es
        ? {
            subject: 'Tu prueba gratuita de BARBETHEUS termina pronto',
            body: [
              `Tu prueba termina el ${end}.`,
              'Elige un plan antes de esa fecha para no interrumpir tu operación.',
            ],
          }
        : {
            subject: 'Your BARBETHEUS free trial ends soon',
            body: [
              `Your trial ends on ${end}.`,
              'Choose a plan before then to avoid interrupting your operation.',
            ],
          };
  }
}

/**
 * Renders a bilingual (es + en) plain-text billing notice. Contains no payment data, tokens or
 * personal data beyond the business name; the only link is the tenant's own billing page.
 */
export function renderBillingEmail(
  kind: BillingNotificationKind,
  ctx: BillingEmailContext,
): RenderedBillingEmail {
  const es = copyFor(kind, ctx, 'es');
  const en = copyFor(kind, ctx, 'en');
  const name = safeName(ctx.tenantName);
  return {
    subject: `${es.subject} / ${en.subject}`.slice(0, 200),
    textBody: [
      `Hola, ${name}:`,
      '',
      ...es.body,
      `Plan y facturación: ${ctx.billingUrl}`,
      '',
      '— — —',
      '',
      `Hello, ${name}:`,
      '',
      ...en.body,
      `Plan & billing: ${ctx.billingUrl}`,
      '',
      'BARBETHEUS',
    ].join('\n'),
  };
}
