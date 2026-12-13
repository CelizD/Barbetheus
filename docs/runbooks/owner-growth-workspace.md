# Crecimiento de BARBETHEUS

Alcance FR-012, FR-015, BR-054, BR-055, BR-058, SEC-003, BOOKING_ENGINE §7.

## Despliegue

Migración 0051 posterior a 0050. Crear respaldo verificable de producción y verificar la restauración en un entorno separado. Ejecutar todas las migraciones pendientes con el migrador autorizado, comprobar checksum, RLS/FORCE y FK. La migración agrega dos tablas sin semillas, una FK/índice parcial y una columna y constraint de reseñas; los ALTER esperan un lock exclusivo breve, el índice y constraint recorren tablas existentes. Planificar ventana según tamaño real; no aplicar DDL manual ni datos de prueba. Si la versión anterior sigue activa, el esquema es compatible. Si la app se publica primero, el panel devolverá 503 y la encuesta no se ofrecerá; no se rompe el historial. Rollback: desactivar la nueva UI mediante reversión del commit, preservar datos y migración; no editar migraciones aplicadas.

## Semántica y límites

- Centro de avisos: citas pendientes/próximas canceladas, productos con saldo registrado por debajo o igual a punto de reorden, ventas abiertas, seguimiento y situación de suscripción. No son envíos ni notificaciones push.
- Retención: clientes activos atribuidos a la sucursal de su último servicio seleccionado completado, historial en todas las ubicaciones; recurrente >=2 visitas, retorno tras contacto registrado (no causalidad), inactivo 2x intervalo sin próxima cita.
- Fidelidad: activación explícita; dueño otorga puntos por cita completada (clave determinista por cita), canje explícito en ledger; entrega manual del beneficio, descuento monetario debe registrarse en POS. No se generan cobros.
- Membresías: catálogo de ofertas y consulta de créditos previamente registrados. Cobro, alta de créditos por venta, reglas de expiración, cancelación/reembolso y renovación requieren integrar el producto de membresía al flujo contable y definir condiciones; no activar derechos ficticios.
- Espera: cliente CRM, servicio de sucursal y fecha; detectar cancelaciones coincidentes. No garantiza disponibilidad, no retiene huecos ni envía mensajes. Usar Agenda para confirmar.
- Encuestas: sesión de correo verificado, cita propia completada, una respuesta privada, diferenciada de registros antiguos. No se publican ni se envían automáticamente.
- Margen: servicio cobrado íntegramente sin reembolsos, sin impuesto, menos comisiones registradas, últimos 30 días. Excluir ventas reembolsadas; no es utilidad neta. Inventario/costos directos y gastos no atribuibles aún.
- Marca: eslogan, color con contraste validado, logo HTTPS y política del portal; el logo externo lo carga el navegador sin referrer.

## Verificación

Ejecutar CI estático/unitario, PostgreSQL de integración (dos tenants, concurrencia e idempotencia), E2E. En producción revisar cuenta real sin datos de ejemplo y sin registrar PII en logs. No hacer transacciones reales de Stripe hasta validar Connect y Billing live, configuración webhook, reintentos, conciliación y devolución. PAC y timbrado permanecen bloqueados hasta contratación/configuración. Probar con entorno de staging antes de liberar. Revocar cualquier sesión que haya sido publicada en una conversación o ticket.
