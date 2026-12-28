---
title: "esp32s3_hmi43v3_factory_app_tools"
---

# esp32s3_hmi43v3_factory_app_tools

Herramientas de desarrollo en Python para el lado del host de la aplicación de fábrica de la **ESP32-S3 HMI 4.3" V3**. Este módulo proporciona cuatro scripts que cubren el flujo de trabajo completo de fábrica: el aprovisionamiento inicial de la placa, las actualizaciones de firmware, la generación de fuentes de la pantalla y la depuración mediante capturas de pantalla. Todos los scripts se ejecutan en el PC del desarrollador —ninguno se compila en el firmware.

---

## Tabla de contenidos

1. [Contexto del módulo](#1-contexto-del-módulo)
2. [Descripción general de las herramientas](#2-descripción-general-de-las-herramientas)
3. [Arquitectura y relaciones entre componentes](#3-arquitectura-y-relaciones-entre-componentes)
4. [Referencia de herramientas](#4-referencia-de-herramientas)
   - [flash_all.py — Orquestación completa de la grabación](#41-flash_allpy--orquestación-completa-de-la-grabación)
   - [flash_factory.py — Grabación de la partición de fábrica](#42-flash_factorypy--grabación-de-la-partición-factory)
   - [generate_font.py — Generador de fuentes bitmap](#43-generate_fontpy--generador-de-fuentes-de-mapa-de-bits)
   - [snap2png.py — Conversor de instantáneas](#44-snap2pngpy--conversor-de-capturas)
5. [Flujos de datos y de procesos](#5-flujos-de-datos-y-procesos)
   - [Flujo de grabación](#51-flujo-de-grabación)
   - [Pipeline de generación de fuentes](#52-proceso-de-generación-de-fuentes)
   - [Flujo de depuración de instantáneas](#53-flujo-de-depuración-de-instantáneas)
6. [Requisitos previos e instalación](#6-requisitos-previos-e-instalación)
7. [Ejemplos de uso](#7-ejemplos-de-uso)
8. [Patrón entre placas](#8-patrón-entre-placas)

---

## 1. Contexto del módulo

Este módulo se sitúa en el nivel hoja de la jerarquía de placas `esp32s3_hmi43v3`, dentro del subárbol de la aplicación de fábrica:

```
Board_Support_Packages
└── esp32s3_hmi43v3
    ├── esp32s3_hmi43v3_bsp              ← LVGL BSP, RM68120 i80 display, GT911 touch
    ├── esp32s3_hmi43v3_build_scripts    ← build_one.py, variants, common
    └── esp32s3_hmi43v3_factory_app
        ├── esp32s3_hmi43v3_factory_app_main     ← app_main, menu, OTA restore
        ├── esp32s3_hmi43v3_factory_app_display  ← gfx.c, rm68120.c (raw renderer)
        ├── esp32s3_hmi43v3_factory_app_input    ← buttons, encoder, touch, buzzer
        ├── esp32s3_hmi43v3_factory_app_storage  ← sdcard mount/unmount
        └── esp32s3_hmi43v3_factory_app_tools    ← THIS MODULE (host-side tools)
```

**Relaciones clave con los módulos hermanos:**

| Módulo hermano | Relación con este módulo |
|---|---|
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | `snap2png.py` convierte los archivos sin procesar que `gfx_snapshot_begin`, `gfx_snapshot_end` y `snap_write` generan en la placa |
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | `flash_all.py` aprovisiona la pila completa de firmware que necesita `app_main`; `snap_find_next_number` nombra los archivos sin procesar que consume `snap2png.py` |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Las instantáneas se escriben en la tarjeta SD gestionada por `sdcard_mount/unmount`; los scripts de grabación hacen referencia al CSV de particiones que se encuentra junto al firmware |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | `generate_font.py` genera tablas de fuentes en C que consumen `gfx_draw_char/string` en el firmware de fábrica compilado contra este BSP |

---

## 2. Descripción general de las herramientas

| Script | Ubicación | Propósito | Dependencia principal |
|---|---|---|---|
| `flash_all.py` | `Factory/tools/` | Aprovisionamiento completo de la placa: grabación de recuperación, completa o solo del firmware | `esptool`, `pyserial` |
| `flash_factory.py` | `Factory/tools/` | Grabación de una partición de fábrica con propósito único, con desplazamiento detectado automáticamente | `esptool`, `pyserial` |
| `generate_font.py` | `Factory/tools/generate_font/` | Genera mapas de bits en C a partir de una fuente TTF o del sistema para la aplicación de fábrica | `Pillow` |
| `snap2png.py` | `Factory/tools/raw2png/` | Convierte a PNG los archivos de instantáneas sin procesar en RGB565 capturadas en la placa | `Pillow` |

Todos los scripts son ejecutables independientes (`#!/usr/bin/env python3`) y aceptan `--help`.

---

## 3. Arquitectura y relaciones entre componentes

### 3.1 Gráfico de dependencias de módulos

```mermaid
graph TD
    subgraph HOST["PC anfitrión de desarrollo"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]

        FA -->|invoca| ET[esptool]
        FA -->|escaneo de puertos| PS[pyserial]
        FF -->|invoca| ET
        FF -->|escaneo de puertos| PS
        GF -->|renderizado de imagen| PIL[Pillow / PIL]
        S2P -->|salida de imagen| PIL

        FA -->|analiza| CSV[partitions*.csv]
        FF -->|analiza| CSV
    end

    subgraph BOARD["ESP32-S3 HMI 4.3 V3"]
        BL[bootloader.bin]
        PT[partitions.bin]
        FCT[factory.bin]
        FW[firmware.bin]
        SNAP[Tarjeta SD: snapXXX.raw]
    end

    subgraph FW_SRC["Fuente del firmware de fábrica"]
        GFX[gfx.c - gfx_draw_char / gfx_draw_string]
        SNAP_SRC[gfx.c - gfx_snapshot_begin / snap_write]
    end

    FA -->|write_flash| BL
    FA -->|write_flash| PT
    FA -->|write_flash| FCT
    FA -->|write_flash| FW
    FF -->|write_flash| FCT

    GF -->|genera| FONT_C[fontWxH.c / fontWxH.h]
    FONT_C -->|compilado en| FCT
    FONT_C -.->|consumido por| GFX

    SNAP_SRC -.->|escribe píxeles sin procesar en SD| SNAP
    SNAP -->|el host lee| S2P
    S2P -->|produce| PNG[screenshot.png]
```

### 3.2 Mapa de direcciones de grabación

El desplazamiento de la partición factory **no está codificado de forma fija** en los scripts — se descubre analizando `partitions*.csv`. La constante `0x7A0000` se utiliza únicamente como último recurso.

```
ESP32-S3 Flash (8 MB layout)
────────────────────────────────────────────────────
0x0000_0000   Reserved
0x0000_1000   Bootloader          ← bootloader.bin
0x0000_C000   Partition Table     ← partitions.bin
0x0001_0000   OTA Data (otadata)
0x0002_0000   OTA app0 slot       ← firmware.bin
0x0066_0000   Flash FS (LittleFS / FAT)
0x007A_0000+  Factory Recovery    ← factory.bin  (auto-detected)
────────────────────────────────────────────────────
```

### 3.3 Descripción general de la interacción entre componentes

```mermaid
graph LR
    subgraph tools["esp32s3_hmi43v3_factory_app_tools  (solo en el host)"]
        direction TB
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    DEV((Desarrollador)) --> FA
    DEV --> FF
    DEV --> GF
    DEV --> S2P

    FA -->|UART serie| CHIP[Chip ESP32-S3]
    FF -->|UART serie| CHIP

    GF -->|Archivos fuente C| BUILD[idf.py build]
    BUILD -->|incrusta la tabla de fuentes| FCT[factory.bin]
    FA -->|graba factory.bin| FCT

    CHIP -->|gfx_snapshot escribe .raw| SD[tarjeta SD]
    SD -->|el desarrollador lo copia al PC| S2P
    S2P -->|PNG| DEV
```

---

## 4. Referencia de herramientas

### 4.1 `flash_all.py` — Orquestación completa de la grabación

**Ruta:** `boards/esp32s3_hmi43v3/Factory/tools/flash_all.py`

El script principal de aprovisionamiento. Gestiona tres modos de grabación mutuamente excluyentes que se seleccionan mediante un grupo de argumentos obligatorio. Todos los archivos binarios se validan antes de que comience cualquier operación de grabación, para evitar escrituras parciales.

#### Modos

| Bandera | Binarios grabados | Caso de uso |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Configuración inicial de la placa o recuperación de un estado OTA corrupto |
| `--full --fw FILE` | bootloader + partitions + factory + firmware | Instalación limpia completa con imagen de factory y firmware de producción |
| `--fw FILE` | solo firmware → `app0` en `0x20000` | Grabación rápida de solo firmware durante la iteración de desarrollo |

#### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Análisis de argumentos, selección de modo, comprobaciones previas de archivos, resolución del puerto, propagación del código de salida |
| `flash(port, baud, files)` | Construye el comando `esptool write_flash` a partir de una lista de tuplas `(offset, path)`; se ejecuta mediante `subprocess.run(check=True)` |
| `find_factory_offset()` | Analiza los patrones `partitions*.csv` para localizar la entrada factory; devuelve `"0x7A0000"` si no se encuentra ningún CSV |
| `find_esp32_port()` | Escanea `serial.tools.list_ports` en busca de adaptadores CP210x / CH340 / FTDI; recurre al primer puerto disponible |
| `check_file(path, name)` | Valida la existencia del archivo e imprime su tamaño; se llama para todos los binarios antes de que comience cualquier grabación |

#### Direcciones de grabación fijas

```python
BOOTLOADER_OFFSET = "0x1000"   # Custom bootloader (44 KB reserved)
PARTITIONS_OFFSET = "0xC000"   # Compiled partition table
APP0_OFFSET       = "0x20000"  # OTA app0 slot (firmware)
# Factory offset is read dynamically from partitions*.csv
```

#### Estructura de directorios del instalador

```
Factory/tools/installer/
├── bootloader.bin     # Pre-built custom bootloader binary
├── partitions.bin     # Compiled partition table binary
└── factory.bin        # Factory recovery application binary
```

#### Referencia de CLI

```
flash_all.py [--port PORT] [--baud BAUD]
             { --recovery | --full | --fw FILE }
             [--fw-file FILE]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --recovery      Flash bootloader + partitions + factory
  --full          Flash all four binaries (requires --fw-file or --fw)
  --fw FILE       Flash firmware binary only (to app0)
  --fw-file FILE  Firmware path for use alongside --full
```

---

### 4.2 `flash_factory.py` — Grabación de la partición factory

**Ruta:** `boards/esp32s3_hmi43v3/Factory/tools/flash_factory.py`

Un script específico para volver a grabar únicamente la partición de recuperación factory. Resulta útil cuando el bootloader y el firmware principal ya están instalados y solo hay que actualizar la imagen de recuperación.

#### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Análisis de argumentos, comprobación de la existencia del binario, resolución del desplazamiento, invocación de esptool |
| `find_factory_offset()` | Misma lógica de análisis de CSV que `flash_all.py`; sondea la lista glob `PARTITION_CSV_PATTERNS` |
| `find_esp32_port()` | Autodetección idéntica a la de `flash_all.py` |

#### Comparación con `flash_all.py`

| Aspecto | `flash_all.py` | `flash_factory.py` |
|---|---|---|
| Alcance | Varios binarios, varios modos | Un solo binario (solo factory) |
| Selección de modo | Indicador de modo obligatorio | Siempre graba factory |
| Anulación del desplazamiento | No compatible | Indicador `--offset` disponible |
| Anulación de la ruta del binario | No compatible | Indicador `--bin` disponible |

#### Referencia de CLI

```
flash_factory.py [--port PORT] [--baud BAUD] [--bin FILE] [--offset OFFSET]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --bin, -b       Factory binary path (default: installer/factory.bin)
  --offset, -o    Flash offset (auto-detected from CSV if omitted)
```

---

### 4.3 `generate_font.py` — Generador de fuentes de mapa de bits

**Ruta:** `boards/esp32s3_hmi43v3/Factory/tools/generate_font/generate_font.py`

Genera una fuente TrueType monoespaciada en un tamaño de celda en píxeles de destino y la convierte en dos archivos fuente de C. La salida se compila directamente en el firmware de fábrica y proporciona los mapas de bits de los caracteres que consumen `gfx_draw_char()` y `gfx_draw_string()` en [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md).

#### Cobertura de caracteres

- Rango ASCII imprimible: desde `0x20` (espacio) hasta `0x7E` (virgulilla) — 95 caracteres
- 1 bit por píxel, **MSB = píxel más a la izquierda**
- Orden por filas: `bytes_per_row = (width + 7) / 8`
- Uso total de memoria flash: `95 × bytes_per_row × height` bytes

#### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Analiza la CLI `WxH [output_dir] [--font path]`; valida los límites de tamaño (ancho 4–32, alto 6–64); coordina el canal de procesamiento |
| `find_monospace_font()` | Explora las rutas de fuentes del sistema conocidas en Linux, macOS y Windows |
| `find_best_font_size(font_path, w, h)` | Itera los tamaños en puntos de forma ascendente y devuelve el mayor que cabe en la celda de destino sin recorte |
| `render_font(font_path, w, h)` | Genera los 95 glifos como imágenes de Pillow; alinea las líneas base de forma global en todo el conjunto de caracteres; aplica un umbral de 127 a los píxeles; empaqueta los bits con el MSB primero en matrices de bytes |
| `generate_c_files(glyphs, w, h, output_dir)` | Escribe `fontWxH.h` (constantes + declaración de `get_glyph`) y `fontWxH.c` (matriz 2D estática + implementación del acceso) |

#### API generada

```c
/* fontWxH.h --------------------------------------------------------- */
#pragma once
#include <stdint.h>

#define FONT_WIDTH          W           /* cell width in pixels            */
#define FONT_HEIGHT         H           /* cell height in pixels           */
#define FONT_BYTES_PER_ROW  ((W+7)/8)   /* bytes per pixel row             */

/**
 * Get glyph data for an ASCII character.
 * @param c  ASCII character in [0x20, 0x7E]
 * @return   Pointer to FONT_BYTES_PER_ROW * FONT_HEIGHT bytes (read-only).
 *           For c outside the range, returns the space glyph (index 0).
 */
const uint8_t *fontWxH_get_glyph(char c);
```

#### Fuente recomendada

Para una estética CP437/DOS acorde con el estilo visual de la aplicación de fábrica, utilice **Perfect DOS VGA 437** (gratuita, licencia de ancho cero):
- Descarga: https://www.dafont.com/perfect-dos-vga-437.font
- Mejor en múltiplos de 8: `8x16`, `16x32`, `24x48`

#### Referencia de CLI

```
generate_font.py <WxH> [output_dir] [--font path/to/font.ttf]

  WxH          Cell size (e.g. 8x16); width 4–32, height 6–64
  output_dir   Destination for .c/.h output (default: current directory)
  --font       Path to TrueType font file (system font auto-detected if omitted)
```

---

### 4.4 `snap2png.py` — Conversor de capturas

**Ruta:** `boards/esp32s3_hmi43v3/Factory/tools/raw2png/snap2png.py`

Convierte archivos binarios de capturas RGB565 sin procesar generados por la aplicación de fábrica de la placa en archivos PNG estándar para la depuración visual.

#### Formato de archivo sin procesar

```
Offset   Size      Type       Description
─────────────────────────────────────────────────────────────
0        4 bytes   uint32_t   Image width  (little-endian)
4        4 bytes   uint32_t   Image height (little-endian)
8        W×H×2     uint16_t[] Pixel data, RGB565, row-major, little-endian
```

Los archivos de capturas se escriben en la tarjeta SD mediante `gfx_snapshot_begin()`, `gfx_snapshot_is_capturing()` y `snap_write()` en [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md). El nombrado de los archivos (`snap000.raw`, `snap001.raw`, …) lo gestiona `snap_find_next_number()` en [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md).

#### Conversión de RGB565 → RGB888

```python
r = (pixel >> 11) & 0x1F        # extract 5-bit red
g = (pixel >>  5) & 0x3F        # extract 6-bit green
b =  pixel        & 0x1F        # extract 5-bit blue

r = (r << 3) | (r >> 2)         # scale 5-bit → 8-bit
g = (g << 2) | (g >> 4)         # scale 6-bit → 8-bit
b = (b << 3) | (b >> 2)         # scale 5-bit → 8-bit
```

#### Funciones principales

| Función | Descripción |
|---|---|
| `main()` | Análisis de argumentos; aplica la restricción de un solo archivo cuando se usa `-o`; recorre la lista de archivos |
| `convert_raw_to_png(raw_path, output_path)` | Lee la cabecera de 8 bytes, asigna un `PIL.Image`, llama a `rgb565_to_rgb888` por píxel y guarda el PNG |
| `rgb565_to_rgb888(pixel)` | Extracción de canales mediante desplazamiento de bits y escalado de 5/6→8 bits |

#### Referencia de la CLI

```
snap2png.py FILE [FILE ...] [-o OUTPUT]

  FILE        One or more .raw snapshot files (glob-friendly)
  -o OUTPUT   Output PNG filename (only valid with a single input file)
```

---

## 5. Flujos de datos y procesos

### 5.1 Flujo de grabación

```mermaid
flowchart TD
    START([El desarrollador ejecuta flash_all.py]) --> MODE{¿Modo?}

    MODE -->|--recovery| R1[Verificar instalador/\nbootloader + particiones + fábrica]
    MODE -->|--full| F1[Verificar los 4 binarios]
    MODE -->|--fw FILE| FW1[Verificar solo el firmware FILE]

    R1 --> PORT[Resolver el puerto serie\nautodetección o --port]
    F1 --> PORT
    FW1 --> PORT

    PORT --> CSV{¿Se encontró\npartitions*.csv?}
    CSV -->|sí| PARSE[Analizar el CSV para\nobtener el desplazamiento de la partición de fábrica]
    CSV -->|no| FALLBACK[Usar desplazamiento alternativo\n0x7A0000]

    PARSE --> BUILD_CMD[Construir el comando esptool\nwrite_flash]
    FALLBACK --> BUILD_CMD

    BUILD_CMD --> FLASH[subprocess: esptool write_flash]
    FLASH -->|salir con 0| RESET[Reinicio por hardware de la placa]
    FLASH -->|salir con un valor distinto de cero| ERR([Salir con un valor distinto de cero])

    RESET --> END([La placa ejecuta el nuevo firmware])
```

### 5.2 Proceso de generación de fuentes

```mermaid
flowchart LR
    DEV([Desarrollador]) -->|python generate_font.py 8x16 ./main| PARSE[Analizar WxH + argumentos]

    PARSE --> FONT_Q{--font\nproporcionado?}
    FONT_Q -->|sí| LOAD_TTF[Cargar el TTF especificado]
    FONT_Q -->|no| SCAN[find_monospace_font\nAnálisis de rutas del sistema]

    LOAD_TTF --> SIZE[find_best_font_size\nIterar tamaños en pt hasta que la celda desborde]
    SCAN --> SIZE

    SIZE --> RENDER["render_font\nPillow: renderizar 95 glifos\nAlineación global de la línea base\nUmbral en 127\nEmpaquetado de bits MSB primero"]

    RENDER --> GEN_C[generate_c_files]
    GEN_C --> H[font8x16.h\nconstantes + declaración de get_glyph]
    GEN_C --> C[font8x16.c\nmatriz estática 2D uint8_t\naccesor get_glyph]

    H --> BUILD[idf.py build firmware de fábrica]
    C --> BUILD

    BUILD --> BIN[factory.bin]
    BIN --> FLASH[flash_all.py --recovery]
    FLASH --> BOARD([Placa: gfx_draw_char\nellama a fontWxH_get_glyph])
```

### 5.3 Flujo de depuración de instantáneas

```mermaid
sequenceDiagram
    participant Developer
    participant FactoryApp as Aplicación de fábrica (en la placa)
    participant SD as Tarjeta SD
    participant PC as PC anfitrión
    participant snap2png as snap2png.py

    Developer->>FactoryApp: Navegue hasta el elemento de menú de instantánea
    FactoryApp->>FactoryApp: snap_find_next_number() → "snap003"
    FactoryApp->>FactoryApp: gfx_snapshot_begin()
    Note over FactoryApp: gfx_snapshot_is_capturing() == true<br/>Cada llamada a gfx_flush() invoca snap_write()
    FactoryApp->>SD: Escribir snap003.raw<br/>[4B ancho][4B alto][píxeles RGB565]
    FactoryApp->>FactoryApp: gfx_snapshot_end()

    Developer->>SD: Extraer la tarjeta SD / montarla mediante un lector de tarjetas
    SD->>PC: Copiar snap003.raw al anfitrión

    Developer->>snap2png: python snap2png.py snap003.raw
    snap2png->>snap2png: Leer la cabecera de 8 bytes → ancho, alto
    snap2png->>snap2png: Leer los datos de píxeles de ancho × alto × 2 bytes
    snap2png->>snap2png: rgb565_to_rgb888() por píxel
    snap2png->>PC: Guardar snap003.png (PNG RGB888 estándar)
    PC->>Developer: Ver la captura de pantalla en cualquier visor de imágenes
```

---

## 6. Requisitos previos e instalación

Todas las herramientas requieren **Python 3.7+**. Instale los paquetes necesarios:

```bash
pip install esptool pyserial Pillow
```

| Paquete | Versión mínima | Usado por |
|---|---|---|
| `esptool` | ≥ 4.x | `flash_all.py`, `flash_factory.py` |
| `pyserial` | ≥ 3.x | `flash_all.py`, `flash_factory.py` (detección automática del puerto) |
| `Pillow` | ≥ 9.x | `generate_font.py`, `snap2png.py` |

> **Entorno virtual de ESP-IDF:** Ambos scripts de grabación invocan esptool como `sys.executable -m esptool`, por lo que funcionan dentro del venv de Python de ESP-IDF sin una instalación aparte cuando `idf.py` ya está configurado.

---

## 7. Ejemplos de uso

### Aprovisionamiento inicial de la placa

```bash
cd boards/esp32s3_hmi43v3/Factory/tools

# Auto-detect port — flash bootloader + partition table + factory recovery
python flash_all.py --recovery

# Specify port explicitly (Linux / Windows)
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

### Grabación completa de producción

```bash
# Flash all four binaries in one operation
python flash_all.py --full --fw ../../../../build/firmware.bin --port COM5
```

### Iteración de desarrollo — solo firmware

```bash
# Re-flash only the application after idf.py build (fastest path)
python flash_all.py --fw ../../../../build/firmware.bin
```

### Actualizar solo la partición de recuperación de fábrica

```bash
# Update factory.bin without touching the bootloader or OTA firmware
python flash_factory.py --bin installer/factory.bin --port /dev/ttyACM0

# Manual offset override (bypasses CSV parsing)
python flash_factory.py --offset 0x7A0000
```

### Generar una fuente bitmap para la pantalla de la app de fábrica

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/generate_font

# Auto-detect a system monospace font, write C files to ../main/
python generate_font.py 8x16 ../main

# Use Perfect DOS VGA 437 for a CP437 DOS look
python generate_font.py 8x16 ../main --font "Perfect DOS VGA 437.ttf"

# Generate a larger cell for higher-resolution panels
python generate_font.py 12x24 ../main --font /path/to/MyMono.ttf
```

> Los archivos generados `font8x16.c` y `font8x16.h` deben añadirse a la lista de fuentes del `CMakeLists.txt` de la app de fábrica antes de recompilar.

### Convertir capturas de pantalla de la placa a PNG

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/raw2png

# Single file (produces snap000.png in the same directory)
python snap2png.py snap000.raw

# Batch convert all snapshots copied from the SD card
python snap2png.py snap*.raw

# Save to a custom filename
python snap2png.py snap001.raw -o before_update.png
```

---

## 8. Patrón entre placas

La estructura de herramientas de cuatro scripts es un **patrón estandarizado** replicado en todas las placas con capacidad de fábrica de este repositorio. Los scripts son funcionalmente idénticos entre placas; solo difieren la tabla de particiones CSV (que determina el desplazamiento de fábrica detectado automáticamente) y el controlador de pantalla enlazado.

| Placa | Módulo de herramientas |
|---|---|
| `pibot_pendant_v1_0` | [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) |
| `esp32s3_8048s070c` | [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) |
| `esp32s3_bzm_tft35_gt911` | [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) |
| `esp32s3_zx3d50ce02s_usrc_4832` | [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) |

**Las diferencias específicas de cada placa se limitan a:**
- El controlador de pantalla que enlaza la app de fábrica (RM68120 i80 para esta placa frente a ST7796 SPI, ST7262 RGB o ILI9341 SPI en las demás)
- La tabla de particiones CSV, que determina el desplazamiento de la partición de fábrica detectado automáticamente
- La capa de compatibilidad con la placa BSP utilizada en tiempo de ejecución del firmware

---

*Véase también:*
- [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) — renderizador de pantalla sin procesar y captura de instantáneas (equivalente en la placa de `snap2png.py`)
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — bucle principal de la app de fábrica, sistema de menús, restauración OTA
- [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) — controladores de botones, codificador, táctil y zumbador
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — montaje/desmontaje de la tarjeta SD (almacenamiento de instantáneas)
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — compatibilidad con la placa: controlador RM68120 i80, integración con LVGL
