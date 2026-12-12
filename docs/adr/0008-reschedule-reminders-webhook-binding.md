# ADR-008: Integridad de reprogramación, recordatorios y webhook ligado al tenant

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** BR-015, BR-061, BR-010, BR-006, SEC-008

## Contexto

1. Reprogramar no validaba versión, estado, sucursal, horario, cierres, habilidad del recurso ni duración, y podía mover citas al pasado.
2. `invalidateAppointmentReminders` nunca se llamaba: tras cancelar o reprogramar seguían en cola recordatorios del horario anterior.
3. El webhook firmaba `timestamp.cuerpo` pero tomaba el tenant de la cabecera `X-Tenant-Id` **sin firmar**: una petición válida capturada podía reenviarse contra otro tenant.

## Decisión

- **Reprogramar** exige `If-Match` (versión; 400 si falta, 409 `CONFLICT` si está desactualizada) y devuelve `ETag`. Dentro de la misma transacción con bloqueo de fila: acceso a la sucursal de la cita, estado `confirmed`, inicio futuro, misma duración, recurso activo de la sucursal con habilidad para todos los servicios, dentro de horario (recurso o sucursal) y sin cierres. La GiST sigue siendo la autoridad de solapes.
- **Recordatorios:** `messaging.invalidateQueuedAppointmentMessages` (dentro de la transacción del llamador) invalida los mensajes en cola al reprogramar y al pasar a cancelada/expirada/no_show/completada; el conteo queda en la auditoría. La transición de estado también valida el acceso a la sucursal.
- **Webhook:** firma `v2=HMAC(secret, "<ts>.<tenantId>.<cuerpo>")`. Cambiar `X-Tenant-Id` invalida la firma. Tenant inexistente → 404. Se retira el formato `v1=` (sin consumidores en el repositorio).

## Alternativas

- Secreto por tenant: aísla aún más a emisores distintos, pero requiere gestión de secretos por tenant; pendiente. Hoy un emisor con el secreto compartido puede firmar para cualquier tenant.
- Actualizar `appointment_items.resource_id` al cambiar de barbero: es un snapshot congelado (sin UPDATE); el recurso vigente está en `resource_allocations`.

## Consecuencias / pendiente

- **Cambio incompatible interno:** los emisores de webhook deben firmar con el tenant y `v2=`; los clientes de reprogramación deben enviar `If-Match`. La UI actual no llama a reprogramar.
- Horarios y cierres se evalúan en UTC igual que la búsqueda de disponibilidad (misma limitación existente).
- No se re-encolan recordatorios para el nuevo horario (no hay planificador automático aún).
