# BARBETHEUS — Acta técnica MVP-11 (candidato integrado)

Fecha de revisión: 2026-12-12. Responsable de aceptación: Volantius. Alcance: sandbox/preview, no autorización comercial.

## 1. Trazabilidad de alcance

| Bloque | Alcance auditado                                              | Evidencia en repositorio                    |
| ------ | ------------------------------------------------------------- | ------------------------------------------- |
| MVP-01 | Perfil simplificado, rutas permitidas y diferidas             | ADR 0015; product-profile.test.ts           |
| MVP-02 | Alta privada, invitaciones y vencimiento                      | ADR 0016; private-mvp-onboarding.test.ts    |
| MVP-03 | Una sede, equipo y agenda individual                          | ADR 0017; mvp-access.test.ts; pruebas DB    |
| MVP-04 | Horarios, cierres, catálogo y asignaciones                    | ADR 0018; private-mvp-onboarding.test.ts    |
| MVP-05 | Reserva pública, citas, conflictos y notificaciones           | ADR 0019; pruebas booking/DB, outbox        |
| MVP-06 | Clientes, búsqueda, preferencias, notas y duplicados          | ADR 0020; pruebas DB de CRM                 |
| MVP-07 | Cobro único, caja, propina, recibo y comisión                 | ADR 0021; pruebas DB de integridad          |
| MVP-08 | Reportes por periodo, servicios, barberos, clientes y métodos | ADR 0022; pruebas DB de conciliación        |
| MVP-09 | Manifest, instalación, roles, sesión y caché                  | ADR 0023; Playwright Chromium y pruebas PWA |
| MVP-10 | Operador privado, vigencias, suspensiones y auditoría         | ADR 0024; platform-operator.test.ts y DB    |
| MVP-11 | Integración, reducción de superficie y regresión              | ADR 0025; migración 0041; pruebas nuevas    |

## 2. Hallazgos y tratamiento

- Alto: el cron podía consumir eventos de negocio y enviar WhatsApp/webhooks bajo el perfil MVP. 0041 reclama solo mensajes email transaccionales con códigos exactos, sin consumir eventos diferidos. El cron de billing se bloquea también en su handler.
- Alto: logout atrapaba rechazos CSRF y fallos de revocación como éxito; se corrige y se prueba error, sesión inválida y revocación.
- Medio: rutas heredadas de suscripciones y bloques de agenda seguían en la lista MVP; se limitan. Los módulos antiguos permanecen en el repositorio para rollback, no se habilitan como funcionalidad comercial.
- Alto: configuración incompleta del MVP productivo podía pasar el parser; ahora se exige origen HTTPS, correo, MFA, cron, allowlist y flags adecuados. Esto no acredita que las credenciales sean válidas ni sustituye una prueba real.

## 3. Integridad y aislamiento

Revisión de actor verificado, RLS, roles de dueño/barbero/recepción y operador global allowlisted; las operaciones globales requieren MFA y step-up para escritura. La asignación de una sede se valida en servidor. Agenda usa aislamiento por recurso del barbero y PostgreSQL como autoridad de conflictos. Checkout usa transacción, precio registrado, una venta por cita, idempotencia, journal balanceado y centavos enteros; reportes y comisiones se contrastan con datos sintéticos. La prueba private-mvp-onboarding cubre dos negocios, concurrencia, cobros y conciliación; auth-hardening-and-dispatch cubre segregación y reintentos. Las pruebas de un entorno aislado no son un pentest de producción ni demuestran ausencia de toda vulnerabilidad.

## 4. Consolidación e integridad de migraciones

La rama MVP-10 (e1f3d7ad701ff8088109b22fe0260e0d63b244bb) incorpora los 11 PR #36–#46 sin commits divergentes, 33 commits por delante de main revisado (88bf35c552d625554abd961abd521a88dcab4497). MVP-11 parte de esa rama y la PR consolidada apunta a main. No reescribir historia, cerrar PR históricos antes de integración ni fusionar sin aceptación y CI verde. Migraciones 0001–0040 son inmutables; 0041 es aditiva y no borra datos. El procedimiento de CI instala dependencias fijadas, aplica todas las migraciones en PostgreSQL 16, valida constraints/RLS, OpenAPI, preflight, lint, tipos, cobertura, dependencias y build, y ejecuta Playwright. La evidencia de ejecución final se adjunta a la PR candidata.

## 5. Puertas de aceptación operativa pendientes

- [ ] Confirmar CI completo del SHA final y revisión del diff; documentar salida y URL en PR.
- [ ] Aceptación de Volantius e integración controlada en main; no fusionar por separado las PR ya incluidas.
- [ ] Crear preview aislada con variables protegidas, rol DB no privilegiado, configuración de operador y MFA; probar alta, recuperación, suspensión y vencimiento con identidades sintéticas.
- [ ] Acreditar correo real (confirmación, recordatorio, cambio, cancelación, invitación y recibo) y frecuencia del cron adecuada para envío inmediato/reintentos. El cron de Vercel existente es diario: no acredita recordatorios a tiempo. Excluir billing lifecycle del scheduler comercial.
- [ ] Revisar cuentas y colas legacy antes de habilitar MVP en una base existente; excluir negocios multisedes de la activación, no borrar datos.
- [ ] Verificar instalación PWA y sesiones en dispositivos físicos iOS/Android, dos cuentas y dos negocios; Chromium CI no sustituye hardware real.
- [ ] Backup/restauración de staging, inventario de secretos, auditoría de permisos del proveedor, TLS, métricas, alertas, prueba de carga y plan de recuperación.
- [ ] Piloto operativo y conciliación diaria con datos sintéticos; documentar aceptación, riesgo residual y aprobación final antes de producción.

## 6. Dictamen

Candidato al cierre técnico del MVP, condicionado al CI integrado. No se certifica producción, no se solicita ni se envía correo real, no se aplica migración a base comercial ni se activa el perfil en un entorno real. Los pendientes anteriores son puertas de liberación, no funcionalidades nuevas del MVP. Ante regresión crítica, mantener main/producción sin cambios, corregir en rama y volver a ejecutar CI. Tras una integración autorizada, rollback de aplicación mediante release anterior compatible; preservar datos y migraciones, no ejecutar DDL destructivo.
