# BARBETHEUS — Sistema de diseño UI/UX

**Versión:** 1.0 · **Plataforma:** Web responsiva/PWA · **Accesibilidad:** WCAG 2.2 AA

## 1. Principios

Elegante y sobrio, no decorativo a costa de legibilidad. La interfaz debe ser rápida en recepción, clara en dinero y amable en móvil. Toda acción crítica comunica estado, alcance y consecuencia; color nunca es el único indicador. La marca de cada empresa se limita a tokens seguros sin romper contraste.

## 2. Tokens base

| Token | Valor | Uso |
|---|---|---|
| `charcoal-950` | `#141414` | fondo oscuro/identidad |
| `graphite-850` | `#242424` | superficies oscuras |
| `bronze-500` | `#B89B6A` | acento y foco sobre fondos válidos |
| `ivory-100` | `#F2EEE5` | fondo cálido |
| `white` | `#FFFFFF` | superficie |
| `success-600` | `#237A4B` | confirmación |
| `warning-600` | `#9A6700` | advertencia |
| `danger-600` | `#B42318` | destructivo/error |

Se definen tokens semánticos `background`, `surface`, `text`, `muted`, `border`, `accent`, `focus`, `success`, `warning`, `danger`; temas claro/oscuro mapean valores, no componentes. Contraste mínimo 4.5:1 texto normal, 3:1 grande/componentes.

Tipografía: familia sans variable del sistema o Inter; escala 12/14/16/18/24/32/40 px, línea 1.4–1.6. Espaciado base 4 px (4, 8, 12, 16, 24, 32, 48). Radios 6/10/16; sombras discretas. Objetivo táctil mínimo 44×44 px.

## 3. Estructura responsiva

- Móvil `<768`: navegación inferior o menú, una columna, acciones primarias fijas cuando proceda.
- Tableta `768–1199`: rail lateral, agenda adaptable y paneles.
- Escritorio `≥1200`: navegación lateral, encabezado de contexto y contenido máximo legible.

Siempre visibles: empresa/sucursal activa, fecha/zona relevante y usuario. Cambiar contexto confirma si hay formulario sucio. Recepción optimiza teclado y lectura rápida; portal público prioriza una tarea por pantalla.

## 4. Componentes

Button, IconButton, Link, Input, Select/Combobox, Date/Time picker accesible, Checkbox/Radio/Switch, Badge, Avatar, Card, Tabs, Table, DataGrid, Dialog, Drawer, Popover, Toast, Alert, Skeleton, EmptyState, Pagination, CommandPalette y Stepper. Cada componente documenta variantes, estados, foco, teclado, errores, carga y localización.

Tablas financieras alinean números a la derecha, muestran moneda y no dependen de truncado. Diálogos destructivos nombran el objeto y exigen razón si la regla lo requiere. Toast no contiene la única evidencia de resultado.

## 5. Patrones de dominio

### Agenda

Vistas día/semana/lista; recursos en columnas cuando haya espacio. Estado combina texto, icono y color. Solapamientos prohibidos no se representan como válidos. Drag-and-drop es atajo: también existe edición por teclado/formulario y confirmación de conflicto.

### Reservación pública

Flujo: sucursal → servicio → profesional/opción → horario → datos/consentimiento → revisión → confirmación. Preserva progreso, muestra precio/duración/política antes de confirmar y no promete un slot hasta respuesta del servidor.

### POS y caja

Resumen persistente de subtotal, descuentos, impuesto, propina, total, pagado y saldo. Confirmación final bloquea doble clic y permite reintento idempotente. Reembolso/cierre muestran impacto y requieren permiso/motivo.

### Reportes

Filtros y zona/moneda/actualización visibles. Gráfica siempre acompañada de tabla o resumen textual; exportación indica alcance y expiración.

## 6. Estados y contenido

Todo flujo contempla inicial, carga, vacío, parcial, éxito, error reintentable, error de permiso y offline. Mensajes dicen qué ocurrió y siguiente paso; no culpan al usuario ni muestran códigos técnicos solos. Español por defecto de diseño, inglés equivalente; no concatenar fragmentos traducibles. Plurales y formatos usan `Intl`.

## 7. Formularios

Etiquetas persistentes, ayuda antes del error, validación al salir/enviar y resumen de errores con enlaces. Campos requeridos se indican semánticamente. Teléfono conserva país; dinero muestra moneda pero guarda unidad menor; hora muestra zona. Autoguardado solo cuando sea seguro y comunicado.

## 8. Accesibilidad

HTML semántico; orden lógico; foco visible; skip link; landmarks; encabezados jerárquicos; nombres accesibles; live regions prudentes. Teclado completo y escape/retorno de foco en overlays. Reduce motion respeta preferencia. Pruebas con zoom 200/400 %, lector de pantalla, contraste, reflow y navegación sin puntero.

## 9. Rendimiento y privacidad

Presupuesto inicial: LCP < 2.5 s, INP < 200 ms, CLS < 0.1 p75 en páginas públicas representativas. Imágenes responsivas, fuentes limitadas y tablas virtualizadas solo preservando accesibilidad. PII no aparece en URL, analítica, notificaciones del sistema ni capturas de error.

## 10. Gobierno y aceptación

Tokens y componentes viven versionados; no se introducen colores/espaciados literales sin justificación. Cada componente nuevo incluye Storybook o catálogo equivalente, documentación, pruebas visuales, teclado y accesibilidad. Flujos críticos se validan en móvil 360 px, tableta y escritorio, en español/inglés y modo offline/error.
