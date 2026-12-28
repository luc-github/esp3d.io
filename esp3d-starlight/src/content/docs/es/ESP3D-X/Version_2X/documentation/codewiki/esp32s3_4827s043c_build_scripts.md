---
title: "esp32s3_4827s043c_build_scripts"
---

# esp32s3_4827s043c_build_scripts

Scripts de automatización de compilación para la placa **ESP32-S3 4827S043C**, un panel LCD capacitivo táctil de 480×272. Este módulo gestiona todo el canal de compilación del firmware: composición de las opciones de CMake, invocación de ESP-IDF, generación de recursos de la interfaz, preparación de los artefactos de fábrica y empaquetado del instalador para cada variante de firmware admitida.

---

## Tabla de contenidos

1. [Descripción general del módulo](#1-descripción-general-del-módulo)
2. [Estructura de archivos](#2-estructura-de-archivos)
3. [Diagrama de arquitectura](#3-diagrama-de-arquitectura)
4. [Referencia de componentes](#4-referencia-de-componentes)
   - [variants.py](#41-variantspy)
   - [common.py](#42-commonpy)
   - [build_one.py](#43-build_onepy)
5. [Catálogo de variantes](#5-catálogo-de-variantes)
6. [Canal de compilación](#6-pipeline-de-compilación)
7. [Sistema de opciones de CMake](#7-sistema-de-indicadores-de-cmake)
8. [Estructura de la salida del instalador](#8-estructura-de-la-salida-del-instalador)
9. [Mapa de dependencias](#9-mapa-de-dependencias)
10. [Uso](#10-uso)
11. [Módulos relacionados](#11-módulos-relacionados)

---

## 1. Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Placa** | ESP32-S3 4827S043C |
| **Pantalla** | 480 × 272 px, RGB paralelo, táctil capacitivo (GT911) |
| **Constante de resolución** | `res_480_272` |
| **Destino IDF** | `esp32s3` |
| **Variantes de memoria flash** | Solo 16 MB |
| **Firmwares CNC admitidos** | FluidNC, grblHAL, GRBL |
| **Transportes** | Serie, WiFi (cliente de socket) |
| **Aplicación de fábrica** | `boards/esp32s3_4827s043c/Factory/` |

Los scripts se encuentran en `boards/esp32s3_4827s043c/build_scripts/` y siguen el mismo patrón de tres archivos que se utiliza en todas las placas de destino de este repositorio. Son el punto de entrada principal de compilación para los desarrolladores que trabajan con esta placa, y también se llaman de forma programática desde el gestor de compilación de todo el repositorio (`tools/build_scripts/build_mgr.py`).

> **Vea también:** [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) para el Board Support Package (BSP) que compilan estos scripts, y [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) para la aplicación de fábrica cuyos artefactos se preparan aquí.

---

## 2. Estructura de archivos

```
boards/esp32s3_4827s043c/build_scripts/
├── variants.py      # Variant definitions and CMake flag composition
├── common.py        # Build orchestration, IDF invocation, artifact management
└── build_one.py     # CLI entry point — build or check a single named variant
```

---

## 3. Diagrama de arquitectura

```mermaid
graph TD
    subgraph build_scripts["boards/esp32s3_4827s043c/build_scripts/"]
        V["variants.py\n─────────────\nROOT_CMAKE_OPTIONS\nmake_variant_args()\nVARIANTS{}\nFACTORY_VARIANTS{}"]
        C["common.py\n─────────────\nbuild_variant()\ncheck_variant()\ngenerate_resources()\ncopy_factory_artifacts()\ngenerate_flash_map()\nrun_cmake_build()\nprepare_build_dir()"]
        B["build_one.py\n─────────────\nmain()"]
    end

    B -->|importaciones| V
    B -->|importaciones| C
    C -->|lee los argumentos cmake de| V

    C -->|"subprocess: idf.py build"| IDF["ESP-IDF 5.x\n(idf.py)"]
    C -->|"subprocess: generate_resources.py"| GR["tools/build_scripts/\ngenerate_resources.py"]
    C -->|"subprocess: package_user_resources_kit.py"| PK["tools/build_scripts/\npackage_user_resources_kit.py"]
    C -->|"subprocess: flash_mgr.py --generate"| FM["tools/flash_scripts/\nflash_mgr.py"]

    IDF -->|genera| BIN["build/variant/\n*.elf, *.bin, *.map"]
    GR -->|genera| UIBIN["build/variant/\nui_resources_*.bin\nui_resources_manifest_*.json"]
    BIN -->|postbuild copia| INST["installer/config_name/\n*.bin, *.elf, size_report.txt"]
    UIBIN -->|preparados por build_variant| INST
    PK -->|genera| KIT["installer/config_name/\nui_resources_kit/"]
    FM -->|genera| FMAP["installer/config_name/\nconfig_name.json"]

    subgraph factory["Factory (se genera automáticamente si no existe)"]
        FA["boards/esp32s3_4827s043c/Factory/\ninstaller/ESP3D-FACTORY_16MB/\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ..."]
    end
    C -->|copy_factory_artifacts| FA
    FA -->|fusionado en| INST

    BMgr["tools/build_scripts/\nbuild_mgr.py\n(orquestador multivariante)"] -->|"python build_one.py name"| B
```

---

## 4. Referencia de componentes

### 4.1 `variants.py`

Define **qué** se debe compilar. Aquí no hay lógica de compilación: son datos puros.

#### `ROOT_CMAKE_OPTIONS`

Una lista maestra de todas las `OPTION()` de CMake que expone el `CMakeLists.txt` raíz, que cubre:

| Categoría | Opciones |
|---|---|
| Selección de placa | `ESP32S3_4827S043C`, `ESP32S3_8048S043C`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (16 placas en total) |
| Memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Destino de firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, … |
| Transportes | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |
| Características | `TFT_UI_SERVICE`, `MDNS_SERVICE`, `UPDATE_SERVICE`, `LUA_INTERPRETER_SERVICE`, `SD_CARD_SERVICE`, … |

#### `DEFAULT_OFF_CMAKE_ARGS`

Generado automáticamente a partir de `ROOT_CMAKE_OPTIONS`: una lista plana de pares `-D OPTION=OFF` que cubre **todas** las opciones. Esto garantiza que ningún valor obsoleto de la caché de CMake procedente de una compilación anterior en el mismo directorio pueda activar accidentalmente una característica no prevista para la variante actual.

#### `make_variant_args(*on_flags)`

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # all options → OFF
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable
    return args
```

Devuelve la lista completa de `-D KEY=VALUE` para una variante. Cada `on_flag` es una cadena como `"ESP32S3_4827S043C=ON"` que se añade después de los valores predeterminados que lo desactivan todo, sobrescribiéndolos. CMake procesa las banderas `-D` de izquierda a derecha, por lo que los valores posteriores tienen prioridad.

#### Diccionario `VARIANTS`

| Clave | Transporte | Firmware CNC | Funciones extra clave |
|---|---|---|---|
| `16mb_wifi_fluidnc` | WiFi + serie | FluidNC | MDNS, SOCKET_CLIENT, LUA |
| `16mb_serial_fluidnc` | Solo serie | FluidNC | UPDATE |
| `16mb_serial_grbl` | Solo serie | GRBL | UPDATE |
| `16mb_wifi_grblhal` | WiFi + serie | grblHAL | MDNS, SOCKET_CLIENT, LUA |

Cada entrada es un diccionario con cuatro claves:

```python
{
    "name":      "16mb_wifi_fluidnc",         # human label and log identifier
    "cmake":     make_variant_args(...),       # full CMake arg list
    "cwd":       REPO_ROOT,                   # idf.py working directory
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_wifi_fluidnc"),
}
```

#### Diccionario `FACTORY_VARIANTS`

| Clave | Memoria | CWD | Propósito |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | Aplicación de fábrica — proporciona el bootloader y la tabla de particiones para todas las variantes regulares |

Las variantes de fábrica usan un conjunto mínimo de flags de CMake (solo memoria) porque la app de fábrica tiene su propio `CMakeLists.txt` y no comparte el sistema de flags de características raíz.

---

### 4.2 `common.py`

Implementa **cómo** compilar. Todas las llamadas a subprocess y la gestión de archivos se centralizan aquí.

#### Constantes de ruta

| Constante | Valor |
|---|---|
| `SCRIPT_DIR` | Ruta absoluta a `build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_4827s043c/` |
| `REPO_ROOT` | Raíz del repositorio |
| `IDF_PATH` | Desde la variable de entorno `IDF_PATH`, con un valor predeterminado de una ruta local de Windows |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |
| `RESOLUTION` | `"res_480_272"` — debe coincidir con `board_config.cmake` |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` |

#### Resumen de funciones

| Función | Propósito |
|---|---|
| `ensure_idf_py()` | Valida que `idf.py` sea accesible; termina con un mensaje informativo si no lo es |
| `prepare_build_dir(build_dir)` | Crea el directorio; escribe el marcador `.idf_target`; borra el directorio si el marcador no coincide con `EXPECTED_IDF_TARGET` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` de un directorio de build o de instalador |
| `parse_cmake_flags(cmake_args)` | Convierte una lista `-D KEY=VALUE` en un `dict` |
| `build_config_name(cmake_args)` | Deriva el nombre del subdirectorio del instalador, p. ej. `ESP32S3_4827S043C_16MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Deriva la cadena de `generate_resources.py --variant`, p. ej. `16mb_wifi_fluidnc`; devuelve `None` para factory |
| `generate_resources(cmake_args, build_dir)` | Invoca `generate_resources.py` para producir `ui_resources_*.bin` + manifest |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> reconfigure` |
| `check_variant(config)` | Ejecuta `run_cmake_check` e informa de aprobado/fallido |
| `build_variant(config)` | Pipeline de build completo (ver §6) |
| `copy_factory_artifacts(cmake_args)` | Combina el directorio del instalador de factory en el del instalador de la variante; compila factory automáticamente si no existe |
| `installer_dir_for(config)` | Resuelve la ruta de salida del instalador para una configuración de variante dada |
| `generate_flash_map(config)` | Ejecuta `flash_mgr.py --generate` para producir `<config>.json` |
| `_get_jobs_env_value()` | Extrae `--jobs=N` de `sys.argv` para `CMAKE_BUILD_PARALLEL_LEVEL` |
| `_show_size_report(build_dir, cwd)` | `idf.py size` — se imprime solo en stdout, no bloqueante |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Prepara `ui_resources_*.bin` en el directorio del instalador |
| `_package_user_resources_kit(...)` | Ejecuta `package_user_resources_kit.py` para crear `ui_resources_kit/` |
| `_log_firmware_artifacts(...)` | Añade la procedencia del build a `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | Comprueba que `bootloader_*.bin` exista en el directorio del instalador de factory |
| `_build_missing_factory(source_dir)` | Invoca `build_variant` recursivamente para la variante de factory correspondiente |
| `_ensure_clean_build_dir(build_dir)` | Interno: borra el directorio de build si hay una discrepancia de IDF_TARGET |

#### Protección de IDF_TARGET

`prepare_build_dir` escribe un archivo marcador `.idf_target` en cada directorio de build con la cadena `esp32s3`. Si el marcador existe pero contiene una cadena de destino diferente (p. ej. `esp32` restante de otra placa), el directorio se borra automáticamente **antes** de escribir cualquier archivo nuevo. Esto evita la contaminación silenciosa entre destinos cuando un directorio de build se reutiliza en distintas placas.

#### Builds de producción frente a desarrollo

Salvo que `--dev` esté presente en `sys.argv`, el flag `-D PROD_BUILD=ON` se añade automáticamente a cada invocación de CMake. Esto mantiene los símbolos de depuración y logging fuera de las imágenes de release sin obligar a quien llama a recordar el flag.

#### Compatibilidad con builds paralelos

`_get_jobs_env_value()` busca `--jobs=N` en `sys.argv` (inyectado por `build_mgr.py`) y establece `CMAKE_BUILD_PARALLEL_LEVEL` en el entorno del subprocess. La CLI de `idf.py` no acepta `-j`/`--jobs` directamente, por lo que la variable de entorno es el mecanismo correcto.

---

### 4.3 `build_one.py`

Wrapper CLI ligero alrededor de `common.build_variant` y `common.check_variant`.

```
Usage: python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build dir + installer dir before building.
  --check   Run cmake reconfigure only (no compilation — fast).
```

Flujo de control de `main()`:

```mermaid
flowchart TD
    A([inicio]) --> B{¿Hay argumentos posicionales?}
    B -- No --> C["mostrar uso + nombres de variantes disponibles\nsalir con 1"]
    B -- Sí --> D["combinar FACTORY_VARIANTS + VARIANTS\nen el diccionario all_variants"]
    D --> E{¿El nombre está en all_variants?}
    E -- No --> F["mostrar error + nombres disponibles\nsalir con 1"]
    E -- Sí --> G{¿Está --check en los argumentos?}
    G -- Sí --> H["check_variant(all_variants[name])\nsalir con el código de retorno"]
    G -- No --> I["build_variant(all_variants[name])\nsalir con el código de retorno"]
```

La búsqueda combinada (`{**FACTORY_VARIANTS, **VARIANTS}`) garantiza que las variantes de factory y las regulares compartan el mismo espacio de nombres de la CLI — `python build_one.py factory_16mb` funciona igual que `python build_one.py 16mb_wifi_fluidnc`.

---

## 5. Catálogo de variantes

### Variantes regulares de firmware

```mermaid
graph LR
    subgraph ESP32S3_4827S043C["ESP32S3-4827S043C - 16 MB de memoria flash"]
        V1["16mb_wifi_fluidnc\nFluidNC · WiFi + Serial\nMDNS · SocketClient · Lua"]
        V2["16mb_serial_fluidnc\nFluidNC · Serial\nActualización"]
        V3["16mb_serial_grbl\nGRBL · Serial\nActualización"]
        V4["16mb_wifi_grblhal\ngrblHAL · WiFi + Serial\nMDNS · SocketClient · Lua"]
    end
```

| Clave de variante | Memoria | Transporte | Destino CNC | Funciones adicionales destacadas |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + serie | FluidNC | MDNS, SocketClient, Lua |
| `16mb_serial_fluidnc` | 16 MB | serie | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | serie | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + serie | grblHAL | MDNS, SocketClient, Lua |

Las cuatro variantes comparten: `ESP32S3_4827S043C=ON`, `MEMORY_16_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SERIAL_SERVICE=ON`.

### Variante de fábrica

| Clave de variante | Memoria | CWD | Artefactos generados |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | `bootloader_16MB.bin`, `partitions_16MB.bin`, binario de la aplicación de fábrica |

Las compilaciones de las variantes regulares invocan automáticamente la compilación de fábrica si sus artefactos están ausentes o incompletos (no hay `bootloader_*.bin`).

---

## 6. Pipeline de compilación

La secuencia completa que ejecuta `build_variant(config)`:

```mermaid
flowchart TD
    Start([build_variant llamado]) --> Clean{¿Bandera --clean?}

    Clean -- Sí --> WipeBuild["clean_build_dir(build_dir)\nclean_build_dir(installer_dir)\nsi el cwd es de fábrica: borrar también el directorio de compilación padre"]
    WipeBuild --> Exit0([devolver 0])

    Clean -- No --> PrepDir["prepare_build_dir(build_dir)\n• comprobar el marcador .idf_target\n• borrar si hay discrepancia en IDF_TARGET\n• crear el directorio\n• escribir el marcador"]
    PrepDir --> GenRes["generate_resources(cmake_args, build_dir)\n• resolver resource_variant_string()\n• ejecutar generate_resources.py\n  --variant --resolution --partition-csv --out\n  [--board-resources si existe boards/.../resources/]"]
    GenRes --> ResOK{¿returncode == 0?}
    ResOK -- No --> FailRes([FALLÓ: generación de ui_resources\nreturn con valor distinto de cero])
    ResOK -- Sí --> CMake["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir cmake_args [-D PROD_BUILD=ON] build\n• env IDF_TARGET=esp32s3\n• env CMAKE_BUILD_PARALLEL_LEVEL=N (si --jobs=N)"]
    CMake --> CMakeOK{returncode == 0?}
    CMakeOK -- No --> FailCMake([FALLÓ: compilación del firmware\nreturn con valor distinto de cero])
    CMakeOK -- Sí --> Size["_show_size_report()\nidf.py size  (solo informativo)"]

    Size --> IsRoot{cwd == REPO_ROOT?\nes decir, no una variante de fábrica}
    IsRoot -- No --> PrintOK_Factory([OK: variante de fábrica completada\nreturn 0])

    IsRoot -- Sí --> CopyFactory["copy_factory_artifacts(cmake_args)\n• localizar Factory/installer/ESP3D-FACTORY_16MB/\n• si falta o está incompleto: _build_missing_factory()\n• copiar el bootloader, las particiones y el bin de fábrica\n  en installer/config_name/"]
    CopyFactory --> FactoryOK{returncode == 0?}
    FactoryOK -- No --> FailFactory([FALLÓ: artefactos de fábrica no disponibles\nreturn 1])
    FactoryOK -- Sí --> VerifyBL["verificar bootloader_16MB.bin en el directorio de instalación\n(imprimir el tamaño del archivo para confirmación)"]

    VerifyBL --> CopyUI["_copy_ui_resources_bin(build_dir, installer_dir)\ncopiar ui_resources_*.bin en installer/config_name/"]
    CopyUI --> PkgKit["_package_user_resources_kit()\n• buscar ui_resources_manifest_*.json en build_dir\n• ejecutar package_user_resources_kit.py\n  en installer/config_name/ui_resources_kit/\nno fatal en caso de fallo"]
    PkgKit --> Log["_log_firmware_artifacts()\nañadir las entradas FIRMWARE y FACTORY\na installer_history.log"]
    Log --> FlashMap["generate_flash_map(config)\nflash_mgr.py --variant-dir ... --generate\nen installer/config_name/config_name.json"]
    FlashMap --> PrintOK([OK: return 0])
```

### Resumen de los pasos

| Paso | Herramienta invocada | Salida principal |
|---|---|---|
| Generación de recursos de UI | `tools/build_scripts/generate_resources.py` | `ui_resources_<variant>.bin`, `ui_resources_manifest_<variant>.json`, `esp3d_ui_offsets.h` |
| Compilación del firmware | `idf.py build` | `<variant>.elf`, `<variant>.bin`, `bootloader.bin`, `partitions.bin` |
| Informe de tamaño | `idf.py size` | Solo stdout |
| Preparación de los artefactos de fábrica | `shutil.copy2` interno | `bootloader_16MB.bin`, `partitions_16MB.bin`, bin de fábrica → `installer/<config>/` |
| Preparación de los recursos de UI | `shutil.copy2` interno | `ui_resources_<variant>.bin` → `installer/<config>/` |
| Empaquetado del kit de usuario | `tools/build_scripts/package_user_resources_kit.py` | `installer/<config>/ui_resources_kit/` |
| Registro de procedencia | interno | `installer/<config>/installer_history.log` (añadiendo) |
| Generación del mapa de flash | `tools/flash_scripts/flash_mgr.py --generate` | `installer/<config>/<config>.json` |

---

## a14 Cambios en la compilación

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configure; `copy_factory_artifacts(cmake_args, build_dir)` también lo usa.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (trailer de compilación, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `16mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Sistema de indicadores de CMake

### Cómo se componen los indicadores

```mermaid
flowchart LR
    A["ROOT_CMAKE_OPTIONS\n40+ nombres de opciones"] --> B["DEFAULT_OFF_CMAKE_ARGS\n-D BOARD_A=OFF\n-D BOARD_B=OFF\n-D MEMORY_4_MB=OFF\n... todas las opciones OFF"]
    B --> C["make_variant_args\n'ESP32S3_4827S043C=ON'\n'MEMORY_16_MB=ON'\n'TARGET_FW_FLUIDNC=ON'\n..."]
    C --> D["Lista final de argumentos de cmake pasada a idf.py\n...-D ESP32S3_4827S043C=ON\n...-D MEMORY_16_MB=ON\n...-D TARGET_FW_FLUIDNC=ON\n + -D PROD_BUILD=ON (añadido por common.py)"]
```

La estrategia de «todo desactivado y activación selectiva posterior» garantiza una configuración reproducible independientemente de lo que haya en caché en el directorio de compilación.

### Derivación del nombre de configuración

`build_config_name()` asigna los flags de CMake a un nombre canónico de directorio del instalador:

```
Pattern:  ESP32S3_4827S043C_{MEMORY}{_radio}_{firmware}

Examples:
  ESP32S3_4827S043C_16MB_wifi_fluidnc
  ESP32S3_4827S043C_16MB_serial_grbl
  ESP32S3_4827S043C_16MB_wifi_grblhal
```

`resource_variant_string()` asigna los mismos flags al identificador de variante de recursos más corto que utiliza `generate_resources.py`:

```
Pattern:  {mem}mb_{transport}_{firmware}

Examples:
  16mb_wifi_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

Devuelve `None` para las variantes de fábrica — no tienen partición de recursos de UI.

### Categorías de flags y exclusiones mutuas

| Categoría | Regla |
|---|---|
| Selección de placa | Exactamente un flag de placa `=ON` |
| Memoria | Exactamente un flag de memoria `=ON` |
| Destino de firmware | Exactamente un `TARGET_FW_*=ON` |
| WiFi frente a Bluetooth | Exclusión mutua — esta placa no tiene PSRAM. `cmake/sanity_check.cmake` lo exige en la fase de configuración. |
| `SOCKET_CLIENT_SERVICE` | Solo es válido cuando `WIFI_SERVICE=ON`. Cuando está ON, `WEBUI_SERVER`, `SSDP_SERVICE` y `WS_SERVER_SERVICE` están prohibidos. |

---

## 8. Estructura de la salida del instalador

Tras un `build_variant` correcto de una variante regular:

```
installer/ESP32S3_4827S043C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin                              ← factory artifact
├── partitions_16MB.bin                              ← factory artifact
├── ESP3D-FACTORY_16MB.bin                           ← factory artifact
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.bin          ← main firmware
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.elf          ← debug symbols
├── ui_resources_16mb_wifi_fluidnc.bin               ← UI partition
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.json         ← flash map
├── size_report.txt                                  ← memory usage summary
├── installer_history.log                            ← provenance audit trail
└── ui_resources_kit/                                ← standalone customization kit
    ├── README.md
    ├── ui_resources_manifest_16mb_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    └── resources/
        └── (default PNG + font sources)
```

Salida de la variante de fábrica:

```
boards/esp32s3_4827s043c/Factory/installer/ESP3D-FACTORY_16MB/
├── bootloader_16MB.bin
├── partitions_16MB.bin
└── ESP3D-FACTORY_16MB.bin
```

El `installer_history.log` separa las entradas por tipo para rastrear qué archivos proceden de la compilación de fábrica y cuáles de la compilación del firmware:

```
[2026-08-18 10:30:00] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  ESP3D-FACTORY_16MB.bin

[2026-08-18 10:35:42] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.bin
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.elf
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 9. Mapa de dependencias

```mermaid
graph TD
    subgraph this_module["esp32s3_4827s043c_build_scripts"]
        BO["build_one.py"]
        CM["common.py"]
        VR["variants.py"]
        BO --> CM
        BO --> VR
        CM --> VR
    end

    subgraph tools_external["tools/ (scripts externos)"]
        GR["build_scripts/generate_resources.py"]
        PK["build_scripts/package_user_resources_kit.py"]
        FM["flash_scripts/flash_mgr.py"]
        BM["build_scripts/build_mgr.py\nllama a build_one.py por variante"]
    end

    subgraph firmware_src["Fuente del firmware"]
        RL["CMakeLists.txt\ncmake/features.cmake\ncmake/sanity_check.cmake"]
        BSP["boards/esp32s3_4827s043c/\ncomponents/bsp/\nboard_config.cmake"]
    end

    subgraph factory_src["Fuente de Factory"]
        FA["boards/esp32s3_4827s043c/Factory/\nCMakeLists.txt y main/*.c"]
    end

    subgraph idf["ESP-IDF 5.4.3"]
        IDF["idf.py"]
    end

    CM -->|subprocess| GR
    CM -->|subprocess| PK
    CM -->|subprocess| FM
    CM -->|subprocess| IDF
    BM -->|subprocess| BO

    IDF -->|lee| RL
    IDF -->|lee| BSP
    IDF -->|lee| FA

    GR -->|lee la configuración de la placa de| BSP
    GR -->|usa la constante RESOLUTION de| CM
```

---

## 10. Uso

### Compilar una única variante

```bash
# Navigate to the build scripts directory
cd boards/esp32s3_4827s043c/build_scripts

# Standard firmware build
python build_one.py 16mb_wifi_fluidnc

# Factory application build
python build_one.py factory_16mb

# Clean build — wipes build dir + installer dir first
python build_one.py 16mb_serial_grbl --clean

# CMake reconfigure only — fast config check, no compilation
python build_one.py 16mb_wifi_grblhal --check

# List all available variant names
python build_one.py
```

### Compilar todas las variantes mediante build_mgr

```bash
# From repository root
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c

# Parallel build with 8 jobs
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c --jobs=8
```

### Requisitos del entorno

| Requisito | Notas |
|---|---|
| Variable de entorno `IDF_PATH` | Debe señalar a la instalación de ESP-IDF 5.4.3 |
| Shell con ESP-IDF activado | Ejecute `. $IDF_PATH/export.sh` (Linux/Mac) o `export.bat` (Windows) antes de compilar |
| Python 3.8+ | Se usa mediante `sys.executable` en todas las llamadas a subprocesos, lo que garantiza la coherencia de versiones |
| Indicador `--dev` | Omita `PROD_BUILD=ON` para conservar en el firmware las macros de registro de depuración detallado |

### Añadir una nueva variante

1. Abra `boards/esp32s3_4827s043c/build_scripts/variants.py`.
2. Añada una entrada a `VARIANTS` usando `make_variant_args()`:

```python
"16mb_serial_grblhal": {
    "name": "16mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_4827S043C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_serial_grblhal"),
},
```

3. Verifique la configuración de CMake: `python build_one.py 16mb_serial_grblhal --check`.
4. Ejecute una compilación completa: `python build_one.py 16mb_serial_grblhal`.

> **Recordatorio de restricción:** WiFi (`WIFI_SERVICE`) y Bluetooth (`BT_SERVICE`) son mutuamente excluyentes en esta placa (sin PSRAM). `cmake/sanity_check.cmake` lo aplica en tiempo de configuración. Consulte [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) antes de añadir nuevas combinaciones de servicios, y [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para las implicaciones en el presupuesto de RAM.

## 11. Módulos relacionados

| Módulo | Relación |
|---|---|
| [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) | BSP compilado por estos scripts — `board_init`, configuración de LVGL, controlador de pantalla RGB, táctil GT911 |
| [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) | Aplicación de fábrica cuyos artefactos del instalador se preparan durante las compilaciones normales de la variante |
| [`tools_build_scripts.md`](tools_build_scripts.md) | Herramientas de compilación de todo el repositorio: `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [`esp32_3248s035c_build_scripts.md`](esp32_3248s035c_build_scripts.md) | Scripts de compilación de una placa hermana — mismo patrón de tres archivos, pantalla SPI |
| [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) | Scripts de compilación de una placa hermana — pantalla SPI, táctil resistivo |
| [`esp32s3_8048s043c.md`](esp32s3_8048s043c.md) | Placa hermana ESP32-S3 — pantalla RGB de 800×480, mismo patrón de script de compilación |
| [`esp32s3_8048s070c_build_scripts.md`](esp32s3_8048s070c_build_scripts.md) | Placa hermana ESP32-S3 — pantalla de 7 pulgadas 800×480 |
| [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenciones y directrices de compilación entre placas |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Matriz de compatibilidad de funciones — consúltela antes de cambiar las banderas de transporte o de servicio |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato de la partición de recursos de la interfaz de usuario; explica las entradas y salidas de `generate_resources.py` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Restricciones de memoria heap del ESP32-S3 relevantes para la selección de la variante |
