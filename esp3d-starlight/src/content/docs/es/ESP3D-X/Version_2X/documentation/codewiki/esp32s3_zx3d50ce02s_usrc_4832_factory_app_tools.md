---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Herramientas de la app de fábrica"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Herramientas de la app de fábrica

## Introducción

Este módulo proporciona las **herramientas Python del lado del host** incluidas con la aplicación Factory para la placa ESP32-S3 ZX3D50CE02S USRC 4832. Todos los scripts se ejecutan en un PC de desarrollo (no en el dispositivo) y cubren todo el flujo de trabajo de producción y desarrollo: grabación del firmware, generación de fuentes bitmap incrustadas y conversión de las capturas de pantalla del dispositivo en imágenes PNG visibles.

Las cuatro herramientas se encuentran en:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py               # Multi-mode flash orchestrator
├── flash_factory.py           # Single-partition factory flash
├── generate_font/
│   └── generate_font.py       # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py            # RGB565 snapshot → PNG converter
```

Complementan al firmware de fábrica descrito en [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) y son estructuralmente idénticas a las herramientas incluidas con el resto de placas del repositorio (p. ej. `pibot_pendant_v1_0`, `esp32s3_8048s070c`, `esp32s3_hmi43v3`).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "PC anfitrión"
        FA["flash_all.py\n(grabación multimodo)"]
        FF["flash_factory.py\n(solo partición de fábrica)"]
        GF["generate_font.py\n(generador de fuentes bitmap)"]
        S2P["snap2png.py\n(RGB565 → PNG)"]
    end

    subgraph "Dependencias"
        ESP["esptool\n(pip install esptool)"]
        PIL["Pillow / PIL\n(pip install Pillow)"]
        SER["pyserial\n(serial.tools.list_ports)"]
        CSV["partitions*.csv\n(tabla de particiones)"]
    end

    subgraph "Dispositivo destino (ESP32-S3)"
        BL["Bootloader\n0x1000"]
        PT["Tabla de particiones\n0xC000"]
        APP0["app0 / firmware\n0x20000"]
        FACT["Partición de fábrica\n(offset detectado automáticamente)"]
    end

    subgraph "Artefactos de salida"
        CNH["fontWxH.c / .h\n(integrado en el firmware)"]
        PNG["snap000.png …\n(revisión visual)"]
    end

    FA --> ESP
    FA --> SER
    FA --> CSV
    FF --> ESP
    FF --> SER
    FF --> CSV
    GF --> PIL
    S2P --> PIL

    FA -->|"write_flash"| BL
    FA -->|"write_flash"| PT
    FA -->|"write_flash"| FACT
    FA -->|"write_flash"| APP0
    FF -->|"write_flash"| FACT
    GF --> CNH
    S2P --> PNG
```

---

## Detalles de los componentes

### 1. `flash_all.py` — Orquestador de grabación multimodo

El punto de entrada principal de la grabación. Cubre tres modos mutuamente excluyentes y admite desde la configuración inicial de producción hasta la iteración diaria de firmware.

#### Modos

| Bandera | Escribe en el dispositivo |
|------|-----------------|
| `--recovery` | bootloader + tabla de particiones + aplicación de fábrica |
| `--full --fw <bin>` | bootloader + tabla de particiones + aplicación de fábrica + firmware |
| `--fw <bin>` | solo firmware → `app0` en `0x20000` |

#### Mapa de direcciones de grabación

```
0x00000  ┌─────────────────────┐
0x01000  │   Bootloader        │  ← BOOTLOADER_OFFSET
         │                     │
0x0C000  ├─────────────────────┤
         │   Partition Table   │  ← PARTITIONS_OFFSET
0x20000  ├─────────────────────┤
         │   app0 (firmware)   │  ← APP0_OFFSET
         │                     │
         │       …             │
  auto   ├─────────────────────┤
         │   Factory App       │  ← from partitions*.csv
         └─────────────────────┘
```

El desplazamiento de la partición de fábrica **no está codificado de forma fija**: `find_factory_offset()` busca en los archivos `partitions*.csv` relativos al directorio de trabajo y extrae la fila del subtipo `factory`, y recurre a `0x7A0000` (valor predeterminado del diseño de 8 MB) si no encuentra ningún CSV.

#### Detección automática de puertos

`find_esp32_port()` consulta todos los puertos serie/COM disponibles mediante `serial.tools.list_ports` y los compara con las palabras clave conocidas de los conjuntos de chips USB-UART de ESP32 (`CP210x`, `CH340`, `CH910x`, `FTDI`). Se selecciona el primer puerto que coincida; si no coincide ninguno, se utiliza como último recurso el primer puerto disponible en orden lexicográfico.

#### Flujo de ejecución

```mermaid
flowchart TD
    A([Inicio]) --> B{Analizar argumentos}
    B -->|--recovery| C[Recopilar:\nbootloader\npartitions\nfactory]
    B -->|--full + --fw| D[Recopilar:\nbootloader\npartitions\nfactory\nfirmware]
    B -->|--fw FILE| E[Recopilar:\nsolo firmware]

    C --> F[find_factory_offset desde CSV]
    D --> F
    F --> G[find_esp32_port detección automática]
    E --> G

    G --> H{check_file\npara cada binario}
    H -->|Faltante| X([Salida 1])
    H -->|todo OK| I[grabación mediante subproceso esptool]
    I -->|éxito| Z([Hecho])
    I -->|CalledProcessError| X
    I -->|FileNotFoundError esptool| X
```

#### Ejemplos de uso

```bash
# First-time production setup
python flash_all.py --recovery

# Specify port explicitly
python flash_all.py --recovery --port COM3

# Complete flash (production + firmware)
python flash_all.py --full --fw build/pibot_pendant.bin

# Development iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin
```

---

### 2. `flash_factory.py` — Grabación de la partición de fábrica

Un script específico para actualizar **solo** la partición de recuperación de fábrica en un dispositivo ya configurado. Útil cuando el firmware de producción se ha actualizado y necesita una imagen de fábrica nueva sin alterar el resto de la memoria flash.

Comparte la misma lógica de `find_factory_offset()` y `find_esp32_port()` que `flash_all.py`, y llama a `esptool` directamente mediante `subprocess`.

#### Flujo de ejecución

```mermaid
flowchart TD
    A([Inicio]) --> B{Comprobar si el binario\nexiste}
    B -->|no encontrado| X([Salir 1])
    B -->|encontrado| C{¿Desplazamiento indicado\no autodetección?}
    C -->|--offset indicado| D[Usar desplazamiento manual]
    C -->|autodetección| E[find_factory_offset\nescanear archivos CSV]
    E -->|encontrado| D
    E -->|no encontrado| X
    D --> F{¿Puerto proporcionado\no detección automática?}
    F -->|--port indicado| G[Usar el puerto proporcionado]
    F -->|detección automática| H[find_esp32_port]
    H -->|encontrado| G
    H -->|no encontrado| X
    G --> I[esptool write_flash\noffset + binario]
    I -->|éxito| Z([Hecho])
    I -->|error| X
```

#### Ejemplos de uso

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and manual offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

---

### 3. `generate_font/generate_font.py` — Generador de fuentes bitmap

Genera una **fuente bitmap de 1 bit por píxel** como archivos fuente C listos para compilar (`.c` + `.h`) para incrustar en el firmware de fábrica. Es la fuente que utiliza la capa de pantalla sin procesar de la aplicación de fábrica (consulte [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)).

#### Formato de la fuente

- **Cobertura**: rango imprimible ASCII `0x20` (espacio) hasta `0x7E` (virgulilla) — 95 caracteres
- **Codificación**: 1 bit por píxel, MSB = píxel más a la izquierda, empaquetado en `(width + 7) / 8` bytes por fila
- **Almacenamiento**: `bytes_per_row × height × 95` bytes en total en la memoria flash

```
Glyph layout for 8×16 font:
  byte 0: row 0, pixels 7-0
  byte 1: row 1, pixels 7-0
  …
  byte 15: row 15, pixels 7-0

Access: font8x16_get_glyph('A')  → const uint8_t* (16 bytes)
```

#### Canal de renderizado

```mermaid
flowchart LR
    A[Fuente TTF\no fuente del sistema] --> B[Pillow\nImageFont.truetype]
    B --> C[Buscar el mejor\ntamaño de punto\nque quepa en WxH]
    C --> D[Medir todas las\nmétricas de glifos]
    D --> E[Calcular y_offset\nglobal para una\nlínea base consistente]
    E --> F[Convertir cada\ncarácter ASCII\nen imagen en\nescala de grises]
    F --> G[Umbral en 127\n→ bitmap de 1 bit]
    G --> H[Empaquetar bits\nMSB primero\nen bytes por fila]
    H --> I[fontWxH.c\nfontWxH.h]
```

#### Algoritmo de alineación vertical

En lugar de alinear cada glifo de forma independiente (lo que provoca inconsistencia visual), el generador:
1. Escanea todos los caracteres para encontrar el `max_top` global (el ascendente más alto) y el `max_bottom` global (el descendente más bajo).
2. Calcula un único `y_offset` que centra verticalmente todo el conjunto de glifos dentro de la altura de celda de destino.
3. Utiliza este mismo desplazamiento para los 95 caracteres, lo que garantiza una línea base consistente en toda la fuente renderizada.

#### Prioridad de búsqueda de fuentes

1. `--font path/to/font.ttf` (explícito)
2. Fuentes monoespaciadas del sistema, buscadas en este orden:
   - Linux: DejaVu Sans Mono, Liberation Mono
   - macOS: Menlo, Monaco, Courier New
   - Windows: Consolas, Courier New, Lucida Console

#### API generada

```c
/* fontWxH.h */
#define FONT_WIDTH           W
#define FONT_HEIGHT          H
#define FONT_BYTES_PER_ROW   ((W + 7) / 8)

const uint8_t *fontWxH_get_glyph(char c);
/* Returns FONT_BYTES_PER_ROW * FONT_HEIGHT bytes.
   Characters outside 0x20-0x7E return the space glyph. */
```

#### Ejemplos de uso

```bash
# 8×16 font, output to current directory
python generate_font.py 8x16 .

# 8×16 with DOS-style CP437 font
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# 6×12 compact font
python generate_font.py 6x12 ./main

# 10×20 larger font with custom TTF
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

#### Referencia de uso en la grabación

| Tamaño | Bytes/glifo | Total (95 caracteres) |
|------|-------------|------------------|
| 6×12 | 12 | 1,140 bytes |
| 8×16 | 16 | 1,520 bytes |
| 10×20 | 30 | 2,850 bytes |
| 12×24 | 36 | 3,420 bytes |

---

### 4. `raw2png/snap2png.py` — Conversor de instantáneas RGB565

Convierte las instantáneas de pantalla en bruto capturadas por la aplicación de fábrica (consulte `gfx_snapshot_begin` / `gfx_snapshot_end` en [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) en imágenes PNG estándar para su inspección visual y depuración.

#### Formato del archivo en bruto

```
Offset  Size  Description
──────  ────  ─────────────────────────────────────
0x00    4     Width  (uint32_t, little-endian)
0x04    4     Height (uint32_t, little-endian)
0x08    W×H×2 Raw RGB565 pixels, row-major order
```

#### Conversión de RGB565 → RGB888

```
RGB565 bit layout:  RRRRR GGGGGG BBBBB

R8 = (R5 << 3) | (R5 >> 2)   — scale 0-31 → 0-255
G8 = (G6 << 2) | (G6 >> 4)   — scale 0-63 → 0-255
B8 = (B5 << 3) | (B5 >> 2)   — scale 0-31 → 0-255
```

La expansión de bits replica los bits más significativos en los bits bajos liberados, lo que ofrece un escalado preciso del brillo en todo el rango de 8 bits.

#### Flujo de conversión

```mermaid
flowchart LR
    A[snap000.raw\n…snapNNN.raw] --> B[Leer la cabecera de 8 bytes\nancho × alto]
    B --> C[Leer W×H×2 bytes\ndatos de píxeles]
    C --> D[Para cada píxel:\nRGB565 → RGB888]
    D --> E[PIL Image.new RGB\nestablecer píxel a píxel]
    E --> F[img.save .png]
    F --> G[snap000.png\n…snapNNN.png]
```

#### Ejemplos de uso

```bash
# Convert single file (output: snap000.png)
python snap2png.py snap000.raw

# Convert all raw files in directory
python snap2png.py snap*.raw

# Convert single file with custom output name
python snap2png.py snap000.raw -o screenshot.png

# Process specific range
python snap2png.py snap00?.raw
```

---

## Dependencias del módulo

```mermaid
graph LR
    subgraph "Este módulo - Herramientas de fábrica"
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font.py"]
        S2P["snap2png.py"]
    end

    subgraph "Paquetes de Python (pip)"
        ESP["esptool"]
        PIL["Pillow"]
        PSer["pyserial"]
    end

    subgraph "Entradas de archivos"
        CSV["partitions*.csv"]
        INST["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
        RAW["Instantáneas *.raw\n(del dispositivo)"]
        TTF["Archivo de fuente *.ttf\n(opcional)"]
    end

    subgraph "Módulos hermanos"
        DISP["[Módulo de pantalla]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display"]
        STOR["[Módulo de almacenamiento]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_storage"]
        MAIN["[Módulo principal]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_main"]
    end

    FA --> ESP
    FA --> PSer
    FA --> CSV
    FA --> INST
    FF --> ESP
    FF --> PSer
    FF --> CSV
    GF --> PIL
    GF --> TTF
    S2P --> PIL
    S2P --> RAW

    DISP -.->|"gfx_snapshot_begin/end\ngenera archivos .raw"| S2P
    DISP -.->|"usa datos de fuente\ngenerados por"| GF
    STOR -.->|"la tarjeta SD almacena\ncapturas .raw"| S2P
    MAIN -.->|"binario de fábrica\ngrabado por"| FA
```

---

## Integración en el flujo de trabajo

### Producción / primera grabación

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant Script as flash_all.py
    participant Tool as esptool
    participant Board as Placa ESP32-S3

    Dev->>Script: python flash_all.py --recovery
    Script->>Script: find_factory_offset() → escanear CSV
    Script->>Script: find_esp32_port() → escanear puertos USB
    Script->>Script: check_file() × 3 (bootloader, partitions, factory)
    Script->>Tool: esptool write_flash\n0x1000 bootloader.bin\n0xC000 partitions.bin\n<offset> factory.bin
    Tool->>Board: borrar + grabar sectores de flash
    Board-->>Tool: ACK
    Tool-->>Script: exit 0
    Script-->>Dev: ¡Grabación exitosa!
```

### Ciclo de desarrollo de firmware

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant Build as idf.py build
    participant Script as flash_all.py
    participant Board as Placa ESP32-S3

    Dev->>Build: idf.py build
    Build-->>Dev: build/app.bin
    Dev->>Script: python flash_all.py --fw build/app.bin
    Script->>Script: find_esp32_port()
    Script->>Script: check_file(app.bin)
    Script->>Board: esptool write_flash 0x20000 app.bin
    Board-->>Script: hecho
    Script-->>Dev: ¡Grabación exitosa!
```

### Flujo de trabajo de depuración mediante instantáneas

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant Board as Placa ESP32-S3
    participant SD as Tarjeta SD
    participant Script as snap2png.py

    note over Board: Aplicación de fábrica en ejecución\nInstantánea activada desde el menú
    Board->>SD: Escribir snap000.raw\n(4B de ancho + 4B de alto + píxeles RGB565)
    Dev->>SD: Copiar snap*.raw al PC
    Dev->>Script: python snap2png.py snap*.raw
    Script->>Script: Analizar cabecera → W×H
    Script->>Script: RGB565 → RGB888 por píxel
    Script-->>Dev: snap000.png … (imágenes visualizables)
```

### Flujo de trabajo de generación de fuentes

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant Script as generate_font.py
    participant Firmware as Firmware de fábrica (gfx.c)

    Dev->>Script: python generate_font.py 8x16 ./main
    Script->>Script: Localizar la fuente monoespaciada del sistema
    Script->>Script: find_best_font_size() → tamaño en puntos
    Script->>Script: Calcular y_offset global (alineación de la línea base)
    Script->>Script: Renderizar 95 glifos ASCII\nen mapas de bits de 1 bit
    Script-->>Dev: font8x16.c + font8x16.h
    Dev->>Firmware: Incluir font8x16.h en gfx.c\nLlamar a font8x16_get_glyph(c)
    Firmware->>Firmware: Renderizar texto usando datos de mapa de bits
```

---

## Aplicabilidad entre placas

Este módulo de herramientas es **independiente de la placa** en la práctica. Los mismos scripts (las mismas funciones, la misma lógica) están presentes en el directorio de herramientas de fábrica de todas las placas:

| Placa | Módulo de herramientas |
|-------|-------------|
| pibot_pendant_v1_0 | `pibot_pendant_v1_0_factory_app_tools` |
| esp32s3_8048s070c | `esp32s3_8048s070c_factory_app_tools` |
| esp32s3_bzm_tft35_gt911 | `esp32s3_bzm_tft35_gt911_factory_app_tools` |
| esp32s3_hmi43v3 | `esp32s3_hmi43v3_factory_app_tools` |
| esp32s3_zx3d50ce02s_usrc_4832 | **este módulo** |

El único elemento específico de la placa es el **desplazamiento de la partición de fábrica**, que siempre se deriva en tiempo de ejecución a partir del archivo `partitions*.csv` de la placa: no se necesita ningún valor fijo en el código.

---

## Requisitos previos

Instale todos los paquetes de Python necesarios antes de ejecutar cualquier herramienta:

```bash
pip install esptool pillow pyserial
```

| Paquete | Utilizado por | Propósito |
|---------|---------|---------|
| `esptool` | `flash_all.py`, `flash_factory.py` | Programación de la memoria flash del ESP32 |
| `Pillow` | `generate_font.py`, `snap2png.py` | Renderizado de imágenes y fuentes |
| `pyserial` | `flash_all.py`, `flash_factory.py` | Enumeración de puertos serie |

---

## Documentación relacionada

- [Aplicación de fábrica (módulo padre)](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) — estructura general de la aplicación de fábrica
- [Subsistema de pantalla](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — captura de instantáneas y renderizado de fuentes con `gfx.c` (consumidor de la salida de `generate_font.py` y productor de archivos `.raw`)
- [Subsistema de almacenamiento](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) — montaje/desmontaje de la tarjeta SD para recuperar instantáneas `.raw`
- [Aplicación principal](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) — menú, acciones de actualización desde SD y orquestación de instantáneas
- [Herramientas de compilación y desarrollo](Build_and_Development_Tools.md) — herramientas de generación de recursos en el host (`generate_resources.py`, `png_to_lvgl_c.py`, etc.) para el firmware principal
