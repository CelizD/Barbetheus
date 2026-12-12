# ADR 0024 — Administración SaaS mínima de Volantius

Estado: candidato sandbox MVP-10. FR-001, FR-002, FR-017, SEC-001, SEC-004/005, BR-069/070.

- El perfil MVP usa un panel sin demo ni tokens pegados. El operador usa el login normal, cookie HttpOnly y MFA; su cuenta es de rol volantius_support, sin sucursal y en contexto de confianza independiente. La autoridad global requiere UUID allowlisted y MFA en cada lectura; las escrituras requieren reautenticación reciente. No se crea operador desde el portal.
- El listado muestra exclusivamente contratos manuales no archivados, 50 por página. Se mantienen la vigencia y el estado separados. Las renovaciones y suspensiones revocan sesiones y enlaces anteriores; no borran datos. La expiración bloquea escrituras según ADR-0016.
- Alta privada y recuperación utilizan enlaces de establecimiento de contraseña de un uso, 30 minutos, no contraseñas en correo. Fallos de envío se reportan y se permite reenviar. No hay cobros automáticos.
- La auditoría muestra las últimas 100 operaciones de alta, invitación, suspensión y renovación de un negocio; se excluye metadata, PII de clientes y secretos. Las operaciones se auditan en transacción. El resultado de entrega de correo se reporta en la respuesta de la operación.
- Se difieren grants de soporte e impersonación en MVP. El perfil legacy conserva sus rutas.

## Aprovisionamiento de confianza (preview aislada)

1. Aplicar migraciones hasta 0040 con la identidad de migración, nunca directamente en producción sin autorización y backup.
2. Con DIRECT_DATABASE_URL configurado en el entorno protegido, suministrar una contraseña aleatoria de al menos 16 caracteres mediante un gestor de secretos por stdin a `node scripts/bootstrap-platform-operator.mjs CORREO_DEL_OPERADOR`. Nunca pasar contraseña como argumento ni publicarla en logs. El comando crea una identidad y tenant técnico sin suscripción/ubicación; devuelve exclusivamente sus UUID. No repetir para un email existente.
3. Configurar BARBETHEUS_PLATFORM_ADMIN_USER_IDS con el UUID inmutable del operador (lista separada por comas), NEXT_PUBLIC_APP_URL HTTPS, BARBETHEUS_PRODUCT_PROFILE=mvp y RESEND_API_KEY/RESEND_FROM_EMAIL desde secretos del entorno.
4. Iniciar sesión en /login, completar MFA en /security y abrir /superadmin. No hay acceso global sin MFA. Verificar con datos sintéticos en preview: alta, entrega real, recuperación, suspensión y renovación.
5. Para revocar al operador, retirar UUID de la lista y revocar sus sesiones mediante procedimiento IAM de confianza. No modificar contratos de clientes.

0040 solo amplía CHECK de credencial y exige identidad de plataforma sin sucursal/recurso. Las restricciones del MVP comercial siguen vigentes. Revertir la aplicación al perfil legacy en preview; no eliminar la restricción ni datos mientras existan identidades de plataforma. La creación real del operador, entrega de correo y activación comercial quedan pendientes de configuración y pruebas en entorno autorizado.
