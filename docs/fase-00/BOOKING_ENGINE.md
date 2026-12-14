# BARBETHEUS — Motor de reservaciones

**Versión:** 1.0 · **Requisitos:** FR-004, FR-005, FR-006 · **Reglas:** BR-010–019

## 1. Objetivo

Producir disponibilidad confiable y gestionar el ciclo de vida de citas, visitas sin cita y lista de espera sin doble reservación. PostgreSQL decide la confirmación; Redis puede acelerar búsquedas o holds, pero no es fuente de verdad.

## 2. Entradas de disponibilidad

- Empresa, sucursal y zona IANA.
- Servicios/variantes, duración, buffers antes/después y recursos requeridos.
- Horario de sucursal y recurso, descansos, cierres, ausencias y bloqueos.
- Aptitudes, sucursales asignadas, capacidad y preferencias.
- Reservas existentes y holds vigentes.
- Ventana mínima/máxima de anticipación, incremento de slots y política del canal.

El motor convierte la fecha local a instantes UTC, trata explícitamente horas inexistentes/ambiguas por DST y devuelve zona/offset. El intervalo ocupado incluye buffers y usa `[inicio, fin)`.

## 3. Algoritmo de búsqueda

1. Validar servicio, canal, sucursal, fecha y número de personas.
2. Resolver recursos elegibles y duración efectiva.
3. Construir intervalos de trabajo en la zona de sucursal.
4. Restar descansos, cierres, bloqueos, ausencias, citas y holds.
5. Intersectar disponibilidad de todos los recursos requeridos.
6. Ajustar al incremento configurado, anticipación y capacidad.
7. Ordenar por hora, preferencia y carga equilibrada; paginar.
8. Devolver opciones con `slot_token` breve firmado, sin promesa de disponibilidad.

La búsqueda es determinista para las mismas entradas y versión de configuración. No devuelve datos personales de otros clientes.

## 4. Confirmación transaccional

`POST /appointments` requiere `Idempotency-Key`, `slot_token`, cliente y servicios. En una transacción:

1. Autenticar/autorización o validar flujo público.
2. Bloquear/validar hold y su expiración.
3. Recalcular reglas esenciales y versión de precio/política.
4. Insertar cita, ítems y asignaciones.
5. La exclusión GiST impide solapamientos confirmados.
6. Persistir outbox de notificación y auditoría.
7. Confirmar y devolver la misma respuesta para reintentos con la misma clave/payload.

Conflicto de constraint devuelve `409 SLOT_UNAVAILABLE` con enlace a nueva búsqueda. Mismo idempotency key con payload distinto devuelve `409 IDEMPOTENCY_MISMATCH`.

## 5. Máquina de estados

| Desde | Hacia | Condición |
|---|---|---|
| `hold` | `pending`, `confirmed`, `expired` | pago/aprobación o vencimiento |
| `pending` | `confirmed`, `cancelled`, `expired` | política de confirmación |
| `confirmed` | `checked_in`, `cancelled`, `no_show` | actor autorizado y ventana válida |
| `checked_in` | `in_service`, `cancelled` | recurso asignado; cancelación excepcional |
| `in_service` | `completed` | servicios y prestadores finales registrados |

Reprogramar crea una revisión/evento: asegura el intervalo nuevo y libera el anterior atómicamente. Estados terminales no se reabren; una corrección crea cita relacionada o evento administrativo.

## 6. Políticas

La cita congela versión de cancelación, anticipo y no-show. Cancelaciones registran actor, canal, fecha y motivo; si aplica, disparan reembolso por flujo financiero. Anticipos se asocian a la cita y después a venta/crédito. Capacidad grupal se modela como unidades de recurso, no como múltiples reservas desconectadas.

Asignación “cualquier barbero” selecciona solo recursos aptos; puede balancear carga, pero el resultado queda fijado al confirmar. Cambios de recurso vuelven a validar conflictos.

## 7. Visitas sin cita y espera

Una visita `walk_in` puede asignarse a intervalo disponible inmediato o entrar a lista de espera con servicios, preferencia y estimación no garantizada. Al liberarse un hueco, se crea oferta con expiración. Confirmar la oferta utiliza el mismo flujo transaccional; no se reserva por enviar una notificación.

## 8. Concurrencia, fallos y reconciliación

- Restricción de base como última barrera; nivel de aislamiento/locks limitado a filas/rangos necesarios.
- Confirmación: bloqueo transaccional de idempotencia por empresa, actor, endpoint y clave; después bloqueo de sucursal compatible con la política del canal y bloqueo transaccional de recurso por empresa. Releer las asignaciones confirmadas bajo el bloqueo antes de escribir, manteniendo el intervalo semiabierto `[inicio, fin)` y la exclusión GiST. Reprogramaciones toman los recursos de origen y destino en orden estable. Los locks se liberan al commit/rollback; no dependen de Redis.
- Holds tienen TTL y un trabajo elimina/marca expirados de forma idempotente.
- Outbox evita cita confirmada sin evento de notificación; el envío puede ser posterior.
- Si falla el pago tras un hold, este vence o se libera; webhook tardío se reconcilia sin crear otra cita.
- Un proceso detecta citas/holds/pagos huérfanos y genera alerta, nunca reparación silenciosa financiera.

## 9. API y eventos

Endpoints: `GET /availability`, `POST /booking-holds`, `POST /appointments`, `GET/PATCH /appointments/{id}`, `POST /appointments/{id}/cancel`, `/reschedule`, `/check-in`, `/start`, `/complete`, y recursos de espera. Eventos: `appointment.held`, `.confirmed`, `.rescheduled`, `.cancelled`, `.checked_in`, `.completed`, `.no_show`, `waitlist.offer_created`.

## 10. Métricas y pruebas

Métricas: p95 de búsqueda/confirmación, tasa de conflicto, conversión, no-show, expiración de holds y ocupación. Pruebas: límites contiguos, buffers, múltiples servicios/recursos, DST, cierres, permisos, 50+ confirmaciones simultáneas del mismo slot (exactamente una gana), reintentos idempotentes, reprogramación atómica y fallos de proveedor.

## 11. Criterios de aceptación

- No existen asignaciones confirmadas solapadas para el mismo recurso.
- La disponibilidad publicada nunca se trata como garantía.
- Todo cambio conserva historial, actor y política aplicada.
- Los mensajes son consecuencia de una transacción confirmada.
- Los conflictos se explican al operador sin revelar otras citas.
