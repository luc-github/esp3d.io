---
title: "Herramientas de fábrica"
---

# Herramientas de fábrica

El módulo **factory_tools** es una colección de scripts de Python del lado del host que se encuentran en el directorio `Factory/tools/` de cada placa. Estos scripts son el último paso del flujo de trabajo de fabricación y desarrollo: toman los artefactos binarios generados por el sistema de compilación y los envían al hardware físico a través de USB-serie mediante **esptool**.

El módulo contiene dos scripts canónicos que comparten todas las placas, además de un generador específico de cada placa:

| Script | Propósito |
|---|---|
| `flash_all.py` | Utilidad de grabación multimodo — recuperación, completa o solo firmware |
| `flash_factory.py` | Grabación dirigida únicamente de la partición de fábrica (recuperación) |
| `gen_ota_initial.py` | Genera un `ota_data_initial.bin.bkp` válido (solo ESP32-S3-WROOM-CAM) |

---

## Ecosistema de módulos

Los scripts de factory_tools funcionan dentro de un ecosistema de fábrica de tres capas. Es esencial comprender este contexto antes de usar las herramientas.

```mermaid
graph TD
    subgraph "Anfitrión (PC)"
        BS[build_system<br/>build_one.py / build_mgr.py]
        FT[factory_tools<br/>flash_all.py / flash_factory.py]
        GEN[factory_tools<br/>gen_ota_initial.py]
    end

    subgraph "Distribución de la memoria flash"
        BL["0x1000 - Bootloader<br/>(custom_bootloader)"]
        PT["0xC000 - Tabla de particiones"]
        OD["0x10000 - Datos OTA<br/>(otadata)"]
        A0["0x20000 - App0<br/>(firmware principal)"]
        FF["0x660000+ - Sistema de archivos flash<br/>(LittleFS / FAT)"]
        FA["0x7A0000+ - Aplicación de fábrica<br/>(recuperación)"]
    end

    BS -->|genera binarios| FT
    GEN -->|genera ota_data_initial.bin.bkp| FT
    FT -->|esptool write_flash| BL
    FT -->|esptool write_flash| PT
    FT -->|esptool write_flash| OD
    FT -->|esptool write_flash| A0
    FT -->|esptool write_flash| FA

    style FT fill:#f0f4ff,stroke:#4a6cf7
    style GEN fill:#f0f4ff,stroke:#4a6cf7
```

- **[factory_bootloader](factory_bootloader.md)** — El binario de bootloader personalizado (`bootloader.bin`) que `flash_all.py --recovery` graba en `0x1000`. Contiene la lógica de copia de seguridad/restauración de los datos de OTA y el mecanismo de recuperación manteniendo pulsado el botón.
- **factory_app** — El binario de la aplicación de fábrica (`factory.bin`) grabado en la partición de fábrica. Proporciona el menú en el dispositivo para las actualizaciones desde la tarjeta SD, la selección de partición y el autotest de hardware.
- **build_system** — Genera todos los artefactos `.bin` que se colocan en el directorio `Factory/installer/` de cada placa antes de que se invoque `flash_all.py`.

---

## Cobertura de placas

Cada placa compatible tiene su propia copia del directorio de herramientas. Los scripts son funcionalmente idénticos entre placas; las diferencias específicas de cada placa (chip de memoria flash, distribución de particiones) se gestionan automáticamente mediante el analizador CSV de la tabla de particiones y la opción `--chip` que se pasa a esptool.

| Directorio de placa | flash_all | flash_factory | gen_ota_initial |
|---|:---:|:---:|:---:|
| `boards/ESP32_S3_WROOM_CAM/Factory/tools/` | — | — | ✓ |
| `boards/esp32_2432s028r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_4827s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048_touch_lcd_7/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s050c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s070c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_bzm_tft35_gt911/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_hmi43v3/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/` | ✓ | ✓ | — |
| `boards/pibot_pendant_v1_0/Factory/tools/` | ✓ | ✓ | — |

> **Nota:** `ESP32_S3_WROOM_CAM` solo incluye `gen_ota_initial.py`; sus operaciones de grabación se gestionan a través del script global `tools/flash_scripts/flash_mgr.py`.

---

## Distribución de direcciones de grabación

Todos los scripts deben coincidir con la tabla de particiones. Las direcciones fijas se definen como constantes al inicio de cada `flash_all.py`:

| Símbolo | Dirección | Binario |
|---|---|---|
| `BOOTLOADER_OFFSET` | `0x1000` | `bootloader.bin` |
| `PARTITIONS_OFFSET` | `0xC000` | `partitions.bin` |
| Datos de OTA | `0x10000` | `ota_data_initial.bin` |
| `APP0_OFFSET` | `0x20000` | firmware principal |
| Offset de fábrica | detectado automáticamente | `factory.bin` — analizado desde el CSV, valor predeterminado `0x7A0000` |

```mermaid
block-beta
    columns 1
    block:flash["SPI Flash - distribución típica de 8 MB"]
        b1["0x1000   Cargador de arranque (bootloader.bin)"]
        b2["0xC000   Tabla de particiones (partitions.bin)"]
        b3["0x10000  Datos OTA (ota_data_initial.bin)"]
        b4["0x20000  App0 / firmware principal"]
        b5["0x660000 Sistema de archivos de flash (LittleFS / FAT)"]
        b6["0x7A0000 App de fábrica (factory.bin)"]
    end
```

---

## `flash_all.py` — Utilidad de grabación multimodo

### Descripción general

`flash_all.py` es la herramienta principal de grabación para producción y desarrollo. Admite tres modos mutuamente excluyentes que se seleccionan mediante un argumento obligatorio de línea de comandos.

### Modos

| Modo | Qué se graba | Uso típico |
|---|---|---|
| `--recovery` | bootloader + particiones + factory | Configuración inicial de la placa; restaurar la infraestructura de recuperación |
| `--full --fw <bin>` | bootloader + particiones + factory + firmware | Programación completa de fábrica de una unidad nueva |
| `--fw <bin>` | solo firmware en app0 | Desarrollo: iteración rápida sin tocar la recuperación |

```mermaid
flowchart LR
    CLI["flash_all.py CLI"] --> MG{¿Modo?}

    MG -->|"--recovery"| REC["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset"]
    MG -->|"--full --fw bin"| FULL["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset\nfirmware.bin @ 0x20000"]
    MG -->|"--fw bin"| FW["firmware.bin @ 0x20000"]

    REC --> ESP["esptool write_flash"]
    FULL --> ESP
    FW --> ESP
```

### Referencia de la línea de comandos

```
flash_all.py --recovery [--port PORT] [--baud RATE]
flash_all.py --full --fw FIRMWARE.bin [--port PORT] [--baud RATE]
flash_all.py --fw FIRMWARE.bin [--port PORT] [--baud RATE]
```

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `--recovery` | — | Grabar bootloader + particiones + factory |
| `--full` | — | Grabar todo (requiere `--fw`) |
| `--fw FILE` / `--firmware FILE` | — | Grabar solo el firmware en app0 |
| `--fw-file FILE` | — | Ruta de firmware alternativa para usar con `--full` |
| `--port`, `-p` | detección automática | Puerto serie (p. ej., `/dev/ttyUSB0`, `COM3`) |
| `--baud` | `460800` | Velocidad en baudios para esptool |

### Flujo de ejecución

```mermaid
flowchart TD
    Start([Inicio]) --> Parse[Analizar argumentos de CLI]
    Parse --> ValidateMode{¿Modo válido?}
    ValidateMode -->|No| Err1[Mostrar error, salir con 1]
    ValidateMode -->|Sí| DetectPort{¿Puerto especificado?}

    DetectPort -->|No| AutoPort["Detección automática mediante pyserial\nPalabras clave: CP210x / CH340\nCH9102 / FTDI / USB Serial"]
    DetectPort -->|Sí| UsePort[Usar el puerto especificado]
    AutoPort --> PortFound{¿Encontrado?}
    PortFound -->|No| Err2[Mostrar error, salir 1]
    PortFound -->|Sí| UsePort

    UsePort --> BuildList[Construir lista de archivos]

    BuildList --> RecFull{¿recovery o full?}
    RecFull -->|Sí| FindOffset[find_factory_offset\nparse partitions CSV]
    FindOffset --> CheckBins[check_file for\nbootloader / partitions / factory]
    CheckBins --> CheckOK{¿Existen todos?}
    CheckOK -->|No| Err3[Mostrar error, salir 1]
    CheckOK -->|Sí| AppendBase[Añadir archivos base a la lista]
    RecFull -->|No| NeedFW

    AppendBase --> NeedFW{¿Modo completo o fw?}
    NeedFW -->|Sí| CheckFW[check_file firmware]
    CheckFW --> FWok{¿Existe?}
    FWok -->|No| Err4[Mostrar error, salir con 1]
    FWok -->|Sí| AppendFW[Añadir firmware a la lista]
    NeedFW -->|No| Flash

    AppendFW --> Flash[grabación: invocar el subproceso esptool]
    Flash --> FlashOK{¿Éxito?}
    FlashOK -->|Sí| Done([Salida 0])
    FlashOK -->|No| Err5[Salida 1]
```

### Detección automática del puerto

El script usa `serial.tools.list_ports` (pyserial) y compara las descripciones de los adaptadores USB-serie con las cadenas de identificación conocidas de los chips ESP32:

```
CP210x  •  CH340  •  CH9102  •  FTDI  •  USB Serial  •  USB-SERIAL
```

Si no se encuentra ninguna coincidencia de palabra clave, se utiliza como alternativa el primer puerto COM disponible. Si no existe ningún puerto, el script finaliza e indica al usuario que pase `--port` de forma explícita.

### Detección automática del offset de fábrica

`find_factory_offset()` busca archivos `partitions*.csv` mediante estos patrones glob:

```
partitions*.csv
boards/*/partitions*.csv
```

Lee cada archivo CSV línea por línea, buscando una fila cuya tercera columna (subtype) sea igual a `factory` (sin distinguir entre mayúsculas y minúsculas) y devuelve la cuarta columna (la cadena de offset). Si no se encuentra ninguna coincidencia en ningún CSV, se devuelve el valor predeterminado fijo `0x7A0000`: el offset de fábrica estándar para una distribución de memoria flash de 8 MB.

### Estructura de directorios del instalador

Los scripts esperan esta estructura de directorios relativa al directorio `Factory/` de la placa:

```
boards/<board>/Factory/
├── installer/
│   ├── bootloader.bin       ← Custom bootloader binary
│   ├── partitions.bin       ← Compiled partition table
│   └── factory.bin          ← Factory recovery app binary
└── tools/
    ├── flash_all.py
    └── flash_factory.py
```

---

## `flash_factory.py` — Herramienta de grabación de la partición de fábrica

### Descripción general

`flash_factory.py` es una herramienta específica de un solo propósito para grabar únicamente la partición de fábrica (recuperación). Resulta útil cuando:

- La aplicación de fábrica debe actualizarse sin alterar el bootloader ni la ranura principal del firmware.
- Durante el control de calidad de fabricación, hay que sustituir de forma aislada una imagen de recuperación defectuosa.

### Referencia de la línea de comandos

```
flash_factory.py [--port PORT] [--bin FILE] [--baud RATE] [--offset HEX]
```

| Argumento | Predeterminado | Descripción |
|---|---|---|
| `--port`, `-p` | detección automática | Puerto serie |
| `--bin`, `-b` | `installer/factory.bin` | Ruta al binario de fábrica |
| `--baud` | `460800` | Velocidad en baudios |
| `--offset`, `-o` | detección automática | Desplazamiento manual de la partición de fábrica; anula la búsqueda en el CSV |

### Flujo de ejecución

```mermaid
flowchart TD
    Start([Inicio]) --> CheckBin{¿Existe factory.bin?}
    CheckBin -->|No| Err1[Salir 1]
    CheckBin -->|Sí| CheckOffset{¿Se especificó --offset?}

    CheckOffset -->|Sí| UseOffset[Usar desplazamiento manual]
    CheckOffset -->|No| FindCSV["find_factory_offset\nPatrones:\n  partitions*.csv\n  boards/*/partitions*.csv\n  boards/*/*/partitions*.csv"]
    FindCSV --> OffsetFound{¿Se encontró?}
    OffsetFound -->|No| Err2["Imprimir error, sugerir --offset\nSalir 1"]
    OffsetFound -->|Sí| UseOffset

    UseOffset --> DetectPort{¿Puerto especificado?}
    DetectPort -->|No| AutoPort[Autodetectar mediante pyserial]
    DetectPort -->|Sí| UsePort[Usar el puerto especificado]
    AutoPort --> UsePort

    UsePort --> Print[Imprimir resumen de la grabación\nbinario / offset / puerto / baud]
    Print --> Run["esptool write_flash offset factory.bin"]
    Run --> OK{¿Éxito?}
    OK -->|Sí| Done([Salir 0])
    OK -->|No| Err3[Salir con el código de retorno de esptool]
```

> `flash_factory.py` utiliza un patrón de búsqueda CSV más amplio que `flash_all.py` — añade un tercer nivel de profundidad (`boards/*/*/partitions*.csv`) para admitir placas que mantienen su tabla de particiones anidada en un subdirectorio.

---

## `gen_ota_initial.py` — Generador de datos OTA

> **Específico de placa:** Este script solo está presente para `boards/ESP32_S3_WROOM_CAM/`. Todas las demás placas dependen de [factory_bootloader](factory_bootloader.md) para gestionar los datos OTA en el arranque (copia de seguridad, borrado y restauración).

### Propósito

El sistema OTA de ESP-IDF utiliza una partición especial `otadata` (8 KB = dos sectores de 4 KB en `0x10000`) para rastrear qué slot de aplicación (`ota_0` / `ota_1`) debe arrancar. Una partición recién borrada contiene solo `0xFF`, lo que ESP-IDF interpreta como "ninguna entrada OTA válida — se recurre a la de fábrica". Para indicar al dispositivo que arranque `ota_0` (el slot de firmware principal) tras la programación inicial, se debe escribir previamente una entrada válida.

`gen_ota_initial.py` genera `ota_data_initial.bin.bkp` que contiene exactamente una entrada OTA válida que apunta a `ota_0`. El script `postbuild.cmake` copia este archivo en el paquete del instalador como `ota_data_initial_16MB.bin`, que se graba en `0x10000`.

### Formato binario de la entrada OTA (`esp_ota_select_entry_t`, 32 bytes)

| Bytes | Campo | Valor | Significado |
|---|---|---|---|
| 0–3 | `ota_seq` | `1` (uint32 LE) | Secuencia impar → slot 0 = `ota_0` |
| 4–23 | `seq_label[20]` | `0xFF × 20` | Sin usar |
| 24–27 | `ota_state` | `0xFFFFFFFF` | `OTA_IMG_VALID` |
| 28–31 | `crc32` | calculado | CRC32 (polinomio Ethernet `0xEDB88320`) sobre los bytes 0–27 |

> **Nota sobre el diseño:** ESP-IDF 5.x sitúa `ota_state` en el desplazamiento 24, solapando el campo etiquetado `unused[4]` en la documentación antigua del SDK. Los comentarios del script reflejan esta discrepancia de forma explícita.

### Regla de selección de ranura OTA

| Valor de `ota_seq` | Ranura seleccionada |
|---|---|
| `1` (impar) | `ota_0` — app0 en `0x20000` |
| `2` (par) | `ota_1` |
| `0xFFFFFFFF` (borrado) | Pasa a la partición de fábrica |

### Estructura del archivo de salida

```
ota_data_initial.bin.bkp  (8192 bytes total)
├── Sector 1  (4096 bytes)
│   ├── Bytes  0–31    valid esp_ota_select_entry_t  (seq=1 → ota_0)
│   └── Bytes 32–4095  0xFF padding
└── Sector 2  (4096 bytes)
    └── Bytes 0–4095   0xFF  (no second entry required)
```

### Flujo de generación

```mermaid
flowchart TD
    Start(["python tools/gen_ota_initial.py"]) --> Dirs["Resolver rutas:\nscript_dir / factory_dir\noutput = factory_dir/ota_data_initial.bin.bkp"]
    Dirs --> Entry["make_ota_entry(seq=1)"]
    Entry --> Pack["struct.pack_into:\n  ota_seq=1 en el offset 0\n  ota_state=0xFFFFFFFF en el offset 24\n  CRC32(bytes[0:28]) en el offset 28"]
    Pack --> Sectors["Construir sectores:\n  sector1[0:32] = entry\n  sector1[32:] = 0xFF\n  sector2 = 0xFF x 4096"]
    Sectors --> Write["Escribir 8192 bytes en\nota_data_initial.bin.bkp"]
    Write --> Print["Imprimir ruta, tamaño, ranura, CRC"]
    Print --> Done([Salir])
```

### Implementación de CRC32

El script implementa en línea el CRC32 estándar de Ethernet (polinomio `0xEDB88320`), sin dependencias externas más allá de la biblioteca estándar de Python:

```python
def crc32(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xEDB88320
            else:
                crc >>= 1
    return crc ^ 0xFFFFFFFF
```

### Uso

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py
# Generated: .../ota_data_initial.bin.bkp  (8192 bytes)
# Entry: seq=1 -> ota_0 (app0)
# CRC32: 0xXXXXXXXX
```

> Este archivo debe existir **antes** de ejecutar `idf.py build`. El hook `postbuild.cmake` falla si el archivo está ausente.

---

## Dependencias

| Paquete | Función |
|---|---|
| `esptool` | Se invoca como `python -m esptool` mediante `subprocess`. Debe estar instalado en el entorno de Python activo. |
| `pyserial` | `serial.tools.list_ports` para la detección automática del puerto COM. |
| `argparse` | Biblioteca estándar — análisis de argumentos de la CLI. |
| `struct` | Biblioteca estándar — empaquetado binario (solo `gen_ota_initial.py`). |
| `glob`, `csv`, `os`, `sys`, `subprocess` | Biblioteca estándar — detección de archivos, invocación de procesos. |

### Instalación

```bash
pip install esptool pyserial
```

## Flujos de trabajo habituales

### 1. Programación inicial de la placa (producción)

```bash
cd boards/esp32s3_8048s043c/Factory
# Binaries must be in installer/ first (see build_system docs)
python tools/flash_all.py --full --fw ../../build/firmware.bin
```

### 2. Solo infraestructura de recuperación

Utilícelo cuando la ranura principal de firmware se vaya a programar por separado (p. ej., mediante OTA en el campo):

```bash
python tools/flash_all.py --recovery
```

### 3. Iteración del firmware de desarrollo

Actualice únicamente la ranura de la aplicación; no toque la infraestructura de recuperación:

```bash
python tools/flash_all.py --fw build/firmware.bin --port /dev/ttyUSB0
```

### 4. Volver a grabar solo la aplicación de fábrica

```bash
python tools/flash_factory.py --bin installer/factory.bin --port COM5
```

### 5. Anulación manual del desplazamiento

Cuando se trabaja con una disposición de particiones no estándar:

```bash
python tools/flash_factory.py --offset 0x780000 --port /dev/ttyUSB0
```

### 6. Generar datos OTA (solo ESP32-S3-WROOM-CAM)

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py   # must run before idf.py build
```

---

## Referencia de manejo de errores

| Condición | Comportamiento del script |
|---|---|
| Archivo binario no encontrado | Imprime `Error: <name> not found at <path>` y termina con 1 |
| No se detecta ningún puerto serie | Imprime el error de detección y remite al usuario a `--port`; termina con 1 |
| El offset de fábrica no aparece en ningún CSV | `flash_factory.py` termina con 1 y una sugerencia sobre `--offset`; `flash_all.py` recurre al valor predeterminado `0x7A0000` |
| `--full` sin `--fw` | El analizador de argumentos lo detecta de inmediato y termina con 2 |
| `esptool` no está instalado | Se captura `FileNotFoundError`; imprime la sugerencia `pip install esptool`; termina con 1 |
| Fallo de escritura de esptool | Se captura `CalledProcessError`; termina con el código de retorno de esptool |

---

## Relación con otros módulos de fábrica

```mermaid
flowchart LR
    BS["build_system\nbuild_one.py / variants.py"] -->|"genera installer/*.bin"| FT

    subgraph FT["factory_tools (este módulo)"]
        FA2["flash_all.py\nrecovery / full / fw"]
        FF["flash_factory.py\nsolo partición de fábrica"]
        GEN["gen_ota_initial.py\ngenerador de datos OTA"]
    end

    FT -->|"bootloader @ 0x1000\nparticiones @ 0xC000\nfábrica @ 0x7A0000+\nfirmware @ 0x20000"| HW["ESP32 Hardware\nSPI Flash"]

    GEN -->|"ota_data_initial.bin.bkp\nvia postbuild.cmake"| FT

    subgraph DEVICE["Ecosistema de fábrica en el dispositivo"]
        FB["factory_bootloader\ncopia de seguridad / restauración OTA\nrecuperación manteniendo el botón pulsado"]
        APP["factory_app\nmenú de actualización SD\nautotest de hardware\ninstantánea"]
    end

    HW --> DEVICE
```

| Módulo relacionado | Documentación |
|---|---|
| Bootloader personalizado (copia de seguridad OTA, recuperación con pulsación larga del botón) | [factory_bootloader.md](factory_bootloader.md) |
| Aplicación de fábrica (menú en el dispositivo, GFX, actualización SD) | factory_app.md |


## Documentos de diseño (repositorio)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
