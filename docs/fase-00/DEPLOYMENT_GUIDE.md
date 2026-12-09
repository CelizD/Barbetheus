# BARBETHEUS — Guía de despliegue y operación

**Versión:** 1.0 · **Objetivo:** arquitectura Vercel + Supabase + Redis administrado

## 1. Entornos

| Entorno | Uso | Datos | Despliegue |
|---|---|---|---|
| Local | desarrollo/pruebas | sintéticos | Docker/Supabase local |
| Preview | PR aislado | sintéticos/efímeros | automático, sin secretos productivos |
| Staging | validación integral | sintéticos realistas | promoción controlada |
| Production | clientes | reales | aprobación y rollout gradual |

Cuentas/proyectos, bases, buckets, Redis, dominios, claves y proveedores están separados. Producción no se clona a no-producción salvo proceso de anonimización aprobado.

## 2. Configuración y secretos

Variables se validan al arranque y documentan por nombre, propósito, entorno, propietario y rotación; valores nunca en Git. Categorías: URL/keys Supabase, conexión DB con pooling, Redis, correo/WhatsApp, pagos, almacenamiento, observabilidad, URLs públicas y flags. Claves públicas no se confunden con secretos; service-role solo en servidor/trabajos mínimos.

Rotación trimestral o al incidente/cambio de proveedor; soporte de clave actual/anterior durante ventana cuando sea posible. Logs de build se revisan para evitar exposición.

## 3. CI/CD

Flujo PR: instalar con lockfile → formato/lint → tipos → unitarias → DB/RLS/contrato afectado → seguridad de dependencias/secretos → build → preview. `main`: suite integración y despliegue staging. Producción requiere commit etiquetado/promoción del mismo artefacto, aprobación, migración verificada y checklist.

No se reconstruye con dependencias diferentes entre staging y producción. Provenance/SBOM y resultados quedan asociados al commit. Protecciones: PR, revisión, checks obligatorios y sin push directo a `main`.

## 4. Migraciones

1. Respaldar/verificar PITR y medir tabla afectada.
2. Ejecutar dry-run en staging con copia representativa.
3. Clasificar compatibilidad/bloqueos; usar expand–migrate–contract.
4. Desplegar estructura compatible antes del código que la necesita.
5. Ejecutar backfill por lotes observable.
6. Verificar constraints, RLS, conteos y consultas.
7. Retirar estructura antigua en release posterior.

Rollback de aplicación no implica rollback destructivo de base; se prefiere roll-forward. Cada migración incluye runbook de recuperación.

## 5. Procedimiento de producción

Preflight: checks verdes, aprobación, estado proveedores, backup/PITR, capacidad, changelog, soporte y rollback. Desplegar con canary/flag; ejecutar smoke tests de login, aislamiento, catálogo, disponibilidad, cita y venta sandbox; vigilar errores, latencia, DB, colas y pagos. Expandir gradualmente. Si se supera umbral, desactivar flag o revertir artefacto y evaluar datos antes de cualquier acción.

## 6. Dominios, red y cabeceras

TLS automático, HSTS tras validar subdominios, DNS con acceso mínimo, dominios preview no indexables. CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` y cookies seguras. Acceso administrativo no se expone por claves compartidas; MFA y RBAC.

Conexiones DB usan pool para serverless y directa solo para migraciones/trabajos autorizados. Límites protegen proveedores y base.

## 7. Observabilidad y SLO

Métricas RED (rate, errors, duration), saturación DB/pool/Redis, cola/outbox, webhooks, pagos, conflictos de reserva, cierres y sync. Logs JSON con request/correlation ID, release y tenant seudónimo; sin PII/secreto. Trazas muestreadas cruzan API, DB y proveedor.

SLO inicial 99.9 % mensual; alertas por burn rate, no solo umbral. Dashboards por release y dominio. Monitores sintéticos verifican reserva pública y autenticación sin crear datos reales.

## 8. Backup, DR y continuidad

PITR/backup con RPO ≤ 15 min/RTO ≤ 4 h. Runbook declara responsables, comunicaciones, restauración de DB/objetos, rotación de secretos, reconstrucción Redis, DNS y verificación RLS/finanzas. Ejercicio trimestral en entorno aislado y evidencia de tiempos. Redis/cache/colas derivables no se restauran como autoridad; outbox persistente sí reside en DB.

## 9. Rollback y cambios de emergencia

Rollback de artefacto y flags debe ser de un clic/documentado. Si hubo migración compatible, versión anterior sigue funcionando; si no, detener rollout y ejecutar runbook aprobado. Cambios de emergencia conservan revisión posterior, evidencia, alcance y postmortem.

## 10. Checklist de liberación

- [ ] Commit/artefacto identificado; changelog y aprobaciones.
- [ ] CI, T-RLS, T-MONEY, T-BOOK y smoke aplicables verdes.
- [ ] Sin hallazgos críticos/altos no aceptados.
- [ ] Variables/secretos validados y rotación posible.
- [ ] Migración/backup/rollback ensayados.
- [ ] Dashboards, alertas, soporte y estado de proveedores listos.
- [ ] WCAG, privacidad y retención revisadas para cambios visibles.
- [ ] Post-despliegue verificado y release registrado.

## 11. Runbooks mínimos

Caída de API; saturación de conexiones; proveedor de pagos incierto; cola/notificaciones retrasadas; reserva conflictiva anómala; fuga/sospecha de acceso cruzado; restauración; rotación de clave; cierre de caja inconsistente y rollback. Cada runbook incluye señal, impacto, contención, diagnóstico, recuperación, verificación, comunicación y escalamiento.
