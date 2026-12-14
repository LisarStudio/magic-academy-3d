# Informe de pruebas de Windows

**Build:** 0.0.155 · Windows x64 · 14 de diciembre de 2026

**Fuente:** commit `c0f862caf0c5a49202b92616875016e51176aa61`.

**Paquetes:** `release/windows/win-unpacked` y `release/windows/Wukong_Portable.exe`.

## Comprobado

- `npm test`: pasa la suite completa, incluidas las pruebas del montaje del báculo, recursos de animación, orientación y carga de Continuar.
- `npx tsc --noEmit`: pasa.
- `node scripts/verify-desktop-package.mjs release/windows/win-unpacked`: pasa; valida 334 archivos y 51 recursos críticos de 0.0.155.
- `electron-builder --win portable`: genera `Wukong_Portable.exe` (391,018,994 bytes).
- El sitio público confirma la versión 0.0.155 desde `gh-pages`; el verificador HTTP comprobó bundles y 50 recursos esenciales.

## No verificado

- La instancia abierta en Windows es Wukong 0.0.121. No se ejecutó la build nueva en una sesión de prueba aislada, así que no se observó el montaje del báculo ni el tiempo real de Continuar.
- No se midieron FPS o tirones en hardware físico ni se probó el portable en una máquina limpia. El portable no está firmado digitalmente.
- No hay instalador Setup de 0.0.155 ni build de macOS.
