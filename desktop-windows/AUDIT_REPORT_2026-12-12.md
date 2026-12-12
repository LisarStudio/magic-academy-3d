# Auditoría de release y compatibilidad — 12-12-2026

## Alcance y fuente

Se inspeccionó `D:\Wukong` y el repositorio. No apareció una auditoría AAA adjunta en PDF/DOCX ni un archivo con nombre AAA/auditoría; las referencias locales disponibles son `AUDIT_REPORT_2026-11-22.md` y el informe de release de esta carpeta. Los hallazgos específicos de un documento ausente no se pueden validar.

Este informe registra la versión 0.0.150 del código y de los paquetes disponibles. Conserva los límites de evidencia: no se infieren FPS de hardware a partir de pruebas headless, y los paquetes no se consideran jugables por haber compilado.

## Cambios verificados en v0.0.150

- **Báculo:** se captura la transformación local original del socket en la espalda y se restaura al terminar la voltereta aérea. El reparentado temporal al torso ya no convierte la posición del salto en el nuevo montaje base.
- **Continuar:** el botón del menú reanuda la ranura activa directamente; si esa ranura está vacía, elige la ranura válida con guardado más reciente. La pantalla de carga aparece en el mismo clic. Se omiten el selector de ranuras y el precargado de voces de otra cinemática.
- **Carga:** la escena esencial sigue preparándose bajo la pantalla de carga. La carga se retira después de que el render nuevo confirme el suelo activo y a Wukong; la vegetación y otros recursos opcionales continúan en segundo plano.
- **Versión de la cinemática:** el placeholder del HTML recibe la versión del paquete en Vite; el recurso publicado y el manifiesto informan 0.0.150.

## Verificaciones y evidencia actual

| Área | Resultado | Evidencia |
|---|---|---|
| TypeScript | PASS | `npx tsc --noEmit`, código de salida 0. |
| Suite del proyecto | PASS | `npm test`: progresión (9), desafío Silvio (14), recursos de animación (16), orientación (15 clips), HUD de jefe, handoff (incluye continuación directa y restauración de báculo), cripta (14), cofre (3) y controles con 2 escenarios. |
| Build web | PASS | Build incremental 0.0.150; `verify-public-build.mjs`: 100 recursos críticos, 10 tarjetas de campaña, 16 animaciones compactas, 19 recursos narrativos y 12 recursos de pausa/cielo. |
| Publicación GitHub | PASS en la rama | Push `gh-pages`, commit `b0e3fcd`; `version.json` e `index.html` se leyeron desde GitHub y apuntan a 0.0.150 y a los bundles correspondientes. El dominio de Pages no respondió desde este entorno, por lo que no se verificó la propagación CDN ni una partida en navegador. |
| Windows x64 | PASS de build y paquete | `verify-desktop-package.mjs release/windows`: 334 archivos, 51 assets revisados, versión 0.0.150. Setup: 485,793,501 bytes; portable: 391,186,356 bytes. |
| Dependencias de producción | PASS limitado | `npm audit --omit=dev --audit-level=high`: 0 vulnerabilidades reportadas en el último intento exitoso registrado. La auditoría completa de desarrollo falló al contactar el endpoint bulk de npm y debe repetirse. |

SHA-256 de los paquetes Windows 0.0.150:

- Setup: `D7C720C4F4F4E4B37B744ECB45A7178612AA6E82E7FF11A504D4E003A56C1BB6`
- Portable: `B6C2603C862E42C0988EC7911EDD66DCBD892FBB7DB79AFC680918D2598AF43A`

## Limitaciones abiertas

1. **Reproducibilidad:** el manifiesto de Pages de 0.0.150 registra `dirtyWorkingTree: true`, con fuente base `3600fcada7a3b97c56fb2014326e1f22a518c2bc`. Las modificaciones necesarias para la build todavía no están consolidadas en un commit fuente correspondiente.
2. **Inicio nativo Windows:** un intento anterior de abrir Electron con perfil QA aislado terminó sin ventana por `Crashpad ... CreateFile: Access denied (0x5)`. No se cambiaron permisos ni se debilitó el sandbox. La verificación estática del paquete no sustituye probar la partida instalada en sesión normal.
3. **macOS:** el entorno es Windows; no se generó ni ejecutó una build nativa de macOS.
4. **Rendimiento real:** no se midieron frametimes en hardware GPU de escritorio, Android ni iPhone. No se afirma 60 FPS ni ausencia total de tirones en esos equipos.
5. **Auditoría npm completa:** el endpoint bulk de npm falló en el intento anterior. El resultado sin vulnerabilidades solo cubre dependencias de producción.
6. **Auditoría AAA:** no se encontró el archivo referido. No se puede cerrar esa parte hasta disponer del documento.

## Próximas comprobaciones

- Versionar de forma reproducible el snapshot de fuente que generó v0.0.150 y vincularlo al release.
- Abrir el instalador/portable en una sesión Windows normal; recorrer Continuar, carga, báculo, cofre, cripta, guardado y salida al portal.
- Medir arranque y frametime p50/p95 en PC con GPU y teléfonos físicos, y probar audio, vídeo y controles.
- Generar y probar el paquete de macOS en un Mac Intel y Apple Silicon.
- Repetir la auditoría npm completa cuando el servicio responda.
- Incorporar la auditoría AAA si contiene requisitos distintos de los informes locales.
