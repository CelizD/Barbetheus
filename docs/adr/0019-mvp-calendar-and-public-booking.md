# MVP-05 — Agenda y reservas

## Alcance

Implementación candidata para el perfil MVP; depende de MVP-03 y MVP-04. Una ubicación por negocio, con calendario diario/semanal en la zona horaria del local. Dueño y recepción administran las citas; barbero consulta exclusivamente las propias. Las nuevas citas se confirman inmediatamente; el estado pendiente sigue disponible para citas existentes. No hay pagos en línea ni registro público de cuentas.

## Contrato

- GET /api/v1/mvp/agenda: fecha local opcional, days=1 o 7, sesión de personal.
- GET /api/v1/public/{slug}/availability: fecha, servicio y barbero opcional; solo barberías habilitadas con contrato vigente. Sin datos del cliente.
- POST /api/v1/public/{slug}/appointments: token de horario firmado, nombre, correo, teléfono, consentimiento de correo; Idempotency-Key requerido. Respuesta mínima. Token vigente para reintentos; no es una sesión.
- POST /api/v1/appointments/{id}/status: estado y versión; solo dueño/recepción. Reprogramación y cancelación con control de versión.
- El dueño habilita o deshabilita el enlace público desde configuración; inicia deshabilitado.

## Integridad y seguridad

El servidor resuelve el negocio desde el slug, autentica al personal, valida servicios y horarios de MVP-04, y utiliza transacciones con RLS, bloqueo de ubicación y exclusión de intervalos de PostgreSQL. La reserva y CRM se guardan atómicamente. El cliente se reutiliza solamente si coincide exactamente correo y teléfono normalizados de un único registro activo del mismo negocio; no se modifica ni combina su ficha. Las cuotas públicas por negocio y origen limitan abuso; no guardan IP en claro y pueden afectar tráfico legítimo intenso. El formulario no concede consentimiento de marketing.

## Correo

Confirmación, cancelación, reprogramación y recordatorio a 24 horas (si la cita se crea con suficiente antelación) se encolan en la misma transacción solo si se autoriza correo. Al editar o cancelar se invalidan recordatorios obsoletos. No se envían correos reales en pruebas. Se reutiliza el dispatcher Resend existente; el cron diario actual no garantiza puntualidad. Antes de producción configurar proveedor, secreto de cron y un programador autorizado frecuente (5–15 minutos) según el plan de infraestructura, y validar entrega, reintentos y retrasos. No se cambian secretos ni planes de hosting.

## Evidencias requeridas

Migración 0036 aditiva; pruebas sintéticas de portal deshabilitado, reserva concurrente, idempotencia, aislamiento, CRM, agenda y cancelación. Ejecutar CI completo, pruebas de migraciones y aislamiento, y verificar recorrido público y staff antes de integrar. Estado: candidato, sin certificación de producción.
