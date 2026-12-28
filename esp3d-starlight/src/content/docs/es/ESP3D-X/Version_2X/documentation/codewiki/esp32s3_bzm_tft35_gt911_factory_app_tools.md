---
title: "esp32s3_bzm_tft35_gt911_factory_app_tools"
---

# esp32s3_bzm_tft35_gt911_factory_app_tools

Utilidades de Python en el lado del host para la aplicación de fábrica del **ESP32-S3 BZM TFT 3.5″ GT911**. Estos cuatro scripts cubren el flujo de trabajo completo de fábrica: grabar el firmware en el dispositivo, generar fuentes bitmap para la pantalla de fábrica y convertir de nuevo en imágenes estándar, en un PC, las instantáneas de pantalla tomadas en el dispositivo.

Todos los scripts se ejecutan en una estación de trabajo de desarrollo (Linux, macOS o Windows) y requieren **Python 3** con los paquetes que se indican en cada sección siguiente.

---

## Descripción general

| Script | Propósito | Dependencia principal |
|---|---|---|
| `flash_all.py` | Controlador de grabación multimodo (recuperación / completa / solo firmware) | `esptool`, `pyserial` |
| `flash_factory.py` | Grabar únicamente la partición de fábrica | `esptool`, `pyserial` |
| `generate_font/generate_font.py` | Generar fuentes C bitmap a partir de un archivo TTF | `Pillow` |
| `raw2png/snap2png.py` | Convertir archivos de instantáneas RGB565 del dispositivo a PNG | `Pillow` |

Estos scripts son adaptaciones específicas de placa del patrón común de herramientas de fábrica que comparten todas las placas de este repositorio. Para las herramientas correspondientes en otras placas, consulte [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) y [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md).

---

## Ubicación del módulo

```
boards/esp32s3_bzm_tft35_gt911/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

---

## Arquitectura

### Posición en el ecosistema de fábrica

```mermaid
graph TD
    subgraph "Host (estación de trabajo del desarrollador)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "esp32s3_bzm_tft35_gt911_factory_app"
        MAIN[factory_app_main]
        DISP[factory_app_display\ngfx.c / st7796.c]
        INPUT[factory_app_input]
        STORE[factory_app_storage\nsdcard.c]
    end

    subgraph "ESP32-S3 flash (8 MB)"
        BL[bootloader\n0x1000]
        PT[partition table\n0xC000]
        OTA[otadata\n0x10000]
        APP0[app0 firmware\n0x20000]
        FAPP[factory partition\n0x7A0000]
        FS[flash filesystem\n0x660000]
    end

    FA -- "esptool write_flash" --> BL
    FA -- "esptool write_flash" --> PT
    FA -- "esptool write_flash" --> FAPP
    FA -- "esptool write_flash" --> APP0

    FF -- "esptool write_flash" --> FAPP

    GF -- "genera código fuente C\nfontWxH.c / fontWxH.h" --> DISP

    DISP -- "guarda snap*.raw\nen la tarjeta SD" --> STORE
    STORE -- "archivos snap*.raw\ncopiados al PC" --> S2P
    S2P -- "genera PNG" --> HOST_PNG[(imágenes PNG)]
```

### Relaciones entre componentes

```mermaid
graph LR
    subgraph "Tools module (este módulo)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "Módulos hermanos"
        DISP[esp32s3_bzm_tft35_gt911\nfactory_app_display]
        STORE[esp32s3_bzm_tft35_gt911\nfactory_app_storage]
    end

    subgraph "Parent"
        PARENT[esp32s3_bzm_tft35_gt911\nfactory_app]
    end

    PARENT --> FA
    PARENT --> FF
    PARENT --> GF
    PARENT --> S2P

    GF -- "genera fuentes para" --> DISP
    S2P -- "decodifica la salida de" --> DISP
    S2P -- "lee archivos de" --> STORE
```

---

## Referencia del mapa de memoria flash

Todos los desplazamientos de flash son fijos y deben coincidir con el CSV de la tabla de particiones que se entrega con la placa. Los scripts analizan el CSV automáticamente para determinar el desplazamiento de la partición de fábrica.

```
0x00001000  bootloader.bin          (44 KB reserved)
0x0000C000  partitions.bin          (partition table)
0x00010000  otadata                 (OTA state, 8 KB)
0x00020000  app0  ← main firmware
0x00660000  flashfs / LittleFS
0x007A0000  factory  ← recovery app  (default, CSV-derived)
```

> El desplazamiento de fábrica **no está codificado de forma fija** en los scripts. `find_factory_offset()` recorre cualquier archivo `partitions*.csv` accesible desde el directorio de trabajo y extrae el desplazamiento de la fila `factory`. La constante `0x7A0000` es solo una alternativa de respaldo para disposiciones de 8 MB.

---

## Scripts

### `flash_all.py` — controlador de grabación multimodo

Envuelve `esptool` para admitir tres modos de grabación mutuamente excluyentes desde un único punto de entrada.

#### Modos de grabación

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Analizar argumentos]
    PARSE --> PORT{¿Puerto\nespecificado?}
    PORT -- No --> DETECT[find_esp32_port\nautodetección vía pyserial]
    PORT -- Sí --> OFFSET
    DETECT --> OFFSET[find_factory_offset\nanalizar partitions*.csv]
    OFFSET --> MODE{¿Modo?}

    MODE -- "--recovery" --> REC["Archivos:\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ desplazamiento CSV"]
    MODE -- "--full" --> FULL["Archivos:\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ desplazamiento CSV\n firmware @ 0x20000"]
    MODE -- "--fw FILE" --> FW["Files:\n firmware @ 0x20000"]

    REC --> CHECK[check_file: verify all\nbinaries exist]
    FULL --> CHECK
    FW --> CHECK

    CHECK -- OK --> FLASH["flash(port, baud, files)\nesptool write_flash"]
    CHECK -- FAIL --> EXIT1([sys.exit 1])
    FLASH -- success --> EXIT0([sys.exit 0])
    FLASH -- fail --> EXIT2([sys.exit 1])
```

#### Funciones principales

| Función | Firma | Descripción |
|---|---|---|
| `main` | `() → None` | Análisis de argumentos y orquestación de nivel superior |
| `find_esp32_port` | `() → str\|None` | Itera `serial.tools.list_ports`; coincide con los patrones de palabras clave CP210x, CH340 y FTDI |
| `find_factory_offset` | `() → str` | Analiza `partitions*.csv` para buscar el subtipo `factory`; devuelve la cadena del desplazamiento hexadecimal o `"0x7A0000"` |
| `check_file` | `(path, name) → bool` | Verifica que exista un binario e imprime su tamaño |
| `flash` | `(port, baud, files) → bool` | Ensambla y ejecuta el subproceso `esptool` |

#### Uso

```bash
# First-time board setup — flashes bootloader + partition table + factory app
python flash_all.py --recovery

# Full production flash — all partitions plus the main firmware
python flash_all.py --full --fw-file build/firmware.bin

# Development iteration — firmware only (fastest)
python flash_all.py --fw build/firmware.bin

# Explicit port
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

#### Argumentos

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `--port / -p` | detección automática | Puerto serie |
| `--baud` | `460800` | Velocidad de baudios de grabación |
| `--recovery` | — | Modo: bootloader + particiones + factory |
| `--full` | — | Modo: todo (requiere `--fw-file`) |
| `--fw FILE` | — | Modo: solo firmware en `APP0_OFFSET` |
| `--fw-file FILE` | — | Ruta del binario de firmware (se usa con `--full`) |

---

### `flash_factory.py` — grabación de la partición factory

Script de un único propósito: graba un binario en la partición factory. Resulta útil al iterar sobre la aplicación factory sin perturbar el firmware principal ni el bootloader.

#### Flujo de datos

```mermaid
flowchart TD
    START([python flash_factory.py]) --> PORT{¿Se especificó\n--port?}
    PORT -- No --> DETECT[find_esp32_port]
    PORT -- Sí --> OFFSET
    DETECT --> OFFSET{¿Se especificó\n--offset?}
    OFFSET -- No --> CSV[find_factory_offset\nanalizar partitions*.csv]
    OFFSET -- Sí --> FLASH
    CSV -- encontrado --> FLASH["subprocess: esptool\nwrite_flash offset binario"]
    CSV -- no encontrado --> ERR([sys.exit 1\nsugerencia: use --offset])
    FLASH -- éxito --> DONE([Hecho])
    FLASH -- fallo --> SYSEXIT([sys.exit returncode])
```

#### Funciones principales

| Función | Firma | Descripción |
|---|---|---|
| `main` | `() → None` | Punto de entrada completo del script |
| `find_factory_offset` | `() → str\|None` | Busca la fila `factory` en `PARTITION_CSV_PATTERNS`; devuelve `None` si falla (a diferencia de `flash_all.py`, que devuelve un valor predeterminado) |
| `find_esp32_port` | `() → str\|None` | La misma detección de palabras clave USB-UART que `flash_all.py` |

#### Uso

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin custom_factory.bin --offset 0x7A0000

# Full explicit invocation
python flash_factory.py --port COM4 --baud 921600 --bin installer/factory.bin --offset 0x7A0000
```

#### Argumentos

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `--port / -p` | detección automática | Puerto serie |
| `--bin / -b` | `installer/factory.bin` | Ruta del binario de fábrica |
| `--baud` | `460800` | Velocidad de baudios de grabación |
| `--offset / -o` | derivado del CSV | Anulación de la dirección de grabación |

---

### `generate_font/generate_font.py` — generador de fuentes de mapa de bits

Convierte una fuente TrueType en un par de archivos fuente de C (`fontWxH.c` + `fontWxH.h`) que se pueden compilar directamente en el firmware de fábrica. El subsistema de pantalla de fábrica (consulte [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) utiliza estas matrices de C mediante `gfx_draw_char` / `gfx_draw_string`.

#### Conjunto de caracteres

| Parámetro | Valor |
|---|---|
| Primer carácter | `0x20` (espacio) |
| Último carácter | `0x7E` (`~`) |
| Total de caracteres | 95 caracteres ASCII imprimibles |
| Formato de píxel | 1 bit por píxel, MSB = el más a la izquierda |

#### Canalización de renderizado

```mermaid
flowchart TD
    INPUT["Input: WxH target cell size\nOptional: path to TTF font"] --> FINDFT

    FINDFT{Font\nspecified?} -- No --> SEARCH[find_monospace_font\nsystem font search]
    FINDFT -- Sí --> VALIDATE[Validar la ruta de la fuente]
    SEARCH -- encontrado --> SIZE
    VALIDATE --> SIZE[find_best_font_size\nbinary search pt size\nto fit WxH cell]

    SIZE --> METRICS[Compute global\nascent/descent range\nacross all 95 chars]

    METRICS --> RENDER["render_font loop\nFor each char 0x20-0x7E:\n  - New L-mode image WxH\n  - Center horizontally\n  - Align vertically by baseline\n  - Threshold pixel > 127\n  - Pack to bytes MSB-first"]

    RENDER --> GLYPH["glyphs[]\nbytes_per_row = ceil(W/8)\nbytes_per_glyph = bytes_per_row x H"]

    GLYPH --> GEN[generate_c_files]

    GEN --> HDR["fontWxH.h\n- FONT_WIDTH / FONT_HEIGHT\n- FONT_BYTES_PER_ROW\n- declaración de get_glyph(char)"]

    GEN --> SRC["fontWxH.c\n- static font_data[95][bytes_per_glyph]\n- implementación de get_glyph(char)"]
```

#### Estructura del archivo de salida

**Cabecera (`fontWxH.h`)**

```c
#pragma once
#include <stdint.h>

#define FONT_WIDTH          8
#define FONT_HEIGHT        16
#define FONT_BYTES_PER_ROW  1

const uint8_t *font8x16_get_glyph(char c);
```

**Fuente (`fontWxH.c`)**

```c
static const uint8_t font_data[][16] = {
    { 0x00, ... },  /* 0x20 ' ' */
    { 0x00, ... },  /* 0x21 '!' */
    /* ... 95 entries total ... */
};

const uint8_t *font8x16_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];
    return font_data[c - 0x20];
}
```

#### Funciones principales

| Función | Firma | Descripción |
|---|---|---|
| `main` | `() → None` | Análisis de la CLI, validación y orquestación |
| `find_monospace_font` | `() → str\|None` | Busca en las rutas de fuentes del sistema conocidas (Linux / macOS / Windows) |
| `find_best_font_size` | `(font_path, w, h) → int` | Itera los tamaños en puntos de 6 a (h+10) y devuelve el mayor que ajuste el glifo `M` dentro de la celda de destino |
| `render_font` | `(font_path, w, h) → list[list[int]]` | Renderiza los 95 caracteres; devuelve una lista de matrices de bytes |
| `generate_c_files` | `(glyphs, w, h, output_dir) → None` | Escribe los archivos `.h` y `.c` en `output_dir` |

#### Uso

```bash
# Minimum: 8x16 font, output to current directory, auto-detect system font
python generate_font.py 8x16

# Specify output directory
python generate_font.py 8x16 ./main

# Use a specific TTF (recommended for CP437/DOS aesthetic)
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller font for compact UI areas
python generate_font.py 6x12 ./main

# Larger font
python generate_font.py 10x20 ./main --font /path/to/CustomMono.ttf
```

#### Restricciones del tamaño de celda

| Dimensión | Mín | Máx |
|---|---|---|
| Ancho | 4 px | 32 px |
| Alto | 6 px | 64 px |

#### Estimación de la memoria flash

Para la celda `8x16` habitual:
- `bytes_per_row` = ⌈8/8⌉ = 1
- `bytes_per_glyph` = 1 × 16 = 16 bytes
- Total para 95 caracteres = **1 520 bytes** (~1.5 KB)

### `raw2png/snap2png.py` — conversor de capturas RGB565

Decodifica los archivos de captura guardados por el subsistema `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` de la aplicación de fábrica (consulte [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)) y los convierte en imágenes PNG estándar en el host.

#### Formato del archivo

```
Offset  Size   Content
------  ----   -----------------------------------------------
0       4 B    Image width  (uint32_t, little-endian)
4       4 B    Image height (uint32_t, little-endian)
8       W×H×2  Raw RGB565 pixels, row-major, no padding
```

#### Conversión de RGB565 → RGB888

Cada palabra de 16 bits se divide así:

```
Bit 15..11  → Red   (5 bits) → scale to 8 bits: (r << 3) | (r >> 2)
Bit 10..5   → Green (6 bits) → scale to 8 bits: (g << 2) | (g >> 4)
Bit 4..0    → Blue  (5 bits) → scale to 8 bits: (b << 3) | (b >> 2)
```

#### Cadena de conversión

```mermaid
flowchart TD
    RAW["snap*.raw\n(en la tarjeta SD / copiado al PC)"] --> OPEN[Abrir archivo]
    OPEN --> HDR["Leer cabecera:\nancho  = uint32 LE\nalto = uint32 LE"]
    HDR --> DATA["Leer ancho x alto x 2 bytes\nDatos de píxeles RGB565 sin procesar"]
    DATA --> WARN{Tamaño real\n== esperado?}
    WARN -- No --> WARNMSG[Mostrar advertencia\ncontinuar]
    WARN -- Sí --> CONV
    WARNMSG --> CONV

    CONV["Bucle de píxeles x,y:\ndesplazamiento = y x W + x x 2\npixel  = uint16 LE\nrgb565_to_rgb888 pixel"]
    CONV --> IMG[Imagen RGB de Pillow\nW x H]
    IMG --> SAVE["img.save output_path\nformato .png"]
    SAVE --> DONE([Hecho])
```

#### Funciones principales

| Función | Firma | Descripción |
|---|---|---|
| `main` | `() → None` | Análisis de argumentos de la CLI; recorre los archivos de entrada |
| `convert_raw_to_png` | `(raw_path, output_path=None) → None` | Lee la cabecera, decodifica los píxeles y guarda el PNG |
| `rgb565_to_rgb888` | `(pixel: int) → tuple[int,int,int]` | Convierte un valor RGB565 de 16 bits en una tupla R/G/B de 8 bits |

#### Uso

```bash
# Single file (output name derived automatically: snap000.raw → snap000.png)
python snap2png.py snap000.raw

# Wildcard batch conversion
python snap2png.py snap*.raw

# Custom output filename (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## Matriz de dependencias

| Script | Biblioteca estándar de Python | Terceros |
|---|---|---|
| `flash_all.py` | `argparse`, `glob`, `os`, `sys`, `subprocess` | `pyserial` (`serial.tools.list_ports`), `esptool` (subprocess) |
| `flash_factory.py` | `argparse`, `csv`, `glob`, `os`, `sys`, `subprocess` | `pyserial`, `esptool` |
| `generate_font.py` | `sys`, `os`, `pathlib` | `Pillow` (`PIL.Image`, `PIL.ImageDraw`, `PIL.ImageFont`) |
| `snap2png.py` | `argparse`, `struct`, `sys`, `pathlib` | `Pillow` (`PIL.Image`) |

Instalar todo a la vez:

```bash
pip install esptool pyserial Pillow
```

---

## Flujo de trabajo típico de fábrica

```mermaid
sequenceDiagram
    participant DEV as Desarrollador (host)
    participant TOOL as tools/
    participant BOARD as Placa ESP32-S3

    Note over DEV, BOARD: Paso 1 - Configuración inicial de la placa
    DEV->>TOOL: python flash_all.py --recovery
    TOOL->>BOARD: esptool: bootloader + particiones + factory.bin
    BOARD-->>DEV: Grabación OK

    Note over DEV, BOARD: Paso 2 - Compilar y grabar el firmware principal
    DEV->>TOOL: python flash_all.py --fw build/firmware.bin
    TOOL->>BOARD: esptool: firmware @ 0x20000
    BOARD-->>DEV: Grabación OK

    Note over DEV, BOARD: Paso 3 - Iterar solo la aplicación de fábrica
    DEV->>TOOL: python flash_factory.py
    TOOL->>BOARD: esptool: factory.bin @ desplazamiento CSV
    BOARD-->>DEV: Grabación OK

    Note over DEV, BOARD: Paso 4 - Capturar e inspeccionar la instantánea de la pantalla
    BOARD->>BOARD: gfx_snapshot_begin / snap_write guarda snap000.raw en la tarjeta SD
    DEV->>TOOL: python snap2png.py snap000.raw
    TOOL-->>DEV: snap000.png (imagen PNG)

    Note over DEV, BOARD: Paso 5 - Regenerar la fuente de la pantalla
    DEV->>TOOL: python generate_font.py 8x16 ./main
    TOOL-->>DEV: font8x16.c / font8x16.h
    DEV->>DEV: Recompilar el firmware
```

---

## Lógica de autodetección de puertos

Ambos scripts de grabación usan la misma heurística de detección:

```mermaid
flowchart TD
    LIST[Listar todos los puertos serie\nserial.tools.list_ports.comports] --> ITER
    ITER[Iterar puertos] --> KW{¿la descripción o el fabricante\ncontienen CP210x / CH340 / CH910 /\nFTDI / USB Serial?}
    KW -- Sí --> RETURN[Devolver este puerto]
    KW -- No --> NEXT{¿Hay más puertos?}
    NEXT -- Sí --> ITER
    NEXT -- No --> FALLBACK[Devolver el primer puerto\nde la lista, si existe]
    FALLBACK --> NONE{¿Hay algún puerto?}
    NONE -- No --> NULL[Devolver None\nerror: utilice --port]
```

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Aplicación de fábrica principal |
| [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Consume los fuentes C de las tipografías; produce archivos `.raw` de instantánea |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage.md`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Montaje/desmontaje de la tarjeta SD que utiliza la captura de instantáneas |
| [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) | Paquete BSP de soporte de la placa para el firmware de producción |
| [`esp32s3_bzm_tft35_gt911_build_scripts.md`](esp32s3_bzm_tft35_gt911_build_scripts.md) | Scripts de variantes de compilación (independientes de las herramientas de grabación) |
| [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) | Herramientas equivalentes para la placa PiBot Pendant v1.0 |
| [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md) | Herramientas equivalentes para la placa de 7″ 800×480 |
