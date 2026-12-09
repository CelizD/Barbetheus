# Runbook 02 — Migraciones de base de datos y aislamiento RLS

**Versión:** 1.0 · **Fase:** 02 · **Referencia:** `docs/fase-00/DATABASE_ARCHITECTURE.md`, `AGENTS.md §8`

## 1. Convenciones de migración

- Las migraciones viven en `db/migrations/NNNN_nombre_descriptivo.sql` y son **inmutables** una vez publicadas.
- El ejecutor (`scripts/db-migrate.mjs` / `src/adapters/postgres/migrator.ts`) registra cada versión y su hash SHA-256 en `public.schema_migrations`. Si un archivo ya aplicado cambia, la ejecución se detiene con error.
- Todo cambio de esquema sigue el patrón **expand–migrate–contract**:
  1. **Expand:** añadir tablas, columnas nulas o índices concurrentes compatibles con la versión anterior.
  2. **Migrate:** desplegar código y ejecutar backfill observable por lotes.
  3. **Contract:** retirar columnas/estructuras obsoletas en un release posterior.
- Las migraciones usan `DIRECT_DATABASE_URL` (conexión directa, sin pooler transaccional).

## 2. Ejecución local y pruebas `T-DB` / `T-RLS`

```bash
docker compose up -d postgres
pnpm db:migrate
pnpm test:db
```

## 3. Reglas obligatorias de RLS (`SEC-001`, `ADR-003`)

- Toda tabla multiempresa incluye `tenant_id uuid NOT NULL`, `ENABLE ROW LEVEL SECURITY` y `FORCE ROW LEVEL SECURITY`.
- Las claves foráneas entre tablas multiempresa usan clave compuesta `(tenant_id, <fk_id>)` para impedir referencias cruzadas a nivel de motor PostgreSQL.
- El runtime ejecuta transacciones dentro de `withTenantTransaction(...)`, que aplica `SET LOCAL ROLE barbetheus_app` (`NOBYPASSRLS`) y `set_config('app.current_tenant_id', ..., true)` con alcance estrictamente transaccional.
- Sin contexto establecido, `iam.current_tenant_id()` devuelve `NULL` y toda política RLS niega lectura y escritura por defecto.

## 4. Plan de recuperación y rollback

- Se prefiere **roll-forward** con migración correctiva frente a rollback destructivo.
- Si una migración falla a mitad de ejecución, cada archivo corre dentro de una transacción `BEGIN ... COMMIT` y se revierte automáticamente sin quedar registrado en `public.schema_migrations`.
- Ante sospecha de fuga multiempresa: revocar credenciales/sesiones afectadas, ejecutar `pnpm test:db` para aislar la regresión y seguir `SECURITY_SPECIFICATION.md §9`.
