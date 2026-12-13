# Rendimiento y empaquetado — v0.0.152

## Artefacto Windows validado

| Artefacto | Tamaño |
|---|---:|
| Carpeta `release/windows/win-unpacked` | 866,446,526 bytes |
| `Wukong.exe` dentro de esa carpeta | 250,112,512 bytes |
| Instalador NSIS / portable v0.0.152 | No disponible: NSIS falló al reservar 501,629,808 bytes en memoria. |

La carpeta desempaquetada incluye el ejecutable, `resources/app.asar` y recursos; se debe conservar junta. El archivo Setup parcial y el portable anterior no son v0.0.152.

## Medición de ejecución

No hay mediciones comparables de frametime p50/p95, carga GPU/VRAM ni latencia desde Continuar hasta el primer fotograma en hardware físico. La pantalla de carga aparece al seleccionar Continuar y se mantiene hasta que se envía un fotograma del nivel; después de estar listo, el fundido espera como máximo 1.1 segundos de presentación. El tiempo total de preparación depende del equipo y no se midió en este entorno.

El runtime Electron no abrió una ventana jugable en el entorno QA administrado, por lo que no se atribuyen cifras de rendimiento al PC ni a teléfonos. Se requiere una prueba en Windows normal, desktop GPU, Android y iPhone.
