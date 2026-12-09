# BARBETHEUS — Hoja de ruta de desarrollo

**Versión:** 1.0 · **Método:** fases con puertas de evidencia, no fechas rígidas

## 1. Principios de ejecución

Cada fase entrega un incremento verificable, migraciones, documentación, observabilidad y pruebas. No se avanza si seguridad, integridad o trazabilidad crítica queda pendiente. Must precede Should/Could. El alcance temporal se estima después de discovery y capacidad del equipo; esta hoja evita promesas sin datos.

## 2. Fases y criterios de aceptación

| Fase | Entregable | Criterio de salida |
|---:|---|---|
| 00 | Especificaciones y ADR | 14 documentos coherentes, riesgos y trazabilidad revisados |
| 01 | Repositorio y arquitectura base | CI, entornos, monolito modular, observabilidad y convenciones operan |
| 02 | Datos y multiempresa | Migraciones, esquema base, RLS y T-RLS sin fugas |
| 03 | Identidad, seguridad y permisos | login/MFA, membresías, RBAC, auditoría y threat model verificados |
| 04 | Sucursales, empleados y catálogo | CRUD versionado, horarios y aptitudes con permisos |
| 05 | Agenda y reservaciones | búsqueda/confirmación/reprogramación; concurrencia impide doble cita |
| 06 | Clientes y fidelización base | perfil, consentimiento, historial, puntos con privacidad |
| 07 | POS y caja | venta/pagos/cierre exactos, idempotentes y auditados |
| 08 | Finanzas y comisiones | libro balanceado, reglas versionadas, reversos y lotes explicables |
| 09 | Inventario y proveedores | movimientos, conteos, transferencias y alertas consistentes |
| 10 | Portal público | reserva accesible, marca segura, SEO/privacidad y rendimiento |
| 11 | Notificaciones e integraciones | plantillas, preferencias, outbox, webhooks y reconciliación |
| 12 | Reportes | KPIs trazables, filtros/zonas y exportaciones seguras |
| 13 | Suscripciones SaaS | planes, límites, facturación/estado y retención sin borrar datos |
| 14 | Offline y sincronización | caché/cola limitada, conflictos/revocación y upgrades probados |
| 15 | Asistente consultivo | acceso mínimo, fuentes/periodo visibles, sin acciones críticas |
| 16 | Auditoría y producción | pentest, carga, DR, accesibilidad, piloto y go-live aprobados |

## 3. Dependencias

Fases 01–03 son fundación. Catálogo/horarios (04) preceden agenda (05); cliente/visita (05–06) precede POS (07); ventas estables preceden finanzas/comisiones (08) e inventario completo (09). Portal (10) depende de agenda/seguridad. Offline (14) se implementa después de estabilizar contratos y estados. Asistente (15) solo consume vistas autorizadas y métricas maduras.

Trabajo transversal desde Fase 01: diseño/accesibilidad, i18n, telemetría, documentación, seguridad, pruebas y privacidad.

## 4. Entregable estándar por fase

- Historia/requisito con criterios y diseño aprobado.
- Código, migraciones compatibles y feature flag cuando aplique.
- Pruebas unitarias/integración/E2E según riesgo.
- Revisión de seguridad, privacidad y accesibilidad.
- Métricas, alertas, runbook y soporte.
- Demo, evidencia CI, actualización de API/ADR y plan de rollback.

## 5. Estrategia de releases

Desarrollo continuo con ramas cortas y PR; `main` siempre desplegable. Feature flags separan despliegue de liberación. Ambientes local, preview, staging y production con datos/secretos separados. Piloto inicia con una empresa y sucursal, límites conservadores y métricas; expansión gradual tras criterios de estabilidad.

Hitos: Alpha interna (Fases 01–05), Beta operativa (06–11), Beta comercial (12–14), Release Candidate (15–16), GA tras piloto. Los nombres no reducen controles de seguridad.

## 6. Métricas de programa

Lead time, frecuencia de despliegue, change failure rate, MTTR, defectos escapados, flakiness, cobertura de requisitos, p95, errores, conflictos de reserva, diferencias de caja y tickets de soporte. Métricas se usan para mejora, no para comparar personas.

## 7. Riesgos y mitigaciones

| Riesgo | Señal temprana | Respuesta |
|---|---|---|
| Alcance excesivo | Should/Could entra antes de Must | congelar fase y aplicar control de cambios |
| Modelo incorrecto | migraciones frecuentes/destructivas | prototipo de dominio y datos representativos |
| Concurrencia tardía | conflictos en piloto | pruebas T-CONC desde Fase 05 |
| Integración inestable | colas/reintentos crecientes | adaptadores, circuit breaker y reconciliación |
| Deuda UX/accesibilidad | excepciones por pantalla | sistema de diseño y auditoría por fase |
| Operación sin runbooks | incidentes manuales | puerta operativa antes de release |

## 8. Control de cambios

Un cambio de alcance documenta motivo, requisitos afectados, seguridad/datos/API, esfuerzo, migración y pruebas. ADR para decisiones estructurales. Cambios incompatibles se programan con versión/deprecación. El propietario de producto acepta alcance; ingeniería acepta viabilidad; seguridad bloquea riesgo crítico; finanzas valida reglas monetarias.

## 9. Definición de terminado del producto

Must completo y trazado; SLOs medidos; cero vulnerabilidades/defectos críticos abiertos; DR y respuesta a incidentes ensayados; soporte/privacidad/retención operables; piloto estable; rollback y migración demostrados; manuales y condiciones comerciales aprobados.
