# BARBETHEUS — Arquitectura offline y sincronización

**Versión:** 1.0 · **Requisito:** FR-016 · **Reglas:** BR-064–066

## 1. Objetivo y límites

La PWA mantiene continuidad limitada ante cortes breves, no replica el servidor ni garantiza confirmaciones competitivas. Fuente de verdad: PostgreSQL. IndexedDB conserva caché autorizada y una cola de comandos. Service Worker cachea shell/assets con versiones controladas.

Permitido offline: ver agenda previamente sincronizada, clientes mínimos recientes, catálogo y borradores; registrar check-in/notas no sensibles/venta en borrador sujeto a validación; preparar comandos. Prohibido confirmar citas nuevas/reprogramaciones, capturar pagos remotos, cerrar/reconciliar caja, aprobar/pagar comisiones, cambiar permisos o exportar datos. Efectivo offline solo podrá habilitarse tras una ADR de riesgo y límites; v1.0 base lo mantiene como borrador.

## 2. Almacenamiento local

Stores: `metadata`, `entities`, `queryCache`, `outbox`, `conflicts` y `receipts`. Cada registro incluye tenant, branch, entity, ID, serverVersion, updatedAt y expiresAt. Se minimiza PII; notas sensibles, tokens, datos de pago, auditoría y secretos nunca se cachean. Se cifra contenido sensible cuando la plataforma ofrece claves no exportables, sin presentarlo como protección absoluta ante dispositivo comprometido.

Datos se separan por usuario+tenant, purgan al cerrar sesión, revocar membresía, cambiar de tenant o exceder TTL (agenda 7 días; catálogo 24 h como valores iniciales configurables).

## 3. Cola de comandos

Comando:

```json
{
  "operationId": "uuid",
  "type": "appointment.check_in",
  "entityId": "uuid",
  "baseVersion": 7,
  "payload": {},
  "actorId": "uuid",
  "tenantId": "uuid",
  "deviceId": "uuid",
  "createdAt": "RFC3339"
}
```

`operationId` es clave idempotente. Estados: `queued`, `sending`, `accepted`, `rejected`, `conflict`, `retryable`. Dependencias forman un DAG; una operación no se envía antes de sus prerequisitos. El servidor vuelve a autenticar, autorizar y validar reglas actuales.

## 4. Protocolo de sincronización

### Pull

`GET /sync/changes?cursor=...` devuelve cambios autorizados ordenados, tombstones y cursor opaco. Aplicación es transaccional en IndexedDB. Cursor solo avanza tras persistir todo el lote. Una revocación de acceso ordena purga inmediata.

### Push

`POST /sync/push` recibe lote limitado y resultado individual: `accepted` con versión/evento, `already_applied`, `conflict`, `validation_error`, `forbidden` o `retryable`. Aceptación en servidor y outbox ocurren en transacción. Reintentos con mismo ID no duplican efectos.

Orden: refrescar sesión → pull → aplicar → push operaciones listas → pull de confirmación. Backoff exponencial con jitter; pausa ante 401/403, conflicto o red medida según configuración.

## 5. Resolución de conflictos

| Tipo | Política |
|---|---|
| Campo descriptivo no sensible | merge por campo si versiones no tocaron el mismo campo; si no, usuario elige |
| Check-in/estado | máquina de estados del servidor; transición inválida se rechaza |
| Cita/horario | servidor gana y exige seleccionar nuevo slot |
| Dinero/caja/comisión/inventario confirmado | sin merge automático; reconciliación explícita |
| Registro eliminado/acceso revocado | descartar local, informar y conservar solo recibo no sensible |

Nunca se usa `last write wins` para datos críticos. La pantalla de conflictos muestra valor local/servidor, efecto y acciones permitidas.

## 6. Service Worker y despliegues

Estrategias: cache-first para assets con hash; network-first para navegación/catálogos; no cachear respuestas privadas en Cache Storage compartido sin clave/controles. Una nueva versión se descarga en segundo plano, pero activación espera que no haya operación crítica; migraciones de IndexedDB son transaccionales y reversibles o bloquean con recuperación segura.

## 7. Seguridad y observabilidad

CSP y HTTPS obligatorios. No persistir bearer tokens en IndexedDB/localStorage. Bloqueo local tras inactividad no sustituye revocación servidor. Métricas sin PII: tamaño/edad de cola, latencia, conflictos, rechazos, versión y fallos de migración. Soporte puede exportar diagnóstico saneado con consentimiento.

## 8. Recuperación

Si la base local se corrompe, se preservan comandos no enviados cuando sea seguro, se exporta recibo cifrado opcional, se recrea caché y se resincroniza. El usuario nunca recibe “sincronizado” antes de acuse servidor. La desinstalación/purga puede perder borradores; la UI lo advierte.

## 9. Pruebas y aceptación

Pruebas con desconexión en cada paso, recarga/cierre de pestaña, duplicación/reordenamiento, dos dispositivos, acceso revocado, cambio de tenant, migración, cuota llena, reloj incorrecto y actualización de Service Worker. Invariantes: sin duplicar efectos, sin datos cruzados, sin confirmación falsa, cola observable y conflictos críticos explícitos.
