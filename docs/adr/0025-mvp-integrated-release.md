# ADR 0025 — Cierre integrado del perfil comercial MVP

Estado: candidato técnico, pendiente de aceptación operativa. SEC-001/004/005/015, BR-062/063/069/070.

## Contexto

El producto conserva funcionalidades legacy que no forman parte del MVP. La separación debe aplicarse tanto al HTTP como a tareas en segundo plano. Cerrar una sesión debe informar si se revocó; un fallo de infraestructura no puede parecer éxito.

## Decisión

- Mantener el perfil legacy como opción explícita de compatibilidad; el MVP bloquea escritura de suscripciones antiguas, el verificador de cuotas legacy y bloques de agenda heredados. La configuración de cierres se realiza en el módulo MVP.
- El cron MVP reclama exclusivamente correos transaccionales de confirmación, cambio, cancelación, recordatorio y recibo, mediante la función SQL acotada de 0041. No reclama otros eventos, no intenta WhatsApp ni webhooks y no ejecuta el ciclo de facturación ni purga. La cola legacy se conserva.
- Logout expira la cookie solo tras revocación o una sesión no autorizada para el contexto, incluida revocación concurrente; rechazos CSRF y fallos de infraestructura no se convierten en éxito.
- El perfil comercial en APP_ENV=production exige origen HTTPS, proveedor de correo, MFA, secreto cron, UUID de operador, reservas públicas habilitadas y purga deshabilitada.
- Una única PR contra main conserva los commits de la cadena MVP. El CI del candidato integrado debe pasar antes de fusionar.

## Alternativas

Eliminar módulos y tablas legacy destruiría compatibilidad y dificultaría rollback. Filtrar después de reclamar el outbox aplazaría o consumiría trabajo fuera del alcance. Se elige filtro previo al lease, sin borrar datos.

## Migración y rollback

0041 añade una función, no modifica tablas ni filas existentes; no hay backfill. El rol de aplicación puede ejecutarla, PUBLIC no. Aplicar con la identidad migradora antes del nuevo código; probar ambos perfiles. Mantener la función al revertir aplicación; no activar legacy en producción sin revisar colas antiguas. No hay DDL, correos ni cambios de secretos en producción durante el cierre técnico. El scheduler operativo debe excluir billing lifecycle para MVP y verificar una frecuencia adecuada para citas.
