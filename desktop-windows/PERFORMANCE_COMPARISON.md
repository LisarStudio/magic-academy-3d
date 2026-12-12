# Rendimiento y tamaño de paquete — v0.0.150

## Artefactos medidos

| Artefacto | Tamaño |
|---|---:|
| Instalador Windows NSIS x64 | 485,793,501 bytes |
| Ejecutable Windows portable x64 | 391,186,356 bytes |

Estos tamaños describen los archivos, no la velocidad del juego.

## Medición de ejecución

No hay una medición actual comparable de frametime p50/p95, carga de GPU/VRAM o latencia desde Continuar hasta el primer fotograma en un PC físico. El informe histórico del 22-11 utilizó Chrome headless y registró pausas largas; esos resultados no representan el hardware de jugador ni permiten afirmar que se alcanzan 60 FPS.

El runtime Electron no pudo abrir una ventana jugable en el entorno administrado, por lo que no se simulan medidas de PC. En un PC con GPU y en Android/iPhone físicos se deben medir la misma escena, resolución y calidad, además del recorrido de inicio, cofre y cripta.
