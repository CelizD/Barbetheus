# BARBETHEUS — Runbooks Operativos y Continuidad (DR)

**Versión:** 1.0 · **Referencia:** `docs/fase-00/DEPLOYMENT_GUIDE.md §8, §9, §11` · **SLO:** 99.9 % mensual · **RPO:** ≤ 15 min · **RTO:** ≤ 4 h

Cada runbook sigue la estructura obligatoria: **Señal · Impacto · Contención · Diagnóstico · Recuperación · Verificación · Comunicación · Escalamiento**.

---

## RB-01 · Caída total o degradación severa de API

- **Señal:** Tasa de errores 5xx > 1 % durante 5 min o fallo en monitores sintéticos sobre `GET /api/v1/health` y `GET /api/v1/ready`.
- **Impacto:** Bloqueo de agenda, POS, portal público y sincronización offline.
- **Contención:** Activar modo degradado/mantenimiento en edge, congelar despliegues activos y verificar si el fallo coincide con el último release.
- **Diagnóstico:** Inspeccionar logs estructurados JSON por `requestId` y `release` (sin PII), revisar estado de Vercel, PostgreSQL y Redis, y comprobar errores de variables de entorno al arranque.
- **Recuperación:** Ejecutar rollback de artefacto al último release verde (ver **RB-10**); si es proveedor externo, aislar adaptador mediante feature flag.
- **Verificación:** `GET /api/v1/ready` responde `200`, tasa 5xx < 0.1 % durante 15 min y smoke tests de login/catálogo/reserva pasan.
- **Comunicación:** Publicar aviso en página de estado en < 15 min; actualizar cada 30 min hasta cierre.
- **Escalamiento:** On-call SRE → Ingeniería Backend → Dirección Técnica si RTO estimado supera 1 h.

## RB-02 · Saturación de conexiones a PostgreSQL

- **Señal:** Latencia p95 > 500 ms, errores `too many clients` o saturación de pool > 85 %.
- **Impacto:** Timeouts en confirmación de citas (`T-CONC`), POS y reportes.
- **Contención:** Activar rate limits estrictos en endpoints públicos (`/api/v1/public/*`, `/api/v1/availability`) y pausar jobs no críticos (exportaciones/backfills).
- **Diagnóstico:** Consultar `pg_stat_activity` agrupado por estado (`active`, `idle in transaction`), identificar bloqueos largos (`pg_locks`) y verificar uso de pooler serverless vs conexión directa.
- **Recuperación:** Terminar transacciones huérfanas `idle in transaction` > 2 min (`pg_terminate_backend`), ajustar límites de pool y escalar compute de DB si es pico sostenido.
- **Verificación:** Uso de pool < 60 %, cero bloqueos prolongados y p95 < 250 ms.
- **Comunicación:** Notificar internamente a soporte si hubo lentitud visible en POS.
- **Escalamiento:** SRE → DBA / Infraestructura.

## RB-03 · Proveedor de pagos incierto o lento

- **Señal:** Timeouts al capturar pago POS o discrepancia entre estado del proveedor y `sales.payments`.
- **Impacto:** Riesgo de doble cobro percibido o venta bloqueada en estado pendiente.
- **Contención:** Mantener la regla de idempotencia (`Idempotency-Key` en `POST /api/v1/sales/{saleId}/payments`); jamás reintentar con nueva clave sin verificar estado del proveedor.
- **Diagnóstico:** Correlacionar `requestId`, `Idempotency-Key` y `messaging.webhook_events` (`provider`, `external_event_id`).
- **Recuperación:** Ejecutar reconciliación mediante webhook firmado (`POST /api/v1/webhooks/provider`); si el proveedor confirmó cobro, reconciliar sin duplicar asiento contable; si falló definitivamente, emitir reembolso compensatorio auditado (`POST /api/v1/sales/{saleId}/refunds`).
- **Verificación:** Invariantes **FIN-001** y **BR-036** intactos; cero dobles capturas ni asientos desbalanceados.
- **Comunicación:** Informar a recepción/gerencia de la sucursal afectada con folio de venta.
- **Escalamiento:** Soporte → Ingeniería Finanzas → Proveedor de pagos.

## RB-04 · Cola outbox o notificaciones retrasadas

- **Señal:** Crecimiento sostenido de `audit.outbox_events` (`status = 'pending'`) o aumento de `retryable_error` en `messaging.deliveries`.
- **Impacto:** Retraso en confirmaciones/recordatorios de citas sin afectar consistencia de agenda ni dinero.
- **Contención:** Verificar que el retroceso exponencial (**BR-062**) esté conteniendo reintentos y que errores permanentes no ciclen indefinidamente.
- **Diagnóstico:** Revisar `messaging.messages` (`next_retry_at`, `last_error_code`) y estado del proveedor de correo/WhatsApp.
- **Recuperación:** Restablecer credenciales o conmutar proveedor en adaptador; drenar outbox por lotes verificando deduplicación (`uq_messaging_messages_dedup_active`) e invalidación de recordatorios obsoletos (**BR-061**).
- **Verificación:** Backlog `pending` en descenso sostenido y entregas `sent`/`delivered` confirmadas vía webhook.
- **Comunicación:** Aviso interno a operaciones si el retraso supera 30 min.
- **Escalamiento:** SRE → Ingeniería Integraciones.

## RB-05 · Reserva conflictiva anómala o picos de `SLOT_UNAVAILABLE`

- **Señal:** Aumento inusual de `409 SLOT_UNAVAILABLE` o reportes de huecos no esperados.
- **Impacto:** Fricción en conversión del portal público o recepción.
- **Contención:** Confirmar que la restricción de exclusión PostgreSQL (`excl_booking_allocations_no_overlap`) sigue activa y evitando dobles citas.
- **Diagnóstico:** Revisar holds expirados pendientes de limpieza (`booking.holds`), cierres de sucursal (`core.closures`), zonas horarias IANA y cambios recientes de DST.
- **Recuperación:** Purgar holds vencidos, corregir configuración de horario/cierre si fue error operativo y revalidar disponibilidad (`GET /api/v1/availability`).
- **Verificación:** Cero solapamientos en `booking.appointment_items` y ratio de conflictos normalizado.
- **Comunicación:** Informar al administrador del tenant si el origen fue un cierre o cambio de horario.
- **Escalamiento:** Soporte → Ingeniería Agenda.

## RB-06 · Sospecha o incidente de fuga multiempresa (Sev-1)

- **Señal:** Alerta de acceso cruzado, fallo en pruebas `T-RLS`, reporte de usuario o anomalía en `audit.events`.
- **Impacto:** Crítico (legal, privacidad y confianza); bloquea cualquier entrega inmediatamente.
- **Contención:** **Detener despliegues**, revocar sesiones afectadas (`iam.auth_sessions`), desactivar grants de soporte temporales (`iam.support_access_grants`) y restringir endpoint involucrado vía feature flag/WAF.
- **Diagnóstico:** Auditar `pg_class` (`relrowsecurity` y `relforcerowsecurity` = `true`), revisar `audit.events` por `tenant_id` y `request_id`, y verificar que ningún código use un rol con `BYPASSRLS`.
- **Recuperación:** Aplicar parche de contención con prueba de regresión `T-RLS` obligatoria, rotar secretos/tokens afectados y validar aislamiento total antes de reabrir.
- **Verificación:** Suite global `T-RLS` verde en 100 % de tablas con `tenant_id`.
- **Comunicación:** Activar protocolo legal/privacidad y notificación a tenants afectados conforme a ley aplicable.
- **Escalamiento:** Inmediato a Seguridad, Dirección Técnica y Legal (Sev-1).

## RB-07 · Restauración de base de datos y simulacro DR (PITR)

- **Señal:** Corrupción masiva de datos, pérdida regional o ejercicio trimestral programado de DR.
- **Impacto:** Indisponibilidad temporal controlada; objetivo **RPO ≤ 15 min / RTO ≤ 4 h**.
- **Contención:** Congelar escrituras de aplicación y documentar timestamp exacto objetivo (UTC) antes del incidente.
- **Diagnóstico:** Confirmar integridad de respaldos PITR y WAL en Supabase/PostgreSQL administrado.
- **Recuperación:**
  1. Restaurar instancia PostgreSQL en entorno aislado al punto PITR objetivo.
  2. Verificar `schema_migrations` (`0001..0017`), `FORCE RLS` en todas las tablas multiempresa y balance contable (`SUM(debits) = SUM(credits)` en `finance.journal_lines`).
  3. Reconstruir cachés derivables (Redis) desde cero — nunca restaurar Redis como fuente de verdad; `audit.outbox_events` en DB conserva los eventos pendientes.
  4. Rotar credenciales si el incidente involucró compromiso y conmutar DNS/connection string.
- **Verificación:** Ejecutar `pnpm db:migrate` (0 pendientes), suite `T-RLS` y smoke tests financieros/agenda; registrar tiempos reales de RPO y RTO.
- **Comunicación:** Comunicar inicio, ventanas estimadas y cierre a clientes y equipo interno.
- **Escalamiento:** SRE → DBA → Dirección Técnica.

## RB-08 · Rotación de claves y secretos

- **Señal:** Rotación trimestral programada, salida de personal con privilegios o sospecha de exposición en logs/repo.
- **Impacto:** Riesgo de acceso no autorizado si no se revoca a tiempo.
- **Contención:** Si hubo exposición, revocar de inmediato la credencial comprometida en el proveedor antes de limpiar historial.
- **Diagnóstico:** Identificar alcance de uso en `audit.events` y logs de proveedor.
- **Recuperación:** Emitir nueva clave (`WEBHOOK_SIGNING_SECRET`, `DATABASE_URL`, claves de correo/pagos), desplegar en gestor de secretos por entorno (Local/Preview/Staging/Production) y validar con ventana dual cuando el proveedor lo soporte; retirar clave anterior.
- **Verificación:** `GET /api/v1/ready` verde, webhooks firmados aceptados con nueva clave y rechazados (`401`) con clave anterior.
- **Comunicación:** Registrar rotación en bitácora de seguridad con fecha y responsable.
- **Escalamiento:** Seguridad → SRE.

## RB-09 · Cierre de caja inconsistente

- **Señal:** Diferencia no explicada en `sales.cash_sessions` o discrepancia entre caja cerrada y `finance.journal_lines`.
- **Impacto:** Descuadre contable de sucursal; **nunca reescribir registros cerrados**.
- **Contención:** Bloquear apertura de nuevo cajón solo si existe duplicidad técnica; preservar evidencia intacta.
- **Diagnóstico:** Contrastar `sales.payments`, `sales.refunds`, `sales.cash_movements`, `sales.cash_sessions` y `audit.events` por `sessionId`.
- **Recuperación:** Registrar asiento compensatorio balanceado en `finance.journal_entries` (o reverso formal vía `reverseJournalEntry`) con motivo y actor autorizado (`sales.refund` / `cash.close` + MFA).
- **Verificación:** `GET /api/v1/reports?type=sales_and_profitability` muestra `ledgerReconciled: true` y auditoría completa.
- **Comunicación:** Entregar acta de conciliación al propietario y gerente de sucursal.
- **Escalamiento:** Soporte → Finanzas / Contabilidad → Ingeniería Finanzas.

## RB-10 · Rollback de despliegue y cambios de emergencia

- **Señal:** Regresión funcional crítica, aumento de error > 1 % o degradación p95 tras un release.
- **Impacto:** Degradación operativa acotada al release recién promovido.
- **Contención:** Desactivar feature flag del incremento afectado (rollback inmediato sin redespliegue) o promover el artefacto anterior en Vercel/CI.
- **Diagnóstico:** Capturar logs, métricas RED y trazas del release fallido antes de limpiar.
- **Recuperación:** Dado que todas las migraciones siguen **expand–migrate–contract** (aditivas e inmutables), el artefacto anterior opera de forma segura contra el esquema actual; no ejecutar `DROP` destructivos en producción. Preferir roll-forward tras corregir con prueba de regresión.
- **Verificación:** Smoke tests verdes en producción y métricas estabilizadas durante 30 min.
- **Comunicación:** Notificar rollback en canal de releases y agendar postmortem sin culpas en < 48 h.
- **Escalamiento:** Release Manager → Ingeniería → Dirección Técnica.

## Anexo · Autenticación y despacho de mensajes (ADR-009)

- **Usuario bloqueado por intentos (429):** el bloqueo expira solo (15 min). Para levantarlo antes: `SELECT iam.throttle_reset(...)` con la clave `login:email:<sha256(correo)>` (la clave es un hash; nunca se guardan correos ni IP en claro). Registrar el motivo en la incidencia.
- **Dueño perdió su autenticador:** verificar identidad por canal autorizado y revocar el factor (`UPDATE iam.user_mfa_factors SET status='revoked' ...`) con aprobación de seguridad; el dueño reinscribe desde `/security`. Queda auditado en la bitácora de la incidencia.
- **Rotación de `MFA_ENCRYPTION_KEY`:** requiere descifrar/recifrar `secret_encrypted` (formato `v1.<iv>.<tag>.<ct>`); planificar ventana y probar en staging. Sin la clave los usuarios con TOTP no podrán iniciar sesión.
- **Mensajes sin enviar:** el cron `/api/v1/cron/dispatch-outbox` responde `{claimed,sent,retried,failed,suppressed,settledNonMessage}`. Eventos atascados en `processing` se reclaman solos al vencer su _lease_ (5 min). Fallos `provider_not_configured` indican `RESEND_*`/`WHATSAPP_*` ausentes.

## Anexo · API keys, webhooks salientes y roles (ADR-010)

- **Webhook sin entregas:** revisar `messaging.webhook_deliveries` (`status`, `last_error`). `blocked_host`/`blocked_address` = destino privado (SSRF); 4xx permanentes no se reintentan. El cron `/api/v1/cron/dispatch-outbox` devuelve además el resumen `webhooks`.
- **Webhooks anteriores a 0029:** sin `signing_secret_encrypted`; eliminarlos y recrearlos para obtener un secreto nuevo (se muestra una sola vez).
- **API key comprometida:** revocar desde `/developer/api-keys` (DELETE); el efecto es inmediato porque se resuelve por hash en cada petición.
- **Impersonación:** requiere grant activo y MFA/reauth del agente de soporte; cerrar con `DELETE /superadmin/impersonate`. Todo queda en `audit` como `iam.impersonation.started`.

## Anexo · Facturación y ciclo de vida (ADR-011)

- **Cliente pagó pero sigue suspendido:** buscar el evento en `core.billing_provider_events` (`outcome`). `unknown_tenant`/`no_subscription` = falta `metadata.tenant_id` o vínculo; `subscription_mismatch` = otra suscripción de proveedor ya enlazada. Reenviar el evento desde el panel del proveedor (es idempotente).
- **Firmas rechazadas (401) en el webhook:** verificar `STRIPE_WEBHOOK_SECRET` y que el proxy no altere el cuerpo crudo; la tolerancia de reloj es 5 min.
- **Reactivación manual excepcional (soporte):** no editar con UPDATE ad hoc; registrar el pago en el proveedor y reenviar `invoice.paid`. Toda transición queda en `core.saas_subscription_events`.
- **Cron `/api/v1/cron/billing-lifecycle`:** responde `{suspended, canceled}`; programado diario (vercel.json). Falla recurrente → los trials vencidos igualmente bloquean escrituras (estado efectivo), pero no se persisten.
- **Variables:** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER|GROWTH|ENTERPRISE`. Sin ellas checkout/portal responden 503; el resto del sistema funciona.
- **Avisos de cobranza (ADR-012):** estado en `core.billing_notifications` (`pending|processing|sent|failed`, `last_error`). `no_owner_email` = el tenant no tiene credencial owner activa: corregir el dato y reponer con `UPDATE ... SET status='pending', attempts=0` bajo aprobación. Sin `RESEND_API_KEY/RESEND_FROM_EMAIL` el cron responde `emailConfigured:false` y los avisos quedan en cola. Los avisos se envían solo al owner del propio tenant.

## Anexo · Purga de datos personales (ADR-013)

- **Activar:** primero revisar el resumen del cron `purge: {dryRun:true, candidates:n}` en staging y producción; solo después poner `TENANT_PURGE_ENABLED=true`. Es irreversible: no hay restauración desde la aplicación (usar copia de seguridad solo con aprobación legal).
- **Detener una purga concreta:** `UPDATE core.saas_subscriptions SET legal_hold=true, legal_hold_reason='<ticket>' WHERE tenant_id=...` (con aprobación). Una purga ya hecha figura en `core.tenant_purge_log` (solo conteos) y `core.saas_subscriptions.purged_at`.
- **Tenant no se purga:** `skipped` = `no_warning` (aviso no enviado/correo sin configurar), `legal_hold`, `retention_not_elapsed` o `not_inactive`. `failed>0` en el resumen: revisar logs; la transacción del tenant se revierte y se reintenta en la siguiente ejecución.
- **Solicitud de reactivación tras purga:** no es posible; el cliente debe crear una cuenta nueva.

## Anexo · Cookie de sesión (ADR-014)

- **"Se me cierra la sesión / 401 tras iniciar sesión":** verificar que `NEXT_PUBLIC_APP_URL` coincide EXACTAMENTE con el origen del navegador (esquema, host y puerto); si no, el control CSRF rechaza las mutaciones con cookie (403) y, bajo https, la cookie `Secure` no se acepta por http.
- **Vercel: 403 con `error.details[].field=origin`:** en Settings → Environment Variables, configurar `NEXT_PUBLIC_APP_URL` para Production con el origen HTTPS oficial (`https://barbetheus.vercel.app` mientras sea ese el dominio elegido) y redeplegar. Si se omite o conserva el valor local de ejemplo, el servidor usa `VERCEL_PROJECT_PRODUCTION_URL` únicamente en Vercel Production con las variables de sistema habilitadas. Un dominio explícito diferente tiene prioridad; no se añaden alias automáticamente. Comprobar solo la cabecera `Origin` y, si falta, `Referer` del navegador (no compartir cookie, contraseña ni token). Rechazar orígenes externos, opacos o sin ninguna de las dos cabeceras; nunca confiar en `Host`/`X-Forwarded-Host` suministrados por la petición.
- **Scripts/integraciones:** usar `Authorization: Bearer` con un token pedido con `X-Return-Session-Token: 1` al iniciar sesión, o una API key (`bt_live_…`).
- **Cerrar sesiones de un usuario:** `POST /api/v1/iam/logout` (actual) o `DELETE /api/v1/iam/sessions` (por id).
