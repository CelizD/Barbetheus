# ADR-010: Restablecimiento de contraseña y códigos de recuperación MFA

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** SEC-004, SEC-005, SEC-010, ADR-005, ADR-009

## Contexto

Una contraseña olvidada dejaba la cuenta inaccesible (sin autoservicio), y perder el autenticador TOTP bloqueaba para siempre a propietarios, a quienes el MFA es obligatorio.

## Decisión

**Restablecimiento de contraseña**

- `POST /iam/password-reset/request` responde siempre 202 con el mismo cuerpo (anti-enumeración). Límites: 10/h por IP y 3/h por correo (límite compartido de ADR-005). Exige `Origin` del mismo origen.
- Token opaco de 256 bits; en la base solo su SHA-256 (`iam.password_reset_tokens`, sin acceso directo para `barbetheus_app`: únicamente las funciones SECURITY DEFINER `iam.create_password_reset` / `iam.redeem_password_reset`). Vigencia 30 min, un solo uso; una nueva solicitud invalida las anteriores.
- El enlace del correo lleva el token en el **fragmento** (`/reset-password#token=…`): no viaja en la línea de petición, logs ni `Referer`, y la página lo borra de la barra de direcciones al leerlo.
- `POST /iam/password-reset/confirm` fija la contraseña (≥ 10 caracteres), reinicia el bloqueo de la cuenta y **revoca todas las sesiones** del usuario. **No omite el MFA**: el siguiente login sigue pidiendo TOTP o código de recuperación.
- El correo sale por el adaptador de Resend. Si no está configurado, se registra una advertencia sin PII y la respuesta sigue siendo neutra.

**Códigos de recuperación MFA**

- Al confirmar el alta TOTP se emiten 10 códigos (`XXXXX-XXXXX`, 50 bits, CSPRNG, alfabeto sin caracteres ambiguos) que se muestran **una sola vez**; la UI exige confirmar que se guardaron.
- Se guarda solo `HMAC-SHA256(clave MFA, código)`; un uso consume el código. `POST /iam/mfa/verify` acepta `{ recoveryCode }` y comparte el contador de fallos y bloqueo (5 fallos / 15 min) del autenticador, así que no se adivinan más rápido que el TOTP.
- `POST /iam/mfa/recovery-codes` regenera el conjunto (los anteriores dejan de servir) y exige sesión con MFA verificado y reautenticación con contraseña ≤ 15 min.
- Auditoría: `iam.password_reset.requested/completed`, `iam.mfa.recovery_used/recovery_failed/recovery_regenerated`.

## Alternativas

- Enlace con token en query string: más simple, pero se filtra a logs/Referer.
- Que el reset desactive el MFA: convierte el correo en el único factor; rechazado.
- Recuperación por soporte (Volantius): requiere proceso humano y grants; pendiente como último recurso.

## Consecuencias / pendiente

- Quien controle el buzón del correo puede cambiar la contraseña, pero no entrar sin el segundo factor (en roles con MFA). Roles sin MFA obligatorio (recepción, barbero) dependen del correo.
- La respuesta del endpoint de solicitud es más lenta cuando la cuenta existe (envío de correo); el límite por correo/IP acota la enumeración por tiempos.
- `mfa_recovery_codes` y `user_mfa_factors` no llevan RLS por tenant (son por usuario); el aislamiento depende de `WHERE user_id` en el servicio.
- **Pendiente:** aviso en la UI cuando queden pocos códigos y pantalla para regenerarlos, cambio de contraseña estando autenticado, rotación del identificador de sesión tras MFA, verificación de correo/captcha en onboarding.
