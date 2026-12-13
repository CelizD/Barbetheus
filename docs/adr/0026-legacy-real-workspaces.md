# ADR-026: Espacios operativos reales en el perfil comercial

## Contexto

FR-010–FR-018, BR-038, BR-046, BR-050–BR-052, SEC-002/003/005 y DB-006 requieren datos autorizados y persistidos. El panel anterior mezclaba vistas de prueba con datos reales. El perfil privado MVP tiene flujos distintos y debe conservar sus restricciones.

## Decisión

El panel comercial usa las API de dominio existentes para altas y movimientos. Una lectura operativa acotada verifica tenant, sucursal, permiso y sesión; todos los registros se consultan bajo RLS. Las altas de inventario usan transacciones, unicidad y auditoría. Los errores no muestran datos ficticios ni éxito. No se aplica una tasa tributaria predeterminada a las ventas; la tasa y tratamiento los proporciona el operador. La agenda de personal se limita a su sucursal y, en el caso del barbero, a sus citas. No se presenta un cobro electrónico, reserva pública, portal personal, turnero o check-in de demostración como si fuera real. Para estos últimos flujos, el perfil comercial presenta catálogo persistido o estado de disponibilidad explícito hasta tener contratos seguros para reservas, pagos y privacidad. El perfil MVP conserva su flujo real de reserva.

## Consecuencias y alternativas

No hay migraciones nuevas ni cambios en tarifas, plan comercial o suscripción. Los datos existentes se conservan. La interfaz inicial de operaciones comerciales cubre altas y consultas identificadas, no todos los comandos avanzados de los dominios (p. ej., liquidaciones y reembolsos). Las notificaciones se registran, pero el envío efectivo depende del proveedor. No se conecta ni migra producción como parte de este cambio. El rollback es revertir la PR; en ningún caso restaurar simulaciones como datos de negocio. El contrato de reserva pública con anticipo y el portal autenticado requieren una fase adicional, con pruebas de concurrencia y aislamiento.
