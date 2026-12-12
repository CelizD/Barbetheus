# ADR-007: Reserva pública anónima (portal `/book/[slug]`)

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** FR-015, BR-014, BR-022, SEC-003, SEC-004

## Contexto

El portal público mostraba barberos, reseñas y planes VIP inventados y "confirmaba" reservas sin llamar al servidor. No existía ninguna ruta anónima para reservar.

## Decisión

- **Rutas públicas** `GET /public/{slug}/availability` y `POST /public/{slug}/appointments`. El tenant se resuelve en servidor con `core.resolve_public_tenant_id(slug)` (SECURITY DEFINER; solo tenants activos con `portal_branding.public_enabled`). Nunca se acepta `tenantId` del cliente.
- **Actor sintético de mínimo privilegio** (rol `customer`, solo `booking.read` y `booking.write`) para reutilizar `searchAvailability` y `confirmAppointment`; todo corre bajo RLS del tenant.
- **Token de slot firmado** (HMAC con `TENANT_HASH_SALT`, 10 min, ligado a tenant/sucursal/recurso/servicio/horario). La reserva toma todos los datos del token, no del cuerpo; token falso, vencido o de otro tenant → 409 `SLOT_UNAVAILABLE` sin filtrar información.
- **Doble reserva:** la exclusión GiST de PostgreSQL decide (409 para los perdedores concurrentes). `Idempotency-Key` obligatoria (8–128) con repetición 200.
- **Límites:** 60/min por IP en disponibilidad; 10/h por IP y 5/día por contacto en reservas (ADR-005).
- **Cliente:** se busca por email/teléfono en el tenant; si existe se reutiliza **sin sobrescribir ni devolver datos**; si no, se crea. Consentimiento transaccional obligatorio; marketing opcional y desactivado por defecto, con evidencia `public_portal`.
- **UI:** el flujo agrega paso de fecha/hora con horarios reales y barbero opcional (de los recursos con horario libre). Se eliminan los barberos/reseñas ficticios y el botón VIP no funcional del portal público.

## Alternativas

- Captcha: requiere servicio externo y decisión de producto; pendiente.
- Crear cuenta/OTP de contacto: más fricción; se difiere.

## Consecuencias / pendiente

- La validez del slot se comprueba al consultar disponibilidad; cierres posteriores no se reverifican (la GiST sí evita solapes).
- No se encola aún confirmación por email/WhatsApp (no hay política evento→mensaje).
- Reintento con token vencido devuelve `SLOT_UNAVAILABLE`, no la repetición.
- Sin depósitos/pagos en la reserva pública; sin captcha.
