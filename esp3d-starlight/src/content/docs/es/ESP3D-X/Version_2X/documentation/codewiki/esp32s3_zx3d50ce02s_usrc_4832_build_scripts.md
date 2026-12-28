---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Scripts de compilación"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Scripts de compilación

## Introducción

El módulo `esp32s3_zx3d50ce02s_usrc_4832_build_scripts` proporciona la capa de automatización de compilación basada en Python para la placa **ESP32-S3 ZX3D50CE02S USRC 4832**, un panel de visualización de 480×320 controlado a través del bus paralelo Intel 8080 (i80) con un controlador ST7796. Ubicado en `boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts/`, los tres scripts envuelven `idf.py` de ESP-IDF para automatizar el pipeline completo de varias pasos de las variantes de firmware: configuración de CMake, generación de la partición de recursos de la interfaz de usuario, inyección de los artefactos de fábrica, empaquetado del instalador y creación del mapa de flash.

La estructura de tres archivos refleja la de los scripts de compilación de todas las demás placas del repositorio (por ejemplo, `esp32s3_hmi43v3`, `pibot_pendant_v1_0`, `esp32s3_8048s070c`). Las herramientas globales compartidas se encuentran en [`tools_build_scripts`](tools_build_scripts.md). Los módulos de tiempo de ejecución complementarios de esta placa están documentados en [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) y [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md).

---

## Arquitectura del módulo

```mermaid
graph TD
    A["build_one.py\nPunto de entrada / CLI"]
    B["common.py\nUtilidades del pipeline de compilación"]
    C["variants.py\nCatálogo de variantes"]

    A -->|"importa VARIANTS,\nFACTORY_VARIANTS"| C
    A -->|"llama a build_variant(),\ncheck_variant()"| B
    C -->|"make_variant_args()\ngenera listas de opciones de cmake"| C
    B -->|lee cmake_args de la configuración| C

    B --> D["idf.py\nESP-IDF v5.4.3"]
    B --> E["generate_resources.py\nGenerador de particiones de la UI"]
    B --> F["package_user_resources_kit.py\nEnsamblador de kits de la UI"]
    B --> G["flash_mgr.py\nGenerador de mapas de flash"]

    style A fill:#4a6da7,color:#fff
    style B fill:#4a6da7,color:#fff
    style C fill:#4a6da7,color:#fff
    style D fill:#5a5a5a,color:#fff
    style E fill:#5a5a5a,color:#fff
    style F fill:#5a5a5a,color:#fff
    style G fill:#5a5a5a,color:#fff
```

### Responsabilidades de los archivos

| Archivo | Rol | Símbolos clave |
|---|---|---|
| `build_one.py` | Punto de entrada de la CLI — resuelve el nombre de una variante y delega en las funciones auxiliares | `main()` |
| `common.py` | Funciones auxiliares sin estado que implementan el canal de compilación completo | `build_variant()`, `check_variant()` |
| `variants.py` | Catálogo declarativo de todas las configuraciones de firmware válidas para esta placa | `VARIANTS`, `FACTORY_VARIANTS`, `make_variant_args()` |

---

## Referencia de componentes

### `variants.py` — Catálogo de variantes

#### `make_variant_args(*on_flags)`

Genera una lista determinista y reproducible de argumentos CMake `-D` para una única variante. La función parte de `DEFAULT_OFF_CMAKE_ARGS` — todas las opciones CMake reconocidas establecidas en `OFF`, derivadas de la lista exhaustiva `ROOT_CMAKE_OPTIONS` — y después añade `-D <flag>` por cada entrada solicitada explícitamente en `on_flags`.

Este enfoque de **todo en OFF y luego selección de las ON** evita que los valores obsoletos de la caché se filtren entre variantes que comparten un directorio de compilación, y hace que la configuración de cada variante sea totalmente autodeterminada.

```python
# Conceptual output of make_variant_args for the wifi/FluidNC variant:
# ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", "-D", "DLC32_MAX_LCD=OFF", ...,
#  "-D", "ESP32S3_ZX3D50CE02S_USRC_4832=ON", "-D", "MEMORY_8_MB=ON",
#  "-D", "TARGET_FW_FLUIDNC=ON", "-D", "WIFI_SERVICE=ON", ...]
```

`ROOT_CMAKE_OPTIONS` cubre todas las opciones conocidas por el sistema de compilación del firmware: selección de placa, tamaño de la memoria flash, tamaño de la PSRAM, destino del firmware, servicios de transporte e indicadores de funciones. Toda opción que no se establezca explícitamente en ON se fuerza a OFF.

#### `VARIANTS` — Catálogo de firmware de producción

| Clave | Memoria flash | Transporte | Firmware | Indicadores adicionales destacados |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket Client) | FluidNC | `MDNS_SERVICE`, `LUA_INTERPRETER_SERVICE` |
| `8mb_serial_fluidnc` | 8 MB | Serie | FluidNC | _(conjunto mínimo de funciones)_ |
| `8mb_serial_grbl` | 8 MB | Serie | GRBL | _(conjunto mínimo de funciones)_ |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket Client) | GrblHAL | `MDNS_SERVICE` |

Todas las variantes de producción habilitan `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` y `UPDATE_SERVICE`.

> **Las variantes WiFi** usan `SOCKET_CLIENT_SERVICE=ON` (socket TCP con el controlador CNC) sin ninguna pila WebUI, en coherencia con el modelo de WiFi como transporte CNC. El archivo `cmake/sanity_check.cmake` aplica la exclusión mutua entre `SOCKET_CLIENT_SERVICE` y los servicios WebUI (`SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE`).

#### `FACTORY_VARIANTS` — Catálogo de firmware de fábrica

| Clave | Memoria flash | Directorio de trabajo |
|---|---|---|
| `factory_8mb` | 8 MB | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` |

La variante de fábrica usa un directorio de trabajo dedicado (`Factory/`) y una base de compilación (`Factory/build/`). Su salida se recopila en `Factory/installer/ESP3D-FACTORY_8MB/` y se inyecta en los directorios de instaladores de producción mediante `copy_factory_artifacts()` durante cada compilación de producción.

---

### `build_one.py` — Punto de entrada de la CLI

#### `main()`

Proporciona una interfaz de línea de comandos mínima para activar la compilación de una única variante con nombre. Combina `FACTORY_VARIANTS` y `VARIANTS` en un único diccionario de búsqueda, resuelve el nombre solicitado y a continuación delega completamente en `build_variant()` o `check_variant()` de `common.py`.

**Uso:**
```bash
python build_one.py <variant_name> [--clean] [--check]

# Examples
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_grbl --clean
python build_one.py 8mb_wifi_grblhal --check

# List all available variants
python build_one.py
```

**Modos admitidos:**

| Bandera | Comportamiento |
|---|---|
| _(ninguno)_ | Pipeline completo — configurar, generar recursos, compilar, empaquetar |
| `--clean` | Elimina el directorio de compilación y el directorio del instalador y luego sale (sin recompilar) |
| `--check` | Solo `reconfigure` de CMake — valida todas las banderas sin compilar |

El código de salida del proceso es el valor de retorno de la función delegada (0 = éxito).

---

### `common.py` — Funciones auxiliares del pipeline de compilación

#### `check_variant(config)`

Ejecuta `idf.py reconfigure` (solo la pasada de configuración de CMake) para validar que las banderas de CMake de una variante sean coherentes y que todas las comprobaciones de integridad de ESP-IDF se superen, sin producir ningún binario. Devuelve 0 en caso de éxito.

#### `build_variant(config)`

Orquesta el pipeline de compilación completo para una única variante. Devuelve 0 en caso de éxito y un valor distinto de cero ante cualquier fallo.

```mermaid
flowchart TD
    START([build_variant llamado])
    CLEAN{¿Flag --clean?}
    CLEAN_OP["clean_build_dir()\nEliminar build_dir + installer_dir"]
    PREP["prepare_build_dir()\nEscribir el marcador .idf_target\nVaciar el directorio si el target es incorrecto"]
    GENRES["generate_resources()\nProducir ui_resources_*.bin\n+ esp3d_ui_offsets.h"]
    BUILD["run_cmake_build()\nidf.py build\nIDF_TARGET=esp32s3"]
    SIZE["_show_size_report()\nidf.py size"]
    PROD{"¿Es la variante de producción?\n(cwd == REPO_ROOT)"}
    FACTORY_COPY["copy_factory_artifacts()\nBootloader + particiones\ndesde Factory/installer/"]
    UI_COPY["_copy_ui_resources_bin()\nCopiar *.bin a installer/"]
    KIT["_package_user_resources_kit()\nEnsamblar ui_resources_kit/"]
    LOG["_log_firmware_artifacts()\nAñadir installer_history.log"]
    FLASHMAP["generate_flash_map()\nflash_mgr.py --generate"]
    END([Devuelve 0])
    FAIL([Devuelve un valor distinto de cero])

    START --> CLEAN
    CLEAN -->|sí| CLEAN_OP --> END
    CLEAN -->|no| PREP --> GENRES
    GENRES -->|fallo| FAIL
    GENRES -->|OK| BUILD
    BUILD -->|fallo| FAIL
    BUILD -->|OK| SIZE --> PROD
    PROD -->|variante de fábrica| END
    PROD -->|variante de producción| FACTORY_COPY
    FACTORY_COPY -->|fallo| FAIL
    FACTORY_COPY -->|ok| UI_COPY --> KIT --> LOG --> FLASHMAP --> END

    style FAIL fill:#b03030,color:#fff
    style END fill:#27863a,color:#fff
```

#### Detalles de los pasos del pipeline

##### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Escribe un archivo de marcador `.idf_target` (`esp32s3`) en el directorio de compilación. En cada llamada comprueba el objetivo almacenado en caché frente a `EXPECTED_IDF_TARGET = "esp32s3"`; si el directorio se utilizó previamente para un objetivo distinto, se borra automáticamente antes de actualizar el marcador. Esto evita una corrupción sutil de la caché de CMake cuando la misma ruta `build/` se comparte entre objetivos de placa en el monorepo.

##### `generate_resources(cmake_args, build_dir)`

Llama a `tools/build_scripts/generate_resources.py` con:
- `--variant` establecido en la cadena de variante de recursos (p. ej. `8mb_wifi_fluidnc`) derivada por `resource_variant_string()`
- `--resolution res_480_320` — constante fija de la placa que coincide con `RESOLUTION_SCREEN` en la configuración CMake de la placa
- `--partition-csv partitions_8mb.csv`
- `--out <build_dir>`
- `--board-resources boards/esp32s3_zx3d50ce02s_usrc_4832/resources/` (se añade solo cuando ese directorio existe)

Este paso se ejecuta **antes** de compilar el firmware para que `esp3d_ui_offsets.h` esté disponible para el compilador de C++. Consulte [display_i80_drivers](display_i80_drivers.md) para conocer el hardware de pantalla subyacente y [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) para el flujo de trabajo de actualización de recursos de la tarjeta SD.

##### `run_cmake_build(cmake_args, cwd, build_dir)`

Invoca:
```
python idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build
```
con `IDF_TARGET=esp32s3` inyectado en el entorno. Se añade `PROD_BUILD=ON` salvo que se pase `--dev` en la línea de comandos. El grado de paralelismo se controla mediante `CMAKE_BUILD_PARALLEL_LEVEL` cuando `--jobs=N` se reenvía desde `build_mgr.py` (idf.py no tiene una bandera nativa `-j`).

##### `copy_factory_artifacts(cmake_args)`

Para las variantes de producción de 8 MB, copia los binarios generados por la variante de fábrica (bootloader, tabla de particiones, aplicación de fábrica) desde `Factory/installer/ESP3D-FACTORY_8MB/` al directorio del instalador de la variante.

**Comprobación de integridad**: un directorio de instalador vacío (que el `file(MAKE_DIRECTORY)` de CMake puede crear durante su fase de configuración) se trata igual que uno ausente — solo se considera completo un directorio que contiene al menos un `bootloader_*.bin`. Si los artefactos están ausentes o incompletos, `_build_missing_factory()` activa una recompilación automática en proceso de la variante de fábrica antes de continuar.

> `size_report.txt` se excluye explícitamente de la copia: el informe de tamaño de la aplicación de fábrica no debe sobrescribir el informe propio de la variante de producción, que `build_mgr.py` escribe por separado.

##### `_copy_ui_resources_bin(build_dir, installer_dir)`

Copia todos los `ui_resources_*.bin` generados por `generate_resources()` desde el directorio de compilación al directorio del instalador, dejándolos disponibles junto al firmware para la grabación.

##### `_package_user_resources_kit(cmake_args, build_dir, installer_dir)`

Invoca a `tools/build_scripts/package_user_resources_kit.py` para ensamblar un directorio `ui_resources_kit/` independiente dentro del instalador. Este kit autónomo permite a los usuarios finales personalizar iconos, fuentes y colores del tema sin necesidad del repositorio completo.

##### `generate_flash_map(config)`

Llama a `tools/flash_scripts/flash_mgr.py --generate` para el directorio del instalador, proporcionando opcionalmente `flash_params.json` desde la raíz de la placa. El JSON del diseño de flash resultante lo consumen las herramientas de grabación.

---

#### Funciones auxiliares de apoyo

| Función | Propósito |
|---|---|
| `build_config_name(cmake_args)` | Deriva el nombre del subdirectorio del instalador (p. ej. `ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc`) a partir de las banderas de CMake |
| `resource_variant_string(cmake_args)` | Deriva la cadena `--variant` para `generate_resources.py` (p. ej. `8mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | Devuelve la ruta absoluta de salida del instalador para un diccionario de configuración |
| `parse_cmake_flags(cmake_args)` | Analiza los pares `-D KEY=VAL` de una lista de argumentos de cmake y los convierte en un diccionario `{KEY: VAL}` |
| `clean_build_dir(build_dir)` | Elimina recursivamente un directorio de compilación, mostrando lo que se ha eliminado |
| `ensure_idf_py()` | Aborta con un mensaje claro si no se encuentra `idf.py` en `IDF_PATH` |
| `_show_size_report(build_dir, cwd)` | Ejecuta `idf.py size` para obtener tamaños de secciones del ELF legibles por humanos tras una compilación correcta |
| `_log_firmware_artifacts(...)` | Añade una entrada con marca de tiempo `FACTORY` / `FIRMWARE` a `installer_history.log` |
| `_build_missing_factory(source_dir)` | Vuelve a compilar automáticamente la variante de fábrica cuya salida alimenta `source_dir` |
| `_factory_artifacts_complete(source_dir)` | Devuelve `True` solo cuando `source_dir` contiene al menos un `bootloader_*.bin` |

## Cambios en la compilación de a14

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (tráiler de compilación, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `8mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Convención de nombres de variantes

Todos los identificadores — la clave de variante en `VARIANTS`, el nombre del subdirectorio del instalador, la cadena de variante de recursos y el nombre del directorio de compilación — siguen el mismo patrón estructurado:

```
8mb_wifi_fluidnc
│   │    └── CNC firmware:  fluidnc | grblhal | grbl
│   └──────── Transport:    wifi | serial | bt_serial | bt_ble | bt
└──────────── Flash size:   8mb
```

`build_config_name()` y `resource_variant_string()` derivan su salida de las mismas banderas de CMake, lo que mantiene los cuatro identificadores sincronizados automáticamente.

---

## Flujo de datos: banderas → artefactos del instalador

```mermaid
flowchart LR
    subgraph variants.py
        V["VARIANTS / FACTORY_VARIANTS\n(listas de argumentos de cmake)"]
    end

    subgraph common.py
        PC["parse_cmake_flags()"]
        RVS["resource_variant_string()\n→ 8mb_wifi_fluidnc"]
        BCN["build_config_name()\n→ ESP32S3_ZX3D50CE02S_..._8MB_wifi_fluidnc"]
        GR["generate_resources.py\n(subprocess)"]
        IDF["idf.py build\n(subprocess)"]
    end

    subgraph "installer/<config_name>/"
        BOOT["bootloader_8MB.bin\n← desde Factory"]
        PART["partitions_8MB.bin\n← desde Factory"]
        FAC["factory_8MB.bin\n← desde Factory"]
        FW["firmware.bin\n← desde idf.py"]
        UI["ui_resources_*.bin\n← desde generate_resources"]
        KIT["ui_resources_kit/\n← desde package_user_kit"]
        MAP["flash_map.json\n← desde flash_mgr"]
        LOG["installer_history.log\n← auditoría acumulativa"]
    end

    V --> PC
    PC --> RVS --> GR --> UI
    PC --> BCN
    PC --> IDF --> FW
    GR --> KIT
    BCN -.->|nombres| BOOT & PART & FAC & FW & UI & KIT & MAP & LOG
```

---

## Estructura de directorios

```
boards/esp32s3_zx3d50ce02s_usrc_4832/
├── build_scripts/
│   ├── build_one.py              ← CLI entry point
│   ├── common.py                 ← Build pipeline helpers
│   └── variants.py               ← Variant catalog
├── Factory/
│   ├── build/
│   │   └── factory_8mb/          ← Factory build artifacts (idf.py output)
│   └── installer/
│       └── ESP3D-FACTORY_8MB/    ← bootloader_8MB.bin, partitions_8MB.bin,
│                                    factory_8MB.bin  (consumed by production builds)
└── resources/                    ← (optional) Board-specific UI icon/font overrides

build/                            ← Repo-root build tree (gitignored)
└── esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/
    ├── .idf_target               ← "esp32s3" target marker
    ├── ui_resources_*.bin
    └── ui_resources_manifest_*.json

installer/                        ← Repo-root installer packages (gitignored)
└── ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── factory_8MB.bin
    ├── firmware.bin
    ├── ui_resources_*.bin
    ├── ui_resources_kit/
    ├── flash_map.json
    └── installer_history.log
```

---

## Guía de uso

### Requisitos previos

- ESP-IDF v5.4.3 instalado; la variable de entorno `IDF_PATH` apuntando a él (de forma predeterminada `C:\Users\luc\esp\v5.4.3\esp-idf`).
- Python 3.x disponible como `python` o `python3`.
- La variante de fábrica debe haberse compilado al menos una vez antes de compilar cualquier variante de producción, o `build_variant()` la compilará automáticamente.

### Compilar una única variante

```bash
cd boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts

# Full build
python build_one.py 8mb_wifi_fluidnc

# Wipe build and installer dirs, then exit (no rebuild)
python build_one.py 8mb_wifi_fluidnc --clean

# CMake configure check only — no binary output
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Compilar todas las variantes mediante el gestor global

```bash
# From repo root
python tools/build_scripts/build_mgr.py --board esp32s3_zx3d50ce02s_usrc_4832
```

### Compilación paralela

Pase `--jobs=N` (reenviado por `build_mgr.py`) para controlar `CMAKE_BUILD_PARALLEL_LEVEL`:

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Compilaciones de desarrollo (omitir PROD_BUILD)

```bash
python build_one.py 8mb_serial_fluidnc --dev
```

---

## Relación con otros módulos

```mermaid
graph TD
    BS["esp32s3_zx3d50ce02s_usrc_4832\nbuild_scripts\n(este módulo)"]

    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp\nboard_init · LVGL · i80 flush · táctil"]
    FAC["esp32s3_zx3d50ce02s_usrc_4832\nfactory_app\nfirmware de fábrica"]
    TBS["tools_build_scripts\ngenerate_resources · build_mgr\npackage_user_resources_kit"]
    HIDI80["display_i80_drivers\ncontrolador ST7796 i80\ndisp_st7796_i80"]

    BS -->|"activa la compilación del firmware de"| BSP
    BS -->|"activa la compilación de fábrica de"| FAC
    BS -->|"invoca los scripts de"| TBS
    BSP -->|"utiliza la capa de hardware"| HIDI80

    style BS fill:#4a6da7,color:#fff
    style BSP fill:#2c7a4b,color:#fff
    style FAC fill:#2c7a4b,color:#fff
    style TBS fill:#7a5c2c,color:#fff
    style HIDI80 fill:#7a2c2c,color:#fff
```

- **[`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)**: El Board Support Package compilado por las variantes de producción. Proporciona `board_init()`, la integración con LVGL, el callback de i80 listo para volcado (`i80_flush_ready_cb`) y la inicialización del controlador táctil (`init_touch_controller`).

- **[`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)**: El firmware de fábrica compilado por `FACTORY_VARIANTS`. Su salida del instalador (`ESP3D-FACTORY_8MB/`) la consume `copy_factory_artifacts()` durante cada compilación de producción.

- **[`tools_build_scripts`](tools_build_scripts.md)** *(módulo hermano)*: Aloja `generate_resources.py`, `package_user_resources_kit.py`, `build_mgr.py` y las herramientas de grabación que `common.py` invoca como subprocesos. Otros scripts de compilación de placas (p. ej. [`esp32s3_hmi43v3_build_scripts`](esp32s3_hmi43v3_build_scripts.md), [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)) siguen el mismo patrón.

- **[`display_i80_drivers`](display_i80_drivers.md)**: Proporciona el controlador de hardware `disp_st7796_i80`, el principal diferenciador de esta placa frente a los paneles de bus SPI (p. ej. [`esp32_3248s035r`](esp32_3248s035r_build_scripts.md), que usa SPI ST7796) o los paneles RGB en paralelo (p. ej. [`esp32s3_8048s043c`](esp32s3_8048s043c_build_scripts.md), que usa ST7262).

---

## Decisiones de diseño clave

### Base de todas las opciones en OFF

`make_variant_args()` fuerza que todas las opciones de CMake conocidas estén en `OFF` antes de habilitar el subconjunto solicitado. Por lo tanto, cada diccionario de variante es totalmente autodescriptivo: añadir o eliminar una opción global nunca cambia de forma silenciosa el comportamiento de una variante existente, y la lista resultante de `cmake_args` es la única fuente de verdad sobre lo que se compila en el binario.

### Recompilación automática de fábrica

`copy_factory_artifacts()` comprueba la integridad de los artefactos antes de copiarlos. Un directorio de instalador vacío (que el `file(MAKE_DIRECTORY)` de CMake puede crear durante su fase de configuración) se trata como ausente: un directorio sin un `bootloader_*.bin` se considera incompleto. Si la compilación de fábrica falta o es parcial, se recompila en proceso antes de que continúe la compilación de producción, lo que hace que las compilaciones tras un checkout nuevo o tras una limpieza se autocorrrijan por completo, sin pasos manuales.

### Aislamiento de `IDF_TARGET` mediante el marcador `.idf_target`

El archivo `.idf_target` de cada directorio de compilación evita ejecutar una compilación para un `IDF_TARGET` incorrecto. Si el valor almacenado en caché difiere de `esp32s3`, el directorio se borra automáticamente. Esto es importante en un monorepo que aloja placas dirigidas a `esp32`, `esp32s3` y `esp32c3`, ya que de lo contrario una discrepancia produciría un binario incorrecto de forma silenciosa.

### Los recursos de la interfaz se generan antes de compilar el firmware

`generate_resources()` se ejecuta antes de `run_cmake_build()`. Esto garantiza que `esp3d_ui_offsets.h` (que contiene los desplazamientos de partición flash para los datos de recursos de la interfaz) exista antes de que el compilador de C++ procese cualquier archivo de origen que lo incluya, evitando errores de encabezado no encontrado en compilaciones limpias.

### Exclusión de `size_report.txt` durante la copia de artefactos de fábrica

Cuando `copy_factory_artifacts()` copia desde el directorio del instalador de fábrica, omite explícitamente `size_report.txt`. El informe de tamaño de la app de fábrica no debe sobrescribir el informe propio de la variante de producción, que `build_mgr.py` escribe por separado una vez que finaliza la compilación principal.

### Directorio de compilación aislado por variante

Cada variante obtiene su propio directorio de compilación (p. ej. `build/esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/`). Esto permite que todas las variantes coexistan y se recompilen de forma independiente sin conflictos de la caché de CMake, a costa de un espacio adicional en disco en comparación con un directorio de compilación compartido.
