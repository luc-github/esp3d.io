---
title: "esp32_3248s035r_build_scripts"
---

# esp32\_3248s035r\_build\_scripts

Scripts de automatización de compilación para la placa **ESP32-3248S035R** (ESP32, 4 MB de flash, pantalla ST7796 SPI de 480 × 320 con **táctil resistivo XPT2046**). Estos tres scripts de Python definen cada *variante* de firmware con nombre para esta placa y orquestan el canal de compilación completo: generación de recursos de la interfaz, compilación con ESP-IDF, inyección del artefacto de fábrica, ensamblado del instalador y generación del mapa de flash.

La placa `esp32_3248s035r` es la hermana con táctil resistivo de `esp32_3248s035c`. Ambas placas comparten la misma pantalla ST7796 y el patrón idéntico de script de compilación de tres archivos, pero difieren en su subsistema táctil (XPT2046 resistivo frente a GT911 capacitivo) y en el paso `touch_calibrate()` que es propio de esta variante.

---

## Tabla de contenidos

1. [Posición del módulo](#1-posición-del-módulo)
2. [Descripción general del archivo](#2-descripción-general-de-archivos)
3. [Sistema de variantes](#3-sistema-de-variantes)
4. [Canal de compilación](#4-pipeline-de-compilación)
5. [Convenciones de directorios y rutas](#5-convenciones-de-directorios-y-rutas)
6. [Referencia de componentes](#6-referencia-de-componentes)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Entorno y requisitos previos](#7-entorno-y-requisitos-previos)
8. [Uso](#8-uso)
9. [Añadir una nueva variante](#9-añadir-una-nueva-variante)
10. [Dependencias entre módulos](#10-dependencias-entre-módulos)

---

## 1. Posición del módulo

Este módulo es uno de los tres submódulos hermanos que juntos forman el paquete completo de la placa `esp32_3248s035r`. Los otros dos hermanos están documentados por separado:

- **[esp32\_3248s035r\_factory](esp32_3248s035r_factory.md)** — las fuentes de la app Factory cuyo resultado de compilación (bootloader, tabla de particiones, binario de fábrica) copia este módulo en el directorio del instalador de cada variante normal.
- **[esp32\_3248s035r\_bsp](esp32_3248s035r_bsp.md)** — el Board Support Package (inicialización de la placa, conexión de LVGL, calibración del XPT2046, eventos de control) compilado en cada variante de firmware.

Los scripts de compilación también invocan utilidades de **[Herramientas de compilación, recursos y desarrollo](Build_and_Development_Tools.md)** para la generación de recursos de la interfaz y el empaquetado del kit de instalación.

```mermaid
graph TD
    BSP["esp32_3248s035r_bsp<br/>(board_init, LVGL, calibración táctil XPT2046)"]
    FACTORY["esp32_3248s035r_factory<br/>(aplicación de fábrica, bootloader)"]
    BUILD["esp32_3248s035r_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035R_4MB_…/"]

    BUILD -->|"indicadores -D de cmake"| IDF
    BUILD -->|"llamadas"| TOOLS
    FACTORY -->|"bootloader + particiones<br/>+ factory.bin"| INSTALLER
    BSP -->|"compilado en el firmware"| IDF
    IDF -->|"firmware.bin + datos OTA"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

La placa hermana `esp32_3248s035c` utiliza una estructura idéntica de tres archivos; consulte **[esp32\_3248s035c\_build\_scripts](esp32_3248s035c_build_scripts.md)** para comparar.

---

## 2. Descripción general de archivos

| Archivo | Función |
|------|------|
| `variants.py` | Declara cada variante de compilación con nombre como un dict de Python con las opciones de cmake, el directorio de trabajo y el directorio de compilación. Fuente única de verdad sobre *qué* se puede compilar. |
| `common.py` | Implementa todo el pipeline de compilación — limpieza, invocación de cmake, generación de recursos, inyección del artefacto de fábrica, ensamblado del instalador y generación del flash-map. |
| `build_one.py` | Punto de entrada CLI ligero. Analiza el nombre de la variante desde `sys.argv` y luego delega en `check_variant()` o `build_variant()` de `common.py`. |

```mermaid
graph LR
    CLI["build_one.py<br/>(punto de entrada CLI)"]
    COMMON["common.py<br/>(lógica del pipeline)"]
    VARIANTS["variants.py<br/>(registro de variantes)"]

    CLI -->|"importa VARIANTS, FACTORY_VARIANTS"| VARIANTS
    CLI -->|"llama a build_variant() / check_variant()"| COMMON
    COMMON -->|"lee cmake / cwd / build_dir"| VARIANTS
```

## 3. Sistema de variantes

### 3.1 Principio de diseño

Cada variante es un `dict` de Python sencillo con cuatro claves:

| Clave | Tipo | Descripción |
|-----|------|-------------|
| `name` | `str` | Identificador legible por humanos, también usado como sufijo del directorio de compilación |
| `cmake` | `list[str]` | Lista ordenada de argumentos `-D KEY=VALUE` que se pasan literalmente a `idf.py` |
| `cwd` | `str` | Directorio de trabajo para `idf.py` (`REPO_ROOT` para las variantes regulares, `FACTORY_DIR` para la variante de fábrica) |
| `build_dir` | `str` | Ruta absoluta al directorio de artefactos de compilación |

### 3.2 Registro de variantes (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTAS (firmware normal)"]
        V1["4mb_wifi_fluidnc<br/>WIFI · SOCKET_CLIENT · FluidNC"]
        V2["4mb_serial_fluidnc<br/>SERIAL · FluidNC"]
        V3["4mb_serial_grbl<br/>SERIAL · GRBL"]
        V4["4mb_wifi_grblhal<br/>WIFI · SOCKET_CLIENT · grblHAL"]
    end
    FV1 -->|"artefactos requeridos por"| V1
    FV1 -->|"artefactos requeridos por"| V2
    FV1 -->|"artefactos requeridos por"| V3
    FV1 -->|"artefactos requeridos por"| V4
```

#### Matriz de características

| Variante | Memoria | Transporte | Firmware | MDNS | Cliente de socket | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + serie | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | Serie | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | Serie | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + serie | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | Serie | Marlin (base para a14, SD + Factory) | — | — | — |
| `factory_4mb` *(especial)* | 4 MB | — | Factory App | — | — | — |

> **Nota:** `SOCKET_CLIENT_SERVICE=ON` dedica la radio WiFi al enlace TCP del CNC. `WEBUI_SERVER` y `WS_SERVER_SERVICE` están deliberadamente en OFF: `cmake/sanity_check.cmake` lo exige cuando `SOCKET_CLIENT_SERVICE` está en ON.

> **Nota sobre Bluetooth:** Actualmente no hay variantes BT definidas para esta placa. `ROOT_CMAKE_OPTIONS` incluye `BT_SERVICE`, `BT_SERIAL_SERVICE` y `BT_BLE_SERVICE` para mantener la coherencia de los flags entre placas, pero habilitar BT y WiFi al mismo tiempo está prohibido (esta placa no tiene PSRAM; `sanity_check.cmake` exige la exclusión mutua).

### 3.3 `make_variant_args()` — Generación de flags

`make_variant_args()` empieza estableciendo **todas** las opciones cmake conocidas en `OFF` (`DEFAULT_OFF_CMAKE_ARGS`) y después sobrescribe de forma selectiva flags concretos a `ON`. Esto evita que valores obsoletos de la caché de cmake de un perfil de compilación anterior se filtren en el actual.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035R=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035R=OFF', …,
#      '-D', 'ESP32_3248S035R=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["Lista de ROOT_CMAKE_OPTIONS<br/>(todas las placas / memoria / transporte /<br/>firmware / indicadores de funciones)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035R=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["Lista de argumentos de cmake<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035R=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

La lista final se añade a la línea de comandos de `idf.py`, de modo que las entradas `-D` posteriores anulan a las anteriores para las opciones que se activan.

`ROOT_CMAKE_OPTIONS` cubre seis categorías:

| Categoría | Ejemplos |
|----------|---------|
| Selección de placa | `ESP32_3248S035R`, `ESP32_3248S035C`, `ESP32S3_4827S043C`, … |
| Memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Destino de firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transportes | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Características | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

---

## 4. Pipeline de compilación

**Cambios de compilación en a14:**

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración. `copy_factory_artifacts(cmake_args, build_dir)` también lo usa.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (registro final de compilación, ver [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `4mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Compilación completa

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"¿Flag --clean?"}
    WIPE["clean_build_dir(build_dir)\nclean installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → wipe if IDF_TARGET mismatch\n• write .idf_target marker = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• derive variant string (e.g. '4mb_wifi_fluidnc')\n• call generate_resources.py --variant … --resolution res_480_320\n• output: ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"¿rc != 0?"}
    FAIL_RES(["FALLÓ: generación de ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 forced in env\n• CMAKE_BUILD_PARALLEL_LEVEL from --jobs=N"]
    CMAKE_FAIL{"¿rc != 0?"}
    FAIL_BUILD(["FALLÓ: compilación de cmake"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT?\n(regular variant)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• origen: Factory/installer/ESP3D-FACTORY_4MB/\n• compilar automáticamente factory si faltan los artefactos\n• copiar bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin\n• registrar en installer_history.log"]
    FACTORY_FAIL{"¿rc != 0?"}
    FAIL_FACTORY(["FALLO: artefactos de factory"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• copiar ui_resources_*.bin en installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• llamar a package_user_resources_kit.py\n• salida: installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• añadir la sección FIRMWARE a installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• llamar a flash_mgr.py --variant-dir … --generate\n• salida: installer/<config>/<config>.json"]
    OK(["return 0 - OK"])

    START --> CLEAN
    CLEAN -- sí --> WIPE --> RETURN_CLEAN
    CLEAN -- no --> PREPARE --> GEN_RES
    GEN_RES --> GEN_FAIL
    GEN_FAIL -- sí --> FAIL_RES
    GEN_FAIL -- no --> CMAKE
    CMAKE --> CMAKE_FAIL
    CMAKE_FAIL -- sí --> FAIL_BUILD
    CMAKE_FAIL -- no --> SIZE --> FACTORY_CHECK
    FACTORY_CHECK -- sí --> COPY_FACTORY --> FACTORY_FAIL
    FACTORY_FAIL -- sí --> FAIL_FACTORY
    FACTORY_FAIL -- no --> COPY_UI --> PKG_KIT --> LOG --> FLASHMAP --> OK
    FACTORY_CHECK -- no --> OK
```

### 4.2 `check_variant()` — Solo validación de la configuración

Una ruta ligera que ejecuta `idf.py reconfigure` (solo la pasada de configuración de cmake, sin compilación) para validar las flags de cmake sin producir ningún binario. Útil para detectar errores de configuración rápidamente antes de una compilación completa.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir añade los flags reconfigure"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED: mostrar el error, devolver rc"])
    OK(["OK: devolver 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- sí --> FAIL_OUT
    FAIL -- no --> OK
```

### 4.3 Auto-arranque de los artefactos de la variante factory

Las variantes normales dependen de los binarios de bootloader y de la tabla de particiones compilados por la variante factory. `copy_factory_artifacts()` implementa una dependencia auto-reparable: si `Factory/installer/ESP3D-FACTORY_4MB/` está ausente o incompleto (no hay ningún `bootloader_*.bin` presente), activa automáticamente `build_variant(factory_4mb)` antes de continuar.

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"¿Se encontró bootloader_*.bin?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"¿Los artefactos están completos ahora?"}
    ERROR(["ERROR: no se pueden generar los artefactos de fábrica"])
    COPY["copiar todos los archivos excepto size_report.txt\n→ installer/<config_name>/\nañadir a installer_history.log"]
    DONE(["return 0"])

    CHECK --> PRESENT
    PRESENT -- sí --> COPY --> DONE
    PRESENT -- no --> BUILD_FACTORY --> VERIFY
    VERIFY -- sí --> COPY
    VERIFY -- no --> ERROR
```

> **Por qué se excluye `size_report.txt`:** La compilación de fábrica escribe su propio `size_report.txt`. Copiarlo sobrescribiría el informe de tamaño de la variante normal, que `build_mgr.py` escribe por separado.

### 4.4 Protección de IDF\_TARGET

`prepare_build_dir()` escribe un archivo marcador `.idf_target` y borra el directorio de compilación si el destino en caché no coincide con `"esp32"`. Esto evita que un directorio de compilación obsoleto de ESP32-S3 provoque una compilación incorrecta silenciosa.

```mermaid
flowchart LR
    DIR_EXISTS{"¿build_dir existe?"}
    READ_MARKER["leer .idf_target"]
    MATCH{"¿cached == 'esp32'?"}
    WIPE["shutil.rmtree(build_dir)\n(discrepancia: borrar)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE["escribir .idf_target = 'esp32'"]

    DIR_EXISTS -- sí --> READ_MARKER --> MATCH
    MATCH -- no --> WIPE --> MKDIR --> WRITE
    MATCH -- sí --> WRITE
    DIR_EXISTS -- no --> MKDIR --> WRITE
```

---

## 5. Convenciones de directorios y rutas

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035r_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest consumed by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035R_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory build
│       ├── partitions_4mb.bin             ← from Factory build
│       ├── factory_4MB.bin                ← from Factory build
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone user customization kit
│       ├── ESP32_3248S035R_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035r/
    ├── build_scripts/                     ← this module
    │   ├── build_one.py
    │   ├── common.py
    │   └── variants.py
    ├── Factory/
    │   ├── build/factory_4mb/             ← factory app build artifacts
    │   └── installer/
    │       └── ESP3D-FACTORY_4MB/         ← factory installer output (source for copy)
    ├── resources/                         ← (optional) board-specific UI overrides
    ├── partitions_4mb.csv
    └── flash_params.json                  ← (optional) board flash parameters for flash_mgr
```

### Nombres de los directorios del instalador

`build_config_name()` deriva el nombre del subdirectorio del instalador a partir de las banderas de cmake:

```
ESP32_3248S035R_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035R_4MB_wifi_fluidnc
  ESP32_3248S035R_4MB_serial_grbl
  ESP32_3248S035R_4MB_wifi_grblhal
```

Tokens de radio: `wifi`, `serial`, `bt`, `bt_serial`, `bt_ble`.

Para la variante de fábrica (`cwd == FACTORY_DIR`), en su lugar se usa el nombre fijo `ESP3D-FACTORY_4MB`.

### Cadena de variante de recursos

`resource_variant_string()` deriva el argumento `--variant` para `generate_resources.py`:

```
<N>mb_<transport>_<firmware>

Examples:
  4mb_wifi_fluidnc
  4mb_serial_grbl
  4mb_wifi_grblhal
```

Devuelve `None` para la variante de fábrica (no se genera ninguna partición de recursos de UI para ella).

---

## 6. Referencia de componentes

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Genera la lista de argumentos de cmake para una variante. Parte de `DEFAULT_OFF_CMAKE_ARGS` (todas las flags de `ROOT_CMAKE_OPTIONS` en `OFF`) y añade cada elemento de `on_flags` como `-D <flag>` para cambiarlo a `ON`.

#### `VARIANTS`

| Clave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_marlin` |

Todas las variantes regulares comparten: `ESP32_3248S035R=ON`, `MEMORY_4_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SD_CARD_SERVICE=ON`, `UPDATE_SERVICE=ON`, `FACTORY_SERVICE=ON`.

#### `FACTORY_VARIANTS`

| Clave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035r/Factory` | `Factory/build/factory_4mb` |

La variante de fábrica define solo `MEMORY_4_MB=ON` y `MEMORY_8_MB=OFF`; todas las flags de funciones las controla el CMakeLists de Factory.

#### Constantes de ruta

| Constante | Valor |
|----------|-------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Raíz del repositorio (dos niveles por encima de `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<BOARD_ROOT>/Factory/build/` |

---

### 6.2 `common.py`

#### Constantes

| Nombre | Valor / Origen |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Dos niveles por encima de `build_scripts/` |
| `IDF_PATH` | Variable de entorno `$IDF_PATH`; valor predeterminado `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (fijo para el panel de 480 × 320 de esta placa) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Funciones públicas

| Función | Firma | Propósito |
|----------|-----------|---------| 
| `build_variant` | `(config: dict) → int` | Ejecuta todo el pipeline de compilación de una variante |
| `check_variant` | `(config: dict) → int` | Ejecuta solo la reconfiguración de cmake (sin compilación) |
| `installer_dir_for` | `(config: dict) → str \| None` | Calcula la ruta del directorio de salida del instalador |
| `generate_flash_map` | `(config: dict)` | Invoca `flash_mgr.py --generate` tras una compilación correcta |

#### Funciones internas

| Función | Propósito |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Analiza los pares `-D KEY=VALUE` de la lista de argumentos de cmake en un `dict` |
| `build_config_name(cmake_args)` | Obtiene el nombre del subdirectorio del instalador a partir de las flags de cmake |
| `resource_variant_string(cmake_args)` | Obtiene la cadena para `generate_resources.py --variant`; `None` para la variante de fábrica |
| `generate_resources(cmake_args, build_dir)` | Llama a `generate_resources.py` para generar el binario de la partición de recursos de la UI |
| `copy_factory_artifacts(cmake_args)` | Copia los binarios de bootloader/partición del instalador de fábrica; activa automáticamente la compilación de fábrica si no están |
| `_factory_artifacts_complete(source_dir)` | Devuelve `True` solo si `source_dir` contiene un archivo `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Localiza y compila la variante de fábrica cuya salida es `source_dir` |
| `prepare_build_dir(build_dir)` | Asegura que exista el directorio de compilación; escribe el marcador `.idf_target`; lo borra si el destino no coincide |
| `_ensure_clean_build_dir(build_dir)` | Lee el marcador `.idf_target`; llama a `shutil.rmtree` si no coincide con `"esp32"` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Invoca `idf.py … build` con `IDF_TARGET=esp32` forzado en el entorno |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Invoca `idf.py … reconfigure` con `IDF_TARGET=esp32` forzado en el entorno |
| `_show_size_report(build_dir, cwd)` | Imprime la salida de `idf.py size` tras una compilación correcta |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia `ui_resources_*.bin` del directorio de compilación al directorio del instalador |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Llama a `package_user_resources_kit.py` para ensamblar el kit independiente para el usuario final |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Añade entradas `FACTORY`/`FIRMWARE` con marca de tiempo a `installer_history.log` |
| `clean_build_dir(build_dir)` | Elimina el directorio de compilación mediante `shutil.rmtree` |
| `ensure_idf_py()` | Verifica que exista `IDF_PY`; aborta con un mensaje claro si no |
| `_get_jobs_env_value()` | Analiza `--jobs=N` de `sys.argv`; se propaga mediante `CMAKE_BUILD_PARALLEL_LEVEL` |

#### Nota sobre el paralelismo — `_get_jobs_env_value()`

`idf.py` no tiene la opción de CLI `-j` / `--jobs`. En su lugar, el número de trabajos se define mediante la variable de entorno `CMAKE_BUILD_PARALLEL_LEVEL`, que el paso `cmake --build` subyacente respeta independientemente del generador de compilación (Ninja o Make).

---

### 6.3 `build_one.py`

#### `main()`

La única función de `build_one.py`. Combina `FACTORY_VARIANTS` y `VARIANTS`, busca el nombre de la variante solicitada y delega en `check_variant()` o `build_variant()`.

```mermaid
flowchart TD
    ARGV["sys.argv[1:]"]
    NAMES["filtrar args sin bandera → nombres"]
    EMPTY{"¿nombres vacíos?"}
    LISTALL["print usage + all variant names\nsys.exit(1)"]
    LOOKUP{"name in\nall_variants?"}
    ERROR["print error + available names\nsys.exit(1)"]
    CHECKFLAG{"--check\nin args?"}
    CV["check_variant(all_variants[name])\nsys.exit(rc)"]
    BV["build_variant(all_variants[name])\nsys.exit(rc)"]

    ARGV --> NAMES --> EMPTY
    EMPTY -- sí --> LISTALL
    EMPTY -- no --> LOOKUP
    LOOKUP -- no --> ERROR
    LOOKUP -- sí --> CHECKFLAG
    CHECKFLAG -- sí --> CV
    CHECKFLAG -- no --> BV
```

`--clean` no se analiza en `build_one.py`: se lee directamente de `sys.argv` dentro de `build_variant()` en `common.py`.

---

## 7. Entorno y requisitos previos

| Requisito | Detalles |
|-------------|---------|
| Python | 3.x (se invoca como `sys.executable`) |
| ESP-IDF | v5.4.3, activado en el shell (`IDF_PATH` debe estar definido, o debe existir la ruta predeterminada de Windows) |
| CMake | Incluido con ESP-IDF |
| Ninja / Make | Incluido con ESP-IDF |
| `--jobs=N` | Opcional; se reenvía mediante `CMAKE_BUILD_PARALLEL_LEVEL` a la compilación cmake subyacente |

Defina `IDF_PATH` para anular la ruta de instalación predeterminada:

```bash
export IDF_PATH=/path/to/esp-idf
python build_one.py 4mb_wifi_fluidnc
```

---

## 8. Uso

```bash
# Navigate to the board's build_scripts directory
cd boards/esp32_3248s035r/build_scripts

# List all available variants
python build_one.py

# Build a specific variant
python build_one.py 4mb_wifi_fluidnc
python build_one.py 4mb_serial_grbl
python build_one.py 4mb_serial_fluidnc
python build_one.py 4mb_wifi_grblhal

# Build the factory variant
python build_one.py factory_4mb

# Validate cmake configuration only (no compilation)
python build_one.py 4mb_wifi_grblhal --check

# Clean build artifacts and installer output, then exit (no rebuild)
python build_one.py 4mb_wifi_fluidnc --clean

# Build with parallel jobs (forwarded to cmake via CMAKE_BUILD_PARALLEL_LEVEL)
python build_one.py 4mb_serial_fluidnc --jobs=8

# Development build (skips -D PROD_BUILD=ON)
python build_one.py 4mb_wifi_fluidnc --dev
```

Códigos de salida: `0` = éxito, distinto de cero = error (se propagan directamente desde `build_variant` / `check_variant`).

---

## 9. Añadir una nueva variante

1. Abra `boards/esp32_3248s035r/build_scripts/variants.py`.
2. Llame a `make_variant_args()` con las banderas deseadas y añada la entrada a `VARIANTS`:

    ```python
    "4mb_bt_ble_grblhal": {
        "name": "4mb_bt_ble_grblhal",
        "cmake": make_variant_args(
            "ESP32_3248S035R=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBLHAL=ON",
            "SERIAL_SERVICE=ON",
            "BT_SERVICE=ON",
            "BT_BLE_SERVICE=ON",
            "TFT_UI_SERVICE=ON",
            "TFT_TOUCH_SERVICE=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
            "FACTORY_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "esp32_3248s035r_4mb_bt_ble_grblhal"),
    },
    ```

3. Validar la configuración de cmake: `python build_one.py 4mb_bt_ble_grblhal --check`
4. Compilar: `python build_one.py 4mb_bt_ble_grblhal`

> ⚠️ **Exclusión mutua entre Bluetooth y WiFi:** Esta placa no tiene PSRAM. `cmake/sanity_check.cmake` rechaza las combinaciones de `BT_SERVICE` y `WIFI_SERVICE`.

---

## 10. Dependencias entre módulos

```mermaid
graph TD
    THIS["esp32_3248s035r_build_scripts"]

    FACTORY["esp32_3248s035r_factory<br/>Aplicación de fábrica - bootloader_4MB.bin,<br/>partitions_4mb.bin, factory_4MB.bin"]

    BSP["esp32_3248s035r_bsp<br/>board_init, LVGL, calibración de XPT2046,<br/>control_events - compilado en el firmware"]

    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py<br/>build_mgr.py (llama a build_one.py)"]

    IDF["ESP-IDF v5.4.3<br/>idf.py"]

    FLASH["tools/flash_scripts/flash_mgr.py<br/>generación del mapa de grabación"]

    SANITY["cmake/sanity_check.cmake<br/>impone la exclusión de BT/WiFi,<br/>SOCKET_CLIENT frente a WebUI"]

    THIS -->|"copy_factory_artifacts()\nauto-triggers if artifacts missing"| FACTORY
    THIS -->|idf.py compila el BSP como componente| BSP
    THIS -->|"subprocess: generate_resources.py\nsubprocess: package_user_resources_kit.py"| TOOLS
    THIS -->|subprocess: idf.py build / reconfigure| IDF
    THIS -->|subprocess: flash_mgr.py --generate| FLASH
    IDF -->|"evalúa en tiempo de configuración"| SANITY
```

| Dependencia | Dirección | Naturaleza |
|------------|-----------|--------|
| `esp32_3248s035r_factory` | Tiempo de compilación | `copy_factory_artifacts()` copia su salida; la compila automáticamente si no está presente |
| `esp32_3248s035r_bsp` | Tiempo de compilación | Compilado por `idf.py` como un componente de ESP-IDF del firmware principal |
| `tools_build_scripts` (generate_resources) | Subproceso en tiempo de ejecución | Genera `ui_resources_*.bin` y `esp3d_ui_offsets.h` antes de que se ejecute `idf.py` |
| `tools_build_scripts` (package_user_resources_kit) | Subproceso en tiempo de ejecución | Ensambla el kit independiente de personalización de la interfaz para el usuario final |
| `tools_build_scripts` (build_mgr) | Llamador | Invoca a `build_one.py` como subproceso para compilaciones por lotes de varias placas |
| `tools/flash_scripts/flash_mgr.py` | Subproceso en tiempo de ejecución | Genera el JSON del mapa de grabación de la variante para el instalador web |
| `cmake/sanity_check.cmake` | Tiempo de compilación | Impone la exclusividad de transporte (BT frente a WiFi, SOCKET_CLIENT frente a WebUI/WS) |
