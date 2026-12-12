# MVP-06 — CRM básico (FR-007, BR-020–023, SEC-007–009)

**Estado:** candidato, depende de MVP-05 y su validación.

## Decisión

Reutilizar crm.customers y crm.notes, no agregar lealtad, marketing, fusión automática ni registro público de cuentas. El dueño y recepción acceden a ficha, historial, búsqueda, edición y notas. El barbero conserva solo su agenda. El dueño puede agregar notas de visibilidad restringida; el MVP acepta únicamente preferencias de servicio y notas operativas. Limitar 100 notas recientes y 50 citas/clientes por página.

## Identidad y concurrencia

Correo normalizado a minúsculas y teléfono a dígitos (sin inferir código de país). Al crear ficha manual se exige contacto y se rechaza coincidencia de correo o teléfono activo en el mismo tenant; al editar se verifica versión y contacto nuevo. Una ficha con contacto histórico compartido puede guardar cambios sin modificar dicho contacto. La reserva pública reutiliza un único par exacto de email/teléfono, nunca sobrescribe ni fusiona fichas; contactos parciales compartidos pueden representar personas distintas. Una coincidencia ambigua de pares existentes no crea un tercer duplicado ni vincula la reserva al cliente incorrecto: la cita queda sin ficha vinculada y no genera correo de CRM. Citas de personal sin contacto tampoco crean perfiles sin identidad. La fusión/reconciliación histórica no está incluida. Bloqueo transaccional por tenant compartido por reserva y CRM; los índices de búsqueda no son únicos para conservar datos existentes. Las rutas CRM antiguas de alta/búsqueda se deshabilitan exclusivamente en MVP; se conservan exportación y anonimización.

## Seguridad y privacidad

Sesión verificada, permisos explícitos, RLS de tenant y restricciones adicionales para barberos en negocios manuales; IDs de barbero y de cliente verificados dentro del tenant. No PII en URL de búsqueda, logs ni auditoría. Idempotencia por actor/endpoint, HMAC del payload y respuesta persistida solo con ID. Cambiar email invalida cola MVP y consentimiento ligado a citas existentes, para evitar redirigir recordatorios a otro destinatario; un despacho ya reclamado puede haber leído el contacto anterior. No se modifica el proveedor ni se crean consentimientos de marketing.

## Migración y reversión

0037 aditiva: preferencia nullable con FK compuesta, versión e índices de contacto/historial, políticas restrictivas. Aplicar en entorno de pruebas primero, ventana tranquila para construcción de índices y bloqueo de ALTER; sin backfill ni modificaciones de filas existentes. Revertir aplicación al perfil legacy si es necesario manteniendo columnas; cualquier rollback SQL requiere migración compensatoria posterior, previa revisión de dependencias.

## Pruebas

T-PRIV, T-RLS y T-DB: dos negocios, rol barbero denegado incluso consulta RLS, recepción/propietario, visibilidad de notas, preferencia cruzada denegada, búsqueda normalizada, reserva reutilizada, idempotencia concurrente, conflicto de duplicado, edición obsoleta e invalidación de correo. CI y verificación de UI pendientes hasta que Actions ejecute.
