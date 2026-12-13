# Auditoría de release y compatibilidad — 12-12-2026

## Alcance

En `D:\Wukong` no se localizó un PDF/DOCX de auditoría AAA asociado a esta solicitud. Esta auditoría usa el código, los recursos y los resultados disponibles; no da por verificados hallazgos de un documento ausente.

La versión actual es 0.0.152. Los cambios recientes restauran el montaje trasero previo del báculo y evitan que Continuar espere al final del video decorativo después de que el juego ya está listo. No se infieren FPS ni fluidez de pruebas headless.

## Cambios de 0.0.152

- **Báculo:** recupera la posición trasera conocida (`0.15, -0.10, 0.18`) y el giro diagonal previo; el socket aún restaura su transformación después de la voltereta aérea.
- **Continuar:** restaura directamente la partida activa y mantiene la pantalla de carga mientras se prepara y dibuja el mundo. Una vez visible el primer fotograma, la transición añade como máximo 1.1 s de presentación, sin esperar a decodificar o completar el video de carga.
- **Build reproducible:** web y carpeta Windows desempaquetada usan el commit fuente limpio `48833ed423eaef444228c8223eba9cb5f410585d`.

## Evidencia

| Área | Resultado | Evidencia |
|---|---|---|
| TypeScript | PASS | `npx tsc --noEmit`. |
| Suite del proyecto | PASS | `npm test`: progresión, desafío Silvito, 10 asserts Three.js del báculo, 16 animaciones compactas, orientación, HUD de jefe, handoff, cripta, cofre y controles. |
| Web | PASS de build y publicación | `verify-public-build.mjs`: versión 0.0.152; 100 recursos críticos; manifiesto `dirtyWorkingTree: false`. GitHub confirmó `version.json` e `index.html` en `gh-pages`, commit `b785998`. El runtime del dominio Pages no se pudo probar desde este entorno. |
| Windows x64 | PASS de build desempaquetada | `verify-desktop-package.mjs release/windows/win-unpacked`: 334 archivos y 51 recursos críticos; versión 0.0.152. Incluye `Wukong.exe` y `app.asar`. |
| Windows instalador/portable | BLOQUEADO | NSIS terminó con `Internal compiler error #12345: error creating mmap the size of 501629808`. El archivo Setup parcial no es distribuible; el portable existente es de una versión anterior. |
| Dependencias | PASS limitado | `npm audit --omit=dev --audit-level=high`: 0 vulnerabilidades en producción. Auditoría completa: 14 hallazgos de desarrollo (12 moderados, 2 altos); `npm audit fix` no ofrece arreglo compatible sin cambios mayores. |

## Límites pendientes

1. La ejecución de Electron en QA administrado no abrió una ventana; el intento anterior terminó con `Crashpad ... CreateFile: Access denied (0x5)`. No se alteró el sandbox.
2. La carpeta Windows desempaquetada se validó estáticamente, pero aún requiere prueba manual en una sesión normal: Continuar, báculo, cofre, cripta, audio e input.
3. No se midieron frametimes, GPU/VRAM ni latencia de carga en PCs con GPU, Android o iPhone; no se afirma 60 FPS ni ausencia total de tirones.
4. No se generó un paquete de macOS en este entorno Windows.
5. La propagación de CDN y una partida real en el dominio de Pages no se verificaron desde este entorno.
6. Falta incorporar la auditoría AAA si contiene criterios diferentes.

## Próximas comprobaciones

- Resolver el límite de memoria de NSIS y validar un instalador o portable Windows de 0.0.152.
- Probar la carpeta desempaquetada en Windows normal y medir Continuar hasta el primer fotograma.
- Medir frametimes en hardware de escritorio y teléfonos físicos.
- Probar macOS en equipos nativos y revisar los hallazgos de dependencias de desarrollo.
