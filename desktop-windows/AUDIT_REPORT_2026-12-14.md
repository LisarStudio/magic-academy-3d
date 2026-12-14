# Auditoría de release y compatibilidad — 14-12-2026

## Alcance

No se encontró un archivo de auditoría AAA en `D:\Wukong` durante esta revisión. Este reporte registra los cambios y las pruebas disponibles en el proyecto; no atribuye criterios al documento ausente.

## Cambios publicados en 0.0.155

- **Báculo:** restaurada la pose trasera diagonal conocida del rig (`position 0.00, 0.12, -0.115`; `rotation 0.06, -0.08, 0.68`). El socket sigue restaurando esa pose después de la voltereta aérea.
- **Continuar:** la selección lleva directamente a la pantalla de carga; la carga esencial restaura el guardado y no inicia el calentamiento gráfico opcional de la cámara inicial. La pantalla permanece hasta que se envía un fotograma real del mundo. Después, el mínimo de presentación es 450 ms para Continuar y 1100 ms para Nueva partida.
- **Web:** `gh-pages` publica 0.0.155 desde el commit fuente `c0f862caf0c5a49202b92616875016e51176aa61`, manifiesto limpio (`wukong-release-v0155`). Commit de publicación: `8b4eb28`.
- **Windows:** build x64 desempaquetada 0.0.155 en `release/windows/win-unpacked`.

## Evidencia

| Área | Resultado | Evidencia |
|---|---|---|
| Suite del proyecto | PASS | `npm test`; progresión, letras, socket Three.js, 16 clips compactos, orientación, HUD, carga, cripta, cofre y controles. |
| TypeScript | PASS | `npx tsc --noEmit`. |
| Artefactos web | PASS | `verify-public-build.mjs`: 100 recursos críticos, 10 tarjetas, 16 clips, 19 recursos de historia y 12 de pausa/cielo. |
| Publicación web | PASS | `verify-pages-deploy.mjs`: versión 0.0.155, manifiesto limpio, bundles principal/Three.js/CSS y 50 recursos críticos accesibles desde `https://lisarstudio.github.io/magic-academy-3d/`. GitHub `gh-pages` confirma el manifiesto. |
| Windows x64 | PASS de carpeta desempaquetada | `verify-desktop-package.mjs release/windows/win-unpacked`: 334 archivos y 51 recursos, versión 0.0.155. |
| Windows portable | PASS de empaquetado | `release/windows/Wukong_Portable.exe`, 391,018,994 bytes, generado por `electron-builder --win portable` junto a la carpeta 0.0.155. El instalador no se generó. |

## Límites

- La ventana Wukong visible en la sesión corresponde a la instalación antigua 0.0.121. Electron no abrió una segunda instancia limpia de QA; por eso no se verificó el menú ni la carga con interacción real en 0.0.155.
- El portable no tiene firma digital y no se ejecutó en una sesión de Windows limpia. La estructura interior se comprobó mediante la carpeta desempaquetada equivalente, no descomprimiendo el contenedor portable.
- No se midió el tiempo real de restauración, el frametime ni 60 FPS en PCs con distintas GPU, Android o iPhone. Las pruebas automatizadas no sustituyen una prueba en hardware.
- La carga continúa esperando los recursos esenciales y el primer fotograma dibujado para evitar revelar la pantalla negra. El cambio de 450 ms solo recorta la espera decorativa posterior cuando el juego ya está listo.
- La verificación confirmó el manifiesto y los recursos públicos; no inspeccionó visualmente una partida activa ni el socket del báculo en la escena en ejecución.

