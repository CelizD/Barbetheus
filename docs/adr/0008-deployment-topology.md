# ADR-008: Topología Vercel + Supabase + Redis administrado y portabilidad Docker

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/DEPLOYMENT_GUIDE.md`, `MASTER_SPECIFICATION.md §7`

## Contexto

Se requiere una topología operativamente ligera para v1.0 con ambientes aislados (local, preview, staging, production), sin perder portabilidad ni reproducibilidad local.

## Decisión

Usar Vercel para el runtime Next.js, Supabase para PostgreSQL/Auth/Storage y un proveedor administrado de Redis. Mantener `docker-compose.yml` para desarrollo local y un `Dockerfile` multi-etapa standalone (`output: 'standalone'`) para portabilidad y pruebas de contenedor.

## Alternativas consideradas

1. **Kubernetes autogestionado desde Fase 01:** descartado por sobrecosto operativo en etapa inicial.
2. **Dependencia exclusiva de plataforma sin Docker:** descartado para preservar portabilidad y pruebas locales deterministas.

## Consecuencias

- Despliegues preview automáticos por PR sin secretos productivos.
- Imagen Docker reproducible con usuario no-root (`nextjs`) disponible desde Fase 01.
