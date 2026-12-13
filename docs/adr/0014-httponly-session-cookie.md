# ADR-014: Sesión del navegador en cookie HttpOnly

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `SEC-003`, `SEC-004`, SECURITY_SPECIFICATION.md §3, ADR-009

## Contexto

La UI guardaba el token de sesión en `sessionStorage` y lo enviaba como `Authorization: Bearer`. Cualquier XSS podía leerlo y exfiltrarlo.

## Decisión

- **Login, alta de tenant y enlace mágico** entregan la sesión en la cookie `bt_session`: `HttpOnly; SameSite=Lax; Path=/; Max-Age=8h` y `Secure` cuando `NEXT_PUBLIC_APP_URL` es https. El token **ya no aparece en el cuerpo JSON** (`jsonSessionSuccess`).
- **Clientes no navegador** (scripts, integraciones, pruebas) pueden pedir el token en el cuerpo con `X-Return-Session-Token: 1`; bajo `NODE_ENV=test` siempre se incluye para las suites. Pedirlo exige haber presentado las credenciales, por lo que un XSS no lo obtiene sin la contraseña.
- **CSRF:** con cookie, toda mutación exige `Origin` igual al origen de `NEXT_PUBLIC_APP_URL`, o un `Referer` del mismo origen exclusivamente si `Origin` está ausente. Un `Origin` opaco o diferente no se sustituye. `SameSite=Lax` es defensa adicional. Los clientes con token `Bearer` explícito no están expuestos a CSRF; una cabecera Bearer inválida que recae en cookie no exime el control. En Vercel Production, si falta la URL o conserva el valor local por defecto, el origen efectivo viene del hostname de proyecto `VERCEL_PROJECT_PRODUCTION_URL` por HTTPS, no de cabeceras de la petición. Un origen explícito tiene prioridad.
- **UI:** `sessionStorage` conserva solo contexto no secreto (tenant, sucursal, nombre). `callBarbetheusApi` no envía `Authorization` salvo que se haya pegado un token manualmente (consola de operaciones); el navegador adjunta la cookie.
- **Cierre de sesión:** `POST /iam/logout` revoca la sesión en servidor y expira la cookie (siempre, aunque la sesión ya fuera inválida).
- La cookie es global al dominio pero la sesión sigue atada a un tenant: la cabecera `X-Tenant-Id` debe coincidir con la fila de sesión (SEC-003).

## Consecuencias

- Usuarios con una pestaña abierta antes del despliegue deben iniciar sesión de nuevo.
- La pantalla de super-administración y la consola con token pegado siguen usando Bearer explícito (herramientas operativas, no flujo de clientes).
- Pendiente: rotación del identificador de sesión al elevar privilegios (MFA/reauth) y `__Host-` como prefijo de la cookie cuando se sirva solo por https.
