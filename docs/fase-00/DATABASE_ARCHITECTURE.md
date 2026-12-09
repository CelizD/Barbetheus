# BARBETHEUS — Arquitectura de base de datos

**Versión:** 1.0 · **Estado:** Fase 00 · **Motor:** PostgreSQL administrado por Supabase

## 1. Principios

PostgreSQL es la fuente de verdad. El diseño debe garantizar aislamiento multiempresa, integridad transaccional, auditoría y evolución mediante migraciones. Las tablas de negocio incluyen `id uuid`, `tenant_id uuid`, `created_at`, `updated_at` y, cuando aplique, `deleted_at`; las claves foráneas sensibles incluyen también `tenant_id` o se validan por trigger para impedir referencias cruzadas.

Convenciones: nombres `snake_case`; UUID v7 o equivalente ordenable generado en servidor; `timestamptz`; moneda como `bigint` en unidades menores y `char(3)` ISO 4217; tasas como entero en puntos base; JSONB solo para metadatos variables, nunca para relaciones esenciales.

## 2. Esquemas y dominios

| Esquema | Tablas principales | Responsabilidad |
|---|---|---|
| `iam` | users_profile, tenants, memberships, roles, permissions, role_permissions | identidad y autorización |
| `core` | branches, resources, business_hours, closures, settings | estructura operativa |
| `catalog` | services, service_variants, products, price_versions | oferta versionada |
| `crm` | customers, customer_contacts, consents, notes, loyalty_accounts | clientes y privacidad |
| `booking` | appointments, appointment_items, resource_allocations, holds, waitlist | agenda y concurrencia |
| `sales` | sales, sale_lines, adjustments, payments, refunds, cash_sessions | POS y caja |
| `finance` | ledger_accounts, journal_entries, journal_lines, tax_snapshots | libro y conciliación |
| `commission` | plans, plan_versions, rules, calculations, calculation_lines, payouts | comisiones explicables |
| `inventory` | locations, stock_items, stock_movements, suppliers | existencias derivadas |
| `messaging` | templates, messages, deliveries, subscriptions | notificaciones |
| `audit` | events, access_grants, outbox_events | evidencia y eventos |

## 3. Relaciones críticas

- `iam.tenants 1—N core.branches` y `iam.tenants 1—N iam.memberships`.
- `booking.appointments 1—N booking.appointment_items`; cada elemento referencia una versión de servicio y asignaciones de recurso.
- `sales.sales 1—N sales.sale_lines`, `sales.payments` y `sales.refunds`; una venta completada puede referenciar una cita, nunca depender de ella para conservar el histórico.
- `finance.journal_entry` balancea líneas débito/crédito por moneda y referencia el evento origen.
- `commission.calculations` referencia `sale_line_id`, `plan_version_id` y el valor de entrada congelado.
- `inventory.stock_movements` es inmutable; el saldo es suma materializada/recalculable.

## 4. Restricciones de integridad

| ID | Restricción |
|---|---|
| DB-001 | Todas las claves naturales únicas se acotan por `tenant_id`; correos globales solo en proveedor de identidad |
| DB-002 | Una membresía activa es única por `(tenant_id, user_id)` |
| DB-003 | `end_at > start_at`; duración y cantidades positivas salvo reversos explícitos |
| DB-004 | Moneda de líneas y cabecera coincide, excepto conversión modelada como transacción separada |
| DB-005 | Suma de líneas de asiento: débitos = créditos por moneda |
| DB-006 | Pagos capturados menos reembolsos no exceden el total pagable salvo crédito explícito |
| DB-007 | Estados terminales no regresan sin evento compensatorio |
| DB-008 | Registros financieros, auditoría y movimientos de inventario no se eliminan físicamente |

## 5. Prevención de doble reserva

Las asignaciones confirmables usan un rango `[start_at, end_at)` y una restricción de exclusión GiST por empresa, recurso y rango:

```sql
EXCLUDE USING gist (
  tenant_id WITH =,
  resource_id WITH =,
  tstzrange(start_at, end_at, '[)') WITH &&
) WHERE (status IN ('confirmed','checked_in','in_service'));
```

La creación se ejecuta en una transacción corta. El servicio crea un `hold` con `expires_at`, valida horario/bloqueos/capacidad, inserta asignaciones y confirma. Una violación de exclusión devuelve conflicto `409 SLOT_UNAVAILABLE`. Ninguna validación previa en caché sustituye la restricción.

## 6. Multiempresa y RLS

- `tenant_id` se obtiene de una membresía activa seleccionada; nunca de un valor confiado del cliente.
- RLS se habilita y fuerza en todas las tablas multiempresa, incluso para propietarios de tabla en ejecución normal.
- Políticas `USING` controlan lectura y `WITH CHECK` escritura; el rol de servicio se limita a trabajos concretos.
- Funciones `SECURITY DEFINER` fijan `search_path`, validan argumentos y poseen permisos mínimos.
- Los buckets de objetos usan rutas `{tenant_id}/{entity}/{id}` y políticas equivalentes.
- Pruebas de aislamiento intentan leer, insertar, actualizar y referenciar IDs de otro tenant.

## 7. Versionado, auditoría y borrado

Precios, impuestos, planes de comisión y plantillas se versionan con `valid_from`, `valid_to` y estado. Las operaciones guardan una instantánea de los valores aplicados. `audit.events` registra actor, tenant, acción, entidad, campos modificados permitidos, IP truncada, agente, correlación y fecha; no guarda secretos ni datos completos de pago.

El borrado lógico se permite en catálogo y CRM. La solicitud de eliminación de cliente anonimiza datos personales cuando la retención legal lo permita, preservando agregados financieros. El proceso es auditable e idempotente.

## 8. Índices y partición

- Índices compuestos comienzan con `tenant_id` para consultas empresariales.
- Agenda: `(tenant_id, branch_id, start_at)` y GiST del rango/recurso.
- Ventas: `(tenant_id, branch_id, occurred_at desc)`; pagos por estado/proveedor.
- Clientes: búsqueda normalizada por teléfono/correo con acceso restringido.
- Auditoría, mensajes y libro podrán particionarse mensualmente cuando el volumen medido lo justifique.
- Todo índice se valida con `EXPLAIN (ANALYZE, BUFFERS)` sobre datos representativos; se evita indexación especulativa.

## 9. Migraciones y semillas

Migraciones SQL son inmutables, numeradas y revisadas. Cambios destructivos siguen expandir–migrar–contraer: añadir estructura compatible, rellenar por lotes, cambiar aplicación, validar y retirar después. Producción nunca ejecuta semillas de demostración. Catálogos base usan upsert por clave estable y versión.

Cada migración declara estrategia de reversión o recuperación, tiempo esperado, bloqueos y verificación. Los cambios de tablas grandes se prueban en copia representativa.

## 10. Copias, recuperación y retención

- PITR y copias administradas con RPO ≤ 15 min, RTO ≤ 4 h.
- Prueba trimestral de restauración en entorno aislado con evidencia de integridad y RLS.
- Retención: auditoría ≥ 24 meses; registros financieros según jurisdicción/configuración (objetivo 5 años); mensajes operativos 90 días salvo obligación; logs técnicos 30 días.
- Backups cifrados y acceso restringido; una copia no se considera válida hasta restaurarla.

## 11. Verificaciones obligatorias

Pruebas de constraints, concurrencia, RLS, migración ascendente, restauración, balance contable, idempotencia y planes de consulta. Ningún acceso de aplicación utiliza un rol capaz de omitir RLS salvo un trabajo documentado, temporal y auditado.
