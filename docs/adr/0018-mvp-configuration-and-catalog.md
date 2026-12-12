# ADR 0018 — MVP-04, configuración y catálogo

Estado: propuesto, sujeto a CI y aceptación. FR-001/003/004, BR-001/004/005/006/010, SEC-001/002/005, DB-003.

- Una sola ubicación; el dueño autenticado administra su perfil, moneda, zona IANA, teléfono, dirección, logo HTTPS y políticas. Se conserva el slug. No se activa aún el portal público.
- Horario semanal local en intervalos no superpuestos. Sin intervalos, el negocio o barbero no está disponible. Festivos y ausencias de día completo se calculan en PostgreSQL con la zona de la ubicación, incluyendo días de 23/25 horas. Cambios no cancelan citas existentes.
- El catálogo usa unidades menores enteras, versionado inmutable y moneda del negocio. La moneda no cambia una vez que existe catálogo. Baja lógica por estado; no se borran históricos. La asignación solo admite barberos activos vinculados al negocio. Guardado repetido del mismo identificador y valores no genera otra versión.
- Disponibilidad requiere intersección de horario general e individual, aptitud y ausencia de cierres/bloqueos. Confirmación y movimiento revalidan condiciones en la transacción; al mover a otro barbero se sincroniza el item de cita.
- Las APIs nuevas solo están permitidas al dueño con RBAC/MFA en perfil MVP. Las escrituras antiguas de horarios, recursos y servicios quedan cerradas en MVP para impedir rutas alternativas. La interfaz está en /admin/configuracion. El perfil legacy conserva sus flujos.
- Migración 0035: columnas aditivas con defaults, permiso de actualización limitado a resource_id y política restrictiva para barberos. Aplicar tras 0034 en sandbox. No requiere backfill de datos. No revertir eliminando columnas si ya contienen datos; deshabilitar el perfil y conservar históricos.
- Pruebas: validaciones unitarias, integración PostgreSQL de versiones, horas locales, festivos y aislamiento; CI pendiente. MVP-05 habilitará experiencia pública y gestión completa de agenda, no se publica desde esta fase.
