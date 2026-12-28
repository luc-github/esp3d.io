---
title: "esp32s3_8048s070c_factory_app_tools"
---

# esp32s3_8048s070c_factory_app_tools

Utilidades de Python para el lado del host destinadas a la fabricación, el desarrollo y el procesamiento de recursos en la placa **ESP32-S3 8048S070C** (800×480, pantalla táctil capacitiva de 7 pulgadas). Estos scripts se ejecutan en el PC de un desarrollador, nunca en el dispositivo embebido, y cubren tres aspectos:

1. **Grabación** — enviar imágenes de firmware y de partición a un dispositivo a través del puerto serie.
2. **Generación de fuentes** — compilar fuentes TTF en matrices C de mapa de bits que utiliza la capa de pantalla de la aplicación de fábrica.
3. **Conversión de instantáneas** — decodificar capturas sin procesar en RGB565 generadas por la aplicación de fábrica en ejecución en archivos PNG visibles.

> **Módulo principal:** [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md)  
> **Herramientas equivalentes para otras placas:** [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)

---

## Estructura de directorios

```
boards/esp32s3_8048s070c/Factory/tools/
├── flash_all.py                  # Multi-mode full-device flash utility
├── flash_factory.py              # Single-partition factory flash utility
├── generate_font/
│   └── generate_font.py          # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py               # RGB565 raw → PNG converter
```

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Host["PC anfitrión (Python)"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph Artifacts["Compilación / Artefactos binarios"]
        BOOT[installer/bootloader.bin]
        PART[installer/partitions.bin]
        FACT[installer/factory.bin]
        FW[firmware.bin]
        CSV[partitions*.csv]
        TTF[Fuente TrueType .ttf]
        RAW[archivos .raw de instantánea]
    end

    subgraph Device["Dispositivo ESP32-S3"]
        FLASH[(Flash SPI)]
        UART[UART / puente USB-UART]
    end

    subgraph Outputs["Salidas generadas"]
        CSRC[fontWxH.c / .h]
        PNG[instantánea .png]
    end

    FA -- lecturas --> BOOT
    FA -- lee --> PART
    FA -- lee --> FACT
    FA -- lee --> FW
    FA -- lee el desplazamiento de --> CSV
    FA -- esptool --> UART --> FLASH

    FF -- lee --> FACT
    FF -- lee el desplazamiento de --> CSV
    FF -- esptool --> UART --> FLASH

    GF -- lee --> TTF
    GF -- escribe --> CSRC

    S2P -- lee --> RAW
    S2P -- escribe --> PNG
```

---

## Referencia de herramientas

### 1. `flash_all.py` — Utilidad de grabación multimodo

#### Propósito

Orquesta todos los escenarios de grabación, desde la puesta en marcha inicial de la placa hasta el desarrollo iterativo del firmware. Tres modos mutuamente excluyentes cubren todos los casos de uso.

#### Modos de grabación

| Bandera | Caso de uso | Qué se graba |
|---|---|---|
| `--recovery` | Configuración inicial, restauración tras un brick | bootloader + tabla de particiones + aplicación de fábrica |
| `--full --fw <bin>` | Instalación completa limpia | bootloader + tabla de particiones + aplicación de fábrica + firmware principal |
| `--fw <bin>` | Iteración de desarrollo | solo firmware principal → `app0` en `0x20000` |

#### Mapa de direcciones de grabación

```
SPI Flash (8 MB layout)
─────────────────────────────────────────────────────────────────
0x001000   bootloader.bin          (44 KB reserved space)
0x00C000   partitions.bin
0x010000   otadata
0x020000   app0   ← --fw / --full target
  ...
0x660000   filesystem partition
0x7A0000   factory.bin  ← offset auto-detected from partitions*.csv
```

> **Nota:** El desplazamiento de la partición de fábrica se lee de forma dinámica desde el primer `partitions*.csv` coincidente que se encuentre en el árbol de directorios de trabajo. El valor alternativo fijo en el código es `0x7A0000` (diseño de 8 MB).

#### Lógica de detección automática del puerto

```mermaid
flowchart LR
    Start([inicio]) --> Check{¿Se ha indicado --port?}
    Check -- sí --> Use[usar el puerto especificado]
    Check -- no --> Scan[list_ports.comports]
    Scan --> Keyword{CP210x / CH340 /\nCH910 / FTDI keyword\nin description?}
    Keyword -- sí --> First[primer puerto coincidente]
    Keyword -- no --> Fallback[primer puerto de la lista]
    First --> Use
    Fallback --> Use
    Use --> Flash[esptool write_flash]
```

#### Parámetros principales

| Parámetro | Predeterminado | Descripción |
|---|---|---|
| `--port / -p` | detección automática | Puerto serie (p. ej., `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Velocidad de baudios de la grabación |
| `--fw / --firmware` | — | Ruta al binario del firmware principal (obligatorio con `--full`) |
| `--fw-file` | — | Alias de `--fw` cuando se usa junto a `--full` |

#### Ejemplos de uso

```bash
# Restore a bricked device (no firmware needed)
python flash_all.py --recovery

# Complete clean install
python flash_all.py --full --fw build/pibot_pendant.bin

# Dev iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin

# Specify port explicitly
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --full --fw build/pibot_pendant.bin --port COM3
```

---

### 2. `flash_factory.py` — Utilidad de grabación de la partición de fábrica

#### Propósito

Utilidad específica para volver a grabar **solo** la partición de recuperación de fábrica. Útil cuando la aplicación de fábrica se ha actualizado de forma independiente al firmware principal, o cuando se necesita actualizar rápidamente la imagen de recuperación sin perturbar el firmware en ejecución en `app0`.

#### Detección del desplazamiento

Busca tres patrones glob de CSV en orden:

```
partitions*.csv
boards/*/partitions*.csv
boards/*/*/partitions*.csv
```

Analiza cada línea del CSV buscando la columna donde el campo de subtipo es igual a `factory` (sin distinguir mayúsculas y minúsculas) y devuelve el valor de desplazamiento correspondiente.

#### Parámetros clave

| Parámetro | Predeterminado | Descripción |
|---|---|---|
| `--port / -p` | detectado automáticamente | Puerto serie |
| `--bin / -b` | `installer/factory.bin` | Binario a grabar |
| `--baud` | `460800` | Velocidad de baudios de grabación |
| `--offset / -o` | automático desde el CSV | Anulación manual del desplazamiento de partición |

#### Ejemplos de uso

```bash
# Auto-detect everything
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Override offset without a custom binary
python flash_factory.py --port COM4 --offset 0x7A0000
```

---

### 3. `generate_font/generate_font.py` — Generador de fuentes de mapa de bits

#### Propósito

Convierte una fuente TrueType en archivos fuente de C (`fontWxH.c` / `fontWxH.h`) que la capa de pantalla de la app de fábrica (`gfx.c`) utiliza para el renderizado de texto. Consulte [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) para ver cómo estas matrices son consumidas por `gfx_draw_char` y `gfx_draw_string`.

#### Cobertura de caracteres

Rango ASCII imprimible **desde 0x20 (espacio) hasta 0x7E (virgulilla)** — 95 caracteres en total. Los caracteres no imprimibles recurren al glifo de espacio en tiempo de ejecución.

#### Canal de generación

```mermaid
flowchart TD
    A([inicio: WxH + font.ttf]) --> B[find_best_font_size\niterate pt size 6 to H+10\nfit glyph within W x H cell]
    B --> C[render_font\nPillow ImageDraw per char]
    C --> D[measure global ascent and descent\nacross all 95 chars]
    D --> E[y-center full glyph set\nwithin target cell height]
    E --> F[x-center each individual glyph\nwithin target cell width]
    F --> G[threshold: pixel greater than 127\nyields 1-bit per pixel]
    G --> H[pack bits MSB-first\nbytes_per_row = ceil of W divided by 8]
    H --> I[generate_c_files\nfontWxH.h + fontWxH.c]
    I --> J([hecho])
```

#### Estructura del archivo de salida

**Cabecera (`fontWxH.h`)**
```c
#define FONT_WIDTH          W
#define FONT_HEIGHT         H
#define FONT_BYTES_PER_ROW  /* ceil(W / 8) */

const uint8_t *fontWxH_get_glyph(char c);
```

**Fuente (`fontWxH.c`)**
```c
static const uint8_t font_data[][bytes_per_glyph] = {
    { 0x00, 0x00, ... },  /* 0x20 ' ' */
    { 0x00, 0x18, ... },  /* 0x21 '!' */
    ...                   /* 0x7E '~' */
};

const uint8_t *fontWxH_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];  /* fallback: space */
    return font_data[c - 0x20];
}
```

#### Huella de memoria de los glifos

| Tamaño de celda | Bytes/fila | Bytes/glifo | Total (95 caracteres) |
|---|---|---|---|
| 6×12 | 1 | 12 | 1.140 bytes |
| 8×16 | 1 | 16 | 1.520 bytes |
| 10×20 | 2 | 40 | 3.800 bytes |
| 16×32 | 2 | 64 | 6.080 bytes |

Estos tamaños caben con holgura en la memoria flash del ESP32 y pueden situarse en DRAM para un acceso rápido.

#### Detección de la fuente (sin la opción `--font`)

Busca en rutas específicas del sistema operativo una fuente TTF monoespaciada (DejaVu Sans Mono, Liberation Mono, Menlo, Consolas, Courier New, Lucida Console). Si no encuentra ninguna, finaliza con un mensaje de error accionable.

#### Fuente recomendada

**Perfect DOS VGA 437** de Zeh Fernando (gratuita) ofrece la mayor similitud con el aspecto CP437/DOS que se usa en la interfaz de fábrica. Conviene usarla en múltiplos de 8: `8x16`, `16x32`, `24x48`.  
Descarga: https://www.dafont.com/perfect-dos-vga-437.font

#### Parámetros clave

| Posicional / Opción | Descripción |
|---|---|
| `<WxH>` | Dimensiones de la celda, p. ej., `8x16`, `10x20` (rango: 4–32 de ancho, 6–64 de alto) |
| `[output_dir]` | Directorio para los archivos de salida `.h` / `.c` (predeterminado: `.`) |
| `--font <path.ttf>` | Sustituye el archivo de fuente; si se omite, se detecta automáticamente la monoespaciada del sistema |

#### Ejemplos de uso

```bash
# 8×16 with auto-detected font, output to current directory
python generate_font.py 8x16 .

# 8×16 with CP437 DOS font, output into ./main
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller 6×12 font into ./main
python generate_font.py 6x12 ./main

# Large font with an explicit system path
python generate_font.py 10x20 ./main --font /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf
```

---

### 4. `raw2png/snap2png.py` — Conversor de instantáneas RGB565

#### Finalidad

Decodifica archivos binarios de instantáneas capturados por la aplicación de fábrica en ejecución (`gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` en [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md)) y escribe imágenes PNG estándar. Admite la conversión de un solo archivo y por lotes, lo que permite el control de calidad visual, la captura de documentación y la depuración del diseño de la interfaz durante las pruebas de fábrica.

#### Formato del archivo RAW

```
Offset    Size       Field
───────   ────────   ────────────────────────────────────────────
0         4 bytes    Width  (uint32, little-endian)
4         4 bytes    Height (uint32, little-endian)
8         W×H×2 B    Pixel data (RGB565, row-major, little-endian)
```

#### Conversión de RGB565 → RGB888

```mermaid
flowchart LR
    IN["Píxel RGB565 de 16 bits"] --> R["R5 = bits 15:11\nR8 = R5 shl 3 OR R5 shr 2"]
    IN --> G["G6 = bits 10:5\nG8 = G6 shl 2 OR G6 shr 4"]
    IN --> B["B5 = bits 4:0\nB8 = B5 shl 3 OR B5 shr 2"]
    R --> OUT["Tupla RGB de PIL\n(R8, G8, B8)"]
    G --> OUT
    B --> OUT
```

La fórmula `(channel << upshift) | (channel >> downshift)` replica los bits superiores en los bits inferiores que quedan libres, lo que produce la aproximación de 8 bits más cercana sin necesidad de una tabla de búsqueda.

#### Parámetros clave

| Parámetro | Descripción |
|---|---|
| `files` (posicional) | Uno o más archivos `.raw`; se admite la expansión de glob del shell |
| `-o / --output` | Nombre de archivo de salida personalizado (solo en modo de un solo archivo) |

#### Nombre del archivo de salida

Sin `-o`, el nombre del archivo de salida replica el del archivo de entrada con la extensión sustituida por `.png` (p. ej., `snap000.raw` → `snap000.png`).

#### Ejemplos de uso

```bash
# Single file
python snap2png.py snap000.raw

# Batch convert all snapshots in current directory
python snap2png.py snap*.raw

# Custom output name (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Mapa de interacción de componentes

```mermaid
flowchart TD
    subgraph Factory_App["App de fábrica - en el dispositivo"]
        GFX["gfx.c\ngfx_snapshot_begin / end\nsnap_write"]
        SD["sdcard.c\nsdcard_mount / unmount"]
    end

    subgraph Tools["esp32s3_8048s070c_factory_app_tools - host"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph BuildOutput["Artefactos de compilación"]
        BINS["installer/bootloader.bin\ninstaller/partitions.bin\ninstaller/factory.bin"]
        CSV["partitions*.csv"]
        FNT["fontWxH.c / fontWxH.h"]
    end

    subgraph SnapshotFlow["Flujo de trabajo de instantáneas"]
        RAW["snap*.raw en la tarjeta SD"]
        PNG["snap*.png en el host"]
    end

    BINS --> FA
    BINS --> FF
    CSV --> FA
    CSV --> FF

    FA -- "esptool mediante UART" --> Device[(ESP32-S3\nMemoria flash SPI)]
    FF -- "esptool mediante UART" --> Device

    GF -- genera --> FNT
    FNT -- "compilado en la aplicación de fábrica" --> Factory_App

    GFX -- "escribe píxeles sin procesar" --> SD --> RAW
    RAW -- "copiar al host" --> S2P
    S2P -- convierte --> PNG
```

---

## Dependencias de Python

| Herramienta | Paquete | Instalación |
|---|---|---|
| `flash_all.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `flash_factory.py` | `esptool`, `pyserial` | `pip install esptool pyserial` |
| `generate_font.py` | `Pillow` | `pip install pillow` |
| `snap2png.py` | `Pillow` | `pip install pillow` |

Todas las herramientas requieren **Python 3.6+** y se ejecutan solo en el host: no se necesita ESP-IDF ni conexión con el dispositivo para la generación de fuentes y la conversión de instantáneas.

---

## Flujo de trabajo de extremo a extremo

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant GF as generate_font.py
    participant Build as idf.py build
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant S2P as snap2png.py

    Note over Dev,S2P: Puesta en marcha inicial de la placa
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Build: font8x16.c / font8x16.h
    Dev->>Build: idf.py build (fábrica + firmware)
    Build-->>FA: installer/*.bin + partitions.csv
    Dev->>FA: python flash_all.py --full --fw firmware.bin
    FA-->>Dev: dispositivo con la aplicación de fábrica + firmware en ejecución

    Note over Dev,S2P: Solo actualización de la partición de fábrica
    Dev->>Build: Recompilar solo la aplicación de fábrica
    Dev->>FF: python flash_factory.py
    FF-->>Dev: partición de fábrica actualizada, firmware intacto

    Note over Dev,S2P: Control de calidad visual de instantáneas
    Dev->>Dev: disparar la instantánea en la interfaz táctil del dispositivo
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap*.png listos para inspección
```

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) | Principal — aplicación de fábrica completa para esta placa |
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | Bucle principal — controla el menú y activa las acciones de instantánea |
| [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | Capa GFX — genera los archivos `.raw` de instantáneas; consume las matrices de fuentes de `generate_font.py` |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Tarjeta SD — medio de almacenamiento físico de los archivos `.raw` de instantáneas |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | BSP — inicialización de hardware a nivel de placa que utiliza el firmware principal |
| [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) | Conjunto de herramientas idéntico para la placa PiBot Pendant v1.0 |
| [tools_build_scripts](tools_build_scripts.md) | Recursos a nivel de proyecto y cadena de herramientas de compilación (ámbito distinto) |
