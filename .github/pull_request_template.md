## Resumen y trazabilidad

- **Fase / Alcance:**
- **IDs atendidos (`FR-*`, `NFR-*`, `BR-*`, `SEC-*`, `DB-*`, `ADR-*`):**
- **Fuera de alcance:**

## Cambios de datos / API y compatibilidad

- [ ] Sin cambios de esquema ni breaking changes en `/api/v1`
- [ ] OpenAPI actualizado (`docs/api/openapi.v1.yaml`) y validado
- [ ] Migraciones compatibles (expand–migrate–contract) si aplica

## Riesgos de seguridad y privacidad

- [ ] Sin secretos, PII ni tokens en código, fixtures o logs (`SEC-015`)
- [ ] Validación en borde y autorización en servidor verificadas (`SEC-001`, `SEC-002`)

## Pruebas ejecutadas y evidencia

- [ ] `pnpm format:check`
- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm openapi:validate`
- [ ] `pnpm test:ci`
- [ ] `pnpm build`

## Plan de migración, feature flag y rollback

- **Feature flags:**
- **Rollback:**

## Capturas accesibles (si cambia UI)

- N/A o adjuntar capturas verificadas en móvil y escritorio.
