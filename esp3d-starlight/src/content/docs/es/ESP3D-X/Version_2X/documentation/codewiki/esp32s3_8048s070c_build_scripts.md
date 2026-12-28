---
title: "esp32s3_8048s070c Scripts de compilación"
---

# esp32s3_8048s070c Scripts de compilación

Automatización de la compilación para la placa **ESP32S3-8048S070C**: un módulo ESP32-S3 con una pantalla de 800 × 480 RGB en paralelo y táctil capacitiva. Los tres scripts de `boards/esp32s3_8048s070c/build_scripts/` forman un mini sistema de compilación autónomo que orquesta la compilación con ESP-IDF, la generación de la partición de recursos de la interfaz de usuario, la preparación de los artefactos de fábrica y el empaquetado del instalador para cada variante de firmware distribuida para esta placa.

---

## Estructura del módulo

```
boards/esp32s3_8048s070c/
├── build_scripts/
│   ├── build_one.py    ← CLI entry point: build or check a single named variant
│   ├── common.py       ← Build orchestration helpers (variant-agnostic logic)
│   └── variants.py     ← Variant registry: CMake flag sets + directory layout
├── board_config.cmake  ← Board-level CMake config (RESOLUTION_SCREEN, …)
├── partitions_16mb.csv ← Flash partition table (used by generate_resources.py)
├── flash_params.json   ← Flash parameters for flash_mgr.py
├── components/bsp/     ← Board Support Package (see esp32s3_8048s070c_bsp.md)
└── Factory/            ← Factory application project (see esp32s3_8048s070c_factory_app.md)
```

---

## Arquitectura

```mermaid
graph TD
    subgraph "esp32s3_8048s070c_build_scripts"
        B1["build_one.py<br/><i>Punto de entrada de CLI</i>"]
        CM["common.py<br/><i>build_variant / check_variant</i>"]
        VR["variants.py<br/><i>VARIANTS + FACTORY_VARIANTS</i>"]
    end

    subgraph "Herramientas compartidas (tools/build_scripts/)"
        GR["generate_resources.py<br/><i>Binario de partición de la interfaz + cabeceras</i>"]
        PK["package_user_resources_kit.py<br/><i>Kit de actualización de tarjeta SD independiente</i>"]
        FM["flash_mgr.py<br/><i>Mapa flash JSON</i>"]
        BM["build_mgr.py<br/><i>Ejecutor por lotes multiplaca</i>"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py build / reconfigure"]
    end

    subgraph "Salidas (installer/<variant>/)"
        OUT1["Artefactos de firmware *.bin"]
        OUT2["bootloader_16MB.bin<br/>partitions_16MB.bin<br/>(del build Factory)"]
        OUT3["ui_resources_16MB_*.bin"]
        OUT4["ui_resources_kit/"]
        OUT5["flash_map.json"]
        OUT6["installer_history.log"]
    end

    B1 -->|importa| VR
    B1 -->|llama| CM
    BM -->|delega en| B1
    CM -->|lee| VR
    CM -->|invoca| GR
    CM -->|invoca| IDF
    CM -->|copia| OUT2
    CM -->|invoca| PK
    CM -->|invoca| FM
    GR --> OUT3
    PK --> OUT4
    FM --> OUT5
    IDF --> OUT1
    CM --> OUT6
```

---

## Responsabilidades de los componentes

### `build_one.py` — Punto de entrada de la CLI

Punto de entrada de variante única, empleado tanto directamente por los desarrolladores como por [`build_mgr.py`](tools_build_scripts.md) cuando se dirige a esta placa concreta.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Bandera | Comportamiento |
|---|---|
| *(ninguna)* | Compila la variante indicada de principio a fin |
| `--clean` | Borra el directorio de compilación y el directorio del instalador; **no** recompila |
| `--check` | Ejecuta solo `reconfigure` de CMake — sin compilación |

El script combina `FACTORY_VARIANTS` y `VARIANTS` de `variants.py` en una única tabla de búsqueda para que las variantes de fábrica y las de firmware compartan la misma interfaz de CLI.

**Códigos de salida:** `0` = éxito, `1` = error — adecuado para tuberías de CI y para la agregación de errores de `build_mgr.py`.

---

### `variants.py` — Registro de variantes

Define cada configuración de compilación de la placa. Se exportan dos diccionarios:

| Diccionario | Propósito |
|---|---|
| `VARIANTS` | Imágenes de firmware publicables |
| `FACTORY_VARIANTS` | Imágenes de recuperación/restablecimiento de fábrica (`cwd` distinto) |

#### `make_variant_args(*on_flags)` — Disciplina de banderas

Todas las opciones de CMake que conoce el sistema de compilación están listadas en `ROOT_CMAKE_OPTIONS` y **se fuerzan a `OFF`** en primer lugar. Solo se activan (`ON`) las banderas que se pasan explícitamente a `make_variant_args`. Esto evita que valores obsoletos de un CMakeCache anterior se filtren al directorio de compilación de otra variante.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])   # e.g. "WIFI_SERVICE=ON"
    return args
```

#### Variantes definidas

| Clave de variante | Memoria | Transporte | Firmware | Servicios adicionales |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + serie | FluidNC | mDNS, Socket Client, Update, Lua |
| `16mb_serial_fluidnc` | 16 MB | Solo serie | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | Solo serie | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + serie | GrblHAL | mDNS, Socket Client, Update, Lua |
| `factory_16mb` *(de fábrica)* | 16 MB | — | Aplicación de fábrica | — |

> **Restricción de WiFi + Socket Client:** `SOCKET_CLIENT_SERVICE=ON` es el transporte CNC WiFi correcto para esta placa.  
> El sistema de compilación (`cmake/sanity_check.cmake`) prohíbe `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` y `WS_CLIENT_SERVICE` cuando `SOCKET_CLIENT_SERVICE` está activado.  
> Consulte [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) y la matriz de recursos de funcionalidades para más detalles.

#### Estructura de directorios

```
build/
└── esp32s3_8048s070c_<variant>/          ← build_dir (idf.py -B target)

installer/
└── ESP32S3_8048S070C_16MB_<radio>_<fw>/  ← firmware installer dir
    └── (under Factory/ for factory variants)
        ESP3D-FACTORY_16MB/
```

El helper `build_config_name(cmake_args)` deriva de forma determinista el nombre del directorio del instalador a partir de las opciones de CMake, de modo que siempre sea coherente entre compilaciones.

---

### `common.py` — Orquestador de la compilación

Toda la lógica de compilación que no es específica de una variante reside aquí. Las dos funciones públicas que llama `build_one.py` son:

#### `build_variant(config)` — Canalización de compilación completa

```mermaid
flowchart TD
    A([se invoca build_variant]) --> B{¿Flag --clean?}
    B -- Sí --> C[clean_build_dir<br/>build_dir + installer_dir]
    C --> Z([return 0])
    B -- No --> D[prepare_build_dir<br/>crear + etiquetar para esp32s3]
    D --> E[generate_resources<br/>binario ui_resources + cabeceras]
    E --> F{¿Recursos OK?}
    F -- No --> FAIL1([FALLÓ: ui_resources])
    F -- Sí --> G["idf.py build<br/>-B build_dir -D flags"]
    G --> H{¿Compilación correcta?}
    H -- No --> FAIL2([FALLÓ: cmake/ninja])
    H -- Sí --> I[idf.py size report]
    I --> J{¿cwd == REPO_ROOT?<br/>es decir, variante de firmware}
    J -- No --> OK([OK: compilación de fábrica realizada])
    J -- Sí --> K[copy_factory_artifacts<br/>bootloader + particiones desde Factory/installer/]
    K --> L{¿Artefactos completos?}
    L -- No --> FAIL3([FALLÓ: artefactos de fábrica])
    L -- Sí --> M[_copy_ui_resources_bin<br/>ui_resources_*.bin al instalador/]
    M --> N[_package_user_resources_kit<br/>manifiesto al instalador/ui_resources_kit/]
    N --> O[_log_firmware_artifacts<br/>installer_history.log]
    O --> P[generate_flash_map<br/>flash_map.json]
    P --> OK2([OK: compilación del firmware completada])
```

#### `check_variant(config)` — Solo validación con CMake

Ejecuta `idf.py reconfigure` (el paso de configuración de CMake, sin compilación). Lo usan los comandos `build_mgr.py --check_*` y `build_one.py --check` para detectar errores de CMake en CI sin una compilación completa.

---

## Funciones helper principales

| Función | Archivo | Propósito |
|---|---|---|
| `make_variant_args(*on_flags)` | variants.py | Construye la lista de opciones de CMake con una base segura en todo OFF |
| `build_config_name(cmake_args)` | common.py | Deriva el nombre determinista del directorio del instalador a partir de las opciones |
| `resource_variant_string(cmake_args)` | common.py | Convierte las opciones de CMake en la cadena de `generate_resources.py --variant` (p. ej. `16mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | common.py | Calcula la ruta de salida del instalador para cualquier variante |
| `generate_resources(cmake_args, build_dir)` | common.py | Invoca `generate_resources.py` para el binario de la partición de la UI |
| `copy_factory_artifacts(cmake_args)` | common.py | Prepara el bootloader/las particiones desde `Factory/installer/` en el directorio del instalador del firmware; desencadena una recompilación automática de la variante de fábrica si los artefactos faltan o están incompletos |
| `prepare_build_dir(build_dir)` | common.py | Crea el directorio de compilación y escribe el marcador `.idf_target`; borra el directorio si el marcador indica un destino distinto (evita la corrupción de CMakeCache entre destinos) |
| `run_cmake_build(cmake_args, cwd, build_dir)` | common.py | Ejecuta `idf.py build`; respeta `--jobs=N` mediante `CMAKE_BUILD_PARALLEL_LEVEL` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | common.py | Ejecuta solo `idf.py reconfigure` (sin compilación) |
| `_package_user_resources_kit(...)` | common.py | Ensambla un kit de recursos de UI autocontenido para tarjeta SD en `installer/<variant>/ui_resources_kit/` |
| `generate_flash_map(config)` | common.py | Llama a `flash_mgr.py --generate` para escribir `flash_map.json` |
| `_log_firmware_artifacts(...)` | common.py | Añade un registro con marca de tiempo a `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | common.py | Comprueba que `Factory/installer/` contenga al menos un `bootloader_*.bin` (directorio vacío = incompleto) |

---

## Canalización de compilación — Flujo de datos

```mermaid
flowchart LR
    subgraph Entradas
        CSV["partitions_16mb.csv"]
        RES["resources/res_800_480/"]
        SRC["main/ + components/"]
        FC["Factory/installer/\nESP3D-FACTORY_16MB/"]
    end

    subgraph "pipeline de common.py"
        GR2["generate_resources.py"]
        IDF2["idf.py build"]
        CP["copiar artefactos"]
        PKT["empaquetar el kit"]
        FLM["flash_mgr.py"]
    end

    subgraph "installer/<variant>/"
        BL["bootloader_16MB.bin"]
        PT["partitions_16MB.bin"]
        FW["firmware.bin"]
        UI["ui_resources_16MB_*.bin"]
        KIT["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
        HDR["esp3d_ui_offsets.h\nesp3d_theme_palettes.h"]
    end

    CSV --> GR2
    RES --> GR2
    GR2 --> UI
    GR2 --> HDR
    HDR --> IDF2
    SRC --> IDF2
    IDF2 --> FW
    FC --> CP
    CP --> BL
    CP --> PT
    UI --> PKT
    PKT --> KIT
    FW --> FLM
    FLM --> FM2
    CP --> LOG
    IDF2 --> LOG
```

---

## a14 Cambios en la compilación

- El nombre del directorio del instalador proviene de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y recurre a `build_config_name()` antes de cualquier configuración; `copy_factory_artifacts(cmake_args, build_dir)` también lo utiliza.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin registros (pie de compilación, consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nueva variante `16mb_serial_marlin` (preparación para Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` se regenera para LVGL 9.6 (consulte [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Categorías de opciones de CMake

`ROOT_CMAKE_OPTIONS` restablece todas las opciones conocidas antes de que cada variante aplique sus propias selecciones. Las opciones se agrupan por tema:

```mermaid
mindmap
  root((Opciones de CMake))
    Selección de placa
      ESP32S3_8048S070C
      ESP32S3_8048S043C
      ESP32S3_8048S050C
      "... todas las placas listadas"
    Memoria
      MEMORY_4_MB
      MEMORY_8_MB
      MEMORY_16_MB
    PSRAM
      PSRAM_NONE
      PSRAM_2_MB
      PSRAM_4_MB
      PSRAM_8_MB
    Destino de firmware
      TARGET_FW_FLUIDNC
      TARGET_FW_GRBLHAL
      TARGET_FW_GRBL
      TARGET_FW_SMOOTHIEWARE
      TARGET_FW_NONE
    Transportes
      SERIAL_SERVICE
      WIFI_SERVICE
      BT_SERVICE
      BT_SERIAL_SERVICE
      BT_BLE_SERVICE
      USB_SERIAL_SERVICE
    Interfaz / Periféricos
      TFT_UI_SERVICE
      TFT_TOUCH_SERVICE
      SD_CARD_SERVICE
      BUZZER_SERVICE
    Servicios de red
      MDNS_SERVICE
      SSDP_SERVICE
      WEBUI_SERVER
      WS_SERVER_SERVICE
      WS_CLIENT_SERVICE
      SOCKET_CLIENT_SERVICE
      SOCKET_SERVER_SERVICE
    Funciones opcionales
      LUA_INTERPRETER_SERVICE
      ESP3D_AUTHENTICATION
      TIME_SERVICE
      UPDATE_SERVICE
      NOTIFICATIONS_SERVICE
```

---

## Relación con la variante de fábrica

La variante de fábrica (`factory_16mb`) utiliza un **`CMakeLists.txt` independiente** con raíz en `boards/esp32s3_8048s070c/Factory/` en lugar de la raíz del repositorio. Su compilación genera la aplicación de recuperación (consulte [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md)) y prepara sus binarios en `Factory/installer/ESP3D-FACTORY_16MB/`.

Las variantes de firmware dependen de estos artefactos de fábrica:

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant B1 as build_one.py
    participant CM as common.py
    participant FA as Compilación de fábrica
    participant INS as installer/<variant>/

    Dev->>B1: python build_one.py 16mb_wifi_fluidnc
    B1->>CM: build_variant(config)
    CM->>CM: generate_resources()
    CM->>CM: idf.py build (firmware)
    CM->>CM: copy_factory_artifacts()
    CM->>CM: comprobar Factory/installer/ESP3D-FACTORY_16MB/
    alt Artefactos ausentes o incompletos
        CM->>FA: build_variant(factory_16mb)
        FA-->>CM: Factory/installer/ completado
    end
    CM->>INS: copiar bootloader_16MB.bin
    CM->>INS: copiar partitions_16MB.bin
    CM->>INS: copiar ota_data_initial.bin
    CM->>INS: copiar ui_resources_16MB_*.bin
    CM->>INS: escribir installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>Dev: OK
```

> **Comprobación de integridad:** `_factory_artifacts_complete` verifica que el directorio del instalador de fábrica contenga al menos un archivo `bootloader_*.bin`. Un directorio que existe pero está vacío (creado por `file(MAKE_DIRECTORY)` de CMake en el momento de la configuración pero nunca compilado con éxito) se trata igual que un directorio ausente y provoca una recompilación automática de fábrica.

> **Profundidad de `--clean`:** Cuando se aplica `--clean` a la variante de fábrica, `build_variant` también elimina cualquier `CMakeCache.txt` antiguo encontrado en el *padre* de `build_dir` (p. ej. `Factory/build/`), lo que cubre compilaciones antiguas que ejecutaron `idf.py` sin la opción `-B <subdir>` y dejaron artefactos en el lugar equivocado.

---

## Aislamiento del destino de IDF

`prepare_build_dir` escribe un archivo de marcador `.idf_target` dentro de cada directorio de compilación para registrar que fue configurado para `esp32s3`. Si una compilación posterior detecta una discrepancia —p. ej. porque el directorio se usó previamente para un chip diferente—, limpia el directorio por completo antes de continuar, evitando la contaminación cruzada de CMakeCache.

```
build/esp32s3_8048s070c_16mb_wifi_fluidnc/
└── .idf_target   ← contents: "esp32s3"
```

## Contexto específico de la placa

| Propiedad | Valor |
|---|---|
| MCU | ESP32-S3 |
| Pantalla | 800 × 480, RGB paralelo |
| Táctil | Capacitiva (sufijo `c` en el nombre de la placa) |
| Memoria flash | 16 MB (todas las variantes) |
| Destino IDF | `esp32s3` (impuesto mediante el marcador `.idf_target`) |
| Tabla de particiones | `boards/esp32s3_8048s070c/partitions_16mb.csv` |
| Cadena de resolución de la interfaz | `res_800_480` (debe coincidir con `RESOLUTION_SCREEN` en `board_config.cmake`) |
| Superposiciones de sdkconfig | `sdkconfig.16mb.wifi`, `sdkconfig.16mb.serial` |
| Componente BSP | `boards/esp32s3_8048s070c/components/bsp/` |

La constante `RESOLUTION` (`res_800_480`) la utiliza `generate_resources.py` para seleccionar los recursos de imágenes y fuentes correctos del árbol compartido `resources/`.

---

## Integración con `build_mgr.py`

[`build_mgr.py`](tools_build_scripts.md) descubre las variantes de esta placa escaneando todos los archivos `boards/*/build_scripts/variants.py` del repositorio. Delega la ejecución de cada variante individual en `build_one.py` mediante un subprocess, transmitiendo los indicadores `--clean`, `--check`, `--dev` y `--jobs=N`.

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048s070c

# Build a single named variant
python tools/build_scripts/build_mgr.py --build_variant 16mb_wifi_fluidnc

# Validate CMake configuration without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048s070c

# Clean all build and installer artifacts for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048s070c
```

Como alternativa, llame directamente a `build_one.py` para un flujo de trabajo más rápido de variante única:

```bash
cd boards/esp32s3_8048s070c/build_scripts
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_wifi_fluidnc --clean
python build_one.py factory_16mb
```

---

## Integración de los recursos de UI

Cada variante de firmware requiere un binario de partición flash `ui_resources` correspondiente. `common.py` lo genera automáticamente *antes* de compilar el firmware llamando a `generate_resources.py` con parámetros específicos de la variante derivados de las banderas de CMake:

```
resource_variant_string(cmake_args)  →  "16mb_wifi_fluidnc"
                                              ↓
generate_resources.py
    --variant      16mb_wifi_fluidnc
    --resolution   res_800_480
    --partition-csv boards/esp32s3_8048s070c/partitions_16mb.csv
    --out          build/esp32s3_8048s070c_16mb_wifi_fluidnc/
```

**Salidas inyectadas en la compilación:**

| Archivo | Destino | Propósito |
|---|---|---|
| `ui_resources_16MB_wifi_fluidnc.bin` | `installer/<variant>/` | Binario de partición grabado junto con el firmware |
| `esp3d_ui_offsets.h` | `main/display/` | ID de imágenes/fuentes compilados en el firmware |
| `esp3d_theme_palettes.h` | `main/display/` | Colores de respaldo del tema compilados en el firmware |
| `esp3d_lang_packs.h` | `main/display/` | ID de ranuras de idioma compilados en el firmware |
| `ui_resources_manifest_*.json` | `build/<variant>/` | Entrada para `package_user_resources_kit.py` |

Para el formato binario de la partición de UI consulte [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).  
Para personalizar iconos y fuentes mediante el kit de tarjeta SD consulte [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md).

---

## Placas hermanas en paralelo

Este módulo sigue un patrón idéntico de tres archivos al de las demás placas ESP32-S3. Las diferencias entre placas están en el BSP, no en los scripts de compilación:

| Módulo de scripts de compilación de la placa | Resolución | Interfaz de pantalla |
|---|---|---|
| [`esp32s3_8048s043c_build_scripts`](esp32s3_8048s043c_build_scripts.md) | 800 × 480 | RGB en paralelo (ST7262) |
| [`esp32s3_8048s050c_build_scripts`](esp32s3_8048s050c_build_scripts.md) | 800 × 480 | RGB en paralelo (ST7262) |
| **`esp32s3_8048s070c_build_scripts`** (este documento) | **800 × 480** | **RGB en paralelo** |
| [`esp32s3_8048_touch_lcd_7_build_scripts`](esp32s3_8048_touch_lcd_7_build_scripts.md) | 800 × 480 | RGB en paralelo |
| [`esp32s3_4827s043c_build_scripts`](esp32s3_4827s043c_build_scripts.md) | 480 × 272 | RGB en paralelo |

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [esp32s3_8048s070c_bsp.md](esp32s3_8048s070c_bsp.md) | BSP: inicialización de la pantalla, táctil, integración de LVGL para esta placa |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Aplicación de recuperación de fábrica generada por `factory_16mb` |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato de la partición `ui_resources`, disposición binaria, mecánica de actualización mediante tarjeta SD |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Cómo añadir/sustituir iconos y fuentes; flujo de trabajo del kit de tarjeta SD |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenciones de compilación entre placas e incorporación de una placa nueva |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Arquitectura del controlador RGB en paralelo, cálculo de rotación/orientación |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilidad de funciones; política de transporte WiFi + Socket Client |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Orientaciones sobre la fragmentación del heap en configuraciones serie + WiFi |
