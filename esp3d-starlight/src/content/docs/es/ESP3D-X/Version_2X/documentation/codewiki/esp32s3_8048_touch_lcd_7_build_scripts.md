---
title: "esp32s3_8048_touch_lcd_7_build_scripts"
---

# esp32s3_8048_touch_lcd_7_build_scripts

Scripts de automatización de compilación para la placa **ESP32-S3 8048 Touch LCD 7**. Este módulo es el único punto de entrada para generar artefactos de firmware grabables para esta placa: configura las banderas de funciones de CMake, genera la partición de recursos de la interfaz de usuario, invoca a ESP-IDF, copia los artefactos de bootloader de fábrica y ensambla el directorio final del instalador, todo desde un único comando de Python.

---

## Descripción general del módulo

```
boards/esp32s3_8048_touch_lcd_7/build_scripts/
├── variants.py     # Variant definitions: cmake flags, build/output paths
├── common.py       # Build orchestration, helper functions
└── build_one.py    # CLI entry point — build or check a single variant by name
```

Este módulo es uno de los muchos módulos de scripts de compilación de placas que siguen el mismo patrón en el repositorio. Sus módulos hermanos (`esp32s3_8048s043c_build_scripts`, `esp32s3_8048s050c_build_scripts`, etc.) siguen exactamente el mismo diseño de tres archivos. El módulo de nivel superior [`tools_build_scripts`](Build_and_Development_Tools.md) (`tools/build_scripts/build_mgr.py`) orquesta todas las placas juntas al compilar toda la matriz de firmware.

---

## Arquitectura

### Diagrama de componentes

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7_build_scripts
        V[variants.py\nmake_variant_args\nVARIANTS / FACTORY_VARIANTS]
        C[common.py\nbuild_variant\ncheck_variant\n+ helpers]
        BO[build_one.py\nmain]
    end

    BO -->|importaciones| V
    BO -->|importaciones| C
    C  -->|importaciones| V

    subgraph External_Tools
        BMgr[tools/build_scripts/build_mgr.py]
        GR[tools/build_scripts/generate_resources.py]
        PK[tools/build_scripts/package_user_resources_kit.py]
        FM[tools/flash_scripts/flash_mgr.py]
        IDF[idf.py - ESP-IDF v5.x]
    end

    BMgr -->|subprocess: build_one.py| BO
    C    -->|subprocess| GR
    C    -->|subprocess| PK
    C    -->|subprocess| FM
    C    -->|subprocess| IDF

    subgraph Inputs
        BCMAKE[board_config.cmake\npartitions_8mb.csv]
        FINSTALLER[Factory/installer/\nESP3D-FACTORY_8MB/]
        BRESOURCES[boards/esp32s3_8048_touch_lcd_7/\nresources/ - opcional]
    end

    V -->|rutas| BCMAKE
    C -->|lee| FINSTALLER
    C -->|lee| BRESOURCES

    subgraph Outputs
        BUILDDIR[build/esp32s3_8048_touch_lcd_7_variant/\nfirmware.bin + .elf]
        INSTALLER[installer/CONFIG_NAME/\n  bootloader_8MB.bin\n  partitions_8MB.bin\n  firmware.bin\n  ui_resources_8MB_x.bin\n  flash_map.json\n  installer_history.log\n  ui_resources_kit/]
    end

    C --> BUILDDIR
    C --> INSTALLER
```

### Canal de compilación (`build_variant`)

```mermaid
flowchart TD
    START([se llamó a build_variant]) --> CLEAN{¿bandera --clean?}
    CLEAN -->|sí| WIPE[rm build_dir\nrm installer_dir]
    WIPE --> EXIT0([return 0])

    CLEAN -->|no| PREP[prepare_build_dir\ncrear + escribir el marcador .idf_target]
    PREP --> GENRES[generate_resources\nui_resources_8MB_x.bin\nesp3d_ui_offsets.h\nesp3d_theme_palettes.h]
    GENRES -->|fallo| FAILRES([FAILED])
    GENRES -->|éxito| BUILD[run_cmake_build\nidf.py -B build_dir build]
    BUILD -->|fallo| FAILBUILD([FALLIDO])
    BUILD -->|éxito| SIZE[_show_size_report\nidf.py size]

    SIZE --> FACTCHECK{¿cwd == REPO_ROOT?\n¿variante de firmware?}
    FACTCHECK -->|no - compilación de fábrica| DONE([OK])

    FACTCHECK -->|sí - compilación de firmware| COPYF[copy_factory_artifacts\nbootloader + particiones\ndesde Factory/installer/]
    COPYF -->|faltante - recompilación automática| AUTOBUILD[_build_missing_factory\ncompilar factory_8mb primero]
    AUTOBUILD --> COPYF
    COPYF -->|fallo| FAILFACT([FALLIDO])
    COPYF -->|éxito| COPYUI[_copy_ui_resources_bin\nui_resources_8MB_x.bin to installer/]
    COPYUI --> KITPKG[_package_user_resources_kit\nassemble standalone SD-update kit]
    KITPKG --> LOG[_log_firmware_artifacts\ninstaller_history.log]
    LOG --> FMAP[generate_flash_map\nflash_map.json via flash_mgr.py]
    FMAP --> DONE2([OK])
```

---

## Archivos

### `variants.py` — Definiciones de variantes

Declara todas las configuraciones compilables de esta placa. Se exportan dos diccionarios:

- **`VARIANTS`** — variantes de firmware normales (grabadas en la partición principal de la aplicación)
- **`FACTORY_VARIANTS`** — variantes de firmware de prueba de fábrica (proyecto ESP-IDF independiente bajo `Factory/`)

#### `make_variant_args(*on_flags)`

Es la utilidad principal que construye una lista de argumentos de CMake. Empieza desactivando **todas** las opciones de CMake conocidas (`OFF`) (usando `ROOT_CMAKE_OPTIONS`) y después activa solo las banderas pasadas como argumentos. Este patrón de "denegar todo, lista de permitidos" garantiza que los valores obsoletos de la caché de CMake de una compilación anterior no se filtren en la nueva configuración.

```python
# Internally builds DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPT1=OFF", "-D", "OPT2=OFF", ...]
# Then for each on_flag: extends with ["-D", "FLAG=ON"]
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

#### Constantes de ruta

| Constante | Valor resuelto |
|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048_touch_lcd_7/build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_8048_touch_lcd_7/` |
| `REPO_ROOT` | Raíz del repositorio |
| `FACTORY_DIR` | `boards/esp32s3_8048_touch_lcd_7/Factory/` |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<FACTORY_DIR>/build/` |

#### Variantes definidas

##### Variantes de firmware (`VARIANTS`)

| Clave | Memoria flash | Transporte CNC | Destino de firmware | Funciones adicionales |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (cliente de socket TCP) | FluidNC | MDNS, intérprete de Lua |
| `8mb_serial_fluidnc` | 8 MB | UART serie | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | UART serie | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | WiFi (cliente de socket TCP) | grblHAL | MDNS |

Todas las variantes de firmware incluyen: `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`.

> **Restricción de WiFi + socket-client:** Cuando `SOCKET_CLIENT_SERVICE=ON`, `cmake/sanity_check.cmake` prohíbe que `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` y `WS_CLIENT_SERVICE` estén activados simultáneamente. Consulte [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para ver la matriz completa de compatibilidad.

##### Variantes de fábrica (`FACTORY_VARIANTS`)

| Clave | Memoria flash | Propósito |
|---|---|---|
| `factory_8mb` | 8 MB | Prueba de fábrica + firmware de restauración OTA |

La variante de fábrica usa `FACTORY_DIR` como su directorio de trabajo (un proyecto ESP-IDF independiente). Sus salidas se generan en `Factory/installer/ESP3D-FACTORY_8MB/` y se copian automáticamente en el directorio de instalador de cada firmware normal durante `build_variant`. Consulte [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) para más detalles sobre la aplicación de fábrica en sí.

#### Categorías de opciones de CMake (`ROOT_CMAKE_OPTIONS`)

Todas las opciones enumeradas aquí se fuerzan a `OFF` salvo que se activen explícitamente en la definición de una variante:

| Categoría | Opciones |
|---|---|
| Selección de placa | `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1` y los 14 destinos de placa restantes |
| Memoria flash | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Destino de firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_MARLIN`, `TARGET_FW_NONE` |
| Transportes | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| UI / hardware | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `CAMERA_SERVICE` |
| Servicios de red | `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| Varios | `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION`, `LUA_INTERPRETER_SERVICE`, `TIME_SERVICE`, `NOTIFICATIONS_SERVICE`, `UPDATE_SERVICE`, `USE_FAT_INSTEAD_OF_LITTLEFS` |

---

### `common.py` — Orquestación de la compilación

Contiene toda la lógica de compilación reutilizable. Las dos funciones públicas principales son `build_variant` y `check_variant`; todo lo demás es un ayudante interno.

#### `build_variant(config)`

Canal de compilación completo para un único diccionario de configuración de variante.

**Estructura del diccionario de configuración:**

| Clave | Tipo | Descripción |
|---|---|---|
| `name` | `str` | Nombre de variante legible por humanos que se usa en la salida de registro |
| `cmake` | `list[str]` | Argumentos de CMake generados por `make_variant_args()` |
| `cwd` | `str` | Directorio de trabajo para `idf.py`: `REPO_ROOT` para el firmware, `FACTORY_DIR` para la fábrica |
| `build_dir` | `str` | Directorio de salida dedicado para los artefactos compilados |

**Pasos ejecutados en orden:**

1. **Modo `--clean`** — Borra `build_dir`, cualquier artefacto obsoleto de cmake del directorio padre (`CMakeCache.txt`) e `installer_dir`. Devuelve de inmediato con código de salida 0.

2. **`prepare_build_dir`** — Crea `build_dir` y escribe un archivo marcador `.idf_target` (`esp32s3`). Si el directorio contenía antes una compilación para un destino IDF distinto, se vacía por completo primero para evitar la contaminación entre destinos.

3. **`generate_resources`** — Invoca a `tools/build_scripts/generate_resources.py` para producir el binario de partición `ui_resources_*.bin`, `esp3d_ui_offsets.h`, `esp3d_theme_palettes.h` y `esp3d_lang_packs.h`. La cadena de variante (p. ej. `8mb_wifi_fluidnc`) y el CSV de particiones (`partitions_8mb.csv`) se derivan automáticamente de las opciones de cmake. Las sustituciones de UI específicas de la placa procedentes de `boards/esp32s3_8048_touch_lcd_7/resources/` se pasan cuando ese directorio existe.

4. **`run_cmake_build`** — Ejecuta `idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build` con `IDF_TARGET=esp32s3`. En modo de producción (sin la opción `--dev`) todas las herramientas de desarrollo se desactivan mediante `PROD_BUILD=ON`. Opcionalmente establece `CMAKE_BUILD_PARALLEL_LEVEL` a partir de un argumento `--jobs=N` reenviado por `build_mgr.py`.

5. **`_show_size_report`** — Ejecuta `idf.py size` para obtener un desglose de memoria legible por humanos tras una compilación correcta.

6. **Artefactos de fábrica** (solo en variantes de firmware, cuando `cwd == REPO_ROOT`):
   - `copy_factory_artifacts` copia `bootloader_8MB.bin`, la tabla de particiones y los binarios de la aplicación de fábrica desde `Factory/installer/ESP3D-FACTORY_8MB/` al directorio del instalador.
   - `_factory_artifacts_complete` verifica que el directorio de origen exista **y** contenga un archivo `bootloader_*.bin`; un directorio vacío (creado en la fase de configuración de cmake por `file(MAKE_DIRECTORY)`) se considera incompleto.
   - Si los artefactos están ausentes, `_build_missing_factory` compila automáticamente la variante `factory_8mb` antes de reintentar la copia.

7. **`_copy_ui_resources_bin`** — Copia el `ui_resources_*.bin` generado en el paso 3 desde `build_dir` al directorio del instalador.

8. **`_package_user_resources_kit`** — Llama a `tools/build_scripts/package_user_resources_kit.py` para ensamblar un kit independiente en `installer/<config>/ui_resources_kit/`. Este kit autónomo permite a los usuarios finales personalizar imágenes, fuentes y colores del tema mediante la tarjeta SD sin necesidad de clonar el repositorio completo. Consulte [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

9. **`_log_firmware_artifacts`** — Añade un registro con marca de tiempo a `installer_history.log`, etiquetando cada archivo como `FACTORY` (del build de fábrica) o `FIRMWARE` (de este build).

10. **`generate_flash_map`** — Llama a `tools/flash_scripts/flash_mgr.py --generate` para producir `flash_map.json` a partir de `flash_params.json`, y así proporciona a la herramienta de grabación un mapa de direcciones completo para el directorio del instalador.

#### `check_variant(config)`

Valida una configuración sin compilar. Ejecuta únicamente `idf.py reconfigure` (fase de configuración de cmake + `cmake/sanity_check.cmake`). Se usa en los comandos `build_mgr.py --check_*` para validar rápidamente la matriz completa de variantes sin esperar a una compilación.

#### Ayudantes internos principales

| Función | Propósito |
|---|---|
| `parse_cmake_flags(cmake_args)` | Convierte `["-D", "KEY=VAL", ...]` en un diccionario `{KEY: VAL}` para su inspección programática |
| `build_config_name(cmake_args)` | Deriva el nombre del subdirectorio del instalador a partir de las opciones, p. ej. `ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Deriva la cadena de `generate_resources.py --variant`, p. ej. `8mb_wifi_fluidnc`; devuelve `None` para combinaciones no reconocidas |
| `installer_dir_for(config)` | Devuelve la ruta absoluta `installer/<subdir>` (la fórmula difiere entre variantes de fábrica y de firmware) |
| `_factory_artifacts_complete(source_dir)` | Devuelve `True` solo cuando `source_dir` existe y contiene un archivo `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Relaciona `source_dir` con una variante de fábrica por la ruta del instalador y llama a `build_variant` sobre ella |
| `prepare_build_dir(build_dir)` | Crea el directorio y escribe el marcador `.idf_target`; vacía el directorio si el destino no coincide |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Ejecuta `idf.py build` con `IDF_TARGET=esp32s3` y `CMAKE_BUILD_PARALLEL_LEVEL` opcional |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Ejecuta `idf.py reconfigure` con `IDF_TARGET=esp32s3` |
| `generate_resources(cmake_args, build_dir)` | Construye y ejecuta el subproceso `generate_resources.py` |
| `_package_user_resources_kit(...)` | Construye y ejecuta el subproceso `package_user_resources_kit.py` |
| `generate_flash_map(config)` | Construye y ejecuta el subproceso `flash_mgr.py --generate` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` con un mensaje de registro |
| `_show_size_report(build_dir, cwd)` | Ejecuta `idf.py size` |
| `_log_firmware_artifacts(...)` | Añade al final la lista de archivos etiquetada `FACTORY`/`FIRMWARE` en `installer_history.log` |
| `_copy_ui_resources_bin(...)` | Copia `ui_resources_*.bin` del build al directorio del instalador |
| `_get_jobs_env_value()` | Analiza `--jobs=N` desde `sys.argv` para `CMAKE_BUILD_PARALLEL_LEVEL` |

**Constantes específicas de la placa:**

```python
RESOLUTION = "res_800_480"       # Must match RESOLUTION_SCREEN in board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"  # Used for .idf_target marker and IDF_TARGET env var
```

---

### `build_one.py` — Punto de entrada de la CLI

Un envoltorio mínimo de CLI para uso directo del desarrollador, que importa de `variants.py` y `common.py`.

#### `main()`

```
Usage: python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]

Arguments:
  variant_name    Key from VARIANTS or FACTORY_VARIANTS in variants.py
  --clean         Wipe build + installer directories, do not rebuild
  --check         Run cmake reconfigure only, no compilation
  --dev           Keep dev tools enabled (no PROD_BUILD=ON)
  --jobs=N        Parallel compile jobs forwarded to cmake/ninja

No positional argument: prints all available variant names and exits.
```

`build_one.py` combina tanto `FACTORY_VARIANTS` como `VARIANTS` en un único espacio de nombres, de modo que cualquier clave de variante pueda dirigirse por nombre independientemente del tipo.

---

## Cambios en la compilación de a14

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo usa.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaje con la variante con o sin registros (final de compilación, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `8mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Flujo de datos

### Resolución de la configuración de variantes

```mermaid
flowchart LR
    A["lista de indicadores de cmake\nmake_variant_args(\n  ESP32S3_8048_TOUCH_LCD_7=ON\n  MEMORY_8_MB=ON\n  TARGET_FW_FLUIDNC=ON\n  WIFI_SERVICE=ON\n  SOCKET_CLIENT_SERVICE=ON\n  ...)"] --> B[parse_cmake_flags\ndict: CLAVE a valor]
    B --> C1[build_config_name\nnombre del directorio del instalador]
    B --> C2[resource_variant_string\n8mb_wifi_fluidnc]
    B --> C3[copy_factory_artifacts\nESP3D-FACTORY_8MB]
    C1 --> D[installer/\nESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/]
    C2 --> E[generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_800_480\n--partition-csv partitions_8mb.csv]
    C3 --> F[Factory/installer/\nESP3D-FACTORY_8MB/]
```

### Contenido del directorio del instalador

Después de compilar el firmware correctamente, el directorio del instalador contiene:

```
installer/ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/
├── bootloader_8MB.bin                   ← FACTORY: custom bootloader binary
├── partitions_8MB.bin                   ← FACTORY: partition table
├── factory_8MB.bin                      ← FACTORY: factory test/restore firmware
├── firmware.bin                         ← FIRMWARE: main application image
├── ui_resources_8MB_wifi_fluidnc.bin    ← FIRMWARE: UI partition (images + fonts + palettes + lang)
├── flash_map.json                       ← FIRMWARE: flash address map for flash_mgr.py
├── installer_history.log                ← audit log with FACTORY/FIRMWARE tags per file
└── ui_resources_kit/                    ← FIRMWARE: standalone SD-card customization kit
    ├── ui_resources_manifest_8MB_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    ├── defaults/                        ← default PNG, font .c, theme .ini source files
    └── README.md
```

### Dependencia del artefacto de fábrica

```mermaid
sequenceDiagram
    participant BV as build_variant (firmware)
    participant CA as copy_factory_artifacts
    participant FA as _factory_artifacts_complete
    participant FB as _build_missing_factory
    participant FAC as build_variant (factory_8mb)
    participant FDIR as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CA: copy_factory_artifacts(cmake_args)
    CA->>FA: _factory_artifacts_complete(source_dir)?
    alt bootloader_*.bin presente
        FA-->>CA: True
        CA->>BV: copiar archivos a installer/
    else directorio ausente o vacío
        FA-->>CA: False
        CA->>FB: _build_missing_factory(source_dir)
        FB->>FAC: build_variant(factory_8mb config)
        FAC->>FDIR: genera bootloader_8MB.bin, etc.
        FB-->>CA: código de retorno 0
        CA->>FA: _factory_artifacts_complete(source_dir)?
        FA-->>CA: True
        CA->>BV: copiar archivos a installer/
    end
```

---

## Uso

### Compilar una única variante (directa)

```bash
cd boards/esp32s3_8048_touch_lcd_7/build_scripts

# Build the WiFi + FluidNC variant
python build_one.py 8mb_wifi_fluidnc

# Build with parallel compilation jobs
python build_one.py 8mb_serial_grbl --jobs=8

# Build in dev mode (logging and snapshot enabled)
python build_one.py 8mb_wifi_grblhal --dev

# Validate cmake configuration only — fast, no compilation
python build_one.py 8mb_wifi_fluidnc --check

# Wipe build and installer directories
python build_one.py 8mb_wifi_fluidnc --clean

# Build the factory variant
python build_one.py factory_8mb

# List all available variant names
python build_one.py
```

### Compilar mediante `build_mgr.py` (recomendado para CI / matriz completa)

```bash
cd <repo_root>

# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048_touch_lcd_7

# Build a single variant by board/name
python tools/build_scripts/build_mgr.py --build_variant esp32s3_8048_touch_lcd_7/8mb_wifi_fluidnc

# Check all board variants without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048_touch_lcd_7

# Clean all build + installer directories for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048_touch_lcd_7

# List all available boards and variants
python tools/build_scripts/build_mgr.py --list
```

### Requisitos previos

| Requisito | Detalles |
|---|---|
| Python 3.9+ | Necesario para todos los scripts |
| ESP-IDF v5.4.3 | Debe estar instalado; la variable de entorno `IDF_PATH` debe apuntar a él |
| `idf.py` accesible | `ensure_idf_py()` termina antes con un error claro si no encuentra `idf.py` en `$IDF_PATH/tools/idf.py` |

---

## Añadir o modificar variantes

Para añadir una nueva variante de firmware:

1. **Abra `variants.py`** y añada una nueva entrada al diccionario `VARIANTS`:

```python
"8mb_serial_grblhal": {
    "name": "8mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048_TOUCH_LCD_7=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048_touch_lcd_7_8mb_serial_grblhal"),
},
```

2. **Comprobar las reglas de validación** — verificar que la combinación de flags no viole `cmake/sanity_check.cmake` (p. ej. `SOCKET_CLIENT_SERVICE` y `WEBUI_SERVER` no pueden coexistir).

3. **Validar antes de compilar** para detectar errores de cmake rápidamente:

```bash
python build_one.py 8mb_serial_grblhal --check
```

> **Nota:** `build_config_name()` y `resource_variant_string()` derivan los nombres automáticamente a partir de los flags de cmake. No se necesitan cambios en `common.py` salvo que se introduzca un tamaño de memoria o una categoría de transporte completamente nueva que la lógica de análisis existente no gestione.

---

## Relación con otros módulos

| Módulo | Relación |
|---|---|
| [`esp32s3_8048_touch_lcd_7_bsp`](esp32s3_8048_touch_lcd_7_bsp.md) | Componente BSP compilado por estos scripts; proporciona `board_init`, `init_lvgl`, `lvgl_flush_cb`, `disp_on_vsync_event` y `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) | Firmware de fábrica compilado por la variante `factory_8mb`; sus artefactos de bootloader y de partición se copian automáticamente en el directorio del instalador de cada firmware normal |
| [`Build, Resource & Development Toolchain`](Build_and_Development_Tools.md) | `build_mgr.py` orquesta esta placa junto con todas las demás; `generate_resources.py` y `package_user_resources_kit.py` se invocan como subprocesos durante `build_variant` |
| [`esp32s3_8048s043c`](esp32s3_8048s043c.md) | Placa hermana con una estructura de scripts idéntica de tres archivos; misma arquitectura de pantalla paralela RGB y el mismo patrón `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c.md) | Placa hermana; mismo patrón de compilación, pantalla de 5 pulgadas |
| [`esp32s3_8048s070c`](esp32s3_8048s070c.md) | Placa hermana; mismo patrón de compilación, pantalla de 7 pulgadas |
