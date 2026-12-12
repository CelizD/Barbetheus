# ADR-016: Sesión en cookie HttpOnly, cierre de sesión y CSP estricta con nonce

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** SEC-001, SEC-005, SEC-007, `SECURITY_SPECIFICATION.md §3`, `OFFLINE_ARCHITECTURE.md §7`

## Contexto

- El token de sesión se guardaba en `sessionStorage`, legible por cualquier script (XSS).
- No existía cierre de sesión en servidor: "Cerrar sesión" solo borraba el almacenamiento local y el token seguía válido hasta 12 h.
- La CSP permitía `script-src 'unsafe-inline'`, anulando buena parte de su valor frente a XSS (la especificación pide CSP estricta con nonces).

## Decisión

- **Cookie:** los navegadores envían `X-Session-Delivery: cookie` en login/alta; el token viaja solo en `bt_session` (HttpOnly, **SameSite=Strict**, Secure en HTTPS, Max-Age = vida de la sesión) y se omite del JSON. La UI guarda en `sessionStorage` solo metadatos no secretos; `saveActiveSession` descarta cualquier `bearerToken` y `loadActiveSession` ignora los heredados. Los clientes de API siguen usando `Authorization: Bearer` (sin cambios). El CSRF se cubre con SameSite=Strict + verificación de `Origin` (ya existente) en mutaciones con cookie.
- **Logout:** `POST /iam/logout` (`scope: current|all`) llama a `iam.revoke_session` (SECURITY DEFINER; la posesión del token es la prueba), registra auditoría y expira la cookie. Idempotente y sin filtración de información. `scope=all` revoca todas las sesiones del mismo usuario y tenant.
- **CSP:** `src/middleware.ts` genera un nonce por petición y emite `script-src 'self' 'nonce-…' 'strict-dynamic'` (sin `unsafe-inline`; `unsafe-eval` solo en desarrollo), `object-src 'none'`, `worker-src`/`manifest-src 'self'`. El layout lee `headers()` para que todas las páginas se rendericen dinámicamente y Next pueda estampar el nonce. `preflight` verifica que `script-src` use nonce y no permita `unsafe-inline`.

## Alternativas

- Hashes de scripts en CSP: no viable con los scripts de arranque de Next que cambian por build.
- Quitar `'unsafe-inline'` de `style-src`: React emite atributos `style` en línea en toda la UI; migrarlos es un cambio grande. El riesgo restante es inyección de estilos (exfiltración limitada por `connect-src`/`img-src` y sin ejecución de código). **Pendiente.**
- Mantener el token en memoria JS: se pierde con cada recarga y sigue expuesto a XSS durante la sesión.

## Consecuencias / pendiente

- Todas las páginas son dinámicas (sin prerender estático): coste de render por petición; aceptable por ser una app autenticada.
- Un enlace externo a `/admin` no envía la cookie en la primera navegación (SameSite=Strict); las llamadas posteriores sí.
- La conexión manual con token pegado (AdminConsole) mantiene el token solo en memoria; se pierde al recargar.
- **Pendiente:** restablecimiento de contraseña, revocar sesiones al cambiar credenciales o suspender membresía de forma activa (hoy la membresía suspendida ya invalida por la consulta), códigos de recuperación MFA, `style-src` sin `unsafe-inline`.
