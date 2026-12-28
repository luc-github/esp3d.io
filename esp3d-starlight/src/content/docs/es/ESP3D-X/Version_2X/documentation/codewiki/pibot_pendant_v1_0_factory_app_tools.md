---
title: "pibot_pendant_v1_0_factory_app_tools"
---

# pibot_pendant_v1_0_factory_app_tools

## Introducción

El módulo `pibot_pendant_v1_0_factory_app_tools` es una colección de **utilidades de Python del lado del host** que admiten el flujo de trabajo de programación, pruebas y desarrollo en fábrica del **PiBot CNC Pendant v1.0**. Estas herramientas se ejecutan en un PC de desarrollo, no en la propia placa objetivo ESP32.

El módulo contiene cuatro scripts independientes situados en `boards/pibot_pendant_v1_0/Factory/tools/`:

| Script | Propósito |
|---|---|
| `flash_all.py` | Grabación en varios modos: recuperación, completa o solo de firmware |
| `flash_factory.py` | Grabación selectiva de la partición de fábrica |
| `generate_font/generate_font.py` | Generar archivos C/H de fuentes bitmap para la pantalla de la aplicación de fábrica |
| `raw2png/snap2png.py` | Convertir instantáneas de pantalla RGB565 sin procesar en imágenes PNG |

Estas herramientas son el complemento operativo de la aplicación de fábrica embebida documentada en [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md). Existen conjuntos de herramientas similares para otras placas con compatibilidad (consulte los módulos hermanos `esp32s3_8048s070c_factory_app`, `esp32s3_bzm_tft35_gt911_factory_app`, etc.).

---

## Posición del módulo en la aplicación de fábrica

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app (principal)"]
        MAIN["pibot_pendant_v1_0_factory_app_main\n(main.c - menu, OTA, SD update)"]
        DISPLAY["pibot_pendant_v1_0_factory_app_display\n(gfx.c, ili9341.c)"]
        INPUT["pibot_pendant_v1_0_factory_app_input\n(buttons.c, encoder.c, touch.c, buzzer.c)"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage\n(sdcard.c)"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools\n(host-side Python tools)"]
    end

    TOOLS -->|"graba"| TARGET["ESP32 Target\n(PiBot Pendant v1.0)"]
    TOOLS -->|"genera fuentes para"| DISPLAY
    TOOLS -->|"decodifica capturas de"| DISPLAY

    style TOOLS fill:#e8f5e9,stroke:#388e3c
```

El módulo de herramientas está **desacoplado del código embebido en tiempo de ejecución** — solo actúa en tiempo de compilación y durante los flujos de trabajo de fábrica/desarrollo en la máquina anfitriona.

---

## Descripción general de la arquitectura

```mermaid
graph LR
    subgraph Host["PC anfitrión (Python 3)"]
        FA["flash_all.py\n─────────────\nrecuperación / completo / firmware"]
        FF["flash_factory.py\n─────────────\nsolo partición de fábrica"]
        GF["generate_font.py\n─────────────\ngenerador de fuentes bitmap"]
        S2P["snap2png.py\n─────────────\nconversor RGB565 → PNG"]
    end

    subgraph Deps["Dependencias de Python"]
        ESPTool["esptool\n(pip install esptool)"]
        Pillow["Pillow / PIL\n(pip install pillow)"]
        PySerial["pyserial\n(serial.tools.list_ports)"]
    end

    subgraph Artifacts["Artefactos de compilación / entradas"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin (app0)"]
        TTF["*.ttf (fuente del sistema o personalizada)"]
        RAW["archivos .raw de instantáneas (desde la tarjeta SD)"]
    end

    subgraph Outputs["Salidas generadas"]
        PNG["archivos de imagen .png"]
        FONT_H["fontWxH.h"]
        FONT_C["fontWxH.c"]
    end

    FA --> ESPTool
    FA --> PySerial
    FA --> CSV
    FA --> BOOT
    FA --> PART
    FA --> FACT
    FA --> FW

    FF --> ESPTool
    FF --> PySerial
    FF --> CSV
    FF --> FACT

    GF --> Pillow
    GF --> TTF
    GF --> FONT_H
    GF --> FONT_C

    S2P --> Pillow
    S2P --> RAW
    S2P --> PNG
```

---

## Herramienta 1: `flash_all.py` — Script de grabación multimodo

### Finalidad

Proporciona un único punto de entrada para todos los escenarios de grabación durante la configuración de fábrica y el desarrollo del firmware. Envuelve `esptool` con una lógica consciente del modo, detección automática del puerto y resolución de desplazamientos que tiene en cuenta la tabla de particiones.

### Modos de funcionamiento

```mermaid
flowchart TD
    Start([Inicio]) --> ParseArgs["Analizar argumentos"]
    ParseArgs --> ModeCheck{¿Modo?}

    ModeCheck -->|"--recovery"| Recovery["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset"]
    ModeCheck -->|"--full --fw-file fw.bin"| Full["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset\n• firmware @ 0x20000"]
    ModeCheck -->|"--fw fw.bin"| FwOnly["Flash:\n• firmware @ 0x20000 only"]

    Recovery --> PortDetect["Detección automática o usar --port"]
    Full --> PortDetect
    FwOnly --> PortDetect

    PortDetect --> FileCheck["Validar que todos los archivos existan"]
    FileCheck --> FlashCmd["esptool write_flash"]
    FlashCmd --> Done([Hecho])

    style Recovery fill:#fff3e0
    style Full fill:#e3f2fd
    style FwOnly fill:#f3e5f5
```

### Mapa de direcciones de grabación

| Región | Desplazamiento | Archivo |
|---|---|---|
| Bootloader | `0x1000` | `installer/bootloader.bin` |
| Tabla de particiones | `0xC000` | `installer/partitions.bin` |
| Datos de OTA | `0x10000` | _(_esta herramienta no lo graba directamente_)_ |
| app0 (firmware principal) | `0x20000` | `fw.bin` proporcionado por el usuario |
| Aplicación de fábrica | detectado automáticamente | `installer/factory.bin` (normalmente `0x780000` para el diseño de 8 MB desde a14) |

> El desplazamiento de la partición de fábrica **no está codificado de forma fija**. `find_factory_offset()` lee el primer `partitions*.csv` coincidente del árbol del proyecto y extrae el desplazamiento de la fila donde la columna de subtipo es igual a `factory`. El valor alternativo predeterminado es `0x780000` (diseño de 8 MB; los scripts indicaban `0x7A0000` antes de a14). Los comentarios de referencia en `flash_all.py` indican `FLASHFS_OFFSET` 0x660000 (8 MB) / 0x2E0000 (4 MB) y `FACTORY_OFFSET` 0x780000 (8 MB).

### Lógica de detección automática del puerto

`find_esp32_port()` recorre `serial.tools.list_ports.comports()` y compara las cadenas de descripción con las palabras clave conocidas de los chips USB-UART: `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`. Si no coincide ninguna palabra clave, utiliza el primer puerto disponible.

### Ejemplos de uso

```bash
# First-time factory setup (bootloader + partitions + factory only)
python flash_all.py --recovery

# Complete flash: all partitions + main firmware
python flash_all.py --full --fw-file build/pibot_pendant_v1_0.bin

# Development iteration: update firmware only
python flash_all.py --fw build/pibot_pendant_v1_0.bin

# Specify port explicitly
python flash_all.py --recovery --port COM3
python flash_all.py --recovery --port /dev/ttyUSB0

# Custom baud rate
python flash_all.py --fw build/app.bin --port /dev/ttyUSB0 --baud 115200
```

### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Análisis de argumentos, despacho de modo, validación de archivos, llama a `flash()` |
| `find_factory_offset()` | Analiza `partitions*.csv` para localizar el desplazamiento de la partición de fábrica |
| `find_esp32_port()` | Detecta automáticamente el puerto serie USB del ESP32 |
| `check_file(path, name)` | Valida que exista un archivo binario requerido e imprime su tamaño |
| `flash(port, baud, files)` | Construye y ejecuta el comando `esptool write_flash` mediante subprocess |

---

## Herramienta 2: `flash_factory.py` — Grabación de la partición de fábrica

### Propósito

Una variante específica de una sola tarea de `flash_all.py` que graba **solo la partición de fábrica/recuperación**. Útil cuando el bootloader y la tabla de particiones ya están presentes y solo es necesario actualizar el firmware de fábrica (p. ej., tras una actualización de la app de fábrica sin cambiar la distribución de particiones).

### Flujo

```mermaid
flowchart TD
    Start([Inicio]) --> ParseArgs["Analizar --port, --bin, --offset, --baud"]
    ParseArgs --> BinCheck{"installer/factory.bin\nexists?"}
    BinCheck -->|No| Err1(["Salida: archivo no encontrado"])
    BinCheck -->|Sí| OffsetCheck{"--offset\nspecified?"}
    OffsetCheck -->|Sí| UseManual["Usar desplazamiento manual"]
    OffsetCheck -->|No| FindCSV["find_factory_offset()\nsearch partitions*.csv"]
    FindCSV --> Found{"¿Encontrado?"}
    Found -->|No| Err2(["Salida: no se puede determinar el desplazamiento\nSugerencia: utilice --offset"])
    Found -->|Sí| UseAuto["Utilizar desplazamiento del CSV"]
    UseManual --> PortDetect["find_esp32_port() si no hay --port"]
    UseAuto --> PortDetect
    PortDetect --> Flash["esptool write_flash\n<offset> factory.bin"]
    Flash --> Done([Hecho])
```

### Patrones de búsqueda de CSV

`flash_factory.py` busca el CSV de partición en un conjunto de patrones más amplio que `flash_all.py`:

```python
PARTITION_CSV_PATTERNS = [
    "partitions*.csv",
    "boards/*/partitions*.csv",
    "boards/*/*/partitions*.csv",
]
```

### Ejemplos de uso

```bash
# Auto-detect everything (port and offset)
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Override offset (e.g., for a 4 MB flash layout)
python flash_factory.py --offset 0x3A0000

# Custom binary path and explicit port
python flash_factory.py --bin path/to/my_factory.bin --port COM4
```

### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Punto de entrada: resuelve el desplazamiento, el puerto y llama al subproceso `esptool` |
| `find_factory_offset()` | Busca en `PARTITION_CSV_PATTERNS` la fila del subtipo de fábrica |
| `find_esp32_port()` | Detección automática del chip USB-UART (misma lógica que `flash_all.py`) |

---

## Herramienta 3: `generate_font/generate_font.py` — Generador de fuentes de mapa de bits

### Finalidad

Genera **archivos fuente y de cabecera en C** que contienen una fuente de mapa de bits rasterizada para su uso en el renderizador de búfer de fotogramas por software de la app de fábrica (`gfx.c` / `ili9341.c` — ver [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)). La app de fábrica no usa LVGL; controla la pantalla ILI9341 directamente con un renderizador de píxeles personalizado que consume estos glifos de mapa de bits.

### Formato de los datos de la fuente

Cada carácter ocupa una celda fija de `W × H` píxeles, empaquetada como **1 bit por píxel, MSB = píxel más a la izquierda**. Los datos del glifo se almacenan en orden por filas:

```
bytes_per_row   = ceil(W / 8)
bytes_per_glyph = bytes_per_row × H
```

Cobertura: rango imprimible de ASCII desde `0x20` (espacio) hasta `0x7E` (tilde) — 95 caracteres en total.

### Flujo de generación

```mermaid
flowchart LR
    TTF["Archivo de fuente TTF\n(sistema o --font)"] --> FindSize["find_best_font_size()\nel mayor tamaño en pt que cabe en W×H"]
    FindSize --> Render["render_font()\nImageDraw de Pillow por glifo\nASCII 0x20-0x7E"]
    Render --> Align["Alineación vertical global:\ncentrar todos los glifos en la celda\nmediante un barrido del cuadro delimitador"]
    Align --> Threshold["Umbral: píxel > 127 → bit 1"]
    Threshold --> Pack["Empaquetar filas empezando por el MSB\n1 bit / píxel → bytes"]
    Pack --> GenC["generate_c_files()\nEscribir fontWxH.c\nEscribir fontWxH.h"]

    subgraph Output["Archivos de salida"]
        HC["fontWxH.h\n──────────────\n#define FONT_WIDTH W\n#define FONT_HEIGHT H\n#define FONT_BYTES_PER_ROW\nconst uint8_t *fontWxH_get_glyph(char c)"]
        CC["fontWxH.c\n──────────────\nstatic const uint8_t font_data[][B]\nimplementación de fontWxH_get_glyph()"]
    end

    GenC --> HC
    GenC --> CC
```

### Estrategia de alineación vertical

En lugar de usar constantes de línea base fijas, la herramienta analiza los 95 glifos para determinar el cuadro delimitador global y, a continuación, centra verticalmente todo el conjunto de glifos dentro de la celda de destino:

```
max_top    = min(bbox.top)    across all glyphs   (most negative y)
max_bottom = max(bbox.bottom) across all glyphs
total_height = max_bottom - max_top
y_offset = max(0, (target_h - total_height) / 2) - max_top
```

Esto produce líneas base consistentes en distintos archivos TTF y tamaños de punto.

### API generada

```c
// fontWxH.h
#define FONT_WIDTH         W
#define FONT_HEIGHT        H
#define FONT_BYTES_PER_ROW ceil(W/8)

// Returns pointer to (FONT_BYTES_PER_ROW × FONT_HEIGHT) bytes of glyph bitmap.
// Characters outside [0x20, 0x7E] map to the space glyph (font_data[0]).
const uint8_t *fontWxH_get_glyph(char c);
```

### Prioridad de búsqueda de fuentes

```mermaid
flowchart TD
    CLI{"--font path.ttf\nspecified?"}
    CLI -->|Sí| Validate["Validar que la ruta existe"]
    CLI -->|No| Search["find_monospace_font()\nSearch system paths"]
    Search --> Linux["Linux:\nDejaVuSansMono.ttf\nLiberationMono-Regular.ttf"]
    Search --> Mac["macOS:\nMenlo.ttc, Monaco.dfont\nCourier New.ttf"]
    Search --> Win["Windows:\nconsola.ttf, cour.ttf\nlucon.ttf"]
    Validate --> Use["Renderizar con la fuente elegida"]
    Linux --> Use
    Mac --> Use
    Win --> Use
    Search -->|"Ninguna encontrada"| Error(["Exit with install hint\nand download URL"])
```

### Ejemplos de uso

```bash
# 8×16 cell, current directory, system monospace font
python generate_font.py 8x16

# Output to factory main source directory
python generate_font.py 8x16 boards/pibot_pendant_v1_0/Factory/main

# Use a specific DOS-style font (recommended for readability)
python generate_font.py 8x16 . --font "Perfect DOS VGA 437.ttf"

# Smaller font for dense info display
python generate_font.py 6x12 ./main

# Larger font with explicit path
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

### Estimaciones del tamaño en memoria flash

| Tamaño de celda | Bytes/glifo | Total (95 caracteres) |
|---|---|---|
| 6×12 | 12 | ~1.1 KB |
| 8×16 | 16 | ~1.5 KB |
| 10×20 | 30 | ~2.8 KB |
| 16×32 | 64 | ~6.1 KB |

### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Análisis de la CLI, orquesta el pipeline |
| `find_monospace_font()` | Búsqueda adaptada al SO de una fuente TTF adecuada |
| `find_best_font_size(font_path, w, h)` | Encuentra el tamaño de punto mayor cuyos glifos renderizados caben dentro de `W×H` |
| `render_font(font_path, w, h)` | Renderiza los 95 glifos con una alineación vertical consistente usando Pillow |
| `generate_c_files(glyphs, w, h, output_dir)` | Escribe los archivos de salida `.c` y `.h` con los datos del mapa de bits |

---

## Herramienta 4: `raw2png/snap2png.py` — Conversor de instantáneas

### Propósito

Convierte archivos de instantáneas de pantalla sin procesar (`.raw`) capturados por la aplicación de fábrica en imágenes `.png` que se pueden ver. Las funciones `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `snap_write()` de la aplicación de fábrica (consulte [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)) escriben el contenido del búfer de fotogramas en la tarjeta SD en un formato binario compacto. Esta herramienta decodifica esos archivos en el host para su inspección y depuración.

### Formato de archivo sin procesar

```
Offset    Size       Type        Field
────────────────────────────────────────────
0x00      4 bytes    uint32_le   Image width  (pixels)
0x04      4 bytes    uint32_le   Image height (pixels)
0x08      W×H×2      uint16_le[] RGB565 pixels, row-major order
```

Tamaño total del archivo: `8 + width × height × 2` bytes.

### Conversión de RGB565 → RGB888

Cada píxel RGB565 de 16 bits se amplía a RGB888 de 24 bits mediante **replicación de bits** (no con relleno de ceros) para preservar la precisión de luminancia en todo el rango de valores:

```python
r = (r5 << 3) | (r5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
g = (g6 << 2) | (g6 >> 4)   # 6-bit → 8-bit  (0x3F → 0xFF)
b = (b5 << 3) | (b5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
```

### Flujo de conversión

```mermaid
flowchart LR
    RAW[".raw file\n(salida de la tarjeta SD)"] --> Header["Leer el ancho uint32_le\nLeer el alto uint32_le"]
    Header --> ReadPixels["Leer W × H × 2 bytes\n(datos de píxeles RGB565)"]
    ReadPixels --> Loop["Para cada píxel:\nrgb565_to_rgb888()"]
    Loop --> PillowImg["Construir una imagen PIL RGB\nW × H píxeles"]
    PillowImg --> SavePNG["Salida .png\n(mismo nombre base o anulación con -o)"]
```

### Ejemplos de uso

```bash
# Single file — output: snap000.png
python snap2png.py snap000.raw

# Batch conversion of all snapshots from the SD card
python snap2png.py snap*.raw

# Custom output filename (single input only)
python snap2png.py snap000.raw -o before_update.png

# Convert from a mounted SD card path
python snap2png.py /media/sdcard/snap*.raw
```

### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Análisis de argumentos, itera los archivos, despacha `convert_raw_to_png()` |
| `convert_raw_to_png(raw_path, output_path)` | Lee la cabecera, decodifica los datos de píxeles, guarda el PNG mediante Pillow |
| `rgb565_to_rgb888(pixel)` | Expansión de la profundidad de color por replicación de bits para un solo píxel RGB565 |

---

## Relaciones entre herramientas e integración en el flujo de trabajo

```mermaid
sequenceDiagram
    participant Dev as Desarrollo / Línea de fábrica
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant GF as generate_font.py
    participant S2P as snap2png.py
    participant ESP as Destino ESP32
    participant SD as Tarjeta SD

    Note over Dev,ESP: Configuración inicial de la placa (línea de fábrica)
    Dev->>FA: python flash_all.py --recovery
    FA->>ESP: esptool: bootloader (0x1000) + particiones (0xC000) + factory (desplazamiento automático)

    Note over Dev,ESP: Ciclo de desarrollo del firmware
    Dev->>FA: python flash_all.py --fw firmware.bin
    FA->>ESP: esptool: firmware → app0 @ 0x20000

    Note over Dev,ESP: Solo actualización de la aplicación de fábrica
    Dev->>FF: python flash_factory.py
    FF->>ESP: esptool: factory.bin → desplazamiento detectado por CSV

    Note over Dev,GF: Preparación de la fuente de la pantalla (tiempo de compilación)
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Dev: font8x16.c + font8x16.h
    Note over Dev: Volver a compilar la aplicación factory con la nueva fuente → factory.bin

    Note over Dev,S2P: Flujo de trabajo de depuración / capturas de pantalla
    ESP->>SD: La aplicación factory escribe snap000.raw, snap001.raw...
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap000.png, snap001.png (capturas de pantalla que se pueden visualizar)
```

---

## Dependencias y requisitos previos

| Dependencia | Requerido por | Instalación |
|---|---|---|
| Python ≥ 3.8 | Todas las herramientas | Python del sistema o entorno virtual |
| `esptool` | `flash_all.py`, `flash_factory.py` | `pip install esptool` |
| `pyserial` | `flash_all.py`, `flash_factory.py` | `pip install pyserial` |
| `Pillow` | `generate_font.py`, `snap2png.py` | `pip install pillow` |
| Una fuente monoespaciada TTF | `generate_font.py` | Proporcionada por el sistema o descarga manual |

> **Fuente recomendada** para `generate_font.py`: *Perfect DOS VGA 437* de Zeh Fernando (gratuita, cobertura completa de CP437).  
> Descarga: https://www.dafont.com/perfect-dos-vga-437.font  
> Mejores resultados con múltiplos de 8 px de altura: `8x16`, `16x32`.

---

## Estructura de directorios del instalador

Los scripts de grabación esperan binarios precompilados en un subdirectorio `installer/` relativo a la ubicación del script:

```
boards/pibot_pendant_v1_0/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── installer/
│   ├── bootloader.bin     ← custom bootloader (see pibot_pendant_v1_0_bootloader.md)
│   ├── partitions.bin     ← compiled partition table binary
│   └── factory.bin        ← compiled factory app binary
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

Los binarios de `installer/` son resultados de compilación:
- `bootloader.bin` y `factory.bin`: generados por `idf.py build` dentro de `boards/pibot_pendant_v1_0/Factory/`
- `partitions.bin`: generado por `gen_esp32part.py` a partir del `partitions*.csv` del proyecto
- Binario principal del firmware: compilado por separado desde el proyecto raíz mediante `idf.py build`

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) | Aplicación de fábrica incrustada que se ejecuta en el destino; estas herramientas la graban y admiten |
| [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) | `gfx.c` / `ili9341.c`: consume las fuentes de `generate_font.py`; produce instantáneas `.raw` decodificadas por `snap2png.py` |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Binario de bootloader personalizado grabado por `flash_all.py --recovery` |
| [Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Referencia técnica detallada de todo el sistema de la aplicación de fábrica |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Guía de las herramientas de host de todo el proyecto (prueba de WebSocket, bridge, simulador, scripts de compilación) |
| [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Contexto del sistema de compilación: diseño de la tabla de particiones, rutas de los binarios, sistema de variantes |
