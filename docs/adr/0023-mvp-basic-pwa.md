# ADR 0023 — PWA básica del MVP

Estado: propuesta implementada para validación en sandbox.

- Manifest de BARBETHEUS con inicio en /login, modo standalone, iconos PNG 192/512 y maskable, e icono Apple.
- El perfil MVP ofrece instalación desde estaciones de trabajo o login cuando el navegador lo permite, con instrucciones alternativas.
- Los menús aparecen después de recibir una agenda autorizada por el servidor; el rol esperado debe coincidir con el rol efectivo. La navegación no sustituye RBAC ni RLS.
- Toda operación requiere red. El service worker sólo guarda offline.html (documento anónimo); no hay caché de HTML dinámico, RSC, API, datos de clientes, sesiones, escrituras ni cola offline. La activación elimina cachés anteriores de BARBETHEUS sin afectar otros nombres.
- Las rutas sensibles solicitan no-store. Logout utiliza IAM y elimina el contexto de la pestaña tras respuesta válida; 401 invalida el contexto y vuelve al login. Una restauración de página desde BFCache fuerza revalidación.
- El perfil legacy conserva su registro de service worker y Web Push; el MVP no añade nuevas APIs ni capacidades offline.

## Aceptación

Pruebas unitarias de caché, invalidación de sesión y flujos existentes; Chromium valida manifest, dimensiones de iconos, installability, registro de SW, recuperación offline y viewport móvil. La instalación real en Safari iOS, Android y escritorio depende de HTTPS, del dispositivo y del navegador; requiere comprobación manual antes de liberar producción.
