# ADR-0015 — Perfil MVP comercial de una ubicación y alta privada

**Estado:** propuesta de alcance / implementación inicial del perfil de prueba (MVP-01).

**Fecha:** 2026-12-12.

## Contexto

La especificación original FR-001–FR-018 y las ampliaciones posteriores incorporaron funcionalidades
de cadenas y crecimiento. Volantius solicita un SaaS sencillo para barberías independientes, sin
registro público de negocios ni cuenta obligatoria para clientes. Esto modifica el alcance comercial,
no elimina la arquitectura multiempresa ni los controles de seguridad.

## Decisión

- Una ubicación operativa por negocio. El modelo interno conserva tenant y sucursal, RLS, horarios y
  recursos. No crear nuevas ubicaciones desde el perfil MVP; detectar negocios históricos con más
  de una ubicación y resolverlos explícitamente antes de migrarlos al MVP. Nunca borrar datos.
- Roles comerciales: dueño, barbero, recepción opcional. Administración Volantius separada;
  cliente público sin cuenta. Conservar controles de MFA, recuperación, auditoría y aislamiento.
- Alta privada: Volantius crea el negocio y genera una invitación de propietario de un solo uso,
  expiración limitada y establecimiento de contraseña. No enviar contraseñas por correo. El cierre
  del registro público requiere alta privada funcional antes de activar el perfil en producción.
- Mantener catálogo, horarios, agenda, clientes, caja, comisiones, reportes básicos y correo.
  El portal anónimo debe consultar y confirmar disponibilidad real de forma transaccional.
- Efectivo, tarjeta y transferencia registrados manualmente; propinas opcionales. Conservar
  aritmética exacta, restricciones, reversos, idempotencia, auditoría y protección de datos.
- PWA en línea. No ofrecer confirmación de reservas ni cobros offline.

## Matriz de alcance

| Dominio            | MVP                                                              | Diferido                                          |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------- |
| IAM                | Correo/contraseña, recuperación, MFA, personal, RBAC             | Roles comerciales personalizados                  |
| Core               | Empresa, una ubicación, marca y horarios                         | Multisucursal, marketplace                        |
| Catalog            | Servicios y asignación al barbero                                | Ranking, perfiles promocionales avanzados         |
| Booking            | Disponibilidad, citas, cancelación, reprogramación, bloqueos     | Anticipos, lista de espera avanzada, predicción   |
| CRM                | Contacto, notas, historial, privacidad                           | Puntos, referidos, logros                         |
| Sales              | Servicios, cobro manual, caja, recibo, anulación auditada        | Pasarelas online, CFDI, VIP, regalos, promociones |
| Finance/commission | Reportes básicos y comisión simple                               | Asistente IA, contabilidad comercial avanzada     |
| Messaging          | Confirmación, recordatorio, invitación y recuperación por correo | Chat, WhatsApp, campañas, push                    |
| Inventory          | Ninguna operación comercial nueva                                | Inventario, órdenes, transferencias               |
| Audit              | Auditoría y controles de integridad                              | Sincronización offline de escrituras              |
| Platform           | Alta manual, activación/suspensión, vigencia                     | Cobro SaaS automático, API pública                |

## Implementación inicial (MVP-01)

El servidor admite `BARBETHEUS_PRODUCT_PROFILE=legacy|mvp`. Ausente equivale a `legacy` para
no alterar despliegues existentes. `mvp` activa una política HTTP adicional: lista explícita
de rutas v1, bloqueo de alta pública y páginas diferidas, y bloqueo de creación de sucursales. La landing del perfil MVP no ofrece alta pública ni anuncia
funciones diferidas.
Los endpoints existentes aún deben verificar identidad, rol, tenant y sucursal; el perfil HTTP no
sustituye esos controles ni valida parámetros comerciales de las rutas conservadas.

Activar **solo en local o preview aislado** por ahora. Este incremento no implementa el alta
privada, no reescribe los paneles internos existentes y no prueba reserva pública persistente. No retirar
migraciones, tablas ni datos ni cambiar permisos de producción. Un perfil inválido se rechaza.
El rollback de preview consiste en restaurar `legacy` y reiniciar/reconstruir el despliegue.

## Puertas de salida

1. MVP-02: alta privada autorizada, invitaciones, recuperación, suspensión y validación negativa
   de alta pública; coordinación con el PR de seguridad #36.
2. MVP-03: una ubicación por negocio validada en servidor y base de datos, roles simples sin
   debilitar MFA/RLS, tratamiento explícito de negocios históricos.
3. MVP-04: paneles y landing sin módulos diferidos, sin datos demo presentados como reales.
4. MVP-05: agenda real y reserva anónima persistente; prueba de concurrencia y aislamiento.
5. MVP-06: caja y comisión con cálculos exactos, reportes trazables, rechazar pagos digitales
   automáticos y funciones diferidas en los casos de uso compartidos.
6. MVP-07: correo real y PWA en línea, sin falsas confirmaciones.
7. MVP-08: probar rutas directas en el servidor, roles y RLS, contratos, ejecución CI completa,
   backups, no habilitar producción hasta evidencias.
8. MVP-09: aprobación explícita de activación comercial.

La matriz conserva FR-001–FR-010, FR-013–FR-015 y FR-017 en alcance reducido; FR-011, FR-012,
FR-016 (escrituras offline) y FR-018 se difieren. NFR y controles de seguridad/integridad aplicables
siguen vigentes. Los documentos y contratos definitivos se actualizarán por bloque.
