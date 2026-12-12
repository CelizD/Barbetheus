# ADR (0006): Despacho real del outbox transaccional

- **Estado:** Aceptado · **Fecha:** 2026-12-12 · **Ref.:** BR-060..BR-063, SEC-008, `OFFLINE/MESSAGING` specs
- Nota de numeración: este archivo sigue la secuencia de `docs/adr/`; no sustituye al "ADR-006" de webhooks citado en comentarios y especificaciones.

## Contexto

`/cron/dispatch-outbox` solo marcaba eventos como `published`; los adaptadores Resend/WhatsApp nunca se invocaban, por lo que ningún mensaje salía. Además `audit.outbox_events` es FORCE-RLS por tenant y el cron no tiene contexto de tenant.

## Decisión

- Migración `0026`: `audit.claim_outbox_events(limit)` (SECURITY DEFINER, `FOR UPDATE SKIP LOCKED`, estado `processing` con arrendamiento de 5 min, reclamo de huérfanos) y `audit.finish_outbox_event(...)`. Solo exponen el lote reclamado.
- `dispatchOutboxBatch` (`src/modules/messaging`): para `messaging.dispatch_requested` carga el mensaje y el contacto **actual** del cliente (el outbox y `messages` guardan solo el destinatario enmascarado: no se duplica PII), llama al proveedor **fuera** de cualquier transacción y registra el intento con `applyDeliveryAttempt` (entrega inmutable, backoff exponencial BR-062, fallo permanente al agotar `max_attempts`). Idempotency-Key del proveedor: `msg-<id>-<intento>`.
- Se re-verifica el consentimiento de marketing al enviar (BR-063) y se omiten mensajes `invalidated`/`suppressed` (BR-061).
- Canal sin credenciales: el evento se pospone 15 min sin consumir intentos. Fallos inesperados: reintento con backoff y `failed` tras 5.
- Otros eventos de dominio (`sale.paid`, `appointment.*`…) se confirman sin consumidor.
- `docker-compose.prod.yml` exige `CRON_SECRET`.

## Consecuencias / pendiente

- Mensajes sin `customerId` (destinatario libre) o con cliente sin email/teléfono válido (E.164) fallan de forma permanente `recipient_unavailable`; canales `sms`/`webhook` no tienen proveedor (`channel_not_supported`).
- WhatsApp envía el cuerpo renderizado como único parámetro de plantilla; las plantillas de Meta deben definirse con ese formato (o guardar variables por separado más adelante).
- Ningún evento de dominio genera aún mensajes automáticamente (p. ej. recordatorio al confirmar cita): requiere política de plantillas/consentimientos definida por producto.
- Web Push (`messaging.push_subscriptions`) y Stripe siguen sin consumidor de outbox.
- El cron debe invocarse con frecuencia (≈1 min) y el proveedor externo no es transaccional con la BD: un fallo entre el envío y el registro puede repetir el envío; mitigado por la Idempotency-Key del proveedor (Resend).
