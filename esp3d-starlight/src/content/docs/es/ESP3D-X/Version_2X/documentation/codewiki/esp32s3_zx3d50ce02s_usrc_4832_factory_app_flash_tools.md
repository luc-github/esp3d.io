---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools

## Introducción

Este módulo proporciona las **herramientas de grabación de Python del lado anfitrión** para el flujo de trabajo de aprovisionamiento y recuperación de fábrica de la placa ESP32-S3 ZX3D50CE02S USRC 4832. Contiene dos scripts que se ejecutan en un PC de desarrollo o de producción y que se comunican con el dispositivo destino a través de USB-UART para grabar imágenes de firmware directamente en la memoria flash del ESP32-S3 mediante `esptool`.

Las herramientas admiten tres escenarios de despliegue distintos:

| Escenario | Script | Descripción |
|----------|--------|-------------|
| **Aprovisionamiento inicial** | `flash_all.py --recovery` | Graba el bootloader + la tabla de particiones + la aplicación de recuperación de fábrica |
| **Grabación completa** | `flash_all.py --full` | Graba todas las particiones + el firmware principal en una sola operación |
| **Actualización de firmware (desarrollo)** | `flash_all.py --fw` | Graba solo el binario del firmware principal en `app0` |
| **Nueva grabación de fábrica** | `flash_factory.py` | Restaura únicamente la partición de recuperación de fábrica |

Estas herramientas son el **punto de entrada de producción**: son los primeros programas que se ejecutan en una placa nueva o siempre que se necesite una recuperación. Funcionan junto con la aplicación de recuperación de fábrica documentada en [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md), que proporciona el flujo de trabajo de actualización con tarjeta SD en el dispositivo que estos scripts instalan inicialmente.

---

## Posición del módulo en la jerarquía de la aplicación de fábrica

Este módulo es un hijo hoja de la familia completa de módulos de la aplicación de fábrica para esta placa.

```mermaid
graph TD
    ROOT["esp32s3_zx3d50ce02s_usrc_4832_factory_app<br/>(principal)"]
    DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display<br/>driver i80 ST7796 + capa GFX"]
    INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input<br/>Botones, codificador, táctil"]
    RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery<br/>Menú de recuperación, actualización SD, gestión de OTA"]
    TOOLS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools<br/>Scripts de grabación en el host - ESTE MÓDULO"]

    ROOT --> DISPLAY
    ROOT --> INPUT
    ROOT --> RECOVERY
    ROOT --> TOOLS

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

Las herramientas de grabación son el **mecanismo de despliegue** de todo lo que generan los demás submódulos hermanos. Los binarios compilados de los submódulos de pantalla, de entrada y de recuperación se agrupan en `factory.bin` y se graban en el dispositivo mediante estos scripts.

---

## Estructura de archivos

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py        # Multi-mode flash: recovery / full / firmware-only
├── flash_factory.py    # Single-purpose: re-flash factory partition only
└── installer/          # Pre-built binaries (populated by build pipeline)
    ├── bootloader.bin
    ├── partitions.bin
    └── factory.bin
```

> **Directorio `installer/`**: Este directorio no se incluye en el repositorio. Lo genera el pipeline de compilación (see [esp32s3_zx3d50ce02s_usrc_4832_build.md](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)) antes de que se invoquen las herramientas de grabación.

---

## Mapa de la memoria flash

Los scripts escriben en direcciones fijas que deben coincidir con la tabla de particiones integrada en `partitions.bin`. La distribución está pensada para 8 MB de flash:

```mermaid
block-beta
  columns 1
  block:FLASH["ESP32-S3 Flash (8 MB total)"]
    A["0x0000 - 0x0FFF  (4 KB)  ROM / Reservado"]
    B["0x1000 - 0xBFFF  (44 KB)  Cargador de arranque secundario  ← bootloader.bin"]
    C["0xC000 - 0x1FFFF  (80 KB)  Tabla de particiones + Datos OTA  ← partitions.bin"]
    D["0x20000 - 0x65FFFF  (~6 MB)  app0 firmware principal  ← firmware.bin"]
    E["0x660000 - 0x76FFFF  (~1 MB)  Flash FS / LittleFS"]
    F["0x770000 - 0x7FFFFF  (~576 KB)  App de recuperación de fábrica  ← factory.bin  (offset detectado automáticamente)"]
  end
```

### Constantes de direcciones (`flash_all.py`)

| Constante | Valor | Destino |
|----------|-------|--------|
| `BOOTLOADER_OFFSET` | `0x1000` | Bootloader secundario |
| `PARTITIONS_OFFSET` | `0xC000` | Tabla de particiones (44 KB por encima del bootloader) |
| `APP0_OFFSET` | `0x20000` | Aplicación principal (slot OTA `app0`) |
| Desplazamiento de fábrica | Detectado automáticamente desde el CSV | Partición de recuperación de fábrica (predeterminado `0x7A0000` para 8 MB) |

El desplazamiento de la partición de fábrica **no está codificado de forma fija**: ambos scripts analizan el archivo `partitions*.csv` del proyecto en tiempo de ejecución para localizar la dirección correcta, lo que hace que las herramientas sean robustas ante cambios de diseño entre variantes de placa.

---

## Arquitectura de los scripts

### `flash_all.py` — Herramienta de grabación multimodo

#### Descomposición de funciones

```mermaid
graph TD
    MAIN["main()"]

    MAIN -->|"analizar argumentos"| AP["argparse\n--recovery / --full / --fw\n--port / --baud / --fw-file"]
    MAIN -->|"sin --port"| FP["find_esp32_port()\nAutodetección mediante\nserial.tools.list_ports"]
    MAIN -->|"--recovery o --full"| FFO["find_factory_offset()\nAnalizar partitions*.csv\npara el subtipo de fábrica"]
    MAIN -->|"validar cada binario"| CF["check_file(path, name)\nComprobar que existe + mostrar el tamaño"]
    MAIN -->|"ensamblar la lista de archivos"| FL["Crear la lista de\npares (offset, path)\nsegún el modo seleccionado"]
    MAIN -->|"ejecutar"| FLASH["flash(port, baud, files)\nInvocar esptool mediante subprocess"]

    FLASH -->|"éxito"| OK["Imprimir éxito + exit 0"]
    FLASH -->|"CalledProcessError"| ERR["Imprimir error + exit 1"]
    FLASH -->|"FileNotFoundError"| NOESP["esptool no está instalado\nimprimir indicación de pip install + exit"]

    style MAIN fill:#e8f4fd,stroke:#2196F3
    style FLASH fill:#e8f4fd,stroke:#2196F3
```

#### Flujo de decisión del modo de operación

```mermaid
flowchart TD
    START([Iniciar flash_all.py]) --> PARSE[Analizar los argumentos de CLI]
    PARSE --> PORT{¿--port\nespecificado?}
    PORT -->|No| AUTOPORT[find_esp32_port\ndetección automática USB-UART]
    PORT -->|Sí| USEPORT[Usar el puerto especificado]
    AUTOPORT --> PORTOK{¿Puerto encontrado?}
    PORTOK -->|No| EXIT1([exit 1 - No se detectó ningún puerto])
    PORTOK -->|Sí| USEPORT

    USEPORT --> MODE{¿Modo?}

    MODE -->|--recovery| RECOV["Cargar:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    MODE -->|--full| FULL["Cargar:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    MODE -->|--fw FILE| FW["Cargar:\nsolo firmware.bin"]

    RECOV --> OFFSET[find_factory_offset\nanalizar partitions*.csv]
    FULL --> OFFSET

    OFFSET --> CHECK[check_file cada binario]
    FW --> CHECK

    CHECK --> VALID{¿Existen\ntodos los archivos?}
    VALID -->|No| EXIT2([exit 1 - falta un archivo])
    VALID -->|Sí| FLASHCMD["flash()\nesptool write_flash\noffset binary ..."]

    FLASHCMD --> RESULT{esptool\n¿resultado?}
    RESULT -->|éxito| SUCCESS([Grabación correcta - exit 0])
    RESULT -->|error| EXIT3([exit 1 - la grabación ha fallado])
```

#### `flash()` — invocación de esptool

La función `flash()` construye y ejecuta el siguiente comando efectivo:

```sh
python -m esptool \
    --chip esp32 \
    --port <port> \
    --baud 460800 \
    --before default_reset \
    --after hard_reset \
    write_flash \
    <offset1> <binary1> [<offset2> <binary2> ...]
```

> **⚠️ Nota sobre el argumento de chip**: `flash_all.py` pasa `--chip esp32`. Para un destino ESP32-S3, `--chip esp32s3` es el valor estrictamente correcto. Las versiones modernas de `esptool` detectan el chip automáticamente con independencia de este indicador, pero se prefiere pasar `esp32s3` explícitamente por corrección estricta. `flash_factory.py` omite `--chip` por completo y se basa en la detección automática de esptool.

---

### `flash_factory.py` — herramienta de regrabación de la partición de fábrica

Un script más sencillo y de propósito único para restaurar únicamente la partición de recuperación de fábrica. Útil cuando la aplicación de recuperación está dañada o necesita actualizarse sin volver a aprovisionar todo el dispositivo.

#### Descomposición de funciones

```mermaid
graph TD
    MAIN2["main()"]

    MAIN2 -->|"analizar argumentos"| AP2["argparse\n--port / --bin / --baud / --offset"]
    MAIN2 -->|"validar binario"| CHECK2["os.path.isfile(args.bin)\ncomprobar installer/factory.bin"]
    MAIN2 -->|"sin --offset"| FFO2["find_factory_offset()\nBuscar varios patrones CSV"]
    MAIN2 -->|"sin --port"| FP2["find_esp32_port()\nAutodetectar puerto"]
    MAIN2 -->|"ejecutar"| CMD2["subprocess.run esptool\nwrite_flash offset factory.bin"]

    FFO2 --> PATTERNS["Patrones de búsqueda:\npartitions*.csv\nboards/*/partitions*.csv\nboards/*/*/partitions*.csv"]
    PATTERNS --> PARSE2["Analizar líneas CSV\nBuscar subtype == 'factory'\nDevolver cadena de offset"]

    style MAIN2 fill:#e8f4fd,stroke:#2196F3
```

#### Diferencias clave respecto a `flash_all.py`

| Característica | `flash_all.py` | `flash_factory.py` |
|---------|----------------|-------------------|
| **Modos** | `--recovery` / `--full` / `--fw` | Modo único (solo de fábrica) |
| **Bandera de chip** | `--chip esp32` (fijo) | Ninguno (esptool lo detecta automáticamente) |
| **Secuencia de reinicio** | `--before default_reset --after hard_reset` | No especificada (valores predeterminados de esptool) |
| **Desplazamiento manual** | Sin compatibilidad | Compatibilidad con la anulación de `--offset` |
| **Profundidad de búsqueda CSV** | glob de 2 niveles | glob de 3 niveles (búsqueda más amplia) |
| **Varios archivos** | Admite N pares de desplazamiento+binario | Solo un archivo |
| **Desplazamiento alternativo** | Devuelve `0x7A0000` | Devuelve `None` → termina con un error |

---

## Detección automática del puerto

Ambos scripts comparten la misma lógica de `find_esp32_port()` para detectar el puerto serie del dispositivo:

```mermaid
flowchart LR
    LIST["serial.tools.list_ports\n.comports()"] --> SCAN["Analizar la descripción\ny el fabricante de cada puerto"]
    SCAN --> MATCH{"¿Coincide con\nalguna palabra clave?"}

    MATCH -->|"CP210x"| RET[Devolver port.device]
    MATCH -->|"CH340"| RET
    MATCH -->|"CH910x"| RET
    MATCH -->|"FTDI"| RET
    MATCH -->|"USB Serial"| RET
    MATCH -->|"USB-SERIAL"| RET
    MATCH -->|Ninguna palabra clave coincide| FALLBACK["Devolver el primer\npuerto disponible"]
    FALLBACK --> NONE{¿Hay algún puerto\ndisponible?}
    NONE -->|No| NULL[Devolver None - salir con 1]
    NONE -->|Sí| RET
```

La lista de palabras clave cubre los chips puente USB a UART más comunes que se encuentran en las placas de desarrollo ESP32. La coincidencia no distingue mayúsculas y minúsculas y se aplica sobre la concatenación de `port.description` y `port.manufacturer`.

---

## Detección del offset de fábrica

Ambos scripts analizan las tablas de particiones CSV en tiempo de ejecución para determinar la dirección flash de la partición de fábrica. El formato CSV sigue el esquema estándar de tabla de particiones de ESP-IDF:

```csv
# Name,   Type, SubType,  Offset,   Size,    Flags
factory,   app,  factory, 0x7A0000, 0x60000,
```

El analizador omite las líneas de comentario (`#`) y las líneas en blanco, divide por comas y hace la coincidencia con `SubType == "factory"` (sin distinguir mayúsculas y minúsculas). Si no se encuentra ningún CSV, `flash_all.py` recurre a `0x7A0000` (el valor predeterminado para el diseño de flash de 8 MB). `flash_factory.py` no tiene valor alternativo y termina con un error, por lo que en ese caso hay que indicar `--offset` manualmente.

```mermaid
flowchart TD
    GLOB["glob(pattern)"] --> FILES["Iterar los archivos\nCSV coincidentes"]
    FILES --> READLINE["Leer cada línea"]
    READLINE --> SKIP{"Comentario '#'\no vacío?"}
    SKIP -->|Sí| READLINE
    SKIP -->|No| SPLIT["Dividir por coma\nparts[0..n]"]
    SPLIT --> MATCH3{"parts[2] ==\n'factory'?"}
    MATCH3 -->|No| READLINE
    MATCH3 -->|Sí| RETURN["Devolver parts[3]\n(cadena de desplazamiento)"]
    RETURN --> DONE([Desplazamiento encontrado])
    FILES -->|Agotado| DEFAULT["flash_all.py: return '0x7A0000'\nflash_factory.py: return None - exit"]
```

---

## Dependencias externas

```mermaid
graph LR
    SCRIPTS["flash_all.py\nflash_factory.py"]

    SCRIPTS -->|"pip install"| ESPTOOL["esptool\nUtilidad de grabación de Espressif"]
    SCRIPTS -->|"pip install"| PYSERIAL["pyserial\nserial.tools.list_ports"]
    SCRIPTS -->|"biblioteca estándar"| STDLIB["argparse · glob · os\nsys · subprocess · csv"]

    ESPTOOL -->|"USB-UART"| DEVICE["ESP32-S3\nDispositivo de destino"]
    SCRIPTS -->|"lee"| CSV["partitions*.csv\ndisposición de la tabla de particiones"]
    SCRIPTS -->|"lee"| INSTALLER["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
```

**Instalar los requisitos de ejecución:**

```sh
pip install esptool pyserial
```

Ambos paquetes deben estar disponibles en el entorno de Python que se utiliza para ejecutar los scripts. `esptool` se invoca como módulo de Python (`python -m esptool`) en lugar de como un comando de shell simple, lo que garantiza que siempre se utilice la versión del entorno virtual activo.

---

## Referencia de uso

### `flash_all.py`

```sh
# First-time board provisioning (recovery mode)
python flash_all.py --recovery

# Provisioning with an explicit port
python flash_all.py --recovery --port COM3           # Windows
python flash_all.py --recovery --port /dev/ttyUSB0   # Linux/macOS

# Full flash: recovery partitions + main firmware in one pass
python flash_all.py --full --fw path/to/firmware.bin
python flash_all.py --full --fw-file path/to/firmware.bin   # alternate flag

# Development: update main firmware only (leaves factory app intact)
python flash_all.py --fw path/to/firmware.bin

# Custom baud rate
python flash_all.py --recovery --port /dev/ttyUSB0 --baud 115200
```

### `flash_factory.py`

```sh
# Auto-detect port and offset from CSV
python flash_factory.py

# Specify port only
python flash_factory.py --port COM3

# Custom binary path
python flash_factory.py --port /dev/ttyUSB0 --bin my_factory.bin

# Manual offset override (skip CSV parsing)
python flash_factory.py --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

### Referencia de argumentos

**`flash_all.py`**

| Argumento | Predeterminado | Descripción |
|----------|---------|-------------|
| `--recovery` | — | Modo: grabar bootloader + particiones + factory |
| `--full` | — | Modo: grabar todo, incluido el firmware |
| `--fw FILE` / `--firmware FILE` | — | Modo: grabar el firmware solo en `app0` |
| `--fw-file FILE` | — | Ruta del binario de firmware (complemento de `--full`) |
| `--port` / `-p` | detección automática | Puerto serie |
| `--baud` | `460800` | Velocidad de baudios |

**`flash_factory.py`**

| Argumento | Predeterminado | Descripción |
|----------|---------|-------------|
| `--port` / `-p` | detección automática | Puerto serie |
| `--bin` / `-b` | `installer/factory.bin` | Ruta del binario de factory |
| `--baud` | `460800` | Velocidad de baudios |
| `--offset` / `-o` | detección automática desde CSV | Desplazamiento de flash para la partición factory |

---

## Flujo de aprovisionamiento completo

El siguiente diagrama de secuencia muestra cómo se integran las herramientas de grabación en la secuencia de aprovisionamiento de extremo a extremo para una placa nueva:

```mermaid
sequenceDiagram
    participant PC as PC de desarrollo
    participant TOOL as flash_all.py
    participant ESP as Dispositivo ESP32-S3
    participant FLASH as Memoria flash SPI

    Note over PC: El proceso de compilación genera:<br/>bootloader.bin, partitions.bin,<br/>factory.bin → installer/

    PC->>TOOL: python flash_all.py --recovery

    TOOL->>TOOL: find_esp32_port() - detección automática
    TOOL->>TOOL: find_factory_offset() - analizar CSV
    TOOL->>TOOL: check_file() × 3 - validar binarios

    TOOL->>ESP: esptool --before default_reset (entrar en modo de descarga)
    TOOL->>FLASH: escribir 0x1000 ← bootloader.bin
    TOOL->>FLASH: escribir 0xC000 ← partitions.bin
    TOOL->>FLASH: escribir 0x7A0000 ← factory.bin
    TOOL->>ESP: --after hard_reset (arranque en la aplicación de fábrica)

    ESP->>ESP: Arranque → se inicia la aplicación de recuperación de fábrica
    Note over ESP: Menú en pantalla disponible:<br/>Actualización por SD, selección de arranque OTA

    Note over PC: Más adelante: desplegar el firmware principal
    PC->>TOOL: python flash_all.py --fw firmware.bin
    TOOL->>FLASH: escribir 0x20000 ← firmware.bin
    TOOL->>ESP: hard_reset → arranca el firmware principal
```

## Patrón entre placas

Este módulo sigue un patrón idéntico al que se utiliza en todas las placas del proyecto. La misma estructura de dos scripts (`flash_all.py` + `flash_factory.py`) aparece en:

- [`factory_tools.md`](factory_tools.md) — abarca `esp32_2432s028r`, `esp32_3248s035c/r`, `esp32s3_4827s043c`, `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7`
- [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) — variante PiBot Pendant V1.0
- [`esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md`](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) — variante BZM TFT35 GT911

Las diferencias específicas de cada placa se limitan al diseño de particiones (CSV) y al desplazamiento resultante de la partición de fábrica; por lo demás, la lógica de los scripts es idéntica en todas las placas. Cualquier corrección o mejora del patrón de la herramienta de grabación debe aplicarse de forma coherente en todas las placas.

---

## Ver también

| Documento | Relación |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Módulo principal — descripción general completa de la aplicación de fábrica |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) | El binario de la aplicación de fábrica que instalan estos scripts |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Controlador de pantalla ST7796 i80 utilizado dentro de la aplicación de fábrica |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Entrada de botones, codificador y táctil utilizada dentro de la aplicación de fábrica |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Paquete de soporte de placa (BSP) — definiciones de pines del hardware e integración con LVGL |
| [`factory_tools.md`](factory_tools.md) | El mismo patrón de herramienta de grabación aplicado al resto de placas del proyecto |
