# ADR-003: MFA TOTP real y reautenticación por contraseña

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `SECURITY_SPECIFICATION.md` (SEC-004, SEC-005), `MASTER_SPECIFICATION.md §3`

## Contexto

Login y onboarding insertaban `mfa_verified_at = now()` sin ningún segundo factor, y no existía forma de enrolar MFA ni de reautenticar. Consecuencia: el control SEC-005 era decorativo y, pasados 15 min, las acciones `iam.manage`, `tenant.manage` y `customer.export` quedaban inaccesibles (`REAUTH_REQUIRED` sin salida).

## Decisión

- Las sesiones nacen con `mfa_verified_at = NULL`; `reauthenticated_at = now()` (acaba de introducir la contraseña).
- TOTP RFC 6238 (SHA-1, 6 dígitos, 30 s, ventana ±1) con `node:crypto`, sin dependencias nuevas.
- El secreto se cifra con AES-256-GCM (`MFA_ENCRYPTION_KEY`, obligatoria en staging/producción; clave fija de desarrollo solo con `APP_ENV=local`).
- Anti-replay (`last_used_step`) y bloqueo de 15 min tras 5 fallos (`RATE_LIMITED`). Mismo bloqueo para `/iam/reauth` con contraseña (`staff_credentials`).
- Endpoints: `GET /iam/mfa`, `POST /iam/mfa/totp/enroll|confirm`, `POST /iam/mfa/verify`, `POST /iam/reauth`. El login devuelve `mfaState` y la UI no guarda la sesión hasta completar el reto.
- Se elimina el modo UI "Token + MFA" (enviaba `X-MFA-Code`, que el servidor ignoraba).

## Alternativas consideradas

- Librería externa (otplib): descartado por superficie de dependencias para ~80 líneas auditables con vectores RFC.
- WebAuthn: queda para una fase posterior (la tabla ya admite `factor_type = 'webauthn'`).

## Consecuencias

- Un propietario debe enrolar TOTP antes de cualquier acción de propietario (SEC-005). Roles no obligatorios (p. ej. gerente) pueden enrolar voluntariamente y la UI ofrece enrolar ante `MFA_REQUIRED`.
- Pendiente (fuera de alcance): códigos de recuperación, restablecimiento de MFA por soporte con grant (SEC-009) y rate limit de `/iam/login`.
- Rotación de `MFA_ENCRYPTION_KEY` requiere re-cifrar `secret_ciphertext` (formato versionado `v1.`).
