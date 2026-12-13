# Informe de pruebas de Windows

**Build:** 0.0.152 · Windows x64 · 12 de diciembre de 2026

**Fuente:** commit `48833ed423eaef444228c8223eba9cb5f410585d`

**Paquete validado:** carpeta `release/windows/win-unpacked`.

## Comprobado

- `npm test`: todas las verificaciones pasan, incluidos 10 asserts Three.js para el soporte trasero del báculo y las rutas de carga de Continuar.
- `npx tsc --noEmit`: pasa.
- `node scripts/verify-desktop-package.mjs release/windows/win-unpacked`: pasa; comprueba 334 archivos y 51 recursos críticos dentro de `app.asar`.
- La carpeta desempaquetada contiene `Wukong.exe` y la build `0.0.152`; debe ejecutarse desde esa carpeta completa.
- La web `gh-pages` quedó en el commit `b785998`; GitHub confirma `version.json` 0.0.152 y manifiesto limpio ligado al commit fuente anterior.

## Bloqueo del instalador

- NSIS no terminó el instalador ni el portable. `makensis.exe` falló con `Internal compiler error #12345: error creating mmap the size of 501629808`.
- El archivo `Wukong_Setup.exe` que quedó en `release/windows` no es un instalador válido de esta versión; el portable que existe ahí pertenece a una build anterior. No distribuirlos como 0.0.152.

## No verificado

- La ventana Electron no abrió en la sesión de QA administrada; el intento previo terminó en `Crashpad ... CreateFile: Access denied (0x5)`. No se alteró el sandbox.
- Falta recorrer en Windows normal Continuar, recoger el báculo, cofre, cripta, narración y controles.
- No se midió latencia de primer fotograma ni frametime en PC físico; no se afirma 60 FPS.
- El ejecutable está sin firma digital; SmartScreen no se probó.
