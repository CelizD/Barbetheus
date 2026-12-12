# ADR-011: Facturación SaaS (Stripe), ciclo de vida del tenant y límites de plan en base de datos

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `FR-017`, `BR-003`, `BR-069`, `BR-070`, ADR-002, ADR-009, ADR-010

## Contexto

`core.saas_subscriptions` existía, pero: (1) los límites de plan solo se consultaban en un endpoint informativo y nunca se aplicaban al crear sucursales o personal; (2) cualquier owner podía `PUT` su propio plan/estado (plan gratis y reactivación sin pagar); (3) no existía proveedor de pago, trial ni suspensión automática; (4) un tenant suspendido seguía escribiendo.

## Decisión

- **Proveedor:** Stripe (Checkout + Billing Portal) tras un adaptador mínimo con `fetch` (sin SDK nuevo). Mercado Pago queda fuera de este ADR; el esquema usa `billing_provider` para añadirlo. Los precios provienen de `STRIPE_PRICE_*`; límites y precios mostrados siempre salen del catálogo propio (`SAAS_PLAN_CATALOG`), nunca del payload del proveedor.
- **Webhook** `/api/v1/webhooks/billing`: autenticado solo por firma HMAC sobre el cuerpo crudo (tolerancia 5 min). `core.billing_apply_event` (SECURITY DEFINER) es idempotente por `(provider, event_id)`, resuelve el tenant por el vínculo guardado o por `metadata.tenant_id` que nosotros fijamos en el checkout, nunca re-apunta una suscripción ya vinculada, no retrocede el periodo pagado ante eventos desordenados y no revive estados terminales con un `payment_failed` tardío.
- **Estados:** onboarding legacy crea `trialing` (14 días, plan elegido del catálogo; `starter` solo como valor por defecto para clientes API anteriores). `invoice.paid` → `active`; `invoice.payment_failed` → `past_due` (gracia de 7 días); fin de trial sin pago o gracia vencida → `suspended`; `customer.subscription.deleted` o `cancel_at_period_end` cumplido → `canceled`. `core.effective_subscription_status` aplica las reglas de tiempo al instante (sin esperar al cron) y el cron `/cron/billing-lifecycle` las persiste con historial inmutable. Nunca se borran datos; `retention_until` = 90 días.
- **Autoservicio acotado:** `PUT /subscriptions` ya no permite subir de plan (salvo elegir plan durante el trial sin suscripción de proveedor), activar ni reactivar; sí permite bajar de plan y cancelar si no hay suscripción de proveedor. Subir/reactivar solo vía checkout y webhook. Requiere sesión interactiva con MFA/reauth.
- **Límites en BD:** triggers `BEFORE INSERT/UPDATE OF status` en `core.branches` e `iam.memberships` llaman a `core.assert_plan_allows` (bloquea fila de suscripción con `FOR UPDATE` para serializar creaciones concurrentes). Error SQLSTATE `P0402` → `422 RULE_VIOLATION` (límite) o `402 SUBSCRIPTION_INACTIVE` (suspendida). Cubre cualquier ruta de código, incluidas futuras.
- **Bloqueo de escrituras (BR-070):** `resolveRequestActor` rechaza con 402 cualquier petición que no sea de lectura mientras la suscripción esté suspendida/cancelada, salvo `/subscriptions`, `/iam/`, `/exports` y `/superadmin`. Un tenant sin fila se comporta como trial nuevo.

## Alternativas

1. **Solo comprobación en servicios TypeScript:** descartada: omitible por rutas nuevas y con carrera en creaciones concurrentes.
2. **SDK oficial de Stripe:** descartado por tamaño/superficie; solo se usan dos endpoints y verificación de firma.
3. **Confiar en el estado del proveedor sin copia local:** descartado: las lecturas por petición deben ser baratas y funcionar si el proveedor cae.

## Consecuencias y riesgos

- Decisiones de producto que **requieren confirmación**: duración del trial (14 d), gracia (7 d), retención (90 d) y precios del catálogo (valores ya existentes en el repositorio).
- El cron corre una vez al día: un trial vencido se bloquea al instante (regla efectiva), pero el estado persistido y su evento se registran en la siguiente ejecución.
- UI: `/billing` (`BillingPanel`) muestra plan, estado efectivo, uso vs. límites, avisos de gracia/suspensión (datos conservados), catálogo de planes, checkout/portal (solo redirige a URLs `https:`) y cancelación con confirmación para tenants sin suscripción de proveedor. Pide MFA/reautenticación enlazando a `/security`.
- Pendiente: facturación fiscal (CFDI) de la suscripción SaaS, Mercado Pago, reintentos/dunning por correo, purga al vencer la retención.
