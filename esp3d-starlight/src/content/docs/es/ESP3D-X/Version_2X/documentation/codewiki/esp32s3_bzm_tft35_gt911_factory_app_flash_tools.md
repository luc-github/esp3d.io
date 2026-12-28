---
title: "ESP32-S3 BZM TFT35 GT911 — Herramientas de grabación de la app de fábrica"
---

# ESP32-S3 BZM TFT35 GT911 — Herramientas de grabación de la app de fábrica

Submódulo de herramientas de grabación de la aplicación de fábrica **esp32s3_bzm_tft35_gt911**.  
Dos scripts de Python gestionan todos los flujos de grabación de producción y de desarrollo para esta placa: un orquestador multimodo con funciones completas (`flash_all.py`) y una utilidad específica de una sola partición (`flash_factory.py`).

---

## Tabla de contenidos

1. [Propósito y alcance](#1-propósito-y-alcance)
2. [Arquitectura del módulo](#2-arquitectura-del-módulo)
3. [Referencia de scripts](#3-referencia-del-script)
   - 3.1 [`flash_all.py` — Orquestador multimodo](#31-flash_allpy--orquestador-multimodo)
   - 3.2 [`flash_factory.py` — Utilidad de partición de fábrica](#32-flash_factorypy--utilidad-de-la-partición-de-fábrica)
4. [Referencia de modos de grabación](#4-referencia-del-modo-de-grabación)
5. [Disposición de la memoria flash del ESP32-S3](#5-diseño-de-la-memoria-flash-del-esp32-s3)
6. [Detección automática del puerto y del desplazamiento](#6-detección-automática-de-puerto-y-desplazamiento)
7. [Flujo de datos](#7-flujo-de-datos)
8. [Dependencias](#8-dependencias)
9. [Ejemplos de uso](#9-ejemplos-de-uso)
10. [Coherencia entre placas](#10-coherencia-entre-placas)
11. [Módulos relacionados](#11-módulos-relacionados)

---

## 1. Propósito y alcance

El submódulo de herramientas de grabación proporciona scripts de Python para el lado del host, que se utilizan en producción y durante el desarrollo del firmware para programar la placa **ESP32-S3 BZM TFT35 GT911** a través de USB-UART.

Los dos scripts cubren tres fases distintas del ciclo de vida:

| Fase | Script | Qué se graba en la memoria flash |
|---|---|---|
| **Provisión inicial** | `flash_all.py --recovery` | Bootloader personalizado + tabla de particiones + app de recuperación de fábrica |
| **Regrabación completa** | `flash_all.py --full --fw <bin>` | Bootloader + tabla de particiones + app de recuperación de fábrica + firmware principal |
| **Actualización de firmware (desarrollo)** | `flash_all.py --fw <bin>` | Solo el binario del firmware principal (slot app0) |
| **Regrabación solo de fábrica** | `flash_factory.py` | Solo la partición de recuperación de fábrica |

Ambos scripts se basan en **esptool** (invocado como `python -m esptool`) y detectan automáticamente el puerto serie y el desplazamiento de la partición de fábrica siempre que es posible, sin necesidad de comandos manuales en el caso habitual.

---

## 2. Arquitectura del módulo

### 2.1 Posición en el árbol de módulos de la app de fábrica

```mermaid
graph TD
    FAP["esp32s3_bzm_tft35_gt911_factory_app<br/>(módulo principal)"]

    FAP --> DISP["esp32s3_bzm_tft35_gt911_factory_app_display<br/>driver ST7796 · renderizador GFX"]
    FAP --> INPUT["esp32s3_bzm_tft35_gt911_factory_app_input<br/>Botones · Codificador · táctil GT911"]
    FAP --> REC["esp32s3_bzm_tft35_gt911_factory_app_recovery<br/>Interfaz de recuperación · restauración OTA · actualización por SD"]
    FAP --> TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools<br/>flash_all.py · flash_factory.py"]

    BUILD["esp32s3_bzm_tft35_gt911_build<br/>build_one.py · common.py · variants.py"]
    BSP["esp32s3_bzm_tft35_gt911_bsp<br/>board_init · volcado LVGL · callbacks táctiles"]

    BUILD --> FAP
    BSP --> FAP

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

### 2.2 Relaciones entre componentes

```mermaid
graph LR
    subgraph HOST ["Equipo anfitrión (Python 3)"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin"]
    end

    subgraph TOOLS_LIB ["Bibliotecas de Python"]
        ESPTOOL["esptool (pip)"]
        SERIAL["pyserial"]
    end

    subgraph TARGET ["Grabación de ESP32-S3 (8 MB)"]
        F_BOOT["0x001000 - Cargador de arranque"]
        F_PART["0x00C000 - Tabla de particiones"]
        F_APP0["0x020000 - app0 (firmware principal)"]
        F_FACTORY["0x7A0000 - factory (recuperación)"]
    end

    FA -- lee --> CSV
    FA -- lee --> BOOT
    FA -- lee --> PART
    FA -- lee --> FACT
    FA -- lee --> FW
    FF -- lee --> CSV
    FF -- lee --> FACT
    FA -- invoca --> ESPTOOL
    FF -- invoca --> ESPTOOL
    FA -- utiliza --> SERIAL
    FF -- utiliza --> SERIAL

    BOOT --> F_BOOT
    PART --> F_PART
    FACT --> F_FACTORY
    FW  --> F_APP0

    ESPTOOL -- "USB-UART 460800 baudios" --> TARGET
```

---

## 3. Referencia del script

### 3.1 `flash_all.py` — Orquestador multimodo

**Ubicación:** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_all.py`

La herramienta principal de grabación, que cubre todos los escenarios de despliegue mediante modos mutuamente excluyentes.

#### Interfaz CLI

```
flash_all.py [--port PORT] [--baud BAUD] <MODE> [--fw-file FILE]

Modes (mutually exclusive, one required):
  --recovery                           Bootloader + partitions + factory
  --full                               Bootloader + partitions + factory + firmware
  --fw FILE / --firmware FILE          Firmware only (app0)
```

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `--port` / `-p` | detección automática | Puerto serie (p. ej., `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Velocidad de baudios UART que se pasa a esptool |
| `--recovery` | — | Modo de configuración inicial de producción |
| `--full` | — | Modo de grabación completa; requiere `--fw-file` o `--fw` |
| `--fw FILE` / `--firmware FILE` | — | Modo solo de firmware de desarrollo |
| `--fw-file FILE` | — | Ruta del binario de firmware (forma alternativa de `--full`) |

#### Funciones internas principales

| Función | Propósito |
|---|---|
| `main()` | Análisis de argumentos, asignación de modo, orquestación |
| `find_factory_offset()` | Analiza `partitions*.csv` para obtener el desplazamiento de la entrada `factory` |
| `find_esp32_port()` | Escanea los puertos serie; busca los descriptores CP210x, CH340, CH910, FTDI |
| `check_file(path, name)` | Valida la existencia de un binario obligatorio e imprime su tamaño |
| `flash(port, baud, files)` | Construye y ejecuta el comando `esptool write_flash` |

#### Constantes de grabación fijas en el código

```python
BAUD_RATE         = "460800"
BOOTLOADER_BIN    = "installer/bootloader.bin"
PARTITIONS_BIN    = "installer/partitions.bin"
FACTORY_BIN       = "installer/factory.bin"
BOOTLOADER_OFFSET = "0x1000"
PARTITIONS_OFFSET = "0xC000"
APP0_OFFSET       = "0x20000"
```

El desplazamiento de la partición de fábrica **no** está fijado de forma fija para el comando de grabación; siempre se resuelve en tiempo de ejecución con `find_factory_offset()`, con un valor alternativo de `0x7A0000` para distribuciones de flash de 8 MB.

---

### 3.2 `flash_factory.py` — Utilidad de la partición de fábrica

**Ubicación:** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_factory.py`

Un script específico de un solo propósito que graba únicamente la partición de fábrica (recuperación). Pensado para:
- Volver a grabar la partición de recuperación sin alterar el firmware principal.
- Flujos de trabajo de línea de producción en los que solo se ha actualizado la imagen de recuperación.

#### Interfaz CLI

```
flash_factory.py [--port PORT] [--bin FILE] [--baud BAUD] [--offset OFFSET]
```

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `--port` / `-p` | detección automática | Puerto serie |
| `--bin` / `-b` | `installer/factory.bin` | Binario a grabar |
| `--baud` | `460800` | Velocidad de baudios UART |
| `--offset` / `-o` | detección automática desde el CSV | Desplazamiento de la partición factory |

#### Funciones internas clave

| Función | Propósito |
|---|---|
| `main()` | Análisis de argumentos, validación de archivos, invocación de esptool |
| `find_factory_offset()` | Busca en `partitions*.csv` y `boards/*/partitions*.csv` el subtipo `factory` |
| `find_esp32_port()` | La misma heurística de detección de puerto que `flash_all.py` |

> **Diferencia con `flash_all.py`:** Cuando `find_factory_offset()` no encuentra ninguna coincidencia en el CSV, `flash_factory.py` devuelve `None` y termina con un error accionable, lo que obliga al usuario a pasar `--offset` manualmente. `flash_all.py` recurre silenciosamente a `0x7A0000`.

---

## 4. Referencia del modo de grabación

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[Analizar argumentos]
    PARSE --> PORT{¿Puerto especificado?}
    PORT -- No --> AUTOPORT[Detectar automáticamente el puerto USB-UART]
    PORT -- Sí --> MODE
    AUTOPORT --> MODE

    MODE{¿Modo?}

    MODE -- "--recovery" --> REC_OFFSET[find_factory_offset]
    REC_OFFSET --> REC_CHECK["Verificar:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    REC_CHECK -- OK --> REC_FLASH["Grabación:\n0x1000  bootloader\n0xC000  partitions\nauto    factory"]

    MODE -- "--full" --> FULL_OFFSET[find_factory_offset]
    FULL_OFFSET --> FULL_CHECK["Verificar:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    FULL_CHECK -- OK --> FULL_FLASH["Grabación:\n0x1000  bootloader\n0xC000  partitions\nauto    factory\n0x20000 firmware"]

    MODE -- "--fw FILE" --> FW_CHECK["Verificar:\nfirmware.bin"]
    FW_CHECK -- OK --> FW_FLASH["Grabación:\n0x20000 firmware"]

    REC_CHECK -- Fallo --> ERR([Salir 1])
    FULL_CHECK -- Fallo --> ERR
    FW_CHECK -- Fallo --> ERR

    REC_FLASH --> DONE([Hecho / Exit 0])
    FULL_FLASH --> DONE
    FW_FLASH --> DONE
```

---

## 5. Diseño de la memoria flash del ESP32-S3

Las constantes de dirección que utilizan estos scripts corresponden al diseño de particiones fijo acordado entre el bootloader y el CSV de particiones.

```
┌──────────────────────────────────────────────────────────────┐
│  Address     Region                       Script constant     │
├──────────────────────────────────────────────────────────────┤
│  0x000000    (unused by these scripts)                        │
│  0x001000    Bootloader               ← BOOTLOADER_OFFSET     │
│  0x00C000    Partition table          ← PARTITIONS_OFFSET     │
│  0x010000    OTA data (otadata)                               │
│  0x020000    app0 / main firmware     ← APP0_OFFSET           │
│  ...         Filesystem partitions                            │
│  0x7A0000    factory / recovery       ← find_factory_offset() │
│              (8 MB layout default)                            │
└──────────────────────────────────────────────────────────────┘
```

> **Nota:** El desplazamiento de la partición de fábrica se lee dinámicamente de `partitions*.csv` en tiempo de ejecución. El valor `0x7A0000` es el valor alternativo para un diseño de flash de 8 MB. Verifique siempre el desplazamiento correcto con el CSV incluido en la compilación antes de usar anulación de `--offset`, especialmente si la placa utiliza una flash de 4 MB (valor alternativo típico: `0x320000`).

---

## 6. Detección automática de puerto y desplazamiento

### 6.1 Detección del puerto serie

Ambos scripts comparten la misma heurística: iterar `serial.tools.list_ports.comports()` y hacer coincidir con los descriptores conocidos de chips USB-UART de ESP32.

**Palabras clave coincidentes:** `CP210`, `CH340`, `CH910`, `FTDI`, `USB Serial`, `USB-SERIAL`

```mermaid
flowchart LR
    LP[list_ports.comports] --> MATCH{¿La descripción coincide\ncon un chip ESP32 conocido?}
    MATCH -- Sí --> RETURN[Devolver port.device]
    MATCH -- No --> NEXT[Siguiente puerto]
    NEXT --> MATCH
    NEXT -- "No hay más puertos" --> FALLBACK{¿Se lista algún puerto?}
    FALLBACK -- Sí --> FIRST["Devolver ports[0].device\n(primer disponible como alternativa)"]
    FALLBACK -- No --> ERR["Salir 1:\nno se detectó ningún puerto\nUse --port para especificarlo"]
```

### 6.2 Detección del desplazamiento de la partición de fábrica

`find_factory_offset()` recorre los archivos CSV coincidentes con patrones glob, analiza cada línea que no es un comentario como un descriptor de partición separado por comas y devuelve el campo de desplazamiento de la primera entrada cuya columna de **subtipo** sea igual a `factory` (sin distinguir mayúsculas y minúsculas).

**Patrones de búsqueda (en orden):**
1. `partitions*.csv`
2. `boards/*/partitions*.csv`
3. `boards/*/*/partitions*.csv` *(solo flash_factory.py)*

```mermaid
flowchart TD
    GLOBS["Glob patterns:\npartitions*.csv\nboards/*/partitions*.csv"] --> ITER[Iterar los archivos coincidentes]
    ITER --> OPEN[Abrir el archivo CSV]
    OPEN --> LINE[Leer línea]
    LINE --> SKIP{¿Comentario o línea en blanco?}
    SKIP -- Sí --> LINE
    SKIP -- No --> SPLIT["Dividir por coma → parts[]"]
    SPLIT --> CHECK{"parts[2].lower()\n== 'factory'?"}
    CHECK -- Sí --> RETURN["Return parts[3]\n(offset string)"]
    CHECK -- No --> LINE
    ITER -- "No hay coincidencia en ningún archivo" --> DEFAULT["flash_all.py → '0x7A0000' (fallback)\nflash_factory.py → None → Exit 1"]
```

---

## 7. Flujo de datos

### 7.1 Secuencia de grabación de extremo a extremo (modo `--full`)

```mermaid
sequenceDiagram
    participant Dev as Desarrollador / CI
    participant FA as flash_all.py
    participant FS as directorio installer/
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as Placa ESP32-S3

    Dev->>FA: python flash_all.py --full --fw firmware.bin

    FA->>FA: Analizar argumentos y validar el modo
    FA->>FA: Detectar automáticamente el puerto serie
    FA->>CSV: find_factory_offset()
    CSV-->>FA: desplazamiento (p. ej. "0x7A0000")

    FA->>FS: check_file(bootloader.bin)
    FA->>FS: check_file(partitions.bin)
    FA->>FS: check_file(factory.bin)
    FA->>FS: check_file(firmware.bin)
    FS-->>FA: Todos los archivos verificados

    FA->>EST: esptool --chip esp32 --port <port> --baud 460800<br/>write_flash 0x1000 bootloader.bin<br/>0xC000 partitions.bin<br/>0x7A0000 factory.bin  0x20000 firmware.bin

    EST->>HW: USB-UART a 460800 baudios
    HW-->>EST: ACK de grabación
    EST-->>FA: el subproceso termina con 0
    FA-->>Dev: "¡Grabación correcta!"
```

### 7.2 Secuencia solo de fábrica (`flash_factory.py`)

```mermaid
sequenceDiagram
    participant Op as Operador
    participant FF as flash_factory.py
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as Placa ESP32-S3

    Op->>FF: python flash_factory.py

    FF->>FF: Detectar automáticamente el puerto serie
    FF->>CSV: find_factory_offset()
    CSV-->>FF: desplazamiento

    FF->>FF: Verificar que factory.bin existe y mostrar el tamaño
    FF->>EST: esptool --port <port> --baud 460800<br/>write_flash <offset> factory.bin

    EST->>HW: USB-UART a 460800 baudios
    HW-->>EST: ACK de grabación
    EST-->>FF: subprocess termina con 0
    FF-->>Op: "¡Partición de fábrica grabada con éxito!"
```

---

## 8. Dependencias

### 8.1 Tiempo de ejecución (host)

| Dependencia | Versión | Propósito |
|---|---|---|
| Python 3 | ≥ 3.7 | Intérprete de scripts |
| `esptool` | ≥ 4.x | Escritura en flash mediante `python -m esptool` |
| `pyserial` | ≥ 3.x | Enumeración de puertos serie (`serial.tools.list_ports`) |

Instalar con:

```bash
pip install esptool pyserial
```

### 8.2 Archivos de entrada

Todos los archivos binarios de entrada se esperan en el directorio `installer/` relativo a la ubicación del script, salvo que se indique lo contrario mediante la CLI.

| Archivo | Generado por | Descripción |
|---|---|---|
| `installer/bootloader.bin` | Compilación de la app de fábrica de ESP-IDF | Bootloader personalizado con hooks de copia de seguridad de OTA-data |
| `installer/partitions.bin` | Compilación de la app de fábrica de ESP-IDF | Tabla de particiones binaria compilada |
| `installer/factory.bin` | Compilación de la app de fábrica de ESP-IDF | Binario de la aplicación de recuperación / de fábrica |
| `<firmware>.bin` | Compilación del firmware del mando principal | Aplicación principal del mando; la ruta la proporciona quien invoca el script |

> El directorio `installer/` y sus binarios son generados por el pipeline de compilación descrito en [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md).

### 8.3 CSV de la tabla de particiones

Ambos scripts buscan `partitions*.csv` para resolver dinámicamente el desplazamiento de la partición de fábrica. Este CSV forma parte del proyecto ESP-IDF de la placa y también lo consume el sistema de compilación. No se necesita ningún CSV en el momento de la grabación si `--offset` se indica manualmente.

---

## 9. Ejemplos de uso

### 9.1 Aprovisionamiento inicial de la placa (modo de recuperación)

Programa el bootloader, la tabla de particiones y la aplicación de recuperación de fábrica. La ranura del firmware principal se deja sin programar; la placa arrancará en la interfaz de recuperación en el primer encendido.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect port
python flash_all.py --recovery

# Specify port explicitly (Linux / macOS)
python flash_all.py --recovery --port /dev/ttyUSB0

# Specify port explicitly (Windows)
python flash_all.py --recovery --port COM3
```

### 9.2 Grabación completa de fábrica (modo completo)

Programa todas las particiones, incluido el firmware principal. Se utiliza para la programación final en producción o para restaurar por completo la placa.

```bash
# Using --fw-file
python flash_all.py --full --fw-file ../../build/esp32s3_bzm_tft35_gt911.bin

# Using short alias --fw with explicit port
python flash_all.py --full --fw ../../build/esp32s3_bzm_tft35_gt911.bin --port COM4
```

### 9.3 Actualización del firmware de desarrollo

Graba únicamente el binario del firmware principal en la ranura `app0` en `0x20000`. Es la vía de iteración más rápida durante el desarrollo; deja intactas la partición de fábrica, la tabla de particiones y el bootloader.

```bash
python flash_all.py --fw build/output/firmware.bin
```

### 9.4 Actualizar solo la partición de fábrica

Vuelve a programar únicamente la partición de recuperación/fábrica, por ejemplo, después de una actualización de la interfaz de recuperación o del comportamiento de la aplicación de fábrica.

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect everything
python flash_factory.py

# Override offset for a non-standard layout
python flash_factory.py --offset 0x320000

# Specify a custom binary and port
python flash_factory.py --bin /path/to/new_factory.bin --port COM5
```

### 9.5 Anulación de la velocidad de baudios

Cuando los adaptadores o cables USB no son fiables a 460800 baudios:

```bash
python flash_all.py --recovery --baud 115200
python flash_factory.py --baud 230400
```

---

## 10. Coherencia entre placas

El patrón de herramientas de grabación (`flash_all.py` + `flash_factory.py`) se replica de forma idéntica en todas las variantes de placa de este repositorio. Todas las variantes comparten las mismas firmas de función, las mismas heurísticas de detección del chip y las mismas convenciones del directorio `installer/`.

```mermaid
graph TD
    TMPL["Patrón de herramienta de grabación compartida\nflash_all.py + flash_factory.py"]

    TMPL --> B1["esp32_2432s028r/Factory/tools/"]
    TMPL --> B2["esp32_3248s035c/Factory/tools/"]
    TMPL --> B3["esp32_3248s035r/Factory/tools/"]
    TMPL --> B4["esp32s3_4827s043c/Factory/tools/"]
    TMPL --> B5["esp32s3_8048s043c/Factory/tools/"]
    TMPL --> B6["esp32s3_8048s050c/Factory/tools/"]
    TMPL --> B7["esp32s3_8048s070c/Factory/tools/"]
    TMPL --> B8["esp32s3_8048_touch_lcd_7/Factory/tools/"]
    TMPL --> B9["esp32s3_hmi43v3/Factory/tools/"]
    TMPL --> B10["esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/"]
    TMPL --> B11["pibot_pendant_v1_0/Factory/tools/"]
    TMPL --> CURRENT["esp32s3_bzm_tft35_gt911/Factory/tools/\n← este módulo"]

    style CURRENT fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Las diferencias específicas de cada placa se limitan a:
- **Desplazamiento de la partición de fábrica** — se resuelve a partir del `partitions*.csv` propio de cada placa.
- **Cadena de destino del chip** — `flash_all.py` pasa `--chip esp32`; la detección automática de esptool gestiona el ESP32-S3 de forma transparente, sin necesidad de una anulación específica de placa.

---

## 11. Módulos relacionados

| Módulo | Documentación | Relación |
|---|---|---|
| Aplicación de recuperación de fábrica | [esp32s3_bzm_tft35_gt911_factory_app_recovery.md](esp32s3_bzm_tft35_gt911_factory_app_recovery.md) | Genera `installer/factory.bin`, que estos scripts graban; implementa la interfaz de restauración OTA y de actualización por SD |
| Subsistema de pantalla de fábrica | [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Controlador de pantalla SPI ST7796 y renderizador GFX enlazados en `factory.bin` |
| Subsistema de entrada de fábrica | [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Botones, codificador rotatorio y pantalla táctil GT911 enlazados en `factory.bin` |
| Sistema de compilación de la placa | [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Genera todos los binarios de `installer/` que utilizan estos scripts |
| Paquete de soporte de placa | [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | BSP que utiliza el binario principal del firmware que los modos `--fw` / `--full` escriben en `app0` |
| Bootloader de fábrica | [factory_bootloader.md](factory_bootloader.md) | Bootloader personalizado escrito en `0x1000`; implementa la copia de seguridad de los datos OTA activada por una pulsación de botón al arrancar |
| Guía general de herramientas | [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Referencia de herramientas de todo el proyecto, que incluye utilidades de grabación, la prueba de WebSocket y los scripts de puente |
| Documentación de fábrica | [docs/Factory/](docs/Factory/) | Documentación del proceso de fábrica de alto nivel y del flujo de trabajo de aprovisionamiento |
