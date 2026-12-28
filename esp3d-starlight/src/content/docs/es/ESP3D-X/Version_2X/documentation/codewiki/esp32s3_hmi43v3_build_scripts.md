---
title: "Scripts de compilación del ESP32-S3 HMI43V3"
---

# Scripts de compilación del ESP32-S3 HMI43V3

El módulo `esp32s3_hmi43v3_build_scripts` proporciona la orquestación de compilación en Python específica de la placa para el panel **ESP32-S3 HMI43V3**, una placa de pantalla de 4.3 pulgadas y 800×480 que utiliza el controlador RM68120 sobre una interfaz paralela Intel 8080 (i80). Estos scripts definen cada variante de firmware admitida, controlan la cadena de herramientas ESP-IDF, regeneran la partición de recursos de la interfaz de usuario, ensamblan los artefactos de fábrica y generan un directorio de instalador listo para grabar, todo ello desde un único comando.

---

## Descripción general del módulo

El módulo se encuentra en `boards/esp32s3_hmi43v3/build_scripts/` y consta exactamente de tres archivos. Esta estructura es el **mismo patrón** que siguen todas las placas del proyecto (consulte [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md), [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md), etc.).

| Archivo | Función |
|---|---|
| `build_one.py` | Punto de entrada de la CLI — analiza los argumentos, resuelve la variante y delega en `common.py` |
| `common.py` | Motor de orquestación de la compilación — toda la lógica del pipeline, utilidades de rutas, invocación de IDF |
| `variants.py` | Registro de variantes — matrices de flags de CMake para cada configuración de firmware admitida |

### Identidad de la placa

| Propiedad | Valor |
|---|---|
| MCU | ESP32-S3 |
| Memoria flash | 8 MB |
| Pantalla | 4.3″ 800×480 RM68120 mediante Intel 8080 (i80) |
| Táctil | Capacitivo (I²C) |
| `IDF_TARGET` | `esp32s3` |
| Token de resolución | `res_800_480` |
| CSV de particiones | `partitions_8mb.csv` |

La capa BSP que inicializa este hardware en tiempo de ejecución se documenta en [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md). La aplicación de recuperación de fábrica se documenta en [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md).

---

## Arquitectura

```mermaid
graph TD
    subgraph Developer["Desarrollador / CI"]
        A["build_one.py &lt;variant&gt;"]
        B["build_mgr.py"]
    end

    subgraph BuildScripts["boards/esp32s3_hmi43v3/build_scripts/"]
        C["build_one.py\n(punto de entrada CLI)"]
        D["common.py\n(motor del pipeline)"]
        E["variants.py\n(registro de variantes)"]
    end

    subgraph ExternalTools["Herramientas externas"]
        F["tools/build_scripts/generate_resources.py"]
        G["tools/build_scripts/package_user_resources_kit.py"]
        H["tools/flash_scripts/flash_mgr.py"]
        I["ESP-IDF idf.py"]
    end

    subgraph Outputs["Salidas de compilación"]
        J["build/esp32s3_hmi43v3_&lt;variant&gt;/\n(CMake / ELF / .bin)"]
        K["installer/ESP32S3_HMI43V3_&lt;variant&gt;/\n(artefactos para grabación)"]
        L["Factory/installer/ESP3D-FACTORY_8MB/\n(cargador de arranque + particiones)"]
    end

    A --> C
    B --> C
    C --> E
    C --> D
    E --> D
    D --> F
    D --> I
    D --> G
    D --> H
    D --> L
    I --> J
    F --> J
    D --> K
    L --> K
    J --> K
```

---

## Descripción de los archivos

### `build_one.py` — Punto de entrada de CLI

Proporciona un comando de compilación directo para una única variante. Es la interfaz para el usuario; las compilaciones automatizadas de múltiples variantes usan `build_mgr.py` (consulte [tools_build_scripts.md](tools_build_scripts.md)).

**Función: `main()`**

```
Usage: python build_one.py <variant_name> [--clean] [--check]
```

| Bandera | Efecto |
|---|---|
| _(ninguna)_ | Compilación completa: recursos + firmware + pasos postbuild |
| `--clean` | Borra los directorios de compilación e instalador y luego sale |
| `--check` | Solo configuración de CMake (`idf.py reconfigure`) — sin compilación |

**Lógica de resolución:**

```mermaid
flowchart TD
    Start([build_one.py invocado]) --> ParseArgs[Analizar sys.argv]
    ParseArgs --> MergeVariants["all_variants = FACTORY_VARIANTS ∪ VARIANTS"]
    MergeVariants --> HasName{¿Se ha\nproporcionado el argumento Name?}
    HasName -- No --> PrintUsage[Mostrar uso + lista de variantes\nsalir 1]
    HasName -- Sí --> KnownVariant{¿Name está\nen all_variants?}
    KnownVariant -- No --> PrintError[Mostrar error\nsalir 1]
    KnownVariant -- Sí --> CheckFlag{¿--check está\nen args?}
    CheckFlag -- Sí --> CheckVariant["check_variant(config)"]
    CheckFlag -- No --> BuildVariant["build_variant(config)"]
    CheckVariant --> Exit([salir con código de retorno])
    BuildVariant --> Exit
```

---

### `variants.py` — Registro de variantes

Define todas las configuraciones de firmware admitidas como diccionarios de Python. Cada entrada es una **configuración de variante** consumida por `build_variant()`.

#### `make_variant_args(*on_flags)`

El asistente central para construir listas de argumentos de CMake limpias y reproducibles. Funciona según el principio de **todo-OFF-luego-ON**:

1. `ROOT_CMAKE_OPTIONS` enumera cada opción de CMake conocida para todo el proyecto (placas, tamaños de memoria, transportes, objetivos de firmware, servicios).
2. `DEFAULT_OFF_CMAKE_ARGS` expande cada una en `-D <OPTION>=OFF`, restableciendo todas las opciones a una línea base conocida.
3. `make_variant_args(*on_flags)` copia `DEFAULT_OFF_CMAKE_ARGS` y añade cada bandera solicitada como `-D <FLAG>` (que debe llevar su propio sufijo `=ON`).

```python
# Example internal expansion for 8mb_wifi_fluidnc:
make_variant_args(
    "ESP32S3_HMI43V3=ON",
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
# Result: [..., -D ESP32S3_HMI43V3=OFF, ..., -D ESP32S3_HMI43V3=ON, ...]
#   All 60+ options forced OFF first, then only the 11 above set ON.
```

Esto garantiza que ningún valor obsoleto de CMakeCache de una compilación anterior pueda filtrarse en una nueva configuración.

#### Esquema de configuración de variantes

Cada entrada de `VARIANTS` y `FACTORY_VARIANTS` es un dict con cuatro claves:

| Clave | Tipo | Descripción |
|---|---|---|
| `name` | `str` | Identificador legible por humanos, también usado como sufijo del directorio de compilación |
| `cmake` | `list[str]` | Lista completa de argumentos de cmake producida por `make_variant_args()` |
| `cwd` | `str` | Directorio de trabajo para `idf.py` — `REPO_ROOT` para las variantes normales, `FACTORY_DIR` para la de fábrica |
| `build_dir` | `str` | Ruta absoluta al directorio de compilación de CMake dedicado |

#### Variantes definidas

##### Variantes de firmware (`VARIANTS`)

| Nombre de variante | Memoria | Transporte | Firmware CNC | Servicios adicionales |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Serie + WiFi | FluidNC | mDNS, Socket Client, Lua |
| `8mb_serial_fluidnc` | 8 MB | Serie | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | Serie | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | Serie + WiFi | grblHAL | mDNS, Socket Client |

Todas las variantes de firmware comparten: `ESP32S3_HMI43V3=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `UPDATE_SERVICE=ON`.

##### Variante de fábrica (`FACTORY_VARIANTS`)

| Nombre de variante | Propósito | `cwd` |
|---|---|---|
| `factory_8mb` | Aplicación de recuperación/prueba grabada en la partición de fábrica | `boards/esp32s3_hmi43v3/Factory/` |

La compilación de fábrica produce `bootloader_8MB.bin` y los binarios de la tabla de particiones que son **requisitos previos obligatorios** para todas las variantes normales de firmware (consulte [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)).

#### Convención de nombres de variantes

```
{memory_mb}mb_{transport}_{firmware}

Examples:
  8mb_wifi_fluidnc
  8mb_serial_grbl
  8mb_wifi_grblhal
```

La misma convención impulsa `build_config_name()` en `common.py` para derivar el nombre del directorio de salida del instalador (`ESP32S3_HMI43V3_8MB_wifi_fluidnc`, etc.) y `resource_variant_string()` para seleccionar la configuración correcta de la partición de UI.

---

### `common.py` — Motor de orquestación de la compilación

Contiene toda la lógica del canal de compilación. Lo importan tanto `build_one.py` como `build_mgr.py`, a nivel de todo el proyecto.

#### Constantes de ruta

| Constante | Valor | Propósito |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_hmi43v3/build_scripts/` | Ubicación de estos scripts |
| `BOARD_ROOT` | `boards/esp32s3_hmi43v3/` | Raíz del árbol de esta placa |
| `REPO_ROOT` | Raíz del repositorio | `cwd` para las variantes de firmware habituales |
| `IDF_PATH` | Variable de entorno `$IDF_PATH` o el valor predeterminado de Windows | Instalación de ESP-IDF |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` | Punto de entrada de compilación de ESP-IDF |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` | Generador de la partición de UI |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` | Empaquetador del kit |
| `RESOLUTION` | `"res_800_480"` | Token de resolución de pantalla de la placa |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Destino IDF exigido para esta placa |

#### `build_variant(config)` — Canal de compilación completo

Es la función pública principal. Ejecuta la secuencia completa para producir un directorio de instalador que se puede grabar:

```mermaid
flowchart TD
    Start([Se llama a build_variant]) --> CleanCheck{¿--clean\nen argv?}
    CleanCheck -- Sí --> CleanBuildDir[clean_build_dir\nbuild_dir]
    CleanBuildDir --> CleanFactory{¿cwd !=\nREPO_ROOT?}
    CleanFactory -- Sí --> CleanParent[Limpiar también el directorio\nde compilación padre si existe CMakeCache]
    CleanFactory -- No --> CleanInstaller[limpiar installer_dir]
    CleanParent --> CleanInstaller
    CleanInstaller --> ReturnZero([return 0])

    CleanCheck -- No --> PrepareDir["prepare_build_dir(build_dir)\n→ crear el dir + escribir el marcador .idf_target"]
    PrepareDir --> GenResources["generate_resources(cmake_args, build_dir)\n→ ui_resources_*.bin + esp3d_ui_offsets.h"]
    GenResources --> ResourceOK{result == 0?}
    ResourceOK -- No --> FailResources([FAILED: resources\nreturn rc])
    ResourceOK -- Sí --> CMakeBuild["run_cmake_build(cmake_args, cwd, build_dir)\n→ idf.py -B build_dir &lt;cmake_args&gt; build"]
    CMakeBuild --> BuildOK{result == 0?}
    BuildOK -- No --> FailBuild([FAILED: cmake\nreturn rc])
    BuildOK -- Sí --> SizeReport["_show_size_report()\n→ idf.py size"]
    SizeReport --> IsRegular{cwd ==\nREPO_ROOT?}
    IsRegular -- No --> SuccessFactory([OK: variante de fábrica])
    IsRegular -- Sí --> CopyFactory["copy_factory_artifacts(cmake_args)\n→ bootloader + particiones"]
    CopyFactory --> FactoryOK{result == 0?}
    FactoryOK -- No --> FailFactory([FAILED: artefactos de fábrica\nreturn 1])
    FactoryOK -- Sí --> CopyUI["_copy_ui_resources_bin()\n→ ui_resources_*.bin → installer_dir"]
    CopyUI --> PackageKit["_package_user_resources_kit()\n→ installer_dir/ui_resources_kit/"]
    PackageKit --> LogArtifacts["_log_firmware_artifacts()\n→ installer_history.log"]
    LogArtifacts --> FlashMap["generate_flash_map()\n→ flash_map.json"]
    FlashMap --> SuccessRegular([OK: variante normal])
```

#### `check_variant(config)` — Validación de la configuración

Ejecuta `idf.py reconfigure` (solo el paso de configuración de CMake, sin compilación). Se utiliza para validar rápidamente las opciones de CMake sin una compilación completa.

```mermaid
sequenceDiagram
    participant CLI as build_one.py --check
    participant CV as check_variant()
    participant IDF as idf.py reconfigure

    CLI->>CV: diccionario de configuración
    CV->>CV: prepare_build_dir()
    CV->>IDF: subprocess(idf.py -B build_dir cmake_args reconfigure)
    IDF-->>CV: código de salida
    CV-->>CLI: código de salida (0 = OK)
```

#### Referencia de funciones auxiliares

| Función | Devuelve | Propósito |
|---|---|---|
| `parse_cmake_flags(cmake_args)` | `dict` | Extrae los pares `-D KEY=VALUE` de una lista de argumentos de cmake |
| `build_config_name(cmake_args)` | `str` | Deriva un nombre de directorio de instalador al estilo `ESP32S3_HMI43V3_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | `str or None` | Deriva una cadena al estilo `8mb_wifi_fluidnc` para `generate_resources.py --variant` |
| `installer_dir_for(config)` | `str or None` | Devuelve el directorio de salida absoluto del instalador para una configuración |
| `prepare_build_dir(build_dir)` | — | Crea el directorio de compilación y escribe `.idf_target`; lo limpia si el destino ha cambiado |
| `_ensure_clean_build_dir(build_dir)` | — | Limpia build_dir si `.idf_target` no coincide con `EXPECTED_IDF_TARGET` |
| `clean_build_dir(build_dir)` | — | Envoltura de `shutil.rmtree` con registro |
| `ensure_idf_py()` | — | Verifica que `IDF_PY` exista; termina con 1 y muestra instrucciones si no |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `int` | Invoca `idf.py -B build_dir … build` con el entorno correcto |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `int` | Invoca `idf.py -B build_dir … reconfigure` |
| `generate_resources(cmake_args, build_dir)` | `int` | Llama a `generate_resources.py` para producir el binario de la partición de la UI |
| `copy_factory_artifacts(cmake_args)` | `int` | Copia los binarios de bootloader/partición desde el directorio del instalador de fábrica; compila automáticamente la variante de fábrica si falta |
| `_factory_artifacts_complete(source_dir)` | `bool` | Devuelve True solo cuando hay un `bootloader_*.bin` en el directorio del instalador de fábrica |
| `_build_missing_factory(source_dir)` | `int` | Busca y recompila la variante de fábrica que corresponde al directorio de instalador indicado |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | — | Copia `ui_resources_*.bin` de build_dir a installer_dir |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | `int` | Ejecuta `package_user_resources_kit.py` para ensamblar el kit de personalización independiente |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | — | Añade una sección FIRMWARE con marca de tiempo a `installer_history.log` |
| `_show_size_report(build_dir, cwd)` | — | Ejecuta `idf.py size` tras una compilación correcta |
| `generate_flash_map(config)` | — | Llama a `flash_mgr.py --generate` para producir `flash_map.json` |
| `_get_jobs_env_value()` | `str or None` | Lee `--jobs=N` de argv para `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## Flujo de datos

```mermaid
flowchart LR
    subgraph Inputs
        V["variants.py\n(opciones de cmake)"]
        ENV["Entorno\nIDF_PATH, --jobs=N"]
        CSV["partitions_8mb.csv"]
        BR["boards/esp32s3_hmi43v3/\nresources/ (opcional)"]
    end

    subgraph Pipeline["pipeline de common.py"]
        GR["generate_resources.py\n--variant --resolution\n--partition-csv"]
        IDF["idf.py build\n(CMake + ninja)"]
        FA["copy_factory_artifacts\nbootloader_8MB.bin\npartitions_8MB.bin"]
        KIT["package_user_resources_kit.py"]
        FM["flash_mgr.py --generate"]
    end

    subgraph BuildDir["build/esp32s3_hmi43v3_&lt;variant&gt;/"]
        UB["ui_resources_8mb_*.bin"]
        OH["esp3d_ui_offsets.h"]
        ELF[".elf"]
        BIN["firmware.bin"]
        UM["ui_resources_manifest_*.json"]
    end

    subgraph InstallerDir["installer/ESP32S3_HMI43V3_8MB_&lt;transport&gt;_&lt;fw&gt;/"]
        BL["bootloader_8MB.bin"]
        PT["partitions_8MB.bin"]
        FW["firmware_8MB.bin"]
        UIB["ui_resources_8mb_*.bin"]
        KD["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
    end

    V --> GR
    CSV --> GR
    BR --> GR
    GR --> UB
    GR --> OH
    GR --> UM
    V --> IDF
    OH --> IDF
    ENV --> IDF
    IDF --> ELF
    IDF --> BIN
    FA --> BL
    FA --> PT
    UB --> UIB
    UM --> KIT
    KIT --> KD
    BIN --> FW
    FM --> FM2
```

---

## Cambios en la compilación de a14

- El nombre del directorio del instalador procede de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos sea válido para la variante con o sin registros (tráiler de compilación, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `8mb_serial_marlin` (trabajo preparatorio para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Interacción entre componentes

```mermaid
graph TD
    subgraph build_one["build_one.py"]
        BO_main["main()"]
    end

    subgraph variants["variants.py"]
        MV["make_variant_args()"]
        VDICT["VARIANTS dict"]
        FDICT["FACTORY_VARIANTS dict"]
        MV --> VDICT
        MV --> FDICT
    end

    subgraph common["common.py"]
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        RCC["run_cmake_check()"]
        PBD["prepare_build_dir()"]
        CFA["copy_factory_artifacts()"]
        BMF["_build_missing_factory()"]
        FAC["_factory_artifacts_complete()"]
        CUB["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        GFM["generate_flash_map()"]
        LFA["_log_firmware_artifacts()"]
        BCN["build_config_name()"]
        RVS["resource_variant_string()"]
        PCF["parse_cmake_flags()"]

        BV --> PBD
        BV --> GR
        BV --> RCB
        BV --> CFA
        BV --> CUB
        BV --> PUK
        BV --> LFA
        BV --> GFM
        CV --> PBD
        CV --> RCC
        CFA --> FAC
        CFA --> BMF
        BMF --> BV
        GR --> RVS
        RVS --> PCF
        BCN --> PCF
    end

    BO_main --> VDICT
    BO_main --> FDICT
    BO_main --> BV
    BO_main --> CV
```

---

## Dependencia de los artefactos de la variante de fábrica

Las variantes normales de firmware requieren los binarios de bootloader y de partición generados por la variante de fábrica. `common.py` aplica esta dependencia automáticamente:

```mermaid
sequenceDiagram
    participant BV as build_variant(regular)
    participant CFA as copy_factory_artifacts()
    participant FAC as _factory_artifacts_complete()
    participant BMF as _build_missing_factory()
    participant BVF as build_variant(factory_8mb)
    participant FS as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CFA: cmake_args (MEMORY_8_MB=ON)
    CFA->>FAC: comprobar source_dir
    FAC-->>CFA: False (ausente o vacío)
    CFA->>BMF: source_dir
    BMF->>BVF: compilar la variante de fábrica
    BVF->>FS: escribe bootloader_8MB.bin + partitions_8MB.bin
    BMF-->>CFA: 0 (éxito)
    CFA->>FAC: volver a comprobar source_dir
    FAC-->>CFA: True
    CFA->>CFA: copiar los archivos a installer_dir
    CFA-->>BV: 0 (éxito)
```

`_factory_artifacts_complete()` valida la presencia de un archivo `bootloader_*.bin` (no solo la existencia del directorio), porque CMake crea el directorio de destino durante la configuración, pero lo rellena solo después de una compilación de fábrica correcta.

---

## Protección del destino de IDF

Para evitar compilaciones dañadas al cambiar entre distintos valores de `IDF_TARGET`, `prepare_build_dir()` escribe un archivo marcador `.idf_target` y lo valida en cada invocación:

```mermaid
flowchart TD
    A["prepare_build_dir(build_dir)"] --> B{build_dir\n¿existe?}
    B -- No --> Create[mkdir + escribir .idf_target = 'esp32s3']
    B -- Sí --> C{.idf_target\n¿archivo presente?}
    C -- No --> D[cached = None]
    C -- Sí --> E[leer la cadena de destino en caché]
    D --> F{cached ==\n'esp32s3'?}
    E --> F
    F -- No --> G["shutil.rmtree(build_dir)\nluego mkdir + escribir el marcador"]
    F -- Sí --> H[build_dir OK tal cual]
```

---

## Estructura de los archivos generados

Tras una compilación completa de una variante normal, se genera la siguiente estructura de directorios:

```
build/
└── esp32s3_hmi43v3_8mb_wifi_fluidnc/        # CMake build artifacts
    ├── .idf_target                            # Target marker ('esp32s3')
    ├── esp3d_ui_offsets.h                     # Generated UI offset header
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI resources partition binary
    ├── ui_resources_manifest_8mb_wifi_fluidnc.json
    ├── firmware.elf
    └── ...

installer/
└── ESP32S3_HMI43V3_8MB_wifi_fluidnc/         # Flashable artifacts
    ├── bootloader_8MB.bin                     # From factory build
    ├── partitions_8MB.bin                     # From factory build
    ├── firmware_8MB.bin                       # Main application binary
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI partition binary
    ├── flash_map.json                         # Flash addresses + offsets
    ├── installer_history.log                  # Timestamped build provenance
    └── ui_resources_kit/                      # Standalone customization kit
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── ...

boards/esp32s3_hmi43v3/Factory/installer/
└── ESP3D-FACTORY_8MB/                         # Factory variant outputs
    ├── bootloader_8MB.bin
    └── partitions_8MB.bin
```

---

## Categorías de indicadores de CMake

`ROOT_CMAKE_OPTIONS` en `variants.py` enumera todas las opciones a nivel de proyecto. Las categorías relevantes para esta placa son:

| Categoría | Opciones utilizadas para esta placa |
|---|---|
| **Selección de placa** | `ESP32S3_HMI43V3` |
| **Memoria flash** | `MEMORY_8_MB` |
| **PSRAM** | _(no se utiliza en las variantes actuales)_ |
| **Destino de firmware CNC** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL` |
| **Comunicación** | `SERIAL_SERVICE`, `WIFI_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| **Pantalla / táctil** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| **Descubrimiento** | `MDNS_SERVICE` |
| **Scripting** | `LUA_INTERPRETER_SERVICE` |
| **OTA** | `UPDATE_SERVICE` |

Todas las demás opciones de `ROOT_CMAKE_OPTIONS` se fuerzan a `OFF` mediante `make_variant_args()` para evitar que ningún estado residual de CMakeCache afecte al resultado.

Para consultar la lista completa de opciones y sus interacciones (comprobaciones de coherencia, exclusiones mutuas), consulte [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md).

---

## Compatibilidad con compilación paralela

`idf.py` no tiene una opción nativa `-j` / `--jobs`. El paralelismo se transmite mediante la variable de entorno `CMAKE_BUILD_PARALLEL_LEVEL`, que el paso `cmake --build` subyacente respeta con cualquier generador (Ninja o Make):

```python
# _get_jobs_env_value() reads --jobs=N injected by build_mgr.py,
# then sets env["CMAKE_BUILD_PARALLEL_LEVEL"] = N before subprocess.run().
```

`build_mgr.py` (consulte [tools_build_scripts.md](tools_build_scripts.md)) inyecta `--jobs=N` al invocar en paralelo los scripts de compilación de cada placa.

---

## Integración de los recursos de la interfaz

Antes de compilar el firmware, `generate_resources()` llama a `generate_resources.py` con las banderas exactas de la variante, lo que garantiza que:

1. El binario de la partición `ui_resources` coincida con el diseño de la memoria flash definido por `partitions_8mb.csv`.
2. La cabecera generada `esp3d_ui_offsets.h` esté presente en el directorio de compilación antes de que el compilador de C++ la lea.
3. Las anulaciónes específicas de la interfaz de cada placa (iconos, fuentes, colores del tema) en `boards/esp32s3_hmi43v3/resources/` se apliquen cuando el directorio exista.

La función `resource_variant_string()` hace de puente entre el dominio de banderas de CMake y la convención de nombres que consume `generate_resources.py`:

```
cmake flags                    →    resource variant string
MEMORY_8_MB=ON                 →    "8"  → "8mb"
WIFI_SERVICE=ON                →    "wifi"
TARGET_FW_FLUIDNC=ON           →    "fluidnc"
──────────────────────────────      ──────────────────────────
combined                       →    "8mb_wifi_fluidnc"
```

Para obtener todos los detalles sobre el sistema de recursos de la interfaz, el formato binario de las particiones y `ui_resources_kit/`, consulte [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Compilación completa de una variante normal: diagrama de secuencia

```mermaid
sequenceDiagram
    participant User
    participant BO as build_one.py
    participant VR as variants.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FK as compilación de fábrica (si es necesario)
    participant KT as package_user_resources_kit.py
    participant FM as flash_mgr.py

    User->>BO: python build_one.py 8mb_wifi_fluidnc
    BO->>VR: Consultar la configuración de la variante
    VR-->>BO: diccionario de configuración (argumentos de cmake, build_dir, cwd=REPO_ROOT)
    BO->>CM: build_variant(config)

    CM->>CM: prepare_build_dir() - mkdir + escribir .idf_target
    CM->>GR: generate_resources --variant 8mb_wifi_fluidnc --resolution res_800_480
    GR-->>CM: ui_resources_8mb_wifi_fluidnc.bin + esp3d_ui_offsets.h

    CM->>IDF: idf.py -B build_dir -D ESP32S3_HMI43V3=ON ... build
    IDF-->>CM: firmware ELF + BIN

    CM->>CM: _show_size_report() - idf.py size

    CM->>CM: copy_factory_artifacts()
    Note over CM,FK: Comprueba Factory/installer/ESP3D-FACTORY_8MB/bootloader_8MB.bin
    alt artefactos ausentes o incompletos
        CM->>FK: build_variant(factory_8mb)
        FK-->>CM: bootloader_8MB.bin + partitions_8MB.bin
    end
    CM->>CM: copiar bootloader + partitions → installer_dir

    CM->>CM: _copy_ui_resources_bin() - copiar .bin en installer_dir
    CM->>KT: package_user_resources_kit --variant 8mb_wifi_fluidnc
    KT-->>CM: installer_dir/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts() - añadir a installer_history.log
    CM->>FM: flash_mgr.py --generate --variant-dir installer_dir
    FM-->>CM: flash_map.json

    CM-->>BO: return 0
    BO-->>User: exit 0 (OK)
```

---

## Referencia rápida de uso

```bash
# Activate ESP-IDF environment first
. $IDF_PATH/export.sh          # Linux / macOS
# or: %IDF_PATH%\export.bat   (Windows)

cd boards/esp32s3_hmi43v3/build_scripts/

# List all available variants
python build_one.py

# Build specific firmware variants
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_fluidnc
python build_one.py 8mb_serial_grbl
python build_one.py 8mb_wifi_grblhal

# Build the factory recovery app
python build_one.py factory_8mb

# Validate CMake configuration without compiling
python build_one.py 8mb_wifi_fluidnc --check

# Full clean then rebuild
python build_one.py 8mb_wifi_fluidnc --clean
python build_one.py 8mb_wifi_fluidnc

# Development build (skips -DPROD_BUILD=ON)
python build_one.py 8mb_wifi_fluidnc --dev

# Build all variants via build manager (parallel)
python tools/build_scripts/build_mgr.py --board esp32s3_hmi43v3 --jobs=4
```

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP en tiempo de ejecución: `board_init()`, configuración de LVGL, callback de vaciado i80 — generado por las variantes de firmware definidas aquí |
| [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) | Aplicación de recuperación de fábrica generada por `factory_8mb`; proporciona los binarios de bootloader y de partición que requieren todas las variantes habituales |
| [tools_build_scripts.md](tools_build_scripts.md) | Herramientas de compilación compartidas: `build_mgr.py` (orquestador multiplaca), `generate_resources.py` (generador de particiones de UI), `package_user_resources_kit.py` (ensamblador de kits), `flash_mgr.py` (generador de mapas de grabación) |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partición de recursos de UI: formato binario, API de `esp3d_ui_offsets.h`, nomenclatura de las variantes de recursos, anulaciónes específicas de placa |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenciones de compilación a nivel de placa, interacciones entre opciones de CMake y comprobaciones de coherencia compartidas por todos los BSP |
| [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Scripts de compilación de una placa hermana — mismo patrón de tres archivos, pantalla distinta (SPI ST7796 + GT911 táctil) |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | Scripts de compilación de una placa hermana — mismo patrón de tres archivos, hardware de mando CNC con ILI9341 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | Scripts de compilación de una placa hermana — panel RGB (ST7262), pantalla más grande de 7″ |
