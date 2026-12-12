# ADR-012: Avisos de cobranza (dunning) al propietario del tenant

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `FR-017`, `BR-062`, `BR-070`, ADR-011

## Contexto

El ciclo de vida de ADR-011 suspendía cuentas sin avisar al cliente: un pago fallido o un trial por vencer pasaban inadvertidos.

## Decisión

- **Tabla `core.billing_notifications`** (deny-all para `barbetheus_app`; solo funciones `SECURITY DEFINER`), única por `(tenant, kind, dedupe_key)` ⇒ idempotente.
- **Disparo desde el historial inmutable:** un trigger sobre `core.saas_subscription_events` encola `payment_failed`, `suspended`, `canceled` y `reactivated`; ninguna ruta (webhook, cron, acción del tenant) puede olvidarlo. Los fallos repetidos del mismo episodio no duplican (el evento solo existe al cambiar de estado).
- **Recordatorios por tiempo** (`core.billing_enqueue_reminders`, ejecutado por el cron): `trial_ending` (≤ 3 días), `payment_reminder_3d` y `payment_final_warning` (día 6 de la gracia de 7).
- **Entrega:** `claim_billing_notifications` (lease + `SKIP LOCKED`) resuelve el destinatario como la credencial **owner activa del propio tenant**; sin correo → fallo permanente (nunca se adivina). Resend con clave de idempotencia por aviso; reintento con _backoff_ 5 min × 4^n, máx. 5 intentos (BR-062). Sin `RESEND_*` el cron no reclama (no gasta intentos).
- **Contenido:** texto plano bilingüe es/en, sin datos de pago ni tokens; único enlace: `/billing` propio. El nombre del negocio se sanea (sin saltos de línea). Son avisos transaccionales de servicio, no marketing (no requieren consentimiento BR-063).

## Consecuencias

- Cadencia diaria del cron ⇒ los avisos llegan con hasta 24 h de retraso.
- No hay preferencia de idioma por tenant: se envía es + en. Pendiente: copia a otros administradores, canal WhatsApp/SMS y plantillas editables.
