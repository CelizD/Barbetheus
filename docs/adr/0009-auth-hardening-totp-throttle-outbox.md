# ADR-009: Endurecimiento de autenticación (TOTP real, throttling, reautenticación) y despacho real del outbox

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `SEC-004`, `SEC-005`, `SEC-008`, `BR-062`, `BR-063`, `SECURITY_SPECIFICATION.md`, ADR-002

## Contexto

Una revisión del repositorio encontró que:

1. Cada sesión nacía con `mfa_verified_at` y `reauthenticated_at` = ahora, aunque nunca se probó un segundo factor: el control MFA de `rbac.ts` era decorativo y, pasados 15 min, no existía forma de reautenticar.
2. No había límite de intentos en login ni recuperación, y un correo inexistente respondía más rápido (sin scrypt) o con forma distinta, lo que permitía enumerar cuentas.
3. Restablecer la contraseña no cerraba las sesiones existentes; el token de recuperación no se enviaba por ningún canal en producción; los enlaces mágicos no se podían consumir.
4. `/cron/dispatch-outbox` marcaba eventos como `published` sin enviar nada: los mensajes se perdían.
5. La validación SSRF de webhooks omitía `0.0.0.0`, CGNAT, IPv6 (ULA, link-local, IPv4 mapeado) y nombres internos.

## Decisión

- **MFA real:** TOTP RFC 6238 (SHA-1, 6 dígitos, 30 s, ventana ±1) implementado con `node:crypto` (sin dependencia nueva). El secreto se cifra con AES-256-GCM (`MFA_ENCRYPTION_KEY`, obligatoria en producción) y cada paso de tiempo se consume atómicamente (`iam.mfa_consume_step`) para impedir _replay_. La tabla `iam.user_mfa_factors` deja de ser accesible directamente por `barbetheus_app`; se usa vía funciones `SECURITY DEFINER` estrechas.
- **Sesiones honestas:** el login solo fija `mfa_verified_at` si se verificó un TOTP; `reauthenticated_at` solo si se probó la contraseña. Los enlaces mágicos no cuentan como reautenticación. Nuevos endpoints: `/iam/mfa` (inscripción) y `/iam/reauth`.
- **Throttling:** `iam.auth_throttle` (claves hash SHA-256, sin PII) con funciones `throttle_*`. Login: 5 fallos/15 min por correo y 40 por IP → bloqueo 15 min (`429 RATE_LIMITED`). Recuperación: 5 solicitudes/h. Reautenticación y confirmación TOTP: 5 fallos/15 min.
- **Anti-enumeración:** siempre una verificación scrypt (hash señuelo); respuestas de recuperación idénticas; el correo se envía después de responder (`after()`).
- **Recuperación:** token solo por correo (Resend); `devToken` únicamente con `NODE_ENV=test` o `APP_ENV=local`; confirmar el reseteo revoca todas las sesiones e invalida tokens pendientes; contraseñas nuevas ≥ 10 caracteres, no repetitivas ni comunes.
- **Outbox:** `audit.claim_due_outbox` reclama eventos entre tenants con _lease_ (`FOR UPDATE SKIP LOCKED`, estado `processing`); `dispatchDueOutbox` entrega por Resend/WhatsApp dentro del contexto de cada tenant y registra el intento con `applyDeliveryOutcome` (backoff y fallo permanente, BR-062). Se revalida el consentimiento de marketing al enviar (BR-063).
- **SSRF:** `isPrivateOrReservedHost` cubre IPv4/IPv6 reservados, IPv4 mapeado/NAT64/6to4 y nombres de una sola etiqueta/internos.

## Alternativas consideradas

1. **Rate limit en memoria/Redis:** descartado: Redis es auxiliar (ADR-002) y la memoria no se comparte entre instancias serverless; PostgreSQL es la autoridad.
2. **Librería `otplib`/`speakeasy`:** descartada por mantenimiento/superficie; el algoritmo es pequeño y se valida con los vectores del RFC.
3. **Guardar el destinatario real en el mensaje:** descartado por privacidad (solo se persiste enmascarado); el dispatcher resuelve el contacto desde `crm.customers`.

## Consecuencias

- Los dueños deben inscribir un autenticador (`/security`) antes de acciones `iam.manage`/`tenant.manage`/etc.; tras el alta tienen 15 min de reautenticación para hacerlo.
- Cambio de comportamiento de API: login puede devolver `403 MFA_REQUIRED` y `429`; el reseteo cierra sesiones. Documentado en `docs/api/openapi.v1.yaml`.
- Límite conocido: mensajes encolados sin `customerId` no tienen destinatario resolvible y fallan de forma permanente (`recipient_unresolvable`). Las plantillas de WhatsApp deben exponer una única variable `{{1}}`.
- Límite conocido: la validación SSRF es sintáctica; el emisor de webhooks salientes (aún inexistente) deberá resolver DNS y revalidar la IP antes de conectar.
- Migración `0027` es solo aditiva (tabla, columnas nulas, funciones). Rollback: eliminar funciones/tabla/columnas; no reescribe datos. El `REVOKE` sobre `iam.user_mfa_factors` es seguro porque ningún código lo usaba.
