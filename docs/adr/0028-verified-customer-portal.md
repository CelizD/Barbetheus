# ADR-0028 — Portal privado del cliente y registro de llegada

## Contexto

FR-005/006/015, BR-010..019, SEC-003/004/007, DB-003. Los datos de citas pertenecen al tenant; un folio, teléfono o correo escrito en una reserva no acredita identidad. El propietario del producto eligió una cuenta con contraseña y correo verificado.

## Decisión

- Legacy únicamente. Resolver el comercio publicado y su suscripción desde PostgreSQL; acceso separado de IAM de empleados con cookies HttpOnly y SameSite Strict, origen permitido y token opaco almacenado solamente como hash.
- Registro y recuperación por código aleatorio de un uso, enviado por Resend; no se colocan credenciales en URLs. Contraseña scrypt con política existente. Recuperación invalida sesiones y códigos. Límite por comercio, IP y correo seudonimizado.
- Vincular a CRM solamente si hay una coincidencia única y activa de correo al verificarlo; cambios posteriores revocan credenciales. No vincular por nombre, teléfono ni folio. Clientes sin ficha única ven historial vacío y pueden verificar nuevamente tras corregir su ficha con recepción.
- Historial acotado a 100 citas vinculadas; las citas sin customer_id histórico no se atribuyen por deducción.
- Cancelación autoservicio únicamente en nueva reserva pública sin anticipo, con política numérica congelada y sin depósitos registrados. No se cancela ni reembolsa automáticamente una cita pagada.
- Registro de llegada con código aleatorio de cinco minutos, una cita y una sucursal; desde 30 minutos antes hasta el fin de la cita (decisión confirmada por propietario del producto). Código manual, no QR visual ni prueba de presencia física. La agenda, sus asignaciones, outbox y auditoría cambian atómicamente. La pantalla de turnos existente refleja el nuevo estado.

## Alternativas

Acceso por folio sin verificar (rechazado por privacidad), sesiones IAM de empleados (rechazado por alcance), enlace con credencial en URL (rechazado por trazabilidad y filtración), QR con id de cita (rechazado por reutilización).

## Consecuencias y despliegue

La migración 0044 crea tablas e índices aditivos con FORCE RLS y triggers de revocación/retención; no realiza backfill ni reescribe citas previas. El índice de historial puede bloquear escrituras de citas durante su creación: aplicar en ventana controlada tras respaldo y estimar duración con volumen real. Ejecutar 0043 y 0044 antes del despliegue, desde la conexión directa autorizada. Mantener Resend con dominio remitente validado y configurar NEXT_PUBLIC_APP_URL con el origen HTTPS de producción. Si falta proveedor, se devuelve 503, nunca un código simulado. En rollback de aplicación conservar las tablas y sus datos hasta revisión, no revertir DDL destructivamente.

Validar en staging registro, recuperación, aislamiento entre comercios, expiración, duplicados CRM, cancelación y llegada, y que cron/pantalla reflejen el estado. No habilita Stripe Connect, WhatsApp automático ni timbrado fiscal. Esos proveedores requieren validación y decisión de operación independientes.
