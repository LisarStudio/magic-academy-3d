# Edición Windows — Wukong - Los Sellos del Reino Celestial

## Artefactos

- `release/windows/Wukong_Setup.exe`: instalador NSIS x64. Permite cambiar la carpeta, crea accesos directos en Inicio y Escritorio y conserva el perfil al desinstalar.
- `release/windows/Wukong_Portable.exe`: ejecutable portable x64.
- `release/windows/win-unpacked/Wukong.exe`: ejecutable y recursos sin instalar.
- `build-resources/wukong.ico`: icono Windows con tamaños 16, 24, 32, 48, 64, 128 y 256 px.
- `build-resources/installer-wukong-sidebar.bmp`: imagen Wukong/Silvio del panel lateral del asistente de instalación.
- `PERFORMANCE_COMPARISON.md`: tamaños medidos del paquete y límites de la comparación de ejecución.
- `TEST_REPORT.md`: pruebas realizadas y pendientes.

Abre el instalador y sigue el asistente. Para la versión portable, ejecuta `Wukong_Portable.exe`. La ventana no muestra controles de navegador. `F11` o `Alt+Enter` alternan pantalla completa.

## Compatibilidad y datos

La app usa Electron 45.4.1 para renderizar el mismo juego Vite, TypeScript, Three.js y WebGL. Empaqueta modelos, animaciones, texturas, audio, escenarios y tipografías locales. No abre GitHub Pages y no requiere Chrome instalado.

Se eligió Electron frente a Tauri para mantener la aplicación web/Three.js existente dentro de un Chromium versionado y evitar una segunda cadena de compilación Rust/MSVC. Tauri puede reducir el tamaño al usar WebView2 del sistema, pero requiere sus herramientas y runtime de Windows. Esta elección prioriza la consistencia de WebGL y assets offline; el coste medido es un instalador grande.

El perfil y los guardados se ubican en `%APPDATA%\Lisar Studio\Wukong Windows`. El guardado de escritorio es independiente del navegador. Desinstalar conserva esa carpeta. Los accesos a controles existentes siguen disponibles; el juego no implementa Gamepad API actualmente.

Los ajustes gráficos existentes son Ahorro, Equilibrada y Alta. No se añadió Ultra ni se cambió el renderer. El objetivo de 60 FPS depende del equipo y no se garantiza sin medición en hardware objetivo.

## Seguridad

La ventana mantiene `nodeIntegration` desactivado, `contextIsolation`, sandbox y `webSecurity`; utiliza el protocolo local seguro `wukong://` y bloquea navegación externa. No se ha configurado certificado de firma: Windows puede mostrar advertencias de SmartScreen. No se intenta omitirlas.

## Compilar

```powershell
npm.cmd install
npm.cmd run build:desktop
npm.cmd exec electron-builder -- --win nsis portable
```

La versión web mantiene su compilación separada con `npm run build` / `npm run build:public`.
