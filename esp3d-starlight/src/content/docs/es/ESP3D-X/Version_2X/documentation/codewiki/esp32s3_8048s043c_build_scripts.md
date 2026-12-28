---
title: "Scripts de compilación de ESP32S3_8048S043C"
---

# Scripts de compilación de ESP32S3_8048S043C

El módulo `esp32s3_8048s043c_build_scripts` es la capa de automatización de compilación específica de la placa para el objetivo de hardware **ESP32S3-8048S043C** — una placa ESP32-S3 con una pantalla paralela RGB de 800×480 y 16 MB de memoria flash. Sus tres scripts de Python envuelven el `idf.py` de ESP-IDF para generar paquetes de instalación de firmware totalmente coherentes: la partición de recursos de la interfaz de usuario, el binario de firmware, el bootloader de fábrica y la tabla de particiones, el JSON del mapa de flash y un kit independiente de personalización del usuario, todo en un único pipeline reproducible.

---

## Índice

1. [Descripción general del módulo](#1-descripción-general-del-módulo)
2. [Arquitectura](#2-arquitectura)
3. [Estructura de archivos](#3-estructura-de-archivos)
4. [Conceptos clave](#4-conceptos-clave)
5. [Referencia de componentes](#5-referencia-de-componentes)
   - [variants.py](#51-variantspy)
   - [build\_one.py](#52-build_onepy)
   - [common.py](#53-commonpy)
6. [Catálogo de variantes](#6-catálogo-de-variantes)
7. [Flujo del proceso de compilación](#7-flujo-del-proceso-de-compilación)
8. [Flujo de datos: ensamblaje de artefactos](#8-flujo-de-datos-ensamblaje-de-artefactos)
9. [Dependencias entre módulos](#9-dependencias-entre-módulos)
10. [Uso](#10-uso)
11. [Constantes de la placa y entorno](#11-constantes-de-placa-y-entorno)

---

## 1. Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Ubicación** | `boards/esp32s3_8048s043c/build_scripts/` |
| **Lenguaje** | Python 3 |
| **Versión de ESP-IDF** | 5.4.3 |
| **Objetivo IDF** | `esp32s3` |
| **Resolución de la placa** | 800 × 480 (`res_800_480`) |
| **Tamaños de flash admitidos** | Solo 16 MB |
| **Módulos hermanos** | Consulte [esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md), [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) |

Este módulo sigue el mismo patrón de tres archivos que todas las demás placas bajo `boards/`:

| Archivo | Función |
|---|---|
| `variants.py` | Declara cada variante compilable como un dict de Python simple |
| `build_one.py` | Punto de entrada de la CLI — indica una variante y la delega en `common.py` |
| `common.py` | Motor de compilación — orquesta ESP-IDF, la generación de recursos y el empaquetado de artefactos |

Para las herramientas de compilación compartidas e independientes de la placa (generador de recursos, empaquetador de kits, informador de tamaños, gestor de compilación) consulte [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

## 2. Arquitectura

### 2.1 Relaciones de alto nivel entre componentes

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts"
        BO["build_one.py\n(punto de entrada de CLI)"]
        CM["common.py\n(motor de compilación)"]
        VA["variants.py\n(registro de variantes)"]
    end

    subgraph "Shared tools (tools/build_scripts/)"
        GR["generate_resources.py"]
        PK["package_user_resources_kit.py"]
        FM["flash_mgr.py"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py"]
    end

    subgraph Módulos de placa hermanos
        FAC["esp32s3_8048s043c_factory\n(compilación de variante de fábrica)"]
    end

    subgraph "Output (installer/)"
        INS["installer/ESP32S3_8048S043C_16MB_*/\n  firmware.bin\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ui_resources_*.bin\n  flash_map.json\n  ui_resources_kit/\n  installer_history.log"]
    end

    BO -->|diccionario de consulta de variantes| VA
    BO -->|build_variant / check_variant| CM
    CM -->|idf.py build / reconfigure| IDF
    CM -->|generate_resources.py --variant| GR
    CM -->|"package_user_resources_kit.py"| PK
    CM -->|"flash_mgr.py --generate"| FM
    CM -->|"compilación automática si faltan los artefactos"| FAC
    IDF -->|"binario de firmware"| INS
    GR -->|"ui_resources_*.bin"| INS
    FAC -->|"bootloader + tabla de particiones"| INS
    FM -->|"mapa de grabación *.json"| INS
    PK -->|"ui_resources_kit/"| INS
```

### 2.2 Dependencias a nivel de script

```mermaid
graph LR
    BO["build_one.py"] -->|"from common import build_variant, check_variant"| CM["common.py"]
    BO -->|"from variants import VARIANTS, FACTORY_VARIANTS"| VA["variants.py"]
    CM -->|"from variants import FACTORY_VARIANTS\n(reconstrucción automática de la ruta de fábrica)"| VA
```

---

## 3. Estructura de archivos

```
boards/esp32s3_8048s043c/
└── build_scripts/
    ├── build_one.py   # CLI: build or validate one named variant
    ├── common.py      # Build engine: ESP-IDF wrapper + artefact pipeline
    └── variants.py    # Variant registry: cmake flag sets + build directories
```

Todas las rutas de `common.py` y `variants.py` están ancladas en:

| Ancla | Valor | Derivado de |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048s043c/build_scripts` | `__file__` |
| `BOARD_ROOT` | `boards/esp32s3_8048s043c` | `SCRIPT_DIR/..` |
| `REPO_ROOT` | raíz del repositorio | `SCRIPT_DIR/../../..` |
| `IDF_PATH` | instalación de ESP-IDF | variable de entorno `$IDF_PATH` (valor predeterminado: `C:\Users\luc\esp\v5.4.3\esp-idf`) |

---

## 4. Conceptos clave

### 4.1 Diccionario de variantes

Cada configuración compilable se representa como un dict de Python simple con cuatro claves:

```python
{
    "name":      str,        # Human-readable identifier used in logging and directory names
    "cmake":     list[str],  # Flat list of -D KEY=VALUE arguments forwarded to idf.py
    "cwd":       str,        # Working directory for idf.py (REPO_ROOT or FACTORY_DIR)
    "build_dir": str,        # Absolute path to the per-variant build output directory
}
```

Existen dos registros:
- **`VARIANTS`** — variantes de firmware regulares; `cwd` es `REPO_ROOT`.
- **`FACTORY_VARIANTS`** — variantes de la app de fábrica; `cwd` es `boards/esp32s3_8048s043c/Factory/`.

`build_one.py` fusiona ambos con `{**FACTORY_VARIANTS, **VARIANTS}` para que todos los nombres sean accesibles desde una única llamada de CLI.

### 4.2 Valores predeterminados deterministas (línea base con todo en OFF)

`variants.py` define `ROOT_CMAKE_OPTIONS`, una lista exhaustiva de todas las opciones de CMake conmutables del proyecto (selección de placa, tamaño de memoria, PSRAM, destino de firmware, transportes, características). `make_variant_args()` pre-genera `DEFAULT_OFF_CMAKE_ARGS`, que establece todas las opciones en `OFF` y después sobrescribe de forma selectiva solo las banderas que pertenecen a la variante solicitada:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # Every option = OFF
    for flag in on_flags:
        args.extend(["-D", flag])          # Override specific options to ON
    return args
```

Esto garantiza que los valores obsoletos de la caché de CMake de una compilación anterior de otra variante no puedan filtrarse en la actual.

### 4.3 Protección de IDF_TARGET

La función `prepare_build_dir()` de `common.py` escribe un archivo marcador `.idf_target` dentro del directorio de compilación. Antes de cualquier compilación, `_ensure_clean_build_dir()` lee el marcador y borra todo el directorio de compilación si se generó para un chip destino diferente. Esto evita la contaminación silenciosa entre MCUs cuando la misma máquina anfitriona ha compilado recientemente para una variante de ESP32 diferente.

### 4.4 Reconstrucción automática de artefactos de fábrica

Las variantes normales de firmware dependen de los artefactos de fábrica (binario de bootloader personalizado, tabla de particiones) producidos por la variante `factory_16mb`. `copy_factory_artifacts()` comprueba si `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` contiene un archivo `bootloader_*.bin`. Si no lo contiene — o si el directorio está vacío porque `cmake/targets.cmake` lo recreó sin completar la compilación —, ejecuta automáticamente `build_variant(factory_16mb_config)` antes de continuar con la compilación normal.

### 4.5 Cadena de la variante de recursos

`resource_variant_string(cmake_args)` decodifica las opciones de CMake de nuevo al formato de cadena que consume `generate_resources.py` (p. ej. `16mb_wifi_grblhal`). Devuelve `None` para la variante Factory (que no tiene partición de recursos de la interfaz de usuario), lo que provoca que `generate_resources()` omita de forma silenciosa la generación de recursos para esa variante.

---

## 5. Referencia de componentes

### 5.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Crea la lista completa de argumentos de cmake para una variante.

| Aspecto | Detalle |
|---|---|
| **Entrada** | Una o más cadenas `"KEY=VALUE"` (las opciones a activar) |
| **Salida** | Lista plana `list[str]` de pares `-D KEY=VALUE`: primero todas las opciones en OFF y después se añaden las sustituciones solicitadas |
| **Efectos secundarios** | Ninguno — puramente funcional |

```python
make_variant_args("ESP32S3_8048S043C=ON", "MEMORY_16_MB=ON", "WIFI_SERVICE=ON")
# → ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", ..., "-D", "ESP32S3_8048S043C=ON",
#    "-D", "MEMORY_16_MB=ON", "-D", "WIFI_SERVICE=ON"]
```

#### `ROOT_CMAKE_OPTIONS`

Lista principal de todas las opciones de CMake de todo el proyecto. Agrupadas en categorías:

| Categoría | Opciones |
|---|---|
| Selección de placa | `ESP32S3_8048S043C`, `ESP32S3_4827S043C`, `ESP32S3_8048S050C`, … (15 placas en total) |
| Tamaño de memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Destino de firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_NONE` |
| Transportes | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| Características | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `SOCKET_CLIENT_SERVICE`, `UPDATE_SERVICE`, … |

#### `VARIANTS` y `FACTORY_VARIANTS`

Consulte la [Sección 6](#6-catálogo-de-variantes) para ver la tabla completa.

---

### 5.2 `build_one.py`

#### `main()`

Punto de entrada de la CLI. Acepta un nombre de variante posicional junto con marcadores de modo opcionales.

```
python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]
```

| Bandera | Comportamiento |
|---|---|
| *(ninguna)* | Compilación completa de la variante indicada mediante `build_variant()` |
| `--clean` | Limpia los directorios de compilación y de instalador, y después sale |
| `--check` | Valida la configuración de cmake mediante `check_variant()` sin compilar |
| `--dev` | Suprime `PROD_BUILD=ON` (compilación de desarrollo) |
| `--jobs=N` | Establece `CMAKE_BUILD_PARALLEL_LEVEL=N` para la compilación paralela con ninja |

**Manejo de errores**:
- Sin nombre de variante → muestra el uso y los nombres disponibles, y sale con el código 1.
- Nombre desconocido → muestra el error y la lista de nombres válidos, y sale con el código 1.
- Fallo de compilación o de validación → reenvía el código de salida distinto de cero procedente de `common.py`.

---

### 5.3 `common.py`

#### `build_variant(config) → int`

Orquestador principal de la compilación. Devuelve 0 en caso de éxito y un valor distinto de cero ante cualquier fallo.

**Pipeline** (en orden):

```
1. If --clean: wipe build dir + installer dir → return 0
2. prepare_build_dir()           — IDF_TARGET guard, create dir, write marker
3. generate_resources()          — produce ui_resources_*.bin + esp3d_ui_offsets.h
4. run_cmake_build()             — idf.py build
5. _show_size_report()           — idf.py size (informational, non-gating)
6. copy_factory_artifacts()      — auto-build factory_16mb if missing, copy to installer/
7. _copy_ui_resources_bin()      — copy ui_resources_*.bin to installer/
8. _package_user_resources_kit() — assemble standalone end-user kit
9. _log_firmware_artifacts()     — append timestamped record to installer_history.log
10. generate_flash_map()         — run flash_mgr.py --generate → *.json flash map
```

Si `cwd != REPO_ROOT` (es decir, la propia variante de fábrica), los pasos 6–10 se omiten porque la compilación de fábrica genera su propio directorio de instalador de forma independiente.

---

#### `check_variant(config) → int`

Validación en modo simulacro. Ejecuta `idf.py reconfigure` (solo la fase de configuración de CMake) para detectar errores de cmake sin compilar nada. Útil para comprobaciones previas de CI o para validar rápidamente nuevas definiciones de variante.

---

#### `prepare_build_dir(build_dir)`

Asegura que `build_dir` existe y pertenece al destino de IDF esperado (`esp32s3`). Delega en `_ensure_clean_build_dir()`, que lee `.idf_target` y borra el directorio si el destino almacenado no coincide con `EXPECTED_IDF_TARGET`. Debe llamarse **antes** de que `generate_resources()` escriba archivos en `build_dir`, para que el archivo marcador exista cuando cmake se inicie.

---

#### `generate_resources(cmake_args, build_dir) → int`

Decodifica `cmake_args` en una cadena de variante de recursos mediante `resource_variant_string()` y luego invoca:

```bash
python tools/build_scripts/generate_resources.py \
    --variant <variant>          \
    --resolution res_800_480     \
    --partition-csv boards/esp32s3_8048s043c/partitions_16mb.csv \
    --out <build_dir>            \
    [--board-resources boards/esp32s3_8048s043c/resources/]
```

El argumento `--board-resources` solo se añade cuando existe `boards/esp32s3_8048s043c/resources/`, lo que permite sustituciones opcionales de iconos/fuentes/temas por placa por encima de los valores predeterminados de recursos compartidos. Devuelve 0 (se omite silenciosamente) para las variantes sin una variante de recursos reconocida (p. ej. Factory).

---

#### `copy_factory_artifacts(cmake_args) → int`

1. Comprueba si existe un `bootloader_*.bin` en `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` (`_factory_artifacts_complete()`).
2. Si no está presente o el directorio está vacío: llama a `_build_missing_factory()`, que busca la configuración de factory correspondiente en `FACTORY_VARIANTS` y ejecuta un `build_variant()` completo sobre ella.
3. Copia todos los artefactos (excluyendo `size_report.txt`) en `installer/<config_name>/`.
4. Añade una sección de registro `FACTORY` a `installer_history.log`.

---

#### `build_config_name(cmake_args) → str`

Obtiene el nombre del subdirectorio del instalador a partir de las banderas de cmake. Formato:
```
ESP32S3_8048S043C_<memory>_<radio>_<firmware>
```

#### `resource_variant_string(cmake_args) → str | None`

Asocia las flags de cmake → cadena de variante de `generate_resources.py`. Formato: `<mem>mb_<transport>_<firmware>`.

| Flags de cmake activadas en ON | Cadena de variante de recursos |
|---|---|
| `MEMORY_16_MB`, `WIFI_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_wifi_fluidnc` |
| `MEMORY_16_MB`, `TARGET_FW_GRBL` (sin radio explícito) | `16mb_serial_grbl` |
| `MEMORY_16_MB`, `BT_SERIAL_SERVICE`, `TARGET_FW_GRBLHAL` | `16mb_bt_serial_grblhal` |
| `MEMORY_16_MB`, `BT_BLE_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_bt_ble_fluidnc` |
| Variante de fábrica (sin combinación mem/fw reconocida) | `None` — se omite la generación de recursos |

---

#### `run_cmake_build(cmake_args, cwd, build_dir) → int`

Ensambla y ejecuta:
```bash
python $IDF_PATH/tools/idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build
```

Se aplican anulaciónes al entorno en el subproceso:
- `IDF_TARGET=esp32s3` — fuerza el destino correcto independientemente de cualquier ajuste de VS Code o del shell.
- `CMAKE_BUILD_PARALLEL_LEVEL=N` — se establece cuando `--jobs=N` está presente en `sys.argv` (propagado por `build_mgr.py`).

Se añade `PROD_BUILD=ON` salvo que `--dev` esté en `sys.argv`.

---

#### `generate_flash_map(config)`

Invoca a `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` (con `--flash-params boards/esp32s3_8048s043c/flash_params.json` opcional). Produce el mapa flash JSON de la variante que consume el instalador web y `flash_mgr`.

---

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Busca el `ui_resources_manifest_*.json` escrito por `generate_resources.py` e invoca:
```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant <variant>         \
    --manifest <manifest_path>  \
    --out installer/<config>/ui_resources_kit/
```

Genera un directorio independiente (no es necesario clonar el repositorio) que los usuarios finales pueden usar para personalizar iconos, fuentes y colores del tema mediante una tarjeta SD. Consulte [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

#### Funciones auxiliares de apoyo

| Función | Propósito |
|---|---|
| `ensure_idf_py()` | Valida que `idf.py` exista en `IDF_PATH`; termina con un error si falta |
| `clean_build_dir(build_dir)` | Aplica `shutil.rmtree` sobre `build_dir` |
| `parse_cmake_flags(cmake_args)` | Analiza una lista plana `-D KEY=VALUE` en un diccionario `{KEY: VALUE}` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Ejecuta `idf.py reconfigure` para `check_variant()` |
| `_show_size_report(build_dir, cwd)` | Ejecuta `idf.py size` — informativo, no bloquea |
| `installer_dir_for(config)` | Devuelve la ruta del directorio de salida del instalador para un diccionario de configuración |
| `_factory_artifacts_complete(source_dir)` | Devuelve `True` solo cuando el directorio existe **y** contiene un `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Resuelve y compila la variante de fábrica cuyo directorio de instalador coincide con `source_dir` |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia `ui_resources_*.bin` del directorio de compilación al directorio del instalador |
| `_log_firmware_artifacts(...)` | Añade una sección `FIRMWARE` con marca de tiempo a `installer_history.log` |
| `_get_jobs_env_value()` | Analiza `--jobs=N` procedente de `sys.argv` para `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 6. Catálogo de variantes

### Variantes de firmware regulares (`VARIANTS`)

| Nombre | Memoria | Radio | Firmware CNC | Servicios adicionales | Directorio de compilación |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi | FluidNC | Serie, mDNS, Cliente de socket, Lua, Actualización | `build/esp32s3_8048s043c_16mb_wifi_fluidnc/` |
| `16mb_serial_fluidnc` | 16 MB | Serie | FluidNC | Actualización | `build/esp32s3_8048s043c_16mb_serial_fluidnc/` |
| `16mb_serial_grbl` | 16 MB | Serie | GRBL | Actualización | `build/esp32s3_8048s043c_16mb_serial_grbl/` |
| `16mb_wifi_grblhal` | 16 MB | WiFi | grblHAL | Serie, mDNS, Cliente de socket, Lua, Actualización | `build/esp32s3_8048s043c_16mb_wifi_grblhal/` |

Todas las variantes regulares activan `TFT_UI_SERVICE=ON` y `TFT_TOUCH_SERVICE=ON`.

### Variantes de fábrica (`FACTORY_VARIANTS`)

| Nombre | Memoria | CWD | Directorio de compilación |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s043c/Factory/` | `boards/esp32s3_8048s043c/Factory/build/factory_16mb/` |

La variante de fábrica genera los artefactos personalizados de bootloader y de tabla de particiones de los que dependen todas las variantes regulares. Se ejecuta desde el subdirectorio `Factory/` y produce su propia salida del instalador en `Factory/installer/ESP3D-FACTORY_16MB/`. Consulte [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) para conocer los detalles de la aplicación de fábrica.

---

## a14 Cambios en la compilación

- El nombre del directorio del instalador procede de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (pie de compilación, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `16mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Flujo del proceso de compilación

```mermaid
flowchart TD
    CLI(["python build_one.py variant_name [flags]"])
    CLI --> LOOKUP["Buscar el diccionario de variante\nen VARIANTS + FACTORY_VARIANTS"]
    LOOKUP --> MODE{¿Bandera?}

    MODE -- "--check" --> CHECK["check_variant()\nidf.py reconfigure\nvalidar solo cmake"]
    CHECK --> CHKRES{resultado}
    CHKRES -- 0 --> CHKOK(["OK"])
    CHKRES -- "distinto de 0" --> CHKFAIL(["FALLIDO"])

    MODE -- "--clean" --> CLEAN["Limpiar build_dir\nLimpiar installer_dir\nSi el cwd es factory: también limpiar el directorio principal de compilación"]
    CLEAN --> CLEANOK(["Hecho - no se generó ningún artefacto"])

    MODE -- "build" --> PREP["prepare_build_dir()\nComprobación de IDF_TARGET\nCrear directorio + escribir el marcador .idf_target"]
    PREP --> GENRES["generate_resources()\nDecodificar resource_variant_string()\nEjecutar generate_resources.py\n--variant --resolution --partition-csv --out"]
    GENRES --> RESOK{rc == 0?}
    RESOK -- no --> FAILRES(["FALLÓ\nGeneración de los recursos de la interfaz"])
    RESOK -- sí --> BUILD["run_cmake_build()\nidf.py -B build_dir ... build\nenv: IDF_TARGET=esp32s3, PROD_BUILD=ON"]
    BUILD --> BUILDOK{rc == 0?}
    BUILDOK -- no --> FAILBUILD(["FALLÓ\nCompilación cmake/ninja"])
    BUILDOK -- sí --> SIZE["_show_size_report()\nidf.py size  (informativo)"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?}
    FACTCHECK -- "factory variant\ncwd = Factory/" --> DONE

    FACTCHECK -- "variante normal" --> COPYFACT["copy_factory_artifacts()\nCheck Factory/installer/ESP3D-FACTORY_16MB/\n_factory_artifacts_complete()"]
    COPYFACT --> FACTPRES{bootloader_*.bin\npresent?}
    FACTPRES -- no --> AUTOBUILD["_build_missing_factory()\nLookup factory config\nRun build_variant(factory_16mb)"]
    AUTOBUILD --> COPYFACT2["Copy bootloader, partitions, ota_data\nto installer/config_name/ dir"]
    FACTPRES -- sí --> COPYFACT2
    COPYFACT2 --> VERIFYBL["Verify bootloader in installer/\nPrint file size to console"]
    VERIFYBL --> COPYUI["_copy_ui_resources_bin()\nCopy ui_resources_*.bin\nfrom build_dir to installer/"]
    COPYUI --> KITPACK["_package_user_resources_kit()\nBuscar ui_resources_manifest_*.json\nEjecutar package_user_resources_kit.py\n--out installer/config/ui_resources_kit/"]
    KITPACK --> LOGARTS["_log_firmware_artifacts()\nAñadir la sección FIRMWARE\na installer_history.log"]
    LOGARTS --> FLASHMAP["generate_flash_map()\nflash_mgr.py --generate\nProducir el mapa flash *.json"]
    FLASHMAP --> DONE(["OK"])
```

---

## 8. Flujo de datos: ensamblaje de artefactos

```mermaid
flowchart LR
    subgraph "fuente de la opción cmake"
        FLAGS["VARIANTS / FACTORY_VARIANTS\ndicts in variants.py"]
    end

    subgraph "generate_resources.py"
        RESGEN["ui_resources_*.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json"]
    end

    subgraph "idf.py build"
        IDFBUILD["firmware.bin\nfirmware.elf\n*.map"]
    end

    subgraph "Factory build (factory_16mb)"
        FACTBUILD["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin"]
    end

    subgraph "package_user_resources_kit.py"
        KITBUILD["ui_resources_kit/\n  build_ui_resources_from_manifest.py\n  resources_config.py\n  *.png  *.ttf  *.fnt"]
    end

    subgraph "flash_mgr.py --generate"
        FLASHMAP["ESP32S3_8048S043C_16MB_*.json\nflash address map"]
    end

    subgraph "installer/ESP32S3_8048S043C_16MB_radio_fw/"
        INSTALLER["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin\nfirmware.bin\nui_resources_*.bin\n*.json flash map\nui_resources_kit/\ninstaller_history.log"]
    end

    FLAGS -->|"argumentos de cmake"| RESGEN
    FLAGS -->|"argumentos de cmake"| IDFBUILD
    FLAGS -->|"make_variant_args"| FACTBUILD
    RESGEN --> INSTALLER
    IDFBUILD --> INSTALLER
    FACTBUILD --> INSTALLER
    KITBUILD --> INSTALLER
    FLASHMAP --> INSTALLER
    RESGEN -->|"JSON del manifiesto"| KITBUILD
    INSTALLER -->|"ruta del directorio de variante"| FLASHMAP
```

---

## 9. Dependencias entre módulos

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts (este módulo)"
        BO["build_one.py"]
        CM["common.py"]
        VA["variants.py"]
    end

    subgraph "Placas hermanas"
        FAC["esp32s3_8048s043c_factory\nAplicación de fábrica + bootloader personalizado"]
        BSP["esp32s3_8048s043c_bsp\nPaquete de soporte de placa"]
    end

    subgraph "Herramientas de compilación compartidas"
        GENRES["generate_resources.py\n(tools/build_scripts)"]
        KITPKG["package_user_resources_kit.py\n(tools/build_scripts)"]
        BLDMGR["build_mgr.py\n(tools/build_scripts)"]
    end

    subgraph "Herramientas de ejecución"
        ESPIDF["idf.py  (ESP-IDF v5.4.3)"]
        FLASHMGR["flash_mgr.py\n(tools/flash_scripts)"]
    end

    BO --> CM
    BO --> VA
    CM --> VA
    CM --> GENRES
    CM --> KITPKG
    CM --> FLASHMGR
    CM --> ESPIDF
    CM -->|"disparo automático si faltan artefactos"| FAC
    BLDMGR -->|"subprocess: python build_one.py"| BO
    FAC -->|"binarios de bootloader + tabla de particiones"| CM
    BSP -->|"compilado en el firmware mediante idf.py"| ESPIDF
```

**Relación con `build_mgr.py`**: El script `build_mgr.py` de nivel superior [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md) coordina compilaciones por lotes con varias placas y varias variantes llamando al `build_one.py` de cada placa como subproceso, pasando `--jobs=N` para la compilación paralela. Este módulo está diseñado para invocarse directamente por un desarrollador o como subproceso de `build_mgr.py`.

---

## 10. Uso

### Compilar una única variante

```bash
cd boards/esp32s3_8048s043c/build_scripts

python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py factory_16mb
```

### Listar todas las variantes disponibles

```bash
python build_one.py
```

Salida:
```
Usage: build_one.py <variant_name> [--clean] [--check]
Available variants:
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

### Limpiar antes de recompilar

```bash
python build_one.py 16mb_wifi_fluidnc --clean   # wipe artifacts only
python build_one.py 16mb_wifi_fluidnc            # then build fresh
```

### Validar la configuración de cmake sin compilar

```bash
python build_one.py 16mb_wifi_grblhal --check
```

### Compilación para desarrolladores (omitir `PROD_BUILD=ON`)

```bash
python build_one.py 16mb_serial_fluidnc --dev
```

### Compilación paralela

```bash
python build_one.py 16mb_wifi_fluidnc --jobs=8
```

### Entorno requerido

```bash
# ESP-IDF must be activated before running any build
. $IDF_PATH/export.sh          # Linux / macOS
%IDF_PATH%\export.bat          # Windows

# IDF_PATH must point to ESP-IDF v5.4.3
export IDF_PATH=/path/to/esp-idf
```

Si no se define `IDF_PATH`, `common.py` utiliza como alternativa `C:\Users\luc\esp\v5.4.3\esp-idf` y termina con un error claro si no encuentra `idf.py` en esa ruta.

---

## 11. Constantes de placa y entorno

| Constante | Valor | Propósito |
|---|---|---|
| `RESOLUTION` | `res_800_480` | Se pasa a `generate_resources.py` — selecciona la escala de imagen/fuente para el panel de 800×480 |
| `EXPECTED_IDF_TARGET` | `esp32s3` | Se escribe en el marcador `.idf_target`; las discrepancias provocan una limpieza completa del directorio de compilación |
| `_TARGET_MARKER` | `.idf_target` | Nombre del archivo de control del destino IDF por directorio de compilación |
| `PROD_BUILD=ON` | Definición de CMake | Se aplica salvo que esté presente la opción `--dev`; activa las optimizaciones de producción en `cmake/` |
| Subdirectorio del instalador de fábrica | `ESP3D-FACTORY_16MB` | Nombre fijo que coincide con la ruta de salida de `cmake/targets.cmake` para la compilación de fábrica |

### Estructura del directorio de compilación

```
<REPO_ROOT>/
├── build/
│   ├── esp32s3_8048s043c_16mb_wifi_fluidnc/       ← idf.py -B target
│   │   ├── .idf_target                             ← "esp32s3"
│   │   ├── esp3d_ui_offsets.h                      ← generate_resources output
│   │   ├── ui_resources_16mb_wifi_fluidnc.bin
│   │   ├── ui_resources_manifest_16mb_wifi_fluidnc.json
│   │   └── ... (cmake / ninja artifacts)
│   └── esp32s3_8048s043c_16mb_serial_grbl/
│       └── ...
│
├── installer/
│   └── ESP32S3_8048S043C_16MB_wifi_fluidnc/
│       ├── firmware.bin                             ← from idf.py build
│       ├── bootloader_16MB.bin                      ← from factory_16mb build
│       ├── partitions_16MB.bin                      ← from factory_16mb build
│       ├── ota_data_initial.bin                     ← from factory_16mb build
│       ├── ui_resources_16mb_wifi_fluidnc.bin       ← from generate_resources
│       ├── ESP32S3_8048S043C_16MB_wifi_fluidnc.json ← from flash_mgr
│       ├── ui_resources_kit/                        ← from package_user_resources_kit
│       └── installer_history.log
│
└── boards/esp32s3_8048s043c/
    └── Factory/
        └── installer/
            └── ESP3D-FACTORY_16MB/                  ← factory build output (source)
                ├── bootloader_16MB.bin
                ├── partitions_16MB.bin
                └── ota_data_initial.bin
```

## Ver también

- **[esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)** — Board Support Package: controlador de la pantalla RGB ST7262, táctil GT911, inicialización de LVGL, callback de volcado basado en vsync, arbitraje de SD con `bsp_accessFs`/`bsp_releaseFs`
- **[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)** — Aplicación de fábrica: interfaz de calibración táctil, flujo de actualización por SD, gestión de particiones OTA, hooks personalizados del bootloader
- **[Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)** — Herramientas de compilación compartidas: `build_mgr.py` (compilaciones por lotes), `generate_resources.py` (partición de recursos de la interfaz de usuario), `package_user_resources_kit.py`, scripts de informe de tamaño
- **[esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md)** — Scripts de compilación de la placa hermana (mismo patrón de tres archivos, con distinta resolución de pantalla y variantes)
- **[esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md)** — Placa hermana de 800×480 con el mismo tipo de panel RGB pero un BSP diferente
- **[docs/guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)** — Guía de compilación a nivel de proyecto: configuración de IDF, indicadores de funciones, estrategia de particiones
- **[docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Formato de la partición de recursos de la interfaz de usuario, API de `generate_resources.py`, flujo de trabajo de actualización con tarjeta SD
