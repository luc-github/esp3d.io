---
title: "esp32_3248s035c_build_scripts"
---

# esp32\_3248s035c\_build\_scripts

Scripts de automatización de compilación para la placa **ESP32-3248S035C** (ESP32, 4 MB de memoria flash, pantalla ST7796 SPI de 480 × 320 con táctil capacitivo GT911). Estos tres scripts de Python definen cada *variante* de firmware con nombre para esta placa y orquestan el pipeline de compilación completo: generación de recursos de la interfaz, compilación con ESP-IDF, inyección de artefactos de fábrica, ensamblado del instalador y generación del mapa de flash.

---

## Tabla de contenidos

1. [Posición del módulo](#1-posición-del-módulo)
2. [Descripción general del archivo](#2-descripción-general-de-los-archivos)
3. [Sistema de variantes](#3-sistema-de-variantes)
4. [Pipeline de compilación](#4-pipeline-de-compilación)
5. [Convenciones de directorios y rutas](#5-convenciones-de-directorios-y-rutas)
6. [Referencia de componentes](#6-referencia-de-componentes)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Entorno y requisitos previos](#7-entorno-y-requisitos-previos)
8. [Uso](#8-uso)
9. [Dependencias entre módulos](#9-dependencias-entre-módulos)

---

## 1. Posición del módulo

Este módulo es uno de tres submódulos hermanos que juntos forman el paquete completo de la placa `esp32_3248s035c`. Los otros dos hermanos están documentados por separado:

- **[esp32\_3248s035c\_factory](esp32_3248s035c_factory.md)** — las fuentes de la aplicación Factory cuyo resultado de compilación este módulo copia en el directorio del instalador de cada variante normal.
- **[esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md)** — el Board Support Package compilado en cada variante de firmware.

Los scripts de compilación también invocan utilidades de **[tools\_build\_scripts](tools_build_scripts.md)** para la generación de recursos de la interfaz y el empaquetado del kit de instalación.

```mermaid
graph TD
    BSP["esp32_3248s035c_bsp<br/>(board_init, LVGL, touch)"]
    FACTORY["esp32_3248s035c_factory<br/>(app de fábrica, bootloader)"]
    BUILD["esp32_3248s035c_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]

    BUILD -->|"cmake -D flags"| IDF
    BUILD -->|"llamadas"| TOOLS
    FACTORY -->|"bootloader + particiones<br/>+ factory.bin"| INSTALLER
    BSP -->|"compilado en el firmware"| IDF
    IDF -->|"firmware.bin + datos OTA"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

---

## 2. Descripción general de los archivos

| Archivo | Rol |
|------|------|
| `variants.py` | Declara cada variante de compilación con nombre como un dict de Python con las opciones de cmake, el directorio de trabajo y el directorio de compilación. Fuente única de verdad sobre *qué* se puede compilar. |
| `common.py` | Implementa todo el pipeline de compilación: limpieza, invocación de cmake, generación de recursos, inyección del artefacto de fábrica, ensamblado del instalador y generación del mapa de grabación. |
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

---

## 3. Sistema de variantes

### 3.1 Principio de diseño

Cada variante es un `dict` de Python sencillo con cuatro claves:

| Clave | Tipo | Descripción |
|-----|------|-------------|
| `name` | `str` | Identificador legible por humanos, también usado como sufijo del directorio de compilación |
| `cmake` | `list[str]` | Lista ordenada de argumentos `-D KEY=VALUE` pasados literalmente a `idf.py` |
| `cwd` | `str` | Directorio de trabajo para `idf.py` (`REPO_ROOT` para las variantes regulares, `FACTORY_DIR` para la variante de fábrica) |
| `build_dir` | `str` | Ruta absoluta al directorio de artefactos de compilación |

### 3.2 Registro de variantes (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTAS (firmware habitual)"]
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
| `4mb_serial_fluidnc` | 4 MB | serie | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | serie | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + serie | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | serie | Marlin (preparación para a14) | — | — | — |
| `factory_4mb` *(especial)* | 4 MB | — | Factory App | — | — | — |

> **Nota:** `SOCKET_CLIENT_SERVICE=ON` se utiliza para el control CNC por WiFi (socket TCP con la máquina). `WEBUI_SERVER` y `WS_SERVER_SERVICE` están deliberadamente en OFF: el radio WiFi queda dedicado al enlace CNC. Consulte la [matriz de recursos de características](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para conocer la justificación.

### 3.3 `make_variant_args()` — Generación de flags

`make_variant_args()` empieza estableciendo **todas** las opciones cmake conocidas en `OFF` (`DEFAULT_OFF_CMAKE_ARGS`) y después sobrescribe de forma selectiva flags concretos a `ON`. Esto evita que valores obsoletos de la caché de cmake de una compilación anterior con otro perfil se filtren en la actual.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035C=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035C=OFF', …,
#      '-D', 'ESP32_3248S035C=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["Lista de ROOT_CMAKE_OPTIONS<br/>(todas las placas / memoria / transporte /<br/>firmware / opciones de funciones)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035C=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["Lista de argumentos de cmake<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035C=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

La lista final se añade a la línea de comandos de `idf.py` para que las entradas `-D` posteriores anulen a las anteriores en las flags que se están activando.

---

## 4. Pipeline de compilación

**Cambios en la compilación de a14:**

- El nombre del directorio del instalador procede de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración. `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaje con la variante con o sin registros (trailer de compilación, see [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `4mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Compilación completa

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"¿Indicador --clean?"}
    WIPE["clean_build_dir(build_dir)\nlimpiar installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → borrar si IDF_TARGET no coincide\n• escribir el marcador .idf_target = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• derivar la cadena de variante (p. ej. '4mb_wifi_fluidnc')\n• llamar a generate_resources.py --variant … --resolution res_480_320\n• salida: ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"¿rc != 0?"}
    FAIL_RES(["FALLÓ: generación de ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 forzado en el entorno\n• CMAKE_BUILD_PARALLEL_LEVEL a partir de --jobs=N"]
    CMAKE_FAIL{"¿rc != 0?"}
    FAIL_BUILD(["FALLÓ: compilación de cmake"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"¿cwd == REPO_ROOT?\n(variente normal)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• origen: Factory/installer/ESP3D-FACTORY_4MB/\n• compilar automáticamente factory si faltan los artefactos\n• copiar bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin\n• registrar en installer_history.log"]
    FACTORY_FAIL{"¿rc != 0?"}
    FAIL_FACTORY(["ERROR: artefactos de factory"])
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

### 4.2 `check_variant()`: solo validación de la configuración

Una ruta ligera que ejecuta `idf.py reconfigure` (solo la pasada de configuración de cmake, sin compilación) para validar las opciones de cmake sin producir ningún binario.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir reconfigura las opciones"]
    FAIL{"¿rc != 0?"}
    FAIL_OUT(["FALLÓ: mostrar error, devolver rc"])
    OK(["OK: devolver 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- sí --> FAIL_OUT
    FAIL -- no --> OK
```

### 4.3 Autoarranque de los artefactos de la variante de fábrica

Las variantes normales dependen de los binarios del bootloader y de la tabla de particiones compilados por la variante de fábrica. `copy_factory_artifacts()` implementa una dependencia autocurativa:

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\n¿encontrado?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artefactos\n¿completos ahora?"}
    ERROR(["ERROR: no se pueden generar los artefactos de fábrica"])
    COPY["copiar todos los archivos excepto size_report.txt\n→ installer/<config_name>/\nañadir a installer_history.log"]
    DONE(["return 0"])

    CHECK --> PRESENT
    PRESENT -- sí --> COPY --> DONE
    PRESENT -- no --> BUILD_FACTORY --> VERIFY
    VERIFY -- sí --> COPY
    VERIFY -- no --> ERROR
```

### 4.4 Protección de IDF_TARGET

Para evitar que los directorios de compilación obsoletos procedentes de otro destino de chip (por ejemplo, una compilación para ESP32-S3) provoquen una compilación incorrecta silenciosa, `prepare_build_dir()` escribe un archivo marcador `.idf_target` y vacía el directorio si el destino en caché no coincide con `"esp32"`.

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
│   └── esp32_3248s035c_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest used by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035C_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory (factory_4mb variant)
│       ├── partitions_4mb.bin             ← from Factory
│       ├── factory_4MB.bin                ← from Factory
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone customization kit
│       │   └── …                          ← see tools_build_scripts
│       ├── ESP32_3248S035C_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035c/
    ├── build_scripts/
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

### Nombre del directorio del instalador

`build_config_name()` deriva el nombre del subdirectorio del instalador a partir de las flags de cmake:

```
ESP32_3248S035C_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035C_4MB_wifi_fluidnc
  ESP32_3248S035C_4MB_serial_grbl
  ESP32_3248S035C_4MB_wifi_grblhal
```

Para la variante de fábrica (`cwd == FACTORY_DIR`), en su lugar se usa el nombre fijo `ESP3D-FACTORY_4MB`.

---

## 6. Referencia de componentes

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Genera la lista de argumentos de cmake para una variante. Parte de `DEFAULT_OFF_CMAKE_ARGS` (todas las flags de `ROOT_CMAKE_OPTIONS` establecidas en `OFF`) y añade cada elemento de `on_flags` como `-D <flag>` para sobrescribirlo a `ON`.

#### `ROOT_CMAKE_OPTIONS`

Lista principal de todas las opciones de cmake conmutables de todo el proyecto, agrupadas por categoría:

| Categoría | Ejemplos |
|----------|---------|
| Selección de placa | `ESP32_3248S035C`, `ESP32_3248S035R`, `ESP32S3_4827S043C`, … |
| Memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Destino del firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Transportes | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Características | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

#### `VARIANTS`

| Clave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_marlin` |

#### `FACTORY_VARIANTS`

| Clave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035c/Factory` | `Factory/build/factory_4mb` |

---

### 6.2 `common.py`

#### Constantes

| Nombre | Valor / Origen |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035c/` |
| `REPO_ROOT` | Dos niveles por encima de `build_scripts/` |
| `IDF_PATH` | variable de entorno `$IDF_PATH`, valor predeterminado `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (valor fijo para esta placa) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Funciones públicas

| Función | Firma | Propósito |
|----------|-----------|---------|
| `build_variant` | `(config: dict) → int` | Ejecuta el pipeline completo de compilación para una variante |
| `check_variant` | `(config: dict) → int` | Ejecuta solo la reconfiguración de cmake (sin compilación) |
| `installer_dir_for` | `(config: dict) → str \| None` | Calcula la ruta del directorio de salida del instalador |
| `generate_flash_map` | `(config: dict)` | Invoca `flash_mgr.py --generate` tras una compilación correcta |

#### Funciones internas

| Función | Propósito |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Analiza los pares `-D KEY=VALUE` de la lista de argumentos de cmake y los convierte en un `dict` |
| `build_config_name(cmake_args)` | Deriva el nombre de configuración legible por personas (usado como nombre del directorio del instalador) |
| `resource_variant_string(cmake_args)` | Deriva la cadena `--variant` de `generate_resources.py` (p. ej. `"4mb_wifi_fluidnc"`); devuelve `None` para las variantes de fábrica |
| `generate_resources(cmake_args, build_dir)` | Llama a `generate_resources.py`; se omite silenciosamente si no hay variante de recursos |
| `copy_factory_artifacts(cmake_args)` | Copia los binarios de fábrica en el directorio del instalador; compila automáticamente la fábrica si falta |
| `_factory_artifacts_complete(source_dir)` | Devuelve `True` solo si `source_dir` contiene al menos un `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Identifica y compila la variante de fábrica correspondiente comparando los directorios del instalador |
| `prepare_build_dir(build_dir)` | Crea el directorio de compilación y escribe `.idf_target`; lo borra primero si el destino no coincide |
| `_ensure_clean_build_dir(build_dir)` | Borra el directorio de compilación si el marcador `.idf_target` no coincide con `EXPECTED_IDF_TARGET` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Ejecuta `idf.py … build` con `IDF_TARGET=esp32` forzado en el entorno |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Ejecuta `idf.py … reconfigure` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` con comprobación de existencia |
| `_show_size_report(build_dir, cwd)` | Ejecuta `idf.py size` (informativo, no fatal) |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia `ui_resources_*.bin` del directorio de compilación al directorio del instalador |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Llama a `package_user_resources_kit.py`; los fallos no son fatales (WARN) |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Añade una sección `FIRMWARE` a `installer_history.log` |
| `ensure_idf_py()` | Aborta con un error claro si la ruta `IDF_PY` no existe |
| `_get_jobs_env_value()` | Extrae `--jobs=N` de `sys.argv` para usarlo como `CMAKE_BUILD_PARALLEL_LEVEL` |

---

### 6.3 `build_one.py`

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build_dir and installer_dir, then exit (no compilation)
  --check   Run cmake reconfigure only (no compilation)
  (none)    Full build pipeline

Exit codes:
  0   Success (or --clean completed)
  1   Unknown variant or missing argument
  N   Propagated subprocess exit code from idf.py / cmake
```

El registro fusionado (`{**FACTORY_VARIANTS, **VARIANTS}`) hace que `factory_4mb` y todas las variantes regulares sean accesibles desde la misma CLI sin distinguir entre los dos diccionarios.

---

## 7. Entorno y requisitos previos

| Requisito | Detalles |
|------------|---------|
| ESP-IDF | v5.4.3, activado en la shell actual (`idf.py` en el PATH o `IDF_PATH` definido) |
| Python | 3.x (los scripts se vuelven a invocar a sí mismos mediante `sys.executable`) |
| `IDF_PATH` | Debe señalar a la raíz de ESP-IDF; el valor predeterminado alternativo es `C:\Users\luc\esp\v5.4.3\esp-idf` |
| Destino IDF de la placa | `esp32` (impuesto mediante la variable de entorno `IDF_TARGET` y el marcador `.idf_target`) |
| `tools/build_scripts/generate_resources.py` | Necesario para la generación de la partición de recursos de la UI |
| `tools/build_scripts/package_user_resources_kit.py` | Necesario para el empaquetado del kit (no es fatal si falla) |
| `tools/flash_scripts/flash_mgr.py` | Necesario para la generación del JSON del mapa de flash (se llama después de la compilación) |

> **Compilaciones en paralelo:** Pase `--jobs=N` a través de `build_mgr.py`. El valor se reenvía como `CMAKE_BUILD_PARALLEL_LEVEL` en el entorno; `idf.py` no acepta `-j` directamente.

> **Compilaciones de producción frente a desarrollo:** De forma predeterminada (cuando falta `--dev`) se inyecta automáticamente la bandera cmake `-D PROD_BUILD=ON`. Pase `--dev` en la línea de comandos para suprimirla.

---

## 8. Uso

### Compilar una única variante

```bash
# From the repo root, with ESP-IDF activated:
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl
python boards/esp32_3248s035c/build_scripts/build_one.py factory_4mb
```

### Limpiar los directorios de compilación e instalador de una variante

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc --clean
```

### Validar la configuración de cmake sin compilar

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl --check
```

### Listar todas las variantes disponibles

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py
# Prints: Available variants: factory_4mb, 4mb_wifi_fluidnc, …
```

### Compilar todas las variantes mediante build\_mgr

El `tools/build_scripts/build_mgr.py` de nivel superior orquesta compilaciones multiplaca y multivariante y reenvía `--jobs=N` para el paralelismo. Consulte [tools\_build\_scripts](tools_build_scripts.md) para más detalles.

---

## 9. Dependencias entre módulos

```mermaid
graph TD
    BS["esp32_3248s035c_build_scripts<br/>(build_one.py · common.py · variants.py)"]

    subgraph Herramientas externas
        GENRES["tools/build_scripts/generate_resources.py<br/>binario de la partición de recursos de la UI"]
        PKGKIT["tools/build_scripts/package_user_resources_kit.py<br/>kit independiente de ui_resources_kit/"]
        FLASHMGR["tools/flash_scripts/flash_mgr.py<br/>JSON del mapa de grabación"]
        IDFY["idf.py (ESP-IDF v5.4.3)<br/>compilación con cmake + ninja"]
    end

    subgraph Módulos relacionados
        BSP["esp32_3248s035c_bsp<br/>compilado en el firmware"]
        FACTORYMOD["esp32_3248s035c_factory<br/>(origen de los artefactos de fábrica)"]
    end

    subgraph Salida del instalador
        INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]
    end

    BS -->|"subprocess"| GENRES
    BS -->|"subprocess"| PKGKIT
    BS -->|"subprocess"| FLASHMGR
    BS -->|"subprocess"| IDFY
    IDFY -->|"firmware.bin"| INSTALLER
    GENRES -->|"ui_resources_*.bin"| INSTALLER
    PKGKIT -->|"ui_resources_kit/"| INSTALLER
    FLASHMGR -->|"mapa flash de *.json"| INSTALLER
    FACTORYMOD -->|"shutil.copy2<br/>bootloader · partitions · factory.bin"| INSTALLER
    BSP -.->|"componente de cmake"| IDFY

    classDef ext fill:#e8f4f8,stroke:#2980b9
    classDef sib fill:#fef9e7,stroke:#f39c12
    classDef art fill:#eafaf1,stroke:#27ae60
    class GENRES,PKGKIT,FLASHMGR,IDFY ext
    class BSP,FACTORYMOD sib
    class INSTALLER art
```

### Resumen de dependencias

| Dependencia | Dirección | Naturaleza |
|-----------|-----------|--------|
| [esp32\_3248s035c\_factory](esp32_3248s035c_factory.md) | Consume la salida de compilación | `shutil.copy2` de `bootloader_4MB.bin`, `partitions_4mb.bin`, `factory_4MB.bin` desde `Factory/installer/ESP3D-FACTORY_4MB/` |
| [esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md) | Compilado en el firmware | Componente cmake de ESP-IDF — sin dependencia directa de Python |
| [tools\_build\_scripts](tools_build_scripts.md) — `generate_resources.py` | Llamada a subproceso | Genera `ui_resources_*.bin` y `esp3d_ui_offsets.h` para la partición de pantalla |
| [tools\_build\_scripts](tools_build_scripts.md) — `package_user_resources_kit.py` | Llamada a subproceso (no fatal) | Ensambla el kit de personalización de usuario independiente |
| `tools/flash_scripts/flash_mgr.py` | Llamada a subproceso | Genera el JSON del mapa de grabación por variante que consume el instalador web |
| [pibot\_pendant\_v1\_0\_build\_scripts](pibot_pendant_v1_0_build_scripts.md) | Par estructural | Patrón idéntico de tres archivos; referencia útil para comparar con otra placa |
