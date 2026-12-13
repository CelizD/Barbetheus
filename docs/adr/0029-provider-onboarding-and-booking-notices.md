# ADR 0029 — Vinculación Stripe Connect y avisos transaccionales

**Estado:** Aceptado para implementación gradual. FR-005, FR-013, BR-060..BR-063, SEC-005, SEC-008, SEC-012, DB-003 y DB-008.

## Contexto y decisión

Cada barbería será el comercio receptor de sus propios anticipos: se vincula una cuenta Stripe Connect con dashboard completo y responsabilidad de pérdidas en Stripe. Esto es independiente de las suscripciones de BARBETHEUS. No se aceptan IDs de cuenta en peticiones del cliente; el servidor crea una intención idempotente persistente por tenant y obtiene la cuenta desde Stripe. El modo de la clave debe coincidir con el entorno. El alta exige propietario, MFA y reautenticación reciente. Cuentas pendientes más de 23 horas requieren reconciliación de soporte (no crear una segunda cuenta). Las URL de alta son de uso temporal, nunca se guardan en PostgreSQL.

La automatización WhatsApp es opt-in tanto de la plataforma como del propietario. La confirmación, reprogramación, cancelación y recordatorio 24 h antes se crean en la transacción de la cita en el outbox existente, con versión de cita, tenant y consentimiento transaccional explícito. Se excluyen números locales/ambiguos; solo formatos internacionales MX/US. El cambio de teléfono, estado o eliminación del contacto revoca consentimiento anterior. Antes de enviar, el dispatcher comprueba configuración, estado, vigencia, consentimiento y hash del destinatario. Una reclamación única evita que se reenvíe automáticamente tras un resultado ambiguo. Los envíos ya iniciados no son revocables; las incidencias requieren revisión y no reintento ciego. La plataforma no presenta una conexión activa sin respuesta del proveedor.

## Alternativas

Cobrar desde la cuenta de la plataforma introduciría obligaciones de conciliación y movimiento de fondos contrarias al modelo elegido. Activar pagos de reserva antes de poder acreditarlos en POS causaría doble cobro. Enviar por WhatsApp sin consentimiento por cita/cliente o reintentar tras timeouts podría causar mensajes no consentidos o duplicados.

## Aplicación y activación

- Migración aditiva `0045_provider_connections.sql`: tablas por tenant con FORCE RLS, claves únicas, columna nullable y triggers. El ALTER de mensajes adquiere bloqueo de esquema; programar una ventana y verificar tiempos con volumen representativo. Sin backfill ni datos de demostración. Aplicar antes de habilitar flags.
- Backup de producción verificado, restauración ensayada, conexión administrativa directa y migraciones previas verificadas. No aplicar en producción sin esas condiciones; despliegue previo con proveedores apagados es compatible con el schema anterior. Retroceder código/flags sin borrar la historia de eventos.
- `STRIPE_CONNECT_SECRET_KEY` es una clave separada de las suscripciones; configurar mediante secretos en el servidor. `NEXT_PUBLIC_APP_URL` debe ser el origen HTTPS canónico. Probar alta y estado real primero con clave test y una barbería piloto. En producción únicamente clave live. No se habilitan cobros de depósitos, devoluciones, ni reducción del importe POS en este cambio.
- Para Meta, obtener WhatsApp Business Cloud, número aprobado y plantillas de utilidad aprobadas `bt_booking_confirmed`, `bt_booking_rescheduled`, `bt_booking_cancelled`, `bt_booking_reminder`, idioma `es_MX`, con una variable de cuerpo. Configurar `WHATSAPP_ACCESS_TOKEN` y `WHATSAPP_PHONE_NUMBER_ID` mediante secretos. Verificar que cron autenticado de dispatch se ejecute al menos cada 5 minutos y el volumen de cola antes de activar `FF_WHATSAPP_BOOKING_AUTOMATION=true`. El schedule diario actual no cumple ese objetivo; usar un scheduler autorizado o un plan de Vercel compatible. El propietario debe habilitar avisos y registrar consentimiento de cada destinatario. Mantener deshabilitado hasta completar esas verificaciones.
- No se efectúa timbrado CFDI sin PAC contratado. Los anticipos reales permanecen bloqueados hasta que se cierren la reserva/retención, webhook firmado por cuenta, prevención de duplicados, conciliación, crédito POS, cancelación y devolución, y pruebas end-to-end con dinero de prueba. Las reservas sin anticipo siguen requiriendo opt-in explícito por sucursal según ADR 0027.

## Evidencia

Pruebas unitarias de Stripe (responsabilidad del comercio, idempotencia, origen, validación de respuesta y modo), interfaz de configuración (estado inequívoco, errores y acción real), y pruebas PostgreSQL de aislamiento, intentos concurrentes, programación de recordatorios y revocación de consentimiento. Los dobles de proveedor se usan exclusivamente en pruebas; no existe fallback a datos simulados en las rutas.
