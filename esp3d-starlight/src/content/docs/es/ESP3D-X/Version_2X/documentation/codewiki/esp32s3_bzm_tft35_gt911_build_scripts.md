---
title: "esp32s3_bzm_tft35_gt911_build_scripts"
---

# esp32s3_bzm_tft35_gt911_build_scripts

## Introducción

El módulo `esp32s3_bzm_tft35_gt911_build_scripts` contiene la automatización de compilación en Python específica de la placa para el destino de hardware **ESP32-S3 BZM TFT35 GT911**: una placa ESP32-S3 con una pantalla SPI ST7796 de 480×320 y un controlador táctil capacitivo GT911.

Estos scripts se encuentran en `boards/esp32s3_bzm_tft35_gt911/build_scripts/` y constituyen el único punto de entrada autorizado para compilar, empaquetar e instalar cualquier variante de firmware de esta placa. Orquestan todo el pipeline: generación de los recursos de la interfaz, compilaciones cmake de ESP-IDF mediante `idf.py`, gestión de los artefactos de fábrica, empaquetado del instalador y generación del mapa de flash.

El módulo es una instancia de un patrón de compilación específico de placa que se repite en toda la capa BSP; sus homólogos siguen una estructura idéntica de tres archivos. Donde esas placas difieren en hardware (controlador de pantalla, controlador táctil, resolución, memoria), las diferencias quedan aisladas por completo en `variants.py` y en los archivos `CMakeLists.txt` / `sdkconfig` de la placa; la lógica del pipeline en `common.py` se comparte por convención.

---

## Arquitectura

### Estructura del módulo

```
boards/esp32s3_bzm_tft35_gt911/
└── build_scripts/
    ├── build_one.py      # CLI entry point — builds or checks a single named variant
    ├── common.py         # Build pipeline engine and helper utilities
    └── variants.py       # Variant matrix (cmake flags + paths for every build config)
```

### Relaciones entre componentes

```mermaid
graph TD
    A[build_one.py\n::main] -->|busca la configuración de la variante| B[variants.py\n::make_variant_args]
    A -->|delega en| C[common.py\n::build_variant]
    A -->|delega en| D[common.py\n::check_variant]

    B --> E[VARIANTS dict\n8mb_wifi_fluidnc\n8mb_serial_fluidnc\n8mb_serial_grbl\n8mb_wifi_grblhal]
    B --> F[FACTORY_VARIANTS dict\nfactory_8mb]

    C --> G[generate_resources.py\ntools/build_scripts/]
    C --> H[idf.py build\nESP-IDF v5.4.3]
    C --> I[Artefactos de fábrica\nbootloader + particiones]
    C --> J[package_user_resources_kit.py\ntools/build_scripts/]
    C --> K[flash_mgr.py\ntools/flash_scripts/]

    D --> H
```

### Posición en el sistema más amplio

```mermaid
graph LR
    subgraph Board_BSP["boards/esp32s3_bzm_tft35_gt911/"]
        BS[build_scripts/\nbuild_one.py\ncommon.py\nvariants.py]
        BSP[components/bsp/\nboard_init.c]
        FAC[Factory/\naplicación de fábrica + bootloader]
    end

    subgraph Tools["tools/build_scripts/"]
        GR[generate_resources.py]
        PK[package_user_resources_kit.py]
        FM[flash_mgr.py]
    end

    subgraph Output["installer/<variant>/"]
        BIN[firmware .bin]
        BOOT[bootloader_8MB.bin]
        PART[partitions_8MB.bin]
        UI[ui_resources_*.bin]
        KIT[ui_resources_kit/]
        MAP[variant.json]
    end

    BS -->|llamadas| GR
    BS -->|llama a idf.py| BSP
    BS -->|copiado de| FAC
    BS -->|llama| PK
    BS -->|llama| FM
    BS -->|produce| Output
```

> Consulte [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) para la capa BSP en tiempo de ejecución a la que se dirige esta compilación.  
> Consulte [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) para la aplicación de fábrica cuyos artefactos se consumen aquí.  
> Consulte [tools_build_scripts.md](tools_build_scripts.md) para la cadena de herramientas compartida de generación de recursos que invocan estos scripts.

---

## Referencia de componentes

### `variants.py` — Matriz de variantes

#### `make_variant_args(*on_flags)`

La base del sistema de variantes. Genera una lista completa de argumentos cmake `-D` mediante:

1. Partir de `DEFAULT_OFF_CMAKE_ARGS`: todas las opciones cmake conocidas (selectores de placa, memoria, PSRAM, transportes, objetivos de firmware, características) establecidas explícitamente en `OFF`.
2. Ampliar esa lista con cada argumento `on_flags` formateado como `-D <flag>` (ya contiene `=ON`).

**¿Por qué todo en OFF primero?**  
El cmake de ESP-IDF guarda los valores en caché entre compilaciones. Sin establecer cada opción explícitamente a cero, una caché obsoleta de una variante anterior podría activar características de forma silenciosa en una nueva compilación. La base con todo en OFF evita la contaminación entre variantes.

```python
# Example: produce cmake args for the 8mb_wifi_fluidnc variant
make_variant_args(
    "ESP32S3_BZM_TFT35_GT911=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# → [..., "-D", "ESP32S3_BZM_TFT35_GT911=OFF", ..., "-D", "ESP32S3_BZM_TFT35_GT911=ON", ...]
```

#### Registro de variantes

Todas las variantes se definen como dicts de Python en `VARIANTS` y `FACTORY_VARIANTS`. Cada entrada contiene:

| Clave | Descripción |
|-----|-------------|
| `name` | Cadena de identificador canónico |
| `cmake` | Lista de argumentos `-D` generados por `make_variant_args` |
| `cwd` | Directorio de trabajo para `idf.py` (`REPO_ROOT` para el firmware, `FACTORY_DIR` para la variante de fábrica) |
| `build_dir` | Ruta absoluta al directorio de build de cmake |

**Variantes de firmware (`VARIANTS`)**

| Nombre de variante | Memoria | Transporte | Firmware | Características destacadas |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (cliente de socket) | FluidNC | mDNS, LUA, interfaz TFT, táctil |
| `8mb_serial_fluidnc` | 8 MB | serie UART | FluidNC | interfaz TFT, táctil |
| `8mb_serial_grbl` | 8 MB | serie UART | GRBL | interfaz TFT, táctil |
| `8mb_wifi_grblhal` | 8 MB | WiFi (cliente de socket) | grblHAL | mDNS, interfaz TFT, táctil |

**Variante de fábrica (`FACTORY_VARIANTS`)**

| Nombre de variante | Memoria | Propósito |
|---|---|---|
| `factory_8mb` | 8 MB | Grabación inicial: bootloader personalizado + tabla de particiones + app de fábrica |

> **Nota**: Las variantes de fábrica establecen `cwd = FACTORY_DIR` (el subdirectorio `Factory/`) y se compilan por separado del firmware principal. Generan los binarios del bootloader y de las particiones de los que dependen todas las variantes habituales.

#### Constantes específicas de placa

| Constante | Valor | Propósito |
|---|---|---|
| `RESOLUTION` | `"res_480_320"` | Se pasa a `generate_resources.py` para seleccionar los tamaños correctos de iconos/fuentes para la pantalla ST7796 de 480×320 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Se fuerza en el entorno de build para evitar una discrepancia del destino IDF causada por los ajustes de VSCode o del shell |

---

### `common.py` — Motor del pipeline de build

#### `build_variant(config)`

La función de compilación principal. Ejecuta el pipeline completo para el dict de configuración de variante indicado.

```mermaid
flowchart TD
    Start([se llama a build_variant]) --> Clean{¿Flag --clean?}
    Clean -->|Sí| Wipe[wipe build_dir\nwipe installer_dir\nreturn 0]
    Clean -->|No| Prep[prepare_build_dir\ntag dir with .idf_target]

    Prep --> GenRes[generate_resources\nui_resources partition .bin\nesp3d_ui_offsets.h]
    GenRes --> ResFail{¿Falló?}
    ResFail -->|Sí| Fail([FALLÓ])
    ResFail -->|No| CMake[run_cmake_build\nidf.py -B build_dir build]

    CMake --> CMakeFail{¿falló?}
    CMakeFail -->|Sí| Fail
    CMakeFail -->|No| Size[_show_size_report\nidf.py size]

    Size --> IsMain{¿cwd == REPO_ROOT?\nvariante de firmware}
    IsMain -->|No - variante de fábrica| Done([OK])
    IsMain -->|Sí| CopyFac[copy_factory_artifacts\nbootloader + particiones]
    CopyFac --> FacFail{¿falló?}
    FacFail -->|Sí| Fail
    FacFail -->|No| CopyUI[_copy_ui_resources_bin\nui_resources_*.bin]
    CopyUI --> Kit[_package_user_resources_kit\nui_resources_kit/]
    Kit --> Log[_log_firmware_artifacts\ninstaller_history.log]
    Log --> Map[generate_flash_map\nvariant.json]
    Map --> Done
```

**Comportamientos clave**:

- `--clean` omite toda la compilación y solo elimina los artefactos: devuelve `0` inmediatamente después de la limpieza.
- Para las variantes de fábrica (`cwd != REPO_ROOT`), solo se ejecutan los pasos hasta `_show_size_report`. Los pasos de empaquetado de artefactos se omiten.
- Si `copy_factory_artifacts` encuentra binarios de fábrica que faltan, **lanza automáticamente una compilación de fábrica** antes de continuar. Esto garantiza que el bootloader y la tabla de particiones estén siempre disponibles.

#### `check_variant(config)`

Un modo de comprobación ligero que ejecuta `idf.py reconfigure` (solo configuración de cmake) sin compilar. Se usa con la opción `--check` en `build_one.py`. Útil para validar las opciones de cmake y sdkconfig sin el coste de una compilación completa.

#### Ayudantes de generación de recursos

| Función | Propósito |
|---|---|
| `resource_variant_string(cmake_args)` | Convierte las opciones de cmake en la cadena de variante de `generate_resources.py` (p. ej. `8mb_wifi_fluidnc`). Devuelve `None` para las variantes de fábrica, que no tienen partición de recursos de UI. |
| `generate_resources(cmake_args, build_dir)` | Invoca `tools/build_scripts/generate_resources.py` con los argumentos correctos `--variant`, `--resolution`, `--partition-csv` y `--out`. Opcionalmente pasa `--board-resources` si existe un directorio `resources/` bajo la raíz de la placa. |

#### Gestión del directorio de compilación

| Función | Propósito |
|---|---|
| `prepare_build_dir(build_dir)` | Asegura que `build_dir` existe y escribe un archivo de marca `.idf_target`. Llama primero a `_ensure_clean_build_dir` para borrar el directorio si el objetivo en caché no coincide con `esp32s3`. |
| `_ensure_clean_build_dir(build_dir)` | Lee `.idf_target` de un directorio de compilación existente. Si el valor no coincide con `EXPECTED_IDF_TARGET`, el directorio se elimina con `shutil.rmtree` para evitar la corrupción entre objetivos. |

#### Gestión de los artefactos de fábrica

| Función | Propósito |
|---|---|
| `copy_factory_artifacts(cmake_args)` | Copia los binarios del bootloader y de las particiones desde `Factory/installer/ESP3D-FACTORY_8MB/` a `installer/<variant>/`. Omite `size_report.txt` para evitar sobrescribir el informe propio de la variante de firmware. |
| `_factory_artifacts_complete(source_dir)` | Devuelve `True` solo si `source_dir` existe y contiene al menos un archivo `bootloader_*.bin`. Un directorio vacío (configurado con cmake pero nunca compilado) se trata igual que un directorio ausente. |
| `_build_missing_factory(source_dir)` | Localiza la variante de fábrica cuyo resultado del instalador coincide con `source_dir` y llama a `build_variant` sobre ella. Se usa para recompilaciones automáticas de fábrica. |

#### Empaquetado del instalador

| Función | Propósito |
|---|---|
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia cualquier archivo `ui_resources_*.bin` desde el directorio de compilación al directorio del instalador. |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Llama a `tools/build_scripts/package_user_resources_kit.py` para ensamblar el directorio independiente `ui_resources_kit/`: un paquete autónomo que los usuarios finales pueden usar para personalizar iconos, fuentes y colores del tema sin una descarga completa del repositorio. Requiere un manifiesto JSON producido por `generate_resources.py`. |
| `generate_flash_map(config)` | Llama a `tools/flash_scripts/flash_mgr.py --generate` para producir el JSON del mapa de flash de la variante, que el instalador web y las herramientas de grabación usan para saber exactamente qué grabar en cada dirección. |
| `_log_firmware_artifacts(...)` | Añade una sección con marca de tiempo a `installer_history.log` que clasifica cada archivo como `FACTORY` o `FIRMWARE` para fines de auditoría. |

#### Utilidades de nombres de cmake

| Función | Propósito |
|---|---|
| `build_config_name(cmake_args)` | Deriva el nombre legible del directorio de salida de la variante (p. ej. `ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc`) a partir de las opciones de cmake. Se usa tanto para `installer/<subdir>` como para las entradas del registro. |
| `installer_dir_for(config)` | Devuelve la ruta absoluta de salida del instalador para cualquier configuración de variante. Las variantes normales se asignan a `REPO_ROOT/installer/<build_config_name>`. Las variantes de fábrica se asignan a `Factory/installer/ESP3D-FACTORY_8MB`. |
| `parse_cmake_flags(cmake_args)` | Analiza una lista de argumentos cmake `-D` en un diccionario `{name: value}`. Admite tanto la forma `-D NAME=VALUE` (dos tokens) como `-DNAME=VALUE` (un solo token). |

#### Gestión del entorno y de IDF

| Función | Propósito |
|---|---|
| `ensure_idf_py()` | Confirma que `idf.py` existe en `IDF_PATH/tools/idf.py`. Muestra un error claro y termina si no lo encuentra. `IDF_PATH` se lee del entorno (de forma predeterminada `C:\Users\luc\esp\v5.4.3\esp-idf`). |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Ensambla y ejecuta `python idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`. Fuerza `IDF_TARGET=esp32s3` en el entorno del subproceso. Pasa `CMAKE_BUILD_PARALLEL_LEVEL` si se indicó `--jobs=N`. |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Igual que `run_cmake_build`, pero ejecuta `reconfigure` en lugar de `build`. |
| `_get_jobs_env_value()` | Busca en `sys.argv` un argumento `--jobs=N` reenviado por `build_mgr.py`. El valor se pasa mediante `CMAKE_BUILD_PARALLEL_LEVEL` porque `idf.py` no acepta una opción `-j` en la CLI. |

---

### `build_one.py` — Punto de entrada de la CLI

#### `main()`

La interfaz de línea de comandos independiente para apuntar a una única variante con nombre.

**Uso**:
```bash
python build_one.py <variant_name> [--clean] [--check]
```

**Comportamiento**:
1. Analiza `sys.argv` para extraer el nombre de la variante y los indicadores de opciones.
2. Combina `FACTORY_VARIANTS` y `VARIANTS` en un único diccionario de búsqueda.
3. Si no se indica ningún nombre, muestra la lista de variantes disponibles y termina con el código 1.
4. Si el nombre es desconocido, muestra un error y termina con el código 1.
5. `--check`: llama a `check_variant()` (solo reconfiguración de cmake).
6. Predeterminado: llama a `build_variant()` (pipeline de compilación completo).

**Ejemplos**:
```bash
# Full build
python build_one.py 8mb_wifi_fluidnc

# Build with clean
python build_one.py 8mb_serial_grbl --clean

# CMake check only (no compilation)
python build_one.py 8mb_wifi_grblhal --check

# Build factory app
python build_one.py factory_8mb
```

> `build_one.py` normalmente es invocado por `build_mgr.py` (ver [tools_build_scripts.md](tools_build_scripts.md)) al compilar la matriz completa de variantes, pero también puede ejecutarse manualmente para ciclos de desarrollo de una única variante.

---

## Flujo de datos

### Pipeline de compilación completa del firmware

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant B1 as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Sistema de archivos

    Dev->>B1: python build_one.py 8mb_wifi_fluidnc
    B1->>CM: build_variant(config)

    CM->>FS: prepare_build_dir()\nescribir el marcador .idf_target

    CM->>GR: generate_resources(cmake_args, build_dir)\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320\n--partition-csv partitions_8mb.csv
    GR-->>FS: ui_resources_8mb_wifi_fluidnc.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json

    CM->>IDF: idf.py -B build_dir cmake_args build\nenv: IDF_TARGET=esp32s3
    IDF-->>FS: firmware.bin, firmware.elf, map

    CM->>IDF: idf.py -B build_dir size
    IDF-->>Dev: informe de tamaño (stdout)

    CM->>FS: copy_factory_artifacts()\nFactory/installer/ESP3D-FACTORY_8MB/ a installer/<variant>/
    CM->>FS: _copy_ui_resources_bin()\nbuild_dir/*.bin a installer/<variant>/
    CM->>FS: _package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/
    CM->>FS: _log_firmware_artifacts()\ninstaller/<variant>/installer_history.log
    CM->>FS: generate_flash_map()\ninstaller/<variant>/<variant>.json

    CM-->>B1: return 0
    B1-->>Dev: OK
```

### Dependencia de la compilación automática de fábrica

```mermaid
flowchart TD
    FW[Build firmware variant\ne.g. 8mb_wifi_fluidnc] --> Check{Factory artifacts\npresent in\nFactory/installer/ESP3D-FACTORY_8MB/?}
    Check -->|Sí: se encontró bootloader_8MB.bin| Copy[Copiar a installer/<variant>/]
    Check -->|No o directorio vacío| AutoBuild[_build_missing_factory\nBuilds factory_8mb first]
    AutoBuild --> Check2{¿Se compiló correctamente?}
    Check2 -->|Sí| Copy
    Check2 -->|No| Fail[FALLÓ: artefactos de fábrica no disponibles]
    Copy --> Continue[Continuar con el pipeline de firmware]
```

### Mapeo de cadenas de variantes de recursos

```mermaid
flowchart LR
    CMake["indicadores de cmake\nMEMORY_8_MB=ON\nWIFI_SERVICE=ON\nTARGET_FW_FLUIDNC=ON"] --> RVS["resource_variant_string()\n'8mb_wifi_fluidnc'"]
    RVS --> GR["generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320"]
    GR --> BIN["ui_resources_8mb_wifi_fluidnc.bin"]

    CMake2["indicadores de cmake\nMEMORY_8_MB=ON\nWIFI_SERVICE=OFF\nTARGET_FW_GRBL=ON"] --> RVS2["resource_variant_string()\n'8mb_serial_grbl'"]
    RVS2 --> GR2["generate_resources.py\n--variant 8mb_serial_grbl"]
    GR2 --> BIN2["ui_resources_8mb_serial_grbl.bin"]

    CMake3["Variante de fábrica\nsin indicadores WIFI/BT/FW"] --> RVS3["resource_variant_string()\nNone"]
    RVS3 --> Skip["generate_resources() omitida\nsin partición de interfaz para la variante de fábrica"]
```

---

## Cambios en la compilación de a14

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo usa.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (build trailer, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `8mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Estructura de la salida del instalador

Tras una compilación correcta de `8mb_wifi_fluidnc`, el directorio `installer/` contiene:

```
installer/
└── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── partitions_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── ota_data_initial_8MB.bin               ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── firmware.bin                           ← main application image
    ├── ui_resources_8mb_wifi_fluidnc.bin      ← UI partition
    ├── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc.json  ← flash map
    ├── installer_history.log                  ← timestamped audit log
    └── ui_resources_kit/                      ← standalone customization bundle
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── resources/                         ← default PNG/font sources
```

La aplicación de fábrica se compila por separado y se almacena en:

```
boards/esp32s3_bzm_tft35_gt911/Factory/installer/
└── ESP3D-FACTORY_8MB/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── ota_data_initial_8MB.bin
    └── factory.bin
```

---

## Matriz de características de las variantes

| Variante | Flash | Transporte CNC | Firmware | WiFi | mDNS | LUA | Actualización |
|---|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Cliente de socket (TCP) | FluidNC | ✓ | ✓ | ✓ | ✓ |
| `8mb_serial_fluidnc` | 8 MB | UART serie | FluidNC | ✗ | ✗ | ✗ | ✓ |
| `8mb_serial_grbl` | 8 MB | UART serie | GRBL | ✗ | ✗ | ✗ | ✓ |
| `8mb_wifi_grblhal` | 8 MB | Cliente de socket (TCP) | grblHAL | ✓ | ✓ | ✗ | ✓ |
| `factory_8mb` | 8 MB | — | — | ✗ | ✗ | ✗ | ✗ |

Todas las variantes de firmware incluyen: `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` y `SERIAL_SERVICE` (incluso las variantes WiFi conservan la serie para depuración o respaldo).

> ⚠️ WiFi y Bluetooth son mutuamente excluyentes en esta placa (sin PSRAM). El BZM TFT35 GT911 no tiene variantes BT definidas: solo WiFi o serie. Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) y `cmake/sanity_check.cmake` para conocer las restricciones subyacentes.

---

## Guía para desarrolladores

### Requisitos previos

- ESP-IDF v5.4.3 instalado y `IDF_PATH` definido en el entorno (o debe ser válida la ruta de Windows predeterminada `C:\Users\luc\esp\v5.4.3\esp-idf`).
- Python 3.x solo con la biblioteca estándar (sin dependencias de terceros en estos scripts).
- sdkconfig y CMakeLists.txt específicos de la placa presentes en `boards/esp32s3_bzm_tft35_gt911/`.

### Compilar una única variante

```bash
cd boards/esp32s3_bzm_tft35_gt911/build_scripts

# Standard build
python build_one.py 8mb_wifi_fluidnc

# Clean then build
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# Build factory app first (required before any firmware variant)
python build_one.py factory_8mb
```

### Compilación mediante build_mgr

El script compartido `tools/build_scripts/build_mgr.py` puede gestionar todas las variantes de placa. Llama a `build_one.py` por cada variante y reenvía `--jobs=N` para un cmake en paralelo:

```bash
python tools/build_scripts/build_mgr.py --board esp32s3_bzm_tft35_gt911 --jobs=8
```

Consulte [tools_build_scripts.md](tools_build_scripts.md) para obtener la documentación completa de `build_mgr.py`.

### Añadir una nueva variante

1. Abrir `boards/esp32s3_bzm_tft35_gt911/build_scripts/variants.py`.
2. Añadir una nueva entrada a `VARIANTS` usando `make_variant_args()`:

```python
VARIANTS["8mb_bt_serial_fluidnc"] = {
    "name": "8mb_bt_serial_fluidnc",
    "cmake": make_variant_args(
        "ESP32S3_BZM_TFT35_GT911=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_FLUIDNC=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_bzm_tft35_gt911_8mb_bt_serial_fluidnc"),
}
```

3. Verificar que la variante se resuelve a una cadena de recursos reconocida comprobando `resource_variant_string()`: el transporte debe ser uno de `wifi`, `bt`, `bt_serial`, `bt_ble` o `serial`.
4. Confirmar las restricciones: BT y WiFi no se pueden combinar en esta placa (sin PSRAM). Consulte `cmake/sanity_check.cmake`.

### Número de trabajos en paralelo

Pasar `--jobs=N` como argumento de CLI; `common.py` lo intercepta y establece `CMAKE_BUILD_PARALLEL_LEVEL`:

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Compilaciones de desarrollo y de producción

De forma predeterminada, se pasa `PROD_BUILD=ON` a cmake (elimina los símbolos de depuración, etc.). Pase `--dev` para desactivarlo:

```bash
python build_one.py 8mb_serial_grbl --dev
```

### Anulaciones de la interfaz específicas de la placa

Coloque PNG de iconos personalizados, fuentes o archivos de colores de tema en `boards/esp32s3_bzm_tft35_gt911/resources/`. Los scripts de compilación detectan automáticamente este directorio y pasan `--board-resources` a `generate_resources.py`, anulando los valores predeterminados compartidos solo para esta placa.

Consulte [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) (ui_resources) y [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) para conocer el flujo de trabajo completo.

---

## Relación con las placas hermanas

Todas las placas de la capa BSP comparten el mismo patrón de scripts de compilación de tres archivos. Los scripts de `esp32s3_bzm_tft35_gt911` son estructuralmente idénticos a los de las placas hermanas; las diferencias específicas de la placa son:

| Aspecto | esp32s3_bzm_tft35_gt911 | Ejemplo: esp32s3_8048s070c |
|---|---|---|
| Constante `RESOLUTION` | `res_480_320` | `res_800_480` |
| Opción de cmake de la placa | `ESP32S3_BZM_TFT35_GT911=ON` | `ESP32S3_8048S070C=ON` |
| Controlador de pantalla | ST7796 SPI | ST7262 RGB paralelo |
| Controlador táctil | GT911 (I2C capacitivo) | GT911 (I2C capacitivo) |
| Variantes definidas | 4 firmware + 1 de fábrica | conjunto de variantes diferente |

Para obtener documentación sobre las placas hermanas, consulte sus archivos `*_build_scripts.md` correspondientes (p. ej. [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md)).
