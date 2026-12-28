---
title: "Scripts de compilación de ESP32S3-8048S050C"
---

# Scripts de compilación de ESP32S3-8048S050C

## Introducción

El módulo `esp32s3_8048s050c_build_scripts` proporciona la automatización de compilación basada en Python para la placa **ESP32S3-8048S050C**: un panel de pantalla táctil capacitiva de 5 pulgadas y 800×480 controlado mediante una interfaz paralela RGB (controlador ST7262). Es una de las placas con pantalla más grande de la familia de mandos CNC y utiliza el mismo patrón de tres scripts compartido por todas las placas de `boards/`:

| Archivo | Propósito |
|---|---|
| `variants.py` | Declara todas las configuraciones compilables como diccionarios con nombre |
| `common.py` | Implementa el pipeline de compilación completo por el que pasa cada variante |
| `build_one.py` | Punto de entrada de la CLI: selecciona una única variante y la envía a `common.py` |

Este módulo opera sobre la **raíz del repositorio** (para el firmware de producción) y sobre `boards/esp32s3_8048s050c/Factory/` (para la imagen de recuperación de fábrica). Genera directorios de instalación autocontenidos que consume la cadena de herramientas de grabación.

---

## Arquitectura del módulo

```mermaid
graph TD
    CLI["build_one.py\n(punto de entrada CLI)"]
    VAR["variants.py\nVARIANTS / FACTORY_VARIANTS\nmake_variant_args()"]
    COM["common.py\nbuild_variant()\ncheck_variant()"]

    CLI -->|"importaciones"| VAR
    CLI -->|"importaciones"| COM
    COM -->|"lee el diccionario de configuración"| VAR

    subgraph "internos de common.py"
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        CFA["copy_factory_artifacts()"]
        CUI["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        LFA["_log_firmware_artifacts()"]
        GFM["generate_flash_map()"]
        SSR["_show_size_report()"]
    end

    BV --> GR
    BV --> RCB
    BV --> SSR
    BV --> CFA
    BV --> CUI
    BV --> PUK
    BV --> LFA
    BV --> GFM
    CV --> RCB
```

---

## Estructura de directorios

```
boards/esp32s3_8048s050c/
├── build_scripts/              ← this module
│   ├── build_one.py
│   ├── common.py
│   └── variants.py
│
├── Factory/                    ← see esp32s3_8048s050c_factory.md
│   ├── build/                  (factory build artefacts, git-ignored)
│   └── installer/
│       └── ESP3D-FACTORY_16MB/ (bootloader, partition table, factory .bin)
│
├── components/bsp/             ← see esp32s3_8048s050c_bsp.md
├── partitions_16mb.csv         (partition table referenced during resource gen)
└── resources/                  (optional board-specific UI overrides)

build/                          ← repo-root build tree (git-ignored)
└── esp32s3_8048s050c_<variant>/

installer/                      ← release artefacts (git-ignored)
└── ESP32S3_8048S050C_16MB_<radio>_<fw>/
    ├── bootloader_16MB.bin     (from factory)
    ├── partitions_16MB.bin     (from factory)
    ├── factory_16MB.bin        (from factory)
    ├── <firmware>.bin          (from main build)
    ├── ui_resources_<v>.bin    (from generate_resources)
    ├── ui_resources_kit/       (standalone user-customisation kit)
    ├── flash_map.json          (from flash_mgr)
    └── installer_history.log
```

---

## Referencia de componentes

### `variants.py` — Definiciones de variantes de compilación

#### `make_variant_args(*on_flags) → list[str]`

La función de fábrica para las listas de argumentos de CMake. Empieza poniendo **todas** las opciones de CMake conocidas en `OFF` (mediante `DEFAULT_OFF_CMAKE_ARGS`, construido a partir de `ROOT_CMAKE_OPTIONS`) y después vuelve a habilitar de forma selectiva solo las banderas que se pasan como argumentos.

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Este enfoque de «lista blanca» garantiza que los valores obsoletos de la caché procedentes de una compilación anterior de otra placa u otra configuración no puedan filtrarse nunca en la compilación actual.

#### `ROOT_CMAKE_OPTIONS`

La lista exhaustiva de las opciones booleanas de CMake, mutuamente excluyentes y aditivas, que `make_variant_args` restablece. Se corresponden directamente con las declaraciones `OPTION()` del `CMakeLists.txt` de nivel superior del proyecto.

| Categoría | Opciones |
|---|---|
| **Selección de placa** | `ESP32S3_8048S050C`, `ESP32S3_8048S043C`, `ESP32S3_8048S070C`, `ESP32S3_4827S043C`, `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (todas las placas) |
| **Memoria flash** | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| **PSRAM** | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| **Destino de firmware** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_NONE` |
| **Transporte** | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| **Servicios** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `UPDATE_SERVICE`, `NOTIFICATIONS_SERVICE`, `CAMERA_SERVICE` |
| **Web / autenticación** | `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBUI_SERVER`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION` |

#### `VARIANTS` — Firmware de producción

| Clave | Placa | Memoria | Radio | Firmware CNC | Notas |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | ESP32S3_8048S050C | 16 MB | WiFi | FluidNC | Cliente de socket, mDNS, Lua |
| `16mb_serial_fluidnc` | ESP32S3_8048S050C | 16 MB | Serie | FluidNC | Mínima, sin red |
| `16mb_serial_grbl` | ESP32S3_8048S050C | 16 MB | Serie | GRBL | Mínima, sin red |
| `16mb_wifi_grblhal` | ESP32S3_8048S050C | 16 MB | WiFi | grblHAL | Cliente de socket, mDNS, Lua |

Todas las variantes de producción comparten:
- `cwd` = `REPO_ROOT` (CMakeLists.txt del firmware principal)
- `build_dir` = `<repo_root>/build/esp32s3_8048s050c_<variant_key>/`

#### `FACTORY_VARIANTS` — Firmware de recuperación

| Clave | Memoria | `cwd` | Directorio de compilación |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s050c/Factory/` | `Factory/build/factory_16mb/` |

Las banderas de CMake de la variante de fábrica son mínimas: solo se define el tamaño de la memoria, sin banderas de selección de placa ni de servicios. El propio `CMakeLists.txt` de la aplicación de fábrica se encarga de todo lo demás. Consulte [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md).

---

### `common.py` — Pipeline de compilación

#### Constantes de placa

```python
SCRIPT_DIR  = <build_scripts/ dir>
BOARD_ROOT  = boards/esp32s3_8048s050c/
REPO_ROOT   = <repository root>
IDF_PATH    = os.environ.get("IDF_PATH", r"C:\Users\luc\esp\v5.4.3\esp-idf")
RESOLUTION  = "res_800_480"          # must match board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"
```

`RESOLUTION` está fijado a `"res_800_480"` (800 × 480 píxeles) y se pasa a `generate_resources.py` para seleccionar los tamaños correctos de iconos y fuentes para esta pantalla. Si `board_config.cmake` llegara a cambiar `RESOLUTION_SCREEN`, esta constante debe actualizarse para que coincida.

#### `build_variant(config) → int`

El punto de entrada principal de la compilación. Devuelve `0` en caso de éxito y un valor distinto de cero en caso de error.

```mermaid
flowchart TD
    A([build_variant llamado]) --> B{¿bandera --clean?}
    B -->|Sí| C[clean_build_dir\nbuild_dir + installer_dir]
    C --> Z([devolver 0])
    B -->|No| D[prepare_build_dir\ntag .idf_target marker]
    D --> E[generate_resources\nui_resources .bin + offsets header]
    E --> F{¿recursos correctos?}
    F -->|No| FAIL1([devolver un valor distinto de cero])
    F -->|Sí| G[run_cmake_build\nidf.py build]
    G --> H{¿Compilación correcta?}
    H -->|No| FAIL2([devolver un valor distinto de cero])
    H -->|Sí| I[_show_size_report]
    I --> J{¿cwd == REPO_ROOT?}
    J -->|Sin paso de factory| OK([return 0])
    J -->|Sí| K[copy_factory_artifacts\nbootloader + partitions + factory.bin]
    K --> L{¿Artefactos correctos?}
    L -->|No| FAIL3([return 1])
    L -->|Sí| M[verificar el bootloader en el instalador]
    M --> N[_copy_ui_resources_bin]
    N --> O[_package_user_resources_kit]
    O --> P[_log_firmware_artifacts]
    P --> Q[generate_flash_map]
    Q --> OK2([return 0])
```

#### `check_variant(config) → int`

Ejecuta `idf.py reconfigure` sin compilar. Se utiliza para validar de forma rápida la configuración de CMake (conflictos de flags, dependencias que faltan). La opción `--check` de `build_one.py` redirige aquí.

#### `build_config_name(cmake_args) → str`

Obtiene el nombre del subdirectorio del instalador a partir de las opciones de CMake. Formato:

```
ESP32S3_8048S050C_<MEMORY><_radio>_<firmware>
```

Ejemplos:
- `ESP32S3_8048S050C_16MB_wifi_fluidnc`
- `ESP32S3_8048S050C_16MB_serial_grbl`

#### `resource_variant_string(cmake_args) → str | None`

Deriva la cadena `--variant` para `generate_resources.py`. Formato:

```
<mem>mb_<transport>_<fw>
```

Ejemplos: `16mb_wifi_fluidnc`, `16mb_serial_grbl`. Devuelve `None` para combinaciones no reconocidas, lo que omite de forma silenciosa la generación de recursos y el empaquetado del kit.

#### `generate_resources(cmake_args, build_dir) → int`

Llama a `tools/build_scripts/generate_resources.py` (consulte [tools_build_scripts.md](tools_build_scripts.md)) para producir:
- `ui_resources_<variant>.bin` — la imagen de la partición
- `esp3d_ui_offsets.h` — la cabecera de desplazamientos de símbolos incluida por el firmware

Si existe un directorio `boards/esp32s3_8048s050c/resources/`, se pasa como `--board-resources` para inyectar iconos/fuentes específicos de la placa antes de los valores predeterminados compartidos. Consulte la [guía de desarrollo de ui_resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

#### `copy_factory_artifacts(cmake_args) → int`

Copia los tres artefactos de fábrica desde `Factory/installer/ESP3D-FACTORY_16MB/` en el directorio de salida del instalador:

| Archivo | Descripción |
|---|---|
| `bootloader_16MB.bin` | Bootloader personalizado (puede incluir hooks de fábrica) |
| `partitions_16MB.bin` | Binario de la tabla de particiones |
| `factory_16MB.bin` | Aplicación de prueba de fábrica + recuperación OTA |

Si los artefactos de fábrica están ausentes o incompletos (directorio vacío de una compilación previa fallida), se llama a `_build_missing_factory()` para desencadenar automáticamente una compilación de fábrica antes de continuar.

`_factory_artifacts_complete()` protege contra el caso límite en el que el `file(MAKE_DIRECTORY)` de cmake en el momento de la configuración crea un directorio vacío, que de otro modo parecería presente pero produciría una imagen de grabación defectuosa.

#### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Escribe un archivo de marcador `.idf_target` que contiene `"esp32s3"` en el directorio de compilación. En llamadas posteriores el marcador se vuelve a leer y se compara; si el destino ha cambiado (p. ej. la misma ruta `build/` se reutilizó para una compilación de ESP32-C3), el directorio se borra automáticamente antes de continuar.

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Invoca a `tools/build_scripts/package_user_resources_kit.py` (consulte [tools_build_scripts.md](tools_build_scripts.md)) para ensamblar una carpeta `ui_resources_kit/` autónoma dentro del directorio del instalador. Los usuarios finales pueden usar este kit para personalizar iconos y fuentes sin clonar el repositorio.

#### `_get_jobs_env_value() → str | None`

Analiza un argumento opcional `--jobs=N` reenviado por `build_mgr.py`. Como `idf.py` no tiene una opción de CLI `-j`, el valor se inyecta mediante la variable de entorno `CMAKE_BUILD_PARALLEL_LEVEL`, que el paso subyacente `cmake --build` respeta independientemente del generador de CMake.

---

### `build_one.py` — Punto de entrada de la CLI

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Options:
  --clean   Wipe build_dir and installer_dir, then exit (no build)
  --check   Run CMake reconfigure only (no compile)

Available variants (FACTORY_VARIANTS + VARIANTS):
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

`build_one.py` combina `FACTORY_VARIANTS` y `VARIANTS` en un único diccionario de búsqueda para que ambas categorías sean accesibles desde el mismo comando.

---

## Pipeline de compilación — Flujo de datos

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant BO as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Sistema de archivos

    Dev->>BO: python build_one.py 16mb_wifi_fluidnc
    BO->>CM: build_variant(config)
    CM->>FS: prepare_build_dir() - escribir el marcador .idf_target
    CM->>GR: generate_resources(cmake_args, build_dir)
    GR-->>FS: escribir ui_resources_16mb_wifi_fluidnc.bin
    GR-->>FS: escribir esp3d_ui_offsets.h
    CM->>IDF: idf.py -B build_dir [cmake flags] build
    IDF-->>FS: escribir el firmware .bin, .elf, .map
    CM->>IDF: idf.py size  (informe de tamaño)
    CM->>FS: copiar Factory/installer/ESP3D-FACTORY_16MB/ → installer/
    CM->>FS: copiar ui_resources_*.bin → installer/
    CM->>CM: _package_user_resources_kit()
    CM-->>FS: escribir installer/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts()
    CM-->>FS: añadir installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>FS: escribir installer/flash_map.json
    CM-->>BO: return 0
    BO-->>Dev: exit 0
```

## a14 Cambios en la compilación

- El nombre del directorio del instalador procede de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (trailer de compilación, see [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `16mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (see [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Detalles de la configuración de variantes

### Variantes WiFi (`16mb_wifi_fluidnc`, `16mb_wifi_grblhal`)

```mermaid
graph LR
    subgraph "Opciones activadas"
        B[ESP32S3_8048S050C]
        C[MEMORY_16_MB]
        D[TARGET_FW_FLUIDNC\no GRBLHAL]
        E[SERIAL_SERVICE]
        F[WIFI_SERVICE]
        G[TFT_UI_SERVICE]
        H[TFT_TOUCH_SERVICE]
        I[MDNS_SERVICE]
        J[SOCKET_CLIENT_SERVICE]
        K[UPDATE_SERVICE]
        L[LUA_INTERPRETER_SERVICE]
    end
```

Las variantes WiFi usan `SOCKET_CLIENT_SERVICE` (socket TCP hacia el controlador CNC) en lugar de `WEBUI_SERVER`. Este es el modelo de producto "WiFi CNC" descrito en la arquitectura del proyecto: el WiFi está reservado para el enlace de transporte del CNC. `SSDP_SERVICE` y `WEBUI_SERVER` **no** están activados (entran en conflicto con `SOCKET_CLIENT_SERVICE` según `cmake/sanity_check.cmake`). Consulte [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Variantes serie (`16mb_serial_fluidnc`, `16mb_serial_grbl`)

Huella mínima: solo están activados `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` y `UPDATE_SERVICE`. Ninguna pila de red se inicializa, lo que maximiza la DRAM disponible para la interfaz y el host GCode. Tampoco hay motor Lua.

---

## Requisitos del entorno

| Requisito | Notas |
|---|---|
| **Python ≥ 3.8** | `subprocess`, f-strings, `os.path` |
| **ESP-IDF v5.4.3** | Ruta obtenida de la variable de entorno `IDF_PATH`; el valor predeterminado alternativo es una ruta de Windows |
| **`IDF_TARGET`** | Los scripts lo establecen en `esp32s3` automáticamente; no lo sobrescriba |
| **`CMAKE_BUILD_PARALLEL_LEVEL`** | Opcional; se transmite desde `--jobs=N` |

---

## Directorio de salida del instalador

Tras una compilación correcta de una variante de producción, el directorio del instalador contiene todo lo necesario para grabar el firmware en un dispositivo desde cero:

```
installer/ESP32S3_8048S050C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin          ← factory bootloader (custom hooks)
├── partitions_16MB.bin          ← partition table
├── factory_16MB.bin             ← factory recovery / test app
├── ESP32S3_8048S050C_16MB_wifi_fluidnc.bin   ← main firmware
├── ui_resources_16mb_wifi_fluidnc.bin         ← UI assets partition
├── ui_resources_kit/            ← standalone customisation kit
│   ├── README.md
│   ├── build_ui_resources_from_manifest.py
│   ├── ui_resources_manifest_*.json
│   └── sources/                 (PNG images, font files)
├── flash_map.json               ← address map for flash_mgr
└── installer_history.log        ← timestamped build audit trail
```

### Formato de `installer_history.log`

```
[2026-08-19 14:23:05] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  factory_16MB.bin

[2026-08-19 14:25:41] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_8048S050C_16MB_wifi_fluidnc.bin
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## Relación con los scripts de compilación de otras placas

Todos los módulos de scripts de compilación de placas siguen el mismo patrón de tres archivos. Los scripts de ESP32S3-8048S050C son los más parecidos a los de sus placas hermanas con panel RGB:

| Módulo | Pantalla | Resolución | Diferencia clave |
|---|---|---|---|
| [esp32s3_8048s043c_build_scripts.md](esp32s3_8048s043c_build_scripts.md) | 4.3" RGB | 800×480 | Pantalla más pequeña, el resto del pipeline idéntico |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 7" RGB | 800×480 | Pantalla más grande, pipeline idéntico |
| [esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md) | 7" RGB | 800×480 | Proveedor alternativo de paneles de 7" |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 2.8" SPI | 320×240 | Pantalla SPI, ILI9341, herramientas Factory adicionales |

Todos estos módulos llaman a las mismas herramientas compartidas en [tools_build_scripts.md](tools_build_scripts.md) (`generate_resources.py`, `package_user_resources_kit.py`) y al mismo `flash_mgr.py`.

---

## Uso

### Compilar una única variante

```bash
# From the board's build_scripts directory
cd boards/esp32s3_8048s050c/build_scripts

# Production variants
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py 16mb_wifi_grblhal

# Factory recovery image
python build_one.py factory_16mb

# Clean artefacts for a variant (does not rebuild)
python build_one.py 16mb_wifi_fluidnc --clean

# Validate CMake configuration only (no compile)
python build_one.py 16mb_wifi_fluidnc --check

# Force full rebuild from scratch
python build_one.py 16mb_wifi_fluidnc --clean && python build_one.py 16mb_wifi_fluidnc
```

### Compilar todas las variantes (mediante el gestor de compilación)

El script `tools/build_scripts/build_mgr.py` (consulte [tools_build_scripts.md](tools_build_scripts.md)) orquesta las compilaciones multiplaca y multivariante y llama a `build_one.py` para cada entrada. Reenvía `--jobs=N` para la compilación paralela.

### Anular la ruta de IDF

```bash
# Linux / macOS
export IDF_PATH=/home/user/esp/v5.4.3/esp-idf
python build_one.py 16mb_wifi_fluidnc

# Windows (PowerShell)
$env:IDF_PATH = "C:\Users\user\esp\v5.4.3\esp-idf"
python build_one.py 16mb_wifi_fluidnc
```

---

## Añadir una nueva variante

1. Abra `variants.py`.
2. Llame a `make_variant_args(...)` con las banderas requeridas y añada una entrada a `VARIANTS`:

```python
"16mb_bt_ble_grblhal": {
    "name": "16mb_bt_ble_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048S050C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_BLE_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048s050c_16mb_bt_ble_grblhal"),
},
```

3. Compruebe que la nueva clave de variante sea reconocida por `resource_variant_string()` en `common.py`; añada allí un mapeo de transporte si es necesario.
4. Verifique la compatibilidad de las restricciones de compilación con `cmake/sanity_check.cmake` antes de activar combinaciones de servicios (p. ej., BT y WiFi no pueden coexistir; `SOCKET_CLIENT_SERVICE` excluye `WEBUI_SERVER`). Consulte [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Documentación relacionada

- **Capa BSP**: [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) — `board_init()`, volcado de LVGL, controlador táctil, vsync, protección de acceso a SD
- **Aplicación de fábrica**: [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md) — hooks del bootloader, recuperación OTA, menú de actualización por SD
- **Herramientas compartidas**: [tools_build_scripts.md](tools_build_scripts.md) — `generate_resources.py`, `build_mgr.py`, `package_user_resources_kit.py`
- **Recursos de la UI**: [ui_resources_development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — formato de partición, anulaciónes específicas de placa, actualización con tarjeta SD
- **Matriz de características**: [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — modelo de uso de WiFi/CNC, exclusiones de servicios
- **Restricciones de memoria**: [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — presupuestos de heap por configuración de transporte
- **Arquitectura de pantalla**: [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — panel paralelo RGB, especificidades del ST7262
