# ADR-010: API keys con alcance, webhooks salientes firmados, roles personalizados e impersonación con grant

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `SEC-004`, `SEC-005`, `BR-062`, ADR-009

## Contexto

Las API keys se podían crear pero no autenticaban; los webhooks salientes se registraban pero nunca se entregaban; los roles personalizados no tenían efecto real; la impersonación no exigía grant de soporte ni MFA; y un `admin` podía asignar el rol `owner`.

## Decisión

- **API keys (`bt_live_…`):** se resuelven con `iam.resolve_api_key` (SECURITY DEFINER, hash SHA-256, atada a un único tenant). Rol efectivo `admin` limitado a los _scopes_ guardados ∩ lista permitida (`API_KEY_SCOPES`); nunca `iam.manage`/`tenant.manage`; sin MFA ni reauth, por lo que las acciones de alto impacto exigen sesión interactiva (`assertInteractiveSession`, `assertStepUp`). Los _scopes_ solicitados deben ser subconjunto de los permisos del creador.
- **Webhooks salientes:** el secreto se guarda cifrado (AES-256-GCM, misma clave que MFA). `messaging.webhook_deliveries` (RLS, única por `webhook_id + outbox_event_id`) se llena por _fan-out_ desde el outbox; `deliverDueWebhooks` firma con HMAC-SHA256 (`X-Webhook-Id/Event/Timestamp/Signature`), usa cliente HTTPS con DNS fijado (sin redirecciones, bloquea direcciones privadas), reintenta 408/429/5xx con _backoff_ (máx. 6) y falla permanente en otros 4xx/3xx.
- **Roles personalizados:** crean filas reales en `iam.roles`/`role_permissions` (`custom_<slug>`), no pueden incluir `iam.manage`/`tenant.manage` ni permisos que el creador no tenga; se resuelven con base `receptionist` + `customRoleCode`. No se eliminan con membresías activas.
- **Asignación de roles:** `assignMembership` rechaza roles cuyos permisos el actor no posee (impide admin→owner).
- **Impersonación:** solo staff de soporte con grant activo (`audit.access_grants`), MFA + reauth recientes, una sesión abierta, expiración limitada al grant, auditoría en el tenant destino y cierre explícito (`DELETE /superadmin/impersonate`). No emite sesión del tenant: solo registra el acceso auditado.

## Consecuencias

- Webhooks creados antes de la migración 0028 carecen de secreto cifrado y deben recrearse.
- Pendiente: token de sesión en cookie HttpOnly, secreto de webhook entrante por tenant, facturación y ciclo de vida del tenant.
