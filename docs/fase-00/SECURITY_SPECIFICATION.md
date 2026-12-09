# BARBETHEUS — Especificación de seguridad y privacidad

**Versión:** 1.0 · **Referencia:** OWASP ASVS L2, OWASP Top 10 y principio de mínimo privilegio

## 1. Modelo de amenazas

Activos: datos de clientes, identidad, agenda, ventas, comisiones, pagos, documentos y secretos. Adversarios: usuario de otra empresa, empleado con exceso de permisos, atacante externo, integración comprometida y error operativo. Límites de confianza: navegador/API, API/base, trabajos/colas, proveedores y soporte. Amenazas críticas: fuga multiempresa, secuestro de cuenta, IDOR, inyección, doble efecto por reintento, exfiltración en logs y abuso de soporte.

## 2. Controles normativos

| ID | Control |
|---|---|
| SEC-001 | Toda consulta/escritura multiempresa aplica RLS forzada y contexto de membresía verificado. |
| SEC-002 | Autorización en servidor por acción, tenant, sucursal y recurso; negar por defecto. |
| SEC-003 | UUID no es autorización; IDs ajenos devuelven 404/403 sin revelar existencia. |
| SEC-004 | Roles y permisos son explícitos; cambios críticos exigen reautenticación y auditoría. |
| SEC-005 | MFA obligatorio para propietario, soporte y operaciones de alto impacto. |
| SEC-006 | Reservas y operaciones mutables usan idempotencia, transacción y control de concurrencia. |
| SEC-007 | PII se minimiza, clasifica, cifra y enmascara según rol. |
| SEC-008 | Consentimiento y preferencia por finalidad/canal, con evidencia y baja inmediata. |
| SEC-009 | Exportación, anonimización y acceso de soporte verifican identidad y quedan auditados. |
| SEC-010 | Datos de tarjeta no atraviesan ni se almacenan en BARBETHEUS; se usan tokens del proveedor. |
| SEC-011 | Acciones de dinero, caja, inventario y comisión requieren permiso específico y razón. |
| SEC-012 | Ledger, auditoría y registros cerrados son inmutables; correcciones compensatorias. |
| SEC-013 | Caché offline cifra cuando la plataforma lo permita, minimiza PII y se purga al cerrar sesión/revocar acceso. |
| SEC-014 | Webhooks verifican firma, tiempo, replay e idempotencia antes de procesar. |
| SEC-015 | Secretos solo en gestor de secretos; rotación, alcance por entorno y nunca en cliente/repositorio/log. |

## 3. Autenticación y sesión

Supabase Auth gestiona credenciales. Correo verificado para cuentas administrativas; MFA TOTP/WebAuthn donde esté disponible. Sesiones usan cookies `Secure`, `HttpOnly`, `SameSite=Lax/Strict` en web y protección CSRF en mutaciones. Tokens son breves, rotables y revocados al desactivar membresía, cambiar contraseña o detectar riesgo. Se limitan intentos de inicio, recuperación y verificación por cuenta, IP y dispositivo sin permitir enumeración.

Recuperación de cuenta no revela existencia y revoca sesiones previas. Cambiar correo, MFA, pagos, roles, exportación o acceso de soporte exige sesión reciente.

## 4. Autorización

El motor evalúa `subject + action + tenant + branch + resource`. Roles son plantillas; permisos sensibles no se deducen. El frontend oculta controles por usabilidad, pero la API vuelve a decidir. El rol de soporte no tiene acceso permanente: se emite concesión temporal, con empresa, propósito, caducidad, aprobación y grabación de acciones.

Se revisan trimestralmente cuentas privilegiadas, membresías inactivas y permisos huérfanos.

## 5. Protección de aplicación

- Validación de esquema y longitud en cada entrada; consultas parametrizadas y ORM seguro.
- Salida escapada; CSP estricta con nonces; sin HTML de marca no sanitizado.
- CORS solo orígenes explícitos; cabeceras HSTS, `nosniff`, Referrer-Policy y Permissions-Policy.
- Subidas: lista de MIME/extensión, límite, nombre aleatorio, análisis de malware, almacenamiento privado y URL firmada corta.
- SSRF: destinos de integración permitidos, DNS/IP validados y sin red interna.
- Rate limits diferenciados para login, búsqueda pública, reserva, exportación y webhooks.
- Dependencias bloqueadas, análisis SAST/SCA/secretos en CI y parches críticos con SLA.

## 6. Datos y privacidad

Clasificación: pública (marca/servicios), interna (configuración), confidencial (clientes/empleados), restringida (tokens, auditoría sensible y finanzas). TLS 1.2+ en tránsito y cifrado administrado en reposo. Campos especialmente sensibles pueden usar cifrado de aplicación con claves gestionadas.

Se documentan finalidad, base legal, retención y proveedor por categoría. Ambientes no productivos usan datos sintéticos. Telemetría excluye nombres, teléfonos, correos, notas, tokens y payloads de pago. Solicitudes de sujeto tienen verificación, plazo, exportación segura y evidencia.

## 7. Integraciones y pagos

Cada proveedor recibe credenciales separadas por entorno y permisos mínimos. Webhooks se verifican sobre cuerpo crudo, rechazan timestamps fuera de ventana y deduplican `event_id`. Las llamadas salientes tienen timeout, reintento seguro y circuit breaker. Para pagos se usa checkout/tokenización alojada; el objetivo es minimizar alcance PCI y nunca registrar PAN/CVV.

## 8. Auditoría y detección

Se auditan autenticación, roles, soporte, exportaciones, cambios de configuración, agenda sensible, descuentos, reembolsos, cierres, inventario y comisiones. Evento: actor, acción, objetivo, tenant/sucursal, resultado, correlación, tiempo e IP truncada. Acceso a auditoría es solo lectura y separación de funciones.

Alertas: múltiples fallos, acceso cruzado, elevación de privilegio, exportación masiva, reembolso anómalo, cierre con diferencia, rotación de secreto y desactivación de controles.

## 9. Respuesta a incidentes

1. Detectar y clasificar severidad.
2. Contener: revocar sesiones/secretos, bloquear ruta o proveedor.
3. Preservar evidencia con cadena de custodia.
4. Erradicar, corregir y validar aislamiento.
5. Recuperar por etapas y vigilar regresión.
6. Notificar según contrato/ley y cerrar con postmortem sin culpa.

Objetivos: incidente crítico reconocido ≤ 15 min, contención inicial ≤ 60 min. Contactos y obligaciones se completan antes de producción.

## 10. Verificación y puertas

Antes de producción: threat model revisado; pruebas RLS negativas; ASVS L2 aplicable; pentest de flujos críticos; escaneo sin hallazgos críticos/altos no aceptados; rotación probada; backup restaurado; runbook de incidente ensayado. Hallazgos críticos bloquean despliegue.
