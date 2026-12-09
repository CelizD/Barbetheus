# BARBETHEUS — Reglas de negocio

**Versión:** 1.0 · **Estado:** Fase 00

## 1. Convenciones

Cada regla tiene ID estable. Los cálculos usan la configuración vigente al momento del evento y guardan su versión. Fechas se muestran en la zona IANA de la sucursal; persistencia en UTC. El orden de evaluación es: elegibilidad → disponibilidad → precio/promoción → impuesto → pago → comisión → libro.

## 2. Empresa, acceso y catálogo

| ID | Regla |
|---|---|
| BR-001 | Toda entidad operativa pertenece exactamente a una empresa; una sucursal no cambia de empresa. |
| BR-002 | Solo membresías activas conceden acceso; desactivar no borra evidencia histórica. |
| BR-003 | Los permisos efectivos son la intersección de rol, sucursales asignadas y límites del plan. |
| BR-004 | Un servicio publicable necesita nombre, duración positiva, moneda, precio no negativo y al menos una sucursal habilitada. |
| BR-005 | Cambiar precio/duración crea una versión; citas y ventas conservan su instantánea. |
| BR-006 | Un recurso desactivado no recibe nuevas citas, pero permanece en históricos. |

## 3. Agenda y atención

| ID | Regla |
|---|---|
| BR-010 | Disponibilidad es la intersección de horario de sucursal, horario del recurso, aptitud de servicio, capacidad y ausencia de bloqueos/solapamientos. |
| BR-011 | Los intervalos son semiabiertos `[inicio, fin)`; citas contiguas no se solapan. |
| BR-012 | Solo el servidor confirma disponibilidad; caché e interfaz son informativas. |
| BR-013 | Un hold vence automáticamente; vencido no bloquea y no puede confirmarse. |
| BR-014 | La confirmación es atómica e idempotente; un recurso no puede tener dos asignaciones confirmadas solapadas. |
| BR-015 | Reprogramar conserva historial y solo libera el intervalo anterior después de asegurar el nuevo en una transacción. |
| BR-016 | Política de cancelación/no-show se congela al confirmar; excepciones requieren permiso y motivo. |
| BR-017 | Una visita sin cita usa el mismo flujo de atención y cobro, con `source=walk_in`. |
| BR-018 | `completed`, `cancelled`, `no_show` y `expired` son terminales; correcciones se registran como eventos autorizados. |
| BR-019 | La lista de espera no garantiza lugar; una oferta tiene expiración y se adjudica al primer confirmante válido. |

## 4. Clientes y privacidad

| ID | Regla |
|---|---|
| BR-020 | Una empresa puede fusionar duplicados con auditoría; nunca fusiona clientes entre empresas. |
| BR-021 | Datos sensibles/notas solo se capturan con finalidad declarada y acceso restringido. |
| BR-022 | Preferencias de marketing son independientes de mensajes transaccionales y se prueban por canal. |
| BR-023 | Exportación o anonimización verifica identidad y preserva registros obligatorios sin datos innecesarios. |

## 5. Venta, caja y finanzas

| ID | Regla |
|---|---|
| BR-030 | Cada línea congela descripción, cantidad, precio, impuesto, costo y prestador al momento de venta. |
| BR-031 | Subtotal = suma de `cantidad × precio`; ajustes se aplican en orden documentado y se redondean por línea. |
| BR-032 | Descuento nunca vuelve negativa una línea; descuentos manuales requieren permiso, motivo y límites. |
| BR-033 | Impuestos se calculan después de descuentos según regla versionada; redondeo half-away-from-zero en unidad menor. |
| BR-034 | Total = subtotal − descuentos + impuestos + cargos; propina se registra aparte y no altera base fiscal salvo norma configurada. |
| BR-035 | Una venta queda `paid` cuando pagos capturados igualan el total; la idempotencia impide doble captura. |
| BR-036 | Reembolso no excede importe capturado no reembolsado y referencia líneas/motivo. |
| BR-037 | Una venta pagada no se edita; se reembolsa, revierte o añade transacción compensatoria. |
| BR-038 | Caja se abre con responsable y monto inicial; solo una sesión abierta por cajón/sucursal. |
| BR-039 | Cierre registra esperado, contado, diferencia y motivo; aprobación adicional supera umbral configurable. |
| BR-040 | Asientos son balanceados, inmutables y deduplicados por evento origen. |

## 6. Comisiones

| ID | Regla |
|---|---|
| BR-041 | Una línea elegible selecciona exactamente una versión de plan por empleado, sucursal, servicio y fecha. |
| BR-042 | La base es configurable: bruto, neto de descuento, neto de impuesto o margen; la versión la declara. |
| BR-043 | Reglas por nivel se evalúan en orden explícito; el motor guarda entradas, fórmula y resultado. |
| BR-044 | Propinas pertenecen al beneficiario definido y no son comisión salvo regla explícita. |
| BR-045 | Reembolso genera reversión proporcional y trazable, nunca edición del cálculo original. |
| BR-046 | Un cálculo se paga una sola vez; lote cerrado se corrige con ajuste posterior. |
| BR-047 | Renta de silla, salario y comisión pueden coexistir solo como componentes separados, sin doble conteo. |

## 7. Inventario, fidelización y mensajes

| ID | Regla |
|---|---|
| BR-050 | Existencia = suma de movimientos; todo ajuste requiere motivo y actor. |
| BR-051 | Venta/consumo confirmado descuenta inventario de forma idempotente; reverso repone según estado físico. |
| BR-052 | Stock negativo puede bloquearse o advertirse por configuración; nunca se oculta. |
| BR-053 | Transferencia usa salida y entrada vinculadas; mercancía en tránsito no cuenta en destino. |
| BR-054 | Puntos se ganan solo por venta elegible pagada y se revierten con reembolso. |
| BR-055 | Redención es atómica, no permite saldo negativo y no se combina si la promoción lo prohíbe. |
| BR-056 | Tarjeta de regalo es pasivo: emisión, redención, expiración legal y saldo quedan en libro. |
| BR-057 | Promociones no se apilan salvo compatibilidad explícita; gana combinación válida de mayor beneficio. |
| BR-058 | Membresía usa beneficios y límites versionados; cancelación no altera consumos históricos. |

| ID | Regla |
|---|---|
| BR-060 | Mensajes transaccionales solo contienen información mínima y usan plantilla vigente. |
| BR-061 | Recordatorio se deduplica por cita, tipo y ventana; cambio relevante invalida el obsoleto. |
| BR-062 | Fallos reintentables usan retroceso; errores permanentes no se reintentan indefinidamente. |
| BR-063 | Baja de marketing entra en vigor inmediatamente para futuros envíos del canal. |

## 8. Offline, reportes y SaaS

| ID | Regla |
|---|---|
| BR-064 | Offline permite consultar caché autorizada y preparar operaciones permitidas; no confirma disponibilidad ni captura pago remoto. |
| BR-065 | Cada operación offline lleva ID, versión base, dispositivo, actor y fecha; servidor decide el resultado. |
| BR-066 | Conflictos de cita, dinero, permisos o registro eliminado requieren resolución explícita y nunca `last write wins`. |
| BR-067 | Reportes declaran periodo, zona, moneda, estado y fecha de actualización. |
| BR-068 | Ventas, comisiones y reportes financieros derivan de la misma fuente contable. |
| BR-069 | Límite de plan se valida en servidor; bajar plan no borra datos. |
| BR-070 | Suspensión bloquea nuevas operaciones, preserva exportación/acceso administrativo según política y retención. |
| BR-071 | El asistente v1.0 es consultivo; no ejecuta cobros, pagos, borrados ni cambios de agenda. |

## 9. Invariantes y precedencia

Nunca se rompe aislamiento de empresa, unicidad de reserva confirmada, balance contable, no negatividad de saldos controlados, idempotencia de efectos externos ni trazabilidad de cambios. Ante conflicto prevalecen ley/política, seguridad, integridad financiera, estas reglas y finalmente preferencias configurables.

## 10. Excepciones

Toda excepción exige permiso, motivo, correlación y evento de auditoría. No se crean “superusuarios” empresariales capaces de omitir RLS. Las excepciones financieras se modelan como ajustes, no como edición destructiva.
