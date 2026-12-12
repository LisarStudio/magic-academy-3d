# Auditoría de rendimiento y release — 22-11-2026

## Resumen

Se creó un punto de restauración de todo el código y recursos previos a la auditoría antes de editar. El cambio de rendimiento de esta auditoría reduce el trabajo de vegetación fuera de cámara mediante culling espacial, sin quitar árboles, colisiones, recompensas ni animación de balanceo. Se generaron un build web de producción y un instalador Windows NSIS en carpetas nuevas.

Proyecto ejecutable identificado en `D:\Wukong\video\render\magic-academy-3d`: TypeScript + Vite, Three.js/WebGL para el juego y Electron 45.4.1 con electron-builder 26.18.0 para Windows.

No se afirma que el juego alcance 60 FPS en hardware real: las mediciones disponibles usan Chrome headless con un renderer genérico `WebKit WebGL`, no la GPU de un PC de jugador. El recorrido manual de Nezha-X, guardado/carga y transición al nivel 2 no pudo completarse en este entorno.

## Respaldo previo

- Fuente: `D:\Wukong\restore-points\wukong-pre-audit-2026-11-22\project`
- Instalador estable: `D:\Wukong\restore-points\wukong-pre-audit-2026-11-22\artifacts\Wukong_Setup.exe`
- SHA-256 del instalador estable: `94E5D209FF2F5750CFE72D9FECD7E3922F8749BA956077404D4032ED1588334D`
- La copia incluye la fuente previa a esta auditoría y conserva el instalador estable sin sobrescribirlo.

## Hallazgo y cambio de rendimiento

Los pinos originales estaban agrupados en instancias que abarcaban prácticamente todo el mapa. Three.js veía una sola esfera de límites enorme y no podía descartar los árboles detrás de la cámara. Ahora se agrupan en sectores de 42 unidades; cada sector conserva el mismo modelo, ubicaciones y colores, recibe culling por frustum y mantiene el balanceo por árbol. Se actualizaron los índices de instancia para que la animación continúe funcionando con los nuevos sectores.

Archivo modificado en esta auditoría: `src/levels/LevelToyStory.ts`.

## Mediciones comparables de escritorio

La tabla compara el mismo arnés de Chrome headless y la misma escena inicial antes y después. Son datos sintéticos del renderer disponible, no una predicción de FPS en un PC con GPU.

| Medición | Antes | Después | Cambio |
|---|---:|---:|---:|
| FPS promedio del soak | 4,67 | 14,31 | 3,1× en este entorno |
| p95 de tiempo de frame | 402,8 ms | 90,3 ms | 77,6 % menor |
| Triángulos reportados al render | 4.249.720 | 3.659.885 | 13,9 % menos |
| Draw calls | 923 | 917 | 6 menos |
| Heap JS en muestra | 167,2 MB | 128,5 MB | 23,1 % menor |
| Tareas largas detectadas | 22 | 22 | sigue habiendo pausas de shader/carga en headless |
| Tarea larga máxima | 12,8 s | 7,5 s | menor, todavía no aceptable como medida de hardware real |

En una medición independiente de preparación, el build web tardó **12,21 s** desde la llamada a preparar el nivel hasta que quedó listo; `loadIntroEnvironmentAssets` tardó **4,05 s** y corre en segundo plano. El valor incluye la limitación del navegador headless y no cronometra todo el flujo humano desde el menú ni la reproducción de la cinematográfica.

### Emulación móvil

Chrome headless con viewport/touch de teléfono: 13,18 FPS promedio, p95 41,7 ms, 402 draw calls, 2.144.446 triángulos y 132,3 MB de heap JS. Registró una tarea larga aislada de 38,8 s. El backend WebGL de esta máquina no representa un iPhone o Android real; ese outlier requiere repetición en dispositivo físico antes de atribuirlo al juego o considerarlo resuelto.

## Build y validaciones

- `tsc --noEmit`: correcto.
- Build web Vite de producción a salida aislada: correcto.
- `scripts/verify-public-build.mjs` ejecutado sobre esa salida: `PASS`; manifiesto 0.0.79 y 36 recursos críticos.
- Vista previa local de producción: gameplay preparado e iniciado por el arnés; cero errores de consola/JavaScript y cero pérdidas de contexto WebGL durante el soak.
- `scripts/verify-boss-hud-runtime.mjs`: `PASS` en HP, daño, telegraph, emisión y restauración del material del jefe.
- Recursos del CSS con avisos de Vite: están presentes en `public/assets` y en el build web. Los avisos indican que sus rutas absolutas no se reescriben durante el build.
- Vite mantiene el aviso de bundle Three.js de 722,5 kB sin comprimir (188,8 kB gzip); no se dividió la dependencia porque el renderer la comparte de forma central.
- NSIS x64: generado. El ASAR final tiene 2.161 entradas; se confirmó `dist-desktop/index.html`, el chunk del nivel y las 13 entradas de recursos de historia (seis PNG, seis MP3 y `history_ost.mp3`).
- Integridad del paquete: el frontend quedó mapeado a `dist-desktop`, la ruta que resuelve `electron/main.cjs`. El primer empaquetado aislado había usado un nombre incorrecto; se descartó y se reconstruyó el NSIS antes de validar.
- El SHA-512 del instalador coincide con el valor de `latest.yml`.
- Dos intentos de instalación silenciosa en una ruta QA aislada quedaron sin progreso durante más de 60 s; el segundo creó el directorio vacío, pero no escribió archivos. Se cancelaron y se limpió solo esa carpeta de prueba. Por eso no se declara aprobada la instalación ni el inicio nativo en esta sesión.
- `npm run build` sobre `dist` no pudo vaciar `dist/assets` por `EPERM`; se preservó esa salida y se compiló el release web a un directorio limpio. El build desktop también se generó a salida aislada.
- `npm audit --omit=dev` no pudo consultar el registro npm por bloqueo de red. No se obtuvo una auditoría actual de dependencias.

## Artefactos

- Setup NSIS x64: `release/windows-audit/Wukong_Setup.exe` (526.852.091 bytes).
- SHA-512: `IbQqXZCrEPN5fyivf1flQ0gWWvskrUHbsxRk9BPJ2dmcnKcixgMdHhsAgB5ciJiSM8iIQWd4AxFCsEicDdH5WA==`.
- Build web de producción: `release/web-2026-11-22/`.
- Versión definida por el proyecto: 0.0.79. El manifiesto registra commit `f9d86b1` y `dirtyWorkingTree: true` porque el proyecto ya tenía cambios locales anteriores; este release no se puede reproducir desde ese commit por sí solo.
- El instalador no está firmado; no hay certificado de firma configurado.

## Pendiente antes de declarar release completamente verificado

1. Instalar y abrir el setup en una sesión Windows normal con permisos y perfil de usuario habituales.
2. Medir FPS/frame time en PC con GPU real y, por separado, en Android/iPhone físicos.
3. Recorrer manualmente la cinematográfica, inicio del nivel 1, zonas con vegetación, combate Nezha-X, cripta, cinco llaves, portal, guardado, carga, selector y transición al nivel 2.
4. Escuchar y verificar el balance narración/música, los comienzos de voz y los fundidos en los dispositivos objetivo.
5. Repetir la muestra móvil que registró la tarea larga de 38,8 s y auditar el árbol de causas en un dispositivo real.
6. Repetir la auditoría de dependencias cuando npm registry esté accesible.

No se publicó el build web.
