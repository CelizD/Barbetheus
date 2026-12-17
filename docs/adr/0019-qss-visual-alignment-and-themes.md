# ADR-019: Alineación visual con QSS, fuente Inter y temas claro/oscuro/alto contraste

- **Estado:** Aceptado
- **Fecha:** 2026-12-17
- **Referencia:** NFR-006 (accesibilidad), `docs/fase-00/UI_UX_DESIGN_SYSTEM.md`, `AGENTS.md §5, §9`

## Contexto

El producto debe compartir lenguaje visual con QSS (mismo propietario): azul marino y azul de acción, acento ámbar, superficies planas con líneas de 1 px, tipografía Inter y tres temas (claro, oscuro, alto contraste). BARBETHEUS usaba una paleta neutra estilo Apple y un único tema (con reglas `prefers-color-scheme` parciales que mezclaban modos).

## Decisión

1. Se reajustan los tokens `--bt-*` de `src/app/globals.css` a la paleta QSS; el resto de la hoja los consume, así que no se reescriben componentes.
2. Barra lateral marino con acento ámbar en el elemento activo; botones primarios azul de acción; campos con borde completo; insignias con fondo suave.
3. Temas por `data-theme` en `<html>` (`dark`, `high-contrast`; claro = sin atributo), persistidos en `localStorage` (`bt-theme`) mediante `ThemeSwitcher`. Se eliminan las reglas `prefers-color-scheme` parciales para evitar estados mixtos.
4. Dependencia nueva: `@fontsource-variable/inter` (licencia OFL, autoalojada en `font-src 'self'`; sin peticiones a terceros, compatible con la CSP). Alternativa descartada: `next/font/google` (descarga en build y dependencia de red externa).

## Consecuencias

- Un parpadeo mínimo al cargar con un tema guardado distinto del claro (el atributo se aplica tras hidratar); un script inline requeriría nonce y se evita por la CSP estricta (ADR-016).
- Sin paleta de comandos `Ctrl+K` ni barra lateral colapsable (existen en QSS): pendientes.
- Los colores fijos restantes en reglas antiguas (TV de sala, vista previa) no cambian con el tema salvo los ya cubiertos.
