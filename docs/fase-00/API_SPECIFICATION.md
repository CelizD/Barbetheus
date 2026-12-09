# BARBETHEUS — Especificación de API

**Versión:** 1.0 · **Estilo:** REST/JSON · **Base:** `/api/v1`

## 1. Contrato general

HTTPS obligatorio. JSON UTF-8 y nombres `camelCase` en el borde; persistencia interna `snake_case`. Fechas son RFC 3339 con offset/UTC; fechas civiles `YYYY-MM-DD` más zona IANA cuando importan. Importes: `{ "amount": 12500, "currency": "MXN" }` en unidades menores. IDs son UUID opacos.

Versionado mayor en ruta; cambios aditivos no rompen v1. Deprecaciones incluyen cabeceras `Deprecation`, `Sunset` y enlace de migración con al menos 90 días, salvo emergencia.

## 2. Autenticación, contexto y autorización

Bearer/cookie de sesión según cliente. El contexto se selecciona con `X-Tenant-Id` y opcional `X-Branch-Id`, pero el servidor valida membresía; la cabecera nunca concede acceso. Cada endpoint declara permiso. Flujos públicos usan token limitado y rate limit específico.

Cabeceras:

- `X-Request-Id`: aceptada/generada y devuelta.
- `Idempotency-Key`: obligatoria en creación/efectos de reserva, pago, reembolso, caja, inventario y comisión.
- `If-Match`: versión/ETag en actualizaciones susceptibles a conflicto.
- `Accept-Language`: `es` o `en`; los códigos de error no se traducen.

## 3. Respuestas, paginación y errores

Éxito usa códigos HTTP correctos; creación `201`, operación asíncrona `202`, eliminación sin cuerpo `204`. Listas usan cursor:

```json
{"data": [], "page": {"nextCursor": null, "hasMore": false}, "meta": {"requestId": "..."}}
```

Error uniforme:

```json
{
  "error": {
    "code": "SLOT_UNAVAILABLE",
    "message": "El horario ya no está disponible.",
    "details": [],
    "requestId": "..."
  }
}
```

`400` formato, `401` autenticación, `403` permiso, `404` no visible/inexistente, `409` estado/concurrencia, `422` regla, `429` límite, `500/503` falla temporal. No se exponen SQL, stack, secretos ni IDs ajenos.

## 4. Catálogo de recursos

| Código | Ruta base | Operaciones principales | Permiso |
|---|---|---|---|
| TEN | `/tenants` | read/update settings | tenant.manage |
| BRN | `/branches` | list/create/read/update | branch.manage |
| IAM | `/memberships`, `/roles` | invite/assign/revoke | iam.manage |
| SVC | `/services` | CRUD/version/publish | catalog.manage |
| CUS | `/customers` | search/CRUD/merge/export | customer.* |
| AVL | `/availability` | search | booking.read/public |
| APT | `/appointments` | create/read/reschedule/cancel/transitions | booking.* |
| SAL | `/sales` | draft/lines/pay/refund/void | sales.* |
| CAS | `/cash-sessions` | open/movement/close/reconcile | cash.* |
| COM | `/commission-*` | plans/calculate/batches/payouts | commission.* |
| INV | `/inventory` | stock/movements/transfers/counts | inventory.* |
| LOY | `/loyalty`, `/gift-cards` | earn/redeem/balance | loyalty.* |
| NTF | `/messages` | preview/send/status/preferences | messaging.* |
| RPT | `/reports`, `/exports` | query/export/status | report.* |
| SYN | `/sync` | pull/push/conflicts | offline.sync |

OpenAPI 3.1 será el contrato ejecutable; ejemplos deben pasar validación y los clientes se generan desde una versión fijada.

## 5. Semántica de operaciones críticas

- `GET /availability` recibe sucursal, servicios, rango, zona y preferencia; devuelve slots/tokens paginados.
- `POST /appointments` confirma transaccionalmente y devuelve `409 SLOT_UNAVAILABLE` ante carrera.
- `POST /sales/{id}/payments` crea intento, puede devolver `202` si estado proveedor es incierto.
- `POST /sales/{id}/refunds` exige razón e importe/líneas; nunca edita pago original.
- `POST /cash-sessions/{id}/close` usa ETag y evita doble cierre.
- `POST /sync/push` procesa lote ordenado con resultado por operación; no todo conflicto es reintentable.

## 6. Idempotencia y concurrencia

Clave almacenada por tenant, actor, endpoint y payload hash durante al menos 24 h (más para pagos según proveedor). Mismo hash devuelve status/cuerpo original; distinto hash produce `409 IDEMPOTENCY_MISMATCH`. ETags/versiones evitan actualización perdida. Restricciones de base siguen siendo autoridad.

## 7. Filtros y búsquedas

Filtros explícitos, límites máximos y orden estable con desempate por ID. No se acepta SQL/campo arbitrario. Búsqueda de clientes limita resultados y enmascara información. Reportes costosos/exportaciones son jobs con URL firmada corta.

## 8. Webhooks

Suscripciones declaran eventos y URL HTTPS validada. Entrega incluye `id`, `type`, `occurredAt`, `tenantId`, `apiVersion` y `data` mínimo. Firma HMAC sobre timestamp+cuerpo; ventana anti-replay. Reintentos exponenciales, orden no garantizado y entrega al menos una vez. Consumidor deduplica `id`. Tras fallos sostenidos se deshabilita y alerta.

## 9. Límites y observabilidad

Se devuelven cabeceras de límite y `Retry-After`. Límites por IP para público y por tenant/usuario para autenticado; exportaciones y login son más estrictos. Logs incluyen ruta normalizada, status, latencia, tenant hash y request ID, no cuerpo sensible.

## 10. Pruebas de contrato

Validación OpenAPI, autenticación/autorización negativa, RLS, paginación estable, errores, idempotencia, ETag, rate limit, compatibilidad aditiva, firma/replay webhook y fuzzing de entradas. Cada endpoint Must debe vincularse a al menos una prueba de integración.
