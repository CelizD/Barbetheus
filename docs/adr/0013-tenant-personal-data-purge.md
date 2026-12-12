# ADR-013: Purga de datos personales al vencer la retención del tenant

- **Estado:** Aceptado (con decisiones legales pendientes de confirmar, ver Riesgos)
- **Fecha:** 2026-12-12
- **Referencia:** `FR-017`, `BR-070`, `SEC-007`, `SEC-008`, ADR-011, ADR-012; AGENTS.md §4 (registros cerrados no se reescriben)

## Contexto

ADR-011 conserva los datos de un tenant suspendido/cancelado durante `retention_until` (90 días) pero nada los eliminaba después: los datos personales de clientes y personal quedaban indefinidamente.

## Decisión

- **Qué se hace:** al vencer la retención se **anonimizan/borran datos personales y se revoca todo acceso**, no se borra el tenant. Se borran/neutralizan: sesiones, tokens, factores MFA y credenciales del personal (correo → `purged-<id>@purged.invalid`, contraseña inutilizable), perfiles exclusivos del tenant (`ERASED`), claves API y webhooks (URL/secretos), suscripciones push, reportes programados, clientes (`ANONYMIZED`, sin correo/teléfono), notas, reseñas, chat, mensajes renderizados, payloads de _outbox_/entregas e idempotencia, contactos de proveedores, fotos/nombres de perfiles de barbero y logotipo.
- **Qué NO se toca:** ventas, reembolsos, caja, libro contable, comisiones, inventario, **facturas fiscales (CFDI)** y bitácora de auditoría. Son registros cerrados que se compensan, no se reescriben (AGENTS §4) y tienen obligaciones de conservación fiscal; tras la purga ya no enlazan a una persona legible salvo los datos del receptor impresos en la propia factura fiscal.
- **Salvaguardas:** (1) solo si `status ∈ {suspended, canceled}` y `retention_until` venció; (2) `legal_hold` bloquea la purga; (3) el propietario debe haber recibido (o ser inalcanzable) el aviso `purge_warning` 7 días antes; (4) `core.purge_tenant_personal_data` revalida todo bajo bloqueo de fila y es idempotente; (5) interruptor `TENANT_PURGE_ENABLED` (por defecto `false` ⇒ el cron solo informa candidatos, _dry run_); (6) lotes de ≤ 10 tenants, cada uno en su propia transacción; (7) un tenant purgado no puede reactivarse (trigger; checkout lo rechaza); (8) registro inmutable `core.tenant_purge_log` con solo conteos.
- **Orden del cron:** transiciones → recordatorios/avisos → envío → purga.

## Alternativas

1. **Borrado físico del tenant:** descartado: choca con triggers de inmutabilidad, FKs y obligaciones fiscales/auditoría.
2. **Purga manual:** descartado como único mecanismo (se olvida); se mantiene `legal_hold` y el interruptor para control humano.

## Riesgos / decisiones pendientes

- **Confirmar con asesoría legal:** plazo de 90 días, conservación del CFDI con datos del receptor y alcance de la bitácora de auditoría.
- La purga es **irreversible**; probar primero en _staging_ con `TENANT_PURGE_ENABLED=false` y revisar `purge.candidates`.
- Sin envío de correo configurado los avisos no salen y, por diseño, no se purga a nadie.
- La función `SECURITY DEFINER` requiere que su propietario pueda saltar RLS (igual que las demás funciones multi-tenant del sistema).
