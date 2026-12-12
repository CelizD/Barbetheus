# ADR-0016 — Alta privada y vigencia manual en MVP

**Estado:** candidato MVP-02, no apto para activar producción.

**Contexto:** el ADR-0015 elimina el alta pública y el cobro SaaS automático del alcance comercial.
FR-001, FR-002 y FR-017; SEC-001, SEC-004, SEC-005; BR-069 y BR-070.

**Decisión:**

- El perfil MVP deniega la creación pública en el handler, además del middleware. El perfil legacy
  conserva compatibilidad mientras se completan los siguientes bloques.
- Solo sesiones interactivas de rol `volantius_support` con MFA pueden consultar esta consola.
  El UUID inmutable del operador debe estar en `BARBETHEUS_PLATFORM_ADMIN_USER_IDS`, variable de
  servidor separada por comas; las operaciones de escritura exigen reautenticación reciente.
  No se otorga autoridad global por asignar un rol de tenant. Provisionar dicha identidad por el
  procedimiento de confianza de Volantius fuera del portal público.
- El alta crea de forma atómica tenant, propietario, roles, una ubicación y vigencia manual.
  No crea una sesión de propietario, servicios ficticios ni habilita el portal de reservas.
- Se genera una contraseña aleatoria no comunicada y un enlace de un solo uso válido 30 minutos:
  token hash en base de datos, token y correo en fragmento URL. Reutiliza el flujo de recuperación
  seguro del PR #36. No se concede MFA automáticamente. Se requiere Resend configurado antes del
  alta o reenvío. Si falla la entrega tras el commit, se informa el fallo y se permite reenviar.
- La vigencia es un instante explícito; se guarda UTC. Un vencimiento bloquea escrituras y nuevas
  cuentas/sucursales; la suspensión manual revoca sesiones y enlaces, conservando datos. Renovar
  cambia la vigencia, no restaura sesiones revocadas. Solo se administran contratos manuales,
  jamás suscripciones Stripe. El límite de equipo se elige al crear (5 por defecto, incluido dueño).
  No se registra un cobro ni se fija precio comercial en este bloque.
- El panel privado usa el contexto de sesión y no inventa negocios. No almacena el token operador
  fuera de memoria. Las acciones de plataforma se auditan con identidad del operador efectivo.

**Migración:** 0033 agrega una columna nullable de vigencia y una restricción de proveedor.
Los contratos históricos no se modifican. El rollback de UI es mantener el perfil legacy;
no eliminar la columna si ya se crearon contratos manuales. Se requiere backup y prueba de
restauración antes de producción. El portal público de negocios nuevos permanece deshabilitado
hasta MVP-05. Probar correo real y aprovisionamiento del operador solo en preview aislada.

**Pruebas:** rechazo de rol/identidad/MFA/reauth, cierre directo de onboarding, aislamiento de
dos negocios, token de un uso y reenvío, sesión sin MFA, suspensión, expiración y reactivación.
