# BARBETHEUS — Especificación de pruebas

**Versión:** 1.0 · **Herramientas objetivo:** Vitest, Testing Library, Playwright, PostgreSQL/Supabase local

## 1. Estrategia

Las pruebas se diseñan por riesgo, no solo por cobertura. Prioridad: aislamiento multiempresa, concurrencia de reservas, dinero/comisiones, autorización, migraciones, offline y flujos completos. Pirámide: muchas unitarias, integración real de base/API, contratos y un conjunto E2E pequeño pero crítico.

Entornos usan datos sintéticos y reloj controlable. Pruebas de base ejecutan PostgreSQL real con RLS/migraciones; mocks no sustituyen constraints, transacciones ni proveedores en sandbox.

## 2. Niveles y suites

| ID | Suite | Alcance | Puerta |
|---|---|---|---|
| T-UNIT | Unitaria | reglas, estados, cálculos, validadores | cada PR |
| T-DB | Base | constraints, triggers, migraciones, índices | cada PR que toque datos |
| T-RLS | Aislamiento | lectura/escritura/referencias entre tenants/roles | cada PR; cero fuga |
| T-API | Integración/contrato | OpenAPI, auth, errores, idempotencia | cada PR |
| T-BOOK | Reservas | disponibilidad, DST, políticas, transición | cada PR del dominio |
| T-CONC | Concurrencia | reservas, pagos, caja, lotes | nightly y antes de release |
| T-MONEY | Finanzas | redondeo, pagos, libro, reembolsos | cada PR del dominio |
| T-COM | Comisión | selección, fórmula, reversos, lotes | cada PR del dominio |
| T-INV | Inventario | movimientos, transferencias y deduplicación | cada PR del dominio |
| T-PRIV | Privacidad | consentimiento, exportación, anonimización | release |
| T-OFF | Offline/sync | cola, conflictos, revocación, upgrades | nightly/release |
| T-E2E | Extremo a extremo | reservar→atender→cobrar→comisionar | release |
| T-SEC | Seguridad | ASVS, SAST/DAST, dependencias, secretos | CI/release |
| T-PERF | Rendimiento | carga, p95, degradación | antes de producción/cambios mayores |
| T-DR | Recuperación | backup/restore y runbooks | trimestral |

## 3. Matriz de trazabilidad

| Requisitos | Riesgo | Suites mínimas |
|---|---|---|
| FR-001–003, NFR-004 | fuga/escalación | T-RLS, T-API, T-SEC |
| FR-004–006 | doble reserva/estado | T-BOOK, T-CONC, T-E2E |
| FR-007, NFR-005 | privacidad | T-RLS, T-PRIV, T-SEC |
| FR-008–009, NFR-008 | dinero/caja | T-MONEY, T-CONC, T-E2E |
| FR-010 | pago incorrecto | T-COM, T-MONEY |
| FR-011–013 | saldo/entrega | T-INV, T-API, T-E2E |
| FR-014–016 | reporte/conflicto | T-API, T-OFF, T-PERF |
| NFR-001–003, 009–012 | operación | T-PERF, T-DR, contratos y compatibilidad |

## 4. Casos críticos

- Dos tenants con IDs conocidos intentan CRUD y FK cruzada: todo se niega sin filtrar existencia.
- 50 solicitudes simultáneas confirman mismo recurso/intervalo: exactamente una confirma; reintentos repiten respuesta.
- Citas contiguas, buffers, cierres y transición DST.
- Venta con descuentos distribuidos, impuestos inclusivos/exclusivos, pagos mixtos y centavos residuales.
- Timeout de pago seguido de webhook duplicado: una captura/asiento.
- Reembolso parcial revierte impuesto, inventario, puntos y comisión sin exceder origen.
- Cierre de caja simultáneo: uno gana, segundo es idempotente/conflicto claro.
- Plan ambiguo falla; multi-prestador conserva suma; reverso tras lote pagado crea ajuste.
- Revocación mientras dispositivo está offline purga datos y rechaza cola.
- Migración desde versión anterior con datos representativos y rollback/roll-forward documentado.

## 5. Pruebas basadas en propiedades

Generar importes, tasas, cantidades y distribuciones para probar invariantes: total nunca pierde/crea unidades menores; débitos=créditos; reembolso neto ≤ captura; repartos suman total; repetir comando no añade efectos; movimientos de inventario explican saldo; rangos confirmados no se solapan.

## 6. Datos, mocks y tiempo

Factories generan tenants aislados y casos frontera; seeds de producción prohibidos. Proveedores se simulan por contrato con estados, latencia, timeout, firma y reordenamiento, y se ejecutan pruebas sandbox programadas. El reloj se inyecta; cada prueba declara zona. No se usan esperas arbitrarias ni dependencia de orden.

## 7. Rendimiento y resiliencia

Escenario nominal y pico: búsquedas de agenda, creación de cita, POS y reportes. Objetivos NFR-002 p95; además error < 1 %, saturación visible y recuperación tras proveedor lento. Pruebas de caos controlado: Redis caído, correo/WhatsApp lento, webhook duplicado y pérdida de conexión; las funciones críticas degradan sin corrupción.

## 8. Cobertura y calidad

Objetivo orientativo ≥ 80 % líneas/ramas global y ≥ 90 % en motores de dinero/reserva/comisión, sin usar porcentaje como sustituto de casos. Mutation testing selectivo en fórmulas y autorizaciones. Pruebas flaky se corrigen o aíslan con propietario/plazo; no se reintentan indefinidamente para ocultarlas.

## 9. CI y puertas de salida

PR: formato, tipos, unitarias, DB/RLS afectadas, contrato, SAST/SCA/secretos y build. `main`: integración completa/E2E. Nightly: concurrencia, offline y sandbox. Release: regresión crítica, accesibilidad, DAST, rendimiento y migración.

Bloquean: prueba crítica fallida, fuga RLS, desequilibrio financiero, vulnerabilidad crítica/alta no aceptada, migración no validada o flake crítico. Evidencia queda asociada al commit y release.

## 10. Criterios de aceptación de v1.0

Todos los Must tienen prueba trazada; cero defectos Sev-1/Sev-2 abiertos; pruebas críticas pasan en dos ejecuciones limpias; presupuesto de rendimiento cumplido; restauración y rollback ensayados; compatibilidad navegadores y WCAG AA de flujos críticos verificada.
