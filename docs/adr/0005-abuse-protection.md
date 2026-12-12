# ADR-005: Protección contra abuso (rate limit en PostgreSQL, bloqueo de login, onboarding público)

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** SEC-004, SEC-010, `AGENTS.md §10`

## Contexto

`/iam/login` y `/onboarding` eran públicos sin límite alguno: fuerza bruta de contraseñas, enumeración de correos por tiempos (scrypt solo si el correo existía y de forma síncrona), contraseñas mínimas de 6 caracteres y creación ilimitada de tenants.

## Decisión

- **Rate limit de ventana fija en PostgreSQL** (`iam.rate_limit_hit`, tabla `iam.rate_limit_buckets`, claves guardadas como SHA-256, poda oportunista). Funciona entre instancias serverless sin Redis (que sigue siendo auxiliar, no autoridad).
- **Login:** 30 intentos/15 min por IP y 10/15 min por correo, antes de hacer scrypt. Bloqueo de cuenta 15 min tras 5 contraseñas incorrectas consecutivas (`staff_credentials.failed_attempts/locked_until`), incluso con la contraseña correcta mientras dure. Respuesta 429 con `Retry-After`.
- **Anti-enumeración por tiempo:** siempre se ejecuta una verificación scrypt (hash ficticio si el correo no existe), ahora asíncrona (`scrypt` no bloquea el event loop).
- **Onboarding público:** 5 altas/h por IP y 300/h globales, aplicadas antes de procesar el cuerpo.
- **Contraseñas nuevas ≥ 10 caracteres** (alta de personal y propietario). El login acepta contraseñas antiguas más cortas hasta que se cambien.
- La IP se toma de la **última** entrada de `X-Forwarded-For` (la añadida por nuestro proxy); el límite por correo respalda el de IP.
- `jsonError` registra errores no controlados (solo clase y SQLSTATE, sin mensajes).

## Alternativas

- Redis/Upstash: más dependencia operativa; el volumen actual cabe en PostgreSQL. Reevaluar si la latencia importa.
- Captcha / verificación de correo en onboarding: requiere servicio externo y decisión de producto; no incluido.

## Consecuencias / pendiente

- Un atacante puede bloquear temporalmente a una víctima conocida (15 min); aceptado frente a la fuerza bruta.
- El bloqueo revela que una cuenta existe (429 frente a 401). El límite por correo ya devuelve 429 para cualquier correo.
- **Pendiente:** códigos de recuperación MFA, restablecimiento de contraseña, cierre de sesión/revocación, verificación de correo o captcha en onboarding.
- **Despliegue:** `MFA_ENCRYPTION_KEY` (≥32 caracteres aleatorios, secreto del entorno) es obligatoria en staging/producción; generar con `openssl rand -base64 48`. Rotarla exige re-cifrar `iam.user_mfa_factors.secret_ciphertext` (formato `v1.`). Asegura que el proxy sobrescriba/añada `X-Forwarded-For`.
