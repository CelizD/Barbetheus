# MVP-08 — Reportes básicos

**Estado:** candidato sobre MVP-07. FR-014, BR-067/068, NFR-004/007/008, SEC-001/002/005, T-API/T-DB/T-RLS/T-MONEY.

## Alcance y reglas

Ruta `GET /api/v1/mvp/reports`, pantalla `/reportes`, solo propietario interactivo con permiso
`report.read` y MFA. Recepción y barberos no reciben totales del negocio. El barbero conserva
su consulta de comisiones personales. No se acepta tenant, sucursal, moneda ni zona mediante
query. El contexto verificado y RLS determinan el negocio, y se exige una sola ubicación activa.
Se bloquea el reporte legacy en perfil MVP; el perfil legacy conserva su comportamiento.

Períodos día, semana lunes a domingo, mes calendario; fecha local opcional, hoy por defecto.
Intervalos semiabiertos desde medianoche local hasta medianoche local final, convertidos por
PostgreSQL según IANA (incluidos cambios DST). El reporte declara inicio, fin excluido, zona,
fecha de actualización y condición provisional. Las citas se cuentan por inicio previsto,
independientemente del momento de cobro; se muestran los estados y el desglose diario. Clientes
atendidos = IDs distintos de fichas vinculadas a citas completadas; las citas sin ficha se
informan aparte. No se infieren clientes a partir de nombres o teléfonos.

Ventas = cobros MVP cuyo instante `paid_at` pertenece al rango. No se incorporan operaciones
legacy, depósitos, fondos iniciales, inventario, descuentos, reembolsos ni pagos en línea.
Se usan línea, precio y tasa históricos, no tarifa vigente. Ranking por número de servicios,
agrupación por ID estable del servicio, último nombre cobrado dentro del periodo. Ingresos por
barbero son importes de servicios prestados, no ganancias personales; propinas y comisión
estimada se muestran aparte. Un grupo por moneda MXN/USD, nunca se convierten ni mezclan.
Total recibido = servicio + propina. No es nómina, estado fiscal ni rentabilidad neta.

## Integridad y rendimiento

Lectura bajo RLS y una sola instantánea SQL para citas y todas las fuentes financieras.
La ubicación se bloquea en modo compartido durante la lectura para estabilizar zona horaria.
Cada venta debe reconciliar una línea, un pago capturado, comisión pendiente con tasa congelada,
asiento de doble partida con ingreso, pasivo de propina y cuenta de activo correctos, y
movimiento de efectivo si corresponde. Rechazar todo el reporte ante discrepancia; jamás
mostrar un subtotal engañoso. No duplicar ventas mediante joins; se detecta cardinalidad.
Sumas en BigInt y cadenas decimales no negativas. Límite de 10 000 ventas; si excede, solicitar
periodo corto sin truncar totales. Resultados sin PII de clientes.

0039: índices aditivos para cobros por periodo, búsquedas de asiento, comisión y movimiento.
No hay backfill ni modificación de registros. Construcción de índices bloquea escrituras;
planificar ventana de baja actividad en producción y medir EXPLAIN en sandbox con datos
representativos antes de activar. Rollback de aplicación: ocultar ruta, conservar datos; índices
pueden retirarse mediante nueva migración revisada. No ejecutar producción desde esta PR.

Pruebas: fechas inválidas y DST, agregación exacta por moneda/pago/servicio/barbero, roles,
cliente único, aislamiento transversal, detección de pago divergente, errores y estado vacío.
