# BARBETHEUS — Especificación maestra

**Versión:** 1.0

**Estado:** Aprobable para Fase 00

**Producto:** BARBETHEUS, Barber Management System

**Propietario:** Volantius

**Última actualización:** 2026-12-08

## 1. Propósito

BARBETHEUS será una plataforma SaaS web responsiva y PWA para operar una barbería independiente o una cadena multiempresa y multisucursal. Esta especificación fija el alcance funcional y los atributos de calidad de la versión 1.0; no constituye una implementación.

## 2. Objetivos y límites

### Objetivos

- Centralizar agenda, clientes, personal, servicios, POS, caja, inventario y reportes.
- Permitir reservación pública sin instalar una aplicación.
- Aislar estrictamente los datos de cada empresa y sucursal.
- Calcular ventas, impuestos, propinas, reembolsos y comisiones de forma reproducible.
- Mantener funciones operativas esenciales durante interrupciones breves de conectividad.
- Dar trazabilidad desde cada requisito hasta su regla, API, control de seguridad y prueba.

### Fuera de alcance de v1.0

- Nómina fiscal, contabilidad oficial o emisión fiscal específica de un país.
- Marketplace público entre barberías.
- Aplicaciones móviles nativas.
- Diagnóstico clínico, biometría o reconocimiento facial.
- Decisiones automáticas del asistente inteligente con efectos financieros.

## 3. Actores y roles

| Rol | Alcance | Capacidades principales |
|---|---|---|
| Propietario | Empresa | Configuración, sucursales, finanzas y reportes globales |
| Administrador | Empresa/sucursales asignadas | Operación, catálogo, personal y reportes autorizados |
| Gerente | Sucursal | Agenda, caja, inventario y supervisión |
| Recepcionista | Sucursal | Citas, clientes y cobro sin acceso a utilidad sensible |
| Barbero | Propio/agenda asignada | Agenda, atención, notas y consulta de comisiones propias |
| Cliente | Portal público | Reservar, confirmar, cancelar y consultar sus citas |
| Soporte Volantius | Plataforma | Soporte temporal, auditado y con autorización explícita |

Una persona puede pertenecer a varias empresas, pero cada sesión operativa selecciona un contexto de empresa y sucursal. No se infieren permisos por interfaz: toda autorización se revalida en servidor.

## 4. Requisitos funcionales

| ID | Requisito | Prioridad | Criterio de aceptación resumido |
|---|---|---:|---|
| FR-001 | Crear y administrar empresas y sucursales | Must | Configuración aislada por `tenant_id`; zona horaria y moneda por empresa |
| FR-002 | Gestionar usuarios, membresías y roles | Must | Permisos efectivos por membresía activa y sucursal |
| FR-003 | Mantener catálogo de servicios, variantes, duración y precio | Must | Historial de cambios no altera ventas cerradas |
| FR-004 | Mantener horarios, descansos, bloqueos y ausencias | Must | Disponibilidad refleja todas las restricciones |
| FR-005 | Buscar disponibilidad y crear, mover o cancelar citas | Must | No admite solapamiento del recurso confirmado |
| FR-006 | Atender citas, visitas sin cita y lista de espera | Must | Cada visita conserva origen y línea de tiempo |
| FR-007 | Mantener expediente comercial del cliente y consentimiento | Must | Preferencias y notas con acceso mínimo necesario |
| FR-008 | Registrar venta POS, descuentos, impuestos, propina y pagos | Must | Totales reproducibles y cierre atómico |
| FR-009 | Abrir, operar y cerrar caja | Must | Diferencia esperada/contada y responsable auditados |
| FR-010 | Calcular comisiones por reglas versionadas | Must | Resultado explicable por venta, línea y versión |
| FR-011 | Controlar productos, consumibles y movimientos de inventario | Should | Existencia deriva de movimientos inmutables |
| FR-012 | Administrar promociones, membresías, puntos y regalos | Should | No permite saldo negativo ni doble redención |
| FR-013 | Enviar confirmaciones y recordatorios | Should | Preferencias, consentimiento, reintentos y bajas respetados |
| FR-014 | Mostrar reportes de ocupación, ventas y rentabilidad | Should | Misma fuente contable y zona horaria declarada |
| FR-015 | Personalizar portal público por empresa | Should | Marca no puede insertar código ejecutable |
| FR-016 | Operar cola offline limitada y sincronizar | Should | Conflictos visibles; nunca confirma cita sin servidor |
| FR-017 | Gestionar suscripción SaaS y límites del plan | Could | Suspensión conserva datos y acceso administrativo mínimo |
| FR-018 | Asistente analítico con lectura autorizada | Could | Respuestas citan periodo/fuente y no ejecutan cambios |

## 5. Requisitos no funcionales

| ID | Atributo | Objetivo verificable |
|---|---|---|
| NFR-001 | Disponibilidad | 99.9 % mensual para API autenticada, excluyendo mantenimiento anunciado |
| NFR-002 | Rendimiento | p95 < 500 ms en lecturas comunes y < 900 ms en escrituras, medido en servidor bajo carga nominal |
| NFR-003 | Escalabilidad | Escalado horizontal sin afinidad de sesión; trabajos asíncronos idempotentes |
| NFR-004 | Seguridad | OWASP ASVS L2 como referencia; MFA obligatorio para propietario y soporte |
| NFR-005 | Privacidad | Minimización, consentimiento, exportación y eliminación/anominización según política aplicable |
| NFR-006 | Accesibilidad | WCAG 2.2 AA en flujos críticos |
| NFR-007 | Internacionalización | Español e inglés; MXN y USD; fechas por zona IANA |
| NFR-008 | Integridad | Transacciones ACID para reservas, ventas, caja, inventario y comisiones |
| NFR-009 | Recuperación | RPO ≤ 15 min y RTO ≤ 4 h; restauración probada trimestralmente |
| NFR-010 | Observabilidad | Logs estructurados, métricas, trazas y correlación sin datos sensibles |
| NFR-011 | Compatibilidad | Últimas dos versiones estables de Chrome, Edge, Safari y Firefox |
| NFR-012 | Mantenibilidad | TypeScript estricto, migraciones revisables y contratos versionados |

## 6. Modelo de dominio

`Tenant` contiene `Branch`, `Membership`, `Service`, `Customer` y políticas. Una `Branch` contiene recursos, horarios, citas, cajas e inventario. `Appointment` reserva tiempo para uno o más `AppointmentItem`; una visita completada puede originar una `Sale`. `Sale` conserva líneas, ajustes y asignaciones de pago; genera entradas de libro y bases de comisión. Las entidades financieras cerradas no se editan: se compensan.

Estados canónicos:

- Cita: `hold`, `pending`, `confirmed`, `checked_in`, `in_service`, `completed`, `cancelled`, `no_show`, `expired`.
- Venta: `draft`, `open`, `paid`, `partially_refunded`, `refunded`, `voided`.
- Caja: `open`, `closing`, `closed`, `reconciled`.
- Comisión: `pending`, `approved`, `payable`, `paid`, `reversed`.

## 7. Arquitectura objetivo y decisiones

- **ADR-001:** monolito modular en Next.js/TypeScript para v1.0; límites de dominio explícitos y eventos internos.
- **ADR-002:** PostgreSQL/Supabase como fuente de verdad; Redis solo para caché, límites y colas reconstruibles.
- **ADR-003:** multiempresa por base compartida con `tenant_id`, RLS y pruebas de aislamiento.
- **ADR-004:** importes en unidades menores enteras más código ISO 4217; porcentajes en puntos base.
- **ADR-005:** tiempos persistidos en UTC y reglas/visualización con zona IANA de la sucursal.
- **ADR-006:** API REST JSON versionada bajo `/api/v1`; webhooks firmados y entregas reintentables.
- **ADR-007:** PWA con IndexedDB para caché y cola limitada; confirmaciones conflictivas son exclusivas del servidor.
- **ADR-008:** Vercel para aplicación, Supabase para datos/auth/storage y proveedor administrado de Redis; Docker para desarrollo/portabilidad.

## 8. Dependencias e integraciones

Supabase Auth y PostgreSQL; almacenamiento de objetos privado; proveedor de correo; WhatsApp mediante proveedor aprobado; procesador de pagos desacoplado; Redis administrado; Vercel; GitHub Actions. Cada integración requiere adaptador, timeout, reintento con retroceso, idempotencia, registro de entrega y modo degradado.

## 9. Matriz de trazabilidad de alto nivel

| Requisito | Regla principal | API | Seguridad | Pruebas |
|---|---|---|---|---|
| FR-001–003 | BR-001–006 | TEN/BRN/SVC | SEC-001–005 | T-UNIT, T-RLS, T-API |
| FR-004–006 | BR-010–019 | AVL/APT | SEC-002, SEC-006 | T-BOOK, T-CONC |
| FR-007 | BR-020–023 | CUS | SEC-007–009 | T-PRIV |
| FR-008–010 | BR-030–047 | SAL/CAS/COM | SEC-010–012 | T-MONEY, T-COM |
| FR-011–012 | BR-050–058 | INV/LOY | SEC-002, SEC-011 | T-INV, T-PROP |
| FR-013–016 | BR-060–071 | NTF/RPT/SYN | SEC-008, SEC-013 | T-E2E, T-OFF |

El detalle normativo está en los demás documentos de Fase 00; ante contradicción prevalece esta especificación, seguida por seguridad, reglas de negocio y la especificación del dominio afectado.

## 10. Criterios de salida de Fase 00

- Los 14 documentos existen en versión 1.0 y no contienen contradicciones conocidas.
- Requisitos, reglas, endpoints y pruebas poseen identificadores estables.
- Riesgos críticos tienen mitigación y responsable de fase.
- Las decisiones ADR-001 a ADR-008 están aceptadas o registran una alternativa pendiente.
- La implementación de Fase 01 puede iniciarse sin inventar decisiones de seguridad, dinero o concurrencia.

## 11. Riesgos principales

| ID | Riesgo | Impacto | Mitigación |
|---|---|---:|---|
| R-001 | Fuga entre empresas | Crítico | RLS, contexto verificado, pruebas negativas y auditoría |
| R-002 | Doble reserva | Alto | Restricción PostgreSQL, transacción y hold con expiración |
| R-003 | Totales o comisiones inconsistentes | Alto | Unidades menores, reglas versionadas, libro inmutable |
| R-004 | Conflicto offline | Alto | Operaciones limitadas, idempotencia y resolución explícita |
| R-005 | Dependencia de terceros | Medio | Adaptadores, colas, circuit breaker y reconciliación |
| R-006 | Crecimiento de alcance | Medio | Priorización Must/Should/Could y puertas por fase |

## 12. Gobierno del documento

Los cambios incompatibles requieren ADR, actualización de trazabilidad, pruebas y aumento de versión. Los ejemplos no sustituyen reglas normativas. “Debe” es obligatorio, “debería” recomendado y “puede” opcional.
