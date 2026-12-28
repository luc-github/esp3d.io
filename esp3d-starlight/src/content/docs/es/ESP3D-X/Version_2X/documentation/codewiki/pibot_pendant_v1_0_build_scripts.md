---
title: "pibot_pendant_v1_0_build"
---

# pibot_pendant_v1_0_build

Scripts del sistema de compilación para la placa **PiBot CNC Pendant v1.0**. Este módulo es el único lugar autoritativo para definir qué configuraciones de firmware existen para esta placa, cómo se compilan y cómo se ensamblan todos los artefactos de salida en un directorio listo para el instalador. Envuelve `idf.py` de ESP-IDF con lógica específica de la placa: resolución de las banderas de variante, generación de recursos de la interfaz, inyección de artefactos de fábrica, empaquetado del kit de usuario y generación del mapa de grabación.

---

## Tabla de contenidos

1. [Ubicación del módulo y mapa de archivos](#1-ubicación-del-módulo-y-mapa-de-archivos)
2. [Descripción general de la arquitectura](#2-descripción-general-de-la-arquitectura)
3. [Sistema de variantes](#3-sistema-de-variantes)
4. [Pipeline de compilación](#4-pipeline-de-compilación)
5. [Gestión de artefactos de fábrica](#5-gestión-de-artefactos-de-fábrica)
6. [Estructura de la salida del instalador](#6-estructura-de-la-salida-del-instalador)
7. [Referencia del diseño de particiones](#7-referencia-del-diseño-de-particiones)
8. [Constantes de configuración de la placa](#8-constantes-de-configuración-de-la-placa)
9. [Integración de herramientas](#9-integración-de-herramientas)
10. [Referencia de uso](#10-referencia-de-uso)
11. [Relaciones entre componentes](#11-relaciones-entre-componentes)

---

## 1. Ubicación del módulo y mapa de archivos

```
boards/pibot_pendant_v1_0/
├── build_scripts/
│   ├── build_one.py     ← CLI entry point for single-variant builds
│   ├── common.py        ← Build orchestration: pipeline, helpers, naming
│   └── variants.py      ← All variant definitions (flags + paths)
├── board_config.cmake   ← CMake board profile (IDF_TARGET, sdkconfig selection, hw flags)
├── flash_params.json    ← Chip/flash protocol parameters for flash_mgr
├── partitions_4mb.csv   ← Flash partition table for 4 MB builds
├── partitions_8mb.csv   ← Flash partition table for 8 MB builds
├── sdkconfig.<mem>.<radio>  ← Per-radio sdkconfig defaults (applied once at first configure)
├── resources/           ← Board-specific UI resource overrides (boot logo, etc.)
├── Factory/             ← Factory test app (see pibot_pendant_v1_0_factory_app)
└── components/bsp/      ← Board support package (see pibot_pendant_v1_0_bsp)
```

---

## 2. Descripción general de la arquitectura

El módulo de compilación es una capa de Python puro que se sitúa entre el desarrollador y ESP-IDF. Nunca compila código directamente: en su lugar, controla `idf.py` con los flags correctos, coordina los pasos previos y posteriores a la compilación y garantiza que toda la salida quede en el directorio del instalador adecuado.

```mermaid
graph TD
    Dev["Desarrollador / build_mgr.py"]

    subgraph pibot_pendant_v1_0_build["módulo pibot_pendant_v1_0_build"]
        BO["build_one.py\nmain()"]
        COM["common.py\nbuild_variant()"]
        VAR["variants.py\nVARIANTS / FACTORY_VARIANTS"]
    end

    subgraph ESP_IDF["ESP-IDF 5.4.3"]
        IDF["idf.py build"]
        IDF_RECONF["idf.py reconfigure"]
        IDF_SIZE["idf.py size"]
    end

    subgraph RepoTools["Herramientas del repositorio"]
        GR["generate_resources.py\npartición de recursos de la interfaz"]
        PKG["package_user_resources_kit.py\nkit independiente"]
        FM["flash_mgr.py\nJSON del mapa de grabación"]
    end

    subgraph Outputs["installer/<config_name>/"]
        APP[".bin / .elf\nfirmware"]
        FACT["bootloader_*.bin\npartitions_*.bin\nartefactos de fábrica"]
        UIRES["ui_resources_*.bin"]
        KIT["ui_resources_kit/"]
        MAP["config_name.json\nmapa de grabación"]
        LOG["installer_history.log"]
    end

    Dev -->|"nombre de la variante\n--clean / --check"| BO
    BO -->|"diccionario de configuración"| COM
    VAR -->|"indicadores de cmake + rutas"| COM
    COM -->|"--variant --resolution\n--partition-csv --board-resources"| GR
    COM -->|"idf.py -B build_dir + opciones de cmake"| IDF
    COM -->|"idf.py -B build_dir"| IDF_SIZE
    COM -->|"--variant --manifest"| PKG
    COM -->|"--variant-dir --generate"| FM
    IDF --> APP
    GR --> UIRES
    COM -->|"copiar los artefactos de fábrica"| FACT
    PKG --> KIT
    FM --> MAP
    COM --> LOG
```

---

## 3. Sistema de variantes

### 3.1 Estructura de una variante

Cada variante es un diccionario de Python con cuatro claves:

| Clave | Tipo | Descripción |
|-----|------|-------------|
| `name` | `str` | Identificador único de la variante (también es el argumento de la CLI) |
| `cmake` | `list[str]` | Lista plana de argumentos `-D flag=value` que se pasan a `idf.py` |
| `cwd` | `str` | Directorio de trabajo para `idf.py` (`REPO_ROOT` para las regulares, `FACTORY_DIR` para las de fábrica) |
| `build_dir` | `str` | Ruta absoluta al directorio de compilación aislado |

### 3.2 Composición de flags — `make_variant_args()`

`variants.py` define `ROOT_CMAKE_OPTIONS`: una lista principal con todas las opciones de CMake que el proyecto reconoce. `DEFAULT_OFF_CMAKE_ARGS` se genera a partir de esta lista con todos los flags establecidos en `OFF`. `make_variant_args(*on_flags)` copia esa línea base y habilita únicamente los flags indicados:

```python
# Result is a clean, deterministic cmake arg list with no stale options
make_variant_args("ESP32_PIBOT_CNC_PENDANT_V1=ON", "MEMORY_8_MB=ON", "WIFI_SERVICE=ON", ...)
# → [..., "-D", "ESP32_PIBOT_CNC_PENDANT_V1=ON", ..., "-D", "MEMORY_8_MB=ON",
#    ..., "-D", "WIFI_SERVICE=ON", ...]
```

Este patrón de "denegar todo, permitir lo seleccionado" evita que banderas obsoletas de una compilación anterior se filtren en la configuración de otra variante.

### 3.3 Matriz completa de variantes

```mermaid
graph LR
    subgraph MEM4["4 MB de memoria flash"]
        F4W["4mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F4S["4mb_serial_fluidnc\nSolo serie"]
        F4BS["4mb_bt_serial_fluidnc\nBluetooth SPP"]
        F4BB["4mb_bt_ble_fluidnc\nBluetooth BLE"]
    end

    subgraph MEM8F["8 MB de memoria flash - FluidNC"]
        F8W["8mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F8S["8mb_serial_fluidnc\nSolo serie"]
        F8BS["8mb_bt_serial_fluidnc"]
        F8BB["8mb_bt_ble_fluidnc"]
    end

    subgraph MEM8G["8 MB de memoria flash - grbl"]
        G8S["8mb_serial_grbl"]
        G8BS["8mb_bt_serial_grbl"]
        G8BB["8mb_bt_ble_grbl"]
    end

    subgraph MEM8H["8 MB de memoria flash - grblHAL"]
        H8W["8mb_wifi_grblhal\n+ MDNS + SocketClient"]
        H8S["8mb_serial_grblhal"]
        H8BS["8mb_bt_serial_grblhal"]
        H8BB["8mb_bt_ble_grblhal"]
    end

    subgraph FAC["De fábrica"]
        FAC4["factory_4mb"]
        FAC8["factory_8mb"]
    end
```

#### Banderas de funciones por categoría de variante

| Bandera | 4MB WiFi | 4MB Serie | 4MB BT-SPP | 4MB BT-BLE | 8MB WiFi | 8MB Serie | 8MB BT |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `SERIAL_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UART_EXT_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_UI_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_TOUCH_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `SD_CARD_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `BUZZER_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UPDATE_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `FACTORY_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `WIFI_SERVICE` | ✓ | — | — | — | ✓ | — | — |
| `MDNS_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `SOCKET_CLIENT_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `BT_SERVICE` | — | — | ✓ | ✓ | — | — | ✓ |
| `BT_SERIAL_SERVICE` | — | — | ✓ | — | — | — | ✓² |
| `BT_BLE_SERVICE` | — | — | — | ✓ | — | — | ✓² |

> ¹ Las variantes WiFi usan `SOCKET_CLIENT_SERVICE` (CNC sobre TCP) + `MDNS_SERVICE`. Esto coincide con el modelo de WiFi como transporte de CNC descrito en [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).  
> ² `BT_SERIAL_SERVICE` y `BT_BLE_SERVICE` son mutuamente excluyentes — nunca ambas `ON`.

### 3.4 Convención de nombres de las variantes

El nombre del directorio de salida del instalador se deriva mediante `build_config_name()`:

```
ESP32_PIBOT_CNC_PENDANT_V1_{MEMORY}{radio}_{firmware}
```

| Componente | Valores |
|-----------|--------|
| `{MEMORY}` | `4MB`, `8MB` |
| `{radio}` | `_wifi`, `_serial`, `_bt_serial`, `_bt_ble`, `_bt` |
| `{firmware}` | `fluidnc`, `grblhal`, `grbl` |

Ejemplos:

```
ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_4MB_bt_serial_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grblhal
```

La **cadena de variante de recursos** (usada por `generate_resources.py`) utiliza una forma más corta:

```
{N}mb_{transport}_{firmware}          e.g.  8mb_wifi_fluidnc
```

Las variantes de fábrica no producen ninguna cadena de variante de recursos: no llevan ninguna partición `ui_resources`.

---

## 4. Pipeline de compilación

### 4.1 Secuencia completa — `build_variant(config)`

```mermaid
flowchart TD
    START([se llamó a build_variant]) --> CLEAN{¿Parámetro --clean?}
    CLEAN -->|Sí| WIPE["clean_build_dir\nlimpiar installer_dir\nlimpiar la compilación padre si es de fábrica"]
    WIPE --> EXIT0([devolver 0])

    CLEAN -->|No| PREP["prepare_build_dir\n_ensure_clean_build_dir: limpiar si cambió IDF_TARGET\nos.makedirs\nescribir el marcador .idf_target"]

    PREP --> RESGEN["generate_resources\ngenerate_resources.py\n  --variant Nmb_transport_fw\n  --resolution res_320_240\n  --partition-csv partitions_Nmb.csv\n  --out build_dir\n  --board-resources si hay anulación"]

    RESGEN -->|fallo| FAIL1([devolver un valor distinto de cero])
    RESGEN -->|ok| BUILD["run_cmake_build\nidf.py -B build_dir\n  indicadores de cmake\n  -D PROD_BUILD=ON\n  IDF_TARGET=esp32\n  CMAKE_BUILD_PARALLEL_LEVEL=N"]

    BUILD -->|fallo| FAIL2([devolver un valor distinto de cero])
    BUILD -->|ok| SIZE["_show_size_report\nidf.py -B build_dir size"]

    SIZE --> FACTCHECK{¿cwd == REPO_ROOT?\n¿variante normal?}

    FACTCHECK -->|No: variante de fábrica| OK([devolver 0])

    FACTCHECK -->|Sí| COPYF["copy_factory_artifacts\nLocalizar ESP3D-FACTORY_4MB o _8MB\nCompilar automáticamente la variante de fábrica si falta\nCopiar bootloader + bins de partición\nAñadir las líneas FACTORY a installer_history.log"]

    COPYF -->|fallo| FAIL3([devolver 1])

    COPYF -->|ok| VERIFY["Verificar que bootloader_mem.bin está presente\nimprimir su tamaño"]

    VERIFY --> UIRES["_copy_ui_resources_bin\nCopiar ui_resources_*.bin\nde build_dir a installer_dir"]

    UIRES --> KIT["_package_user_resources_kit\npackage_user_resources_kit.py\n  --variant --manifest --out\nno es fatal si falla"]

    KIT --> LOGF["_log_firmware_artifacts\nAñadir la sección FIRMWARE\na installer_history.log"]

    LOGF --> FMAP["generate_flash_map\nflash_mgr.py\n  --variant-dir installer_dir\n  --generate\n  --flash-params flash_params.json"]

    FMAP --> DONE([devolver 0])
```

### 4.2 Ruta de solo comprobación — `check_variant(config)`

La usan `build_one.py --check` y `build_mgr.py --check_*`. Ejecuta únicamente el paso de configuración de CMake, sin compilación, por lo que valida rápidamente la validez de las flags y las reglas de `sanity_check.cmake`:

```
idf.py -B build_dir [cmake flags] -D PROD_BUILD=ON reconfigure
```

### 4.3 Guardián de destino de IDF — `prepare_build_dir()`

Cada directorio de compilación almacena un archivo marcador `.idf_target`. En cada invocación, `_ensure_clean_build_dir()` lee este archivo y vacía el directorio si el valor almacenado difiere de `EXPECTED_IDF_TARGET` (`"esp32"`). Esto evita la contaminación entre destinos cuando el mismo repositorio compila placas `esp32` y `esp32s3`.

### 4.4 Selección de sdkconfig (lado de CMake)

`board_config.cmake` selecciona el archivo de valores predeterminados de sdkconfig correcto en el momento de la configuración de CMake. La selección se aplica **solo una vez**, cuando `build/<variant>/sdkconfig` aún no existe, lo que conserva los cambios posteriores de `menuconfig`:

```mermaid
graph LR
    MEM{¿Memoria?} -->|4MB| M4["_SDK_MEM = 4mb"]
    MEM -->|8MB| M8["_SDK_MEM = 8mb"]
    M4 --> RADIO
    M8 --> RADIO
    RADIO{¿Radio?} -->|Solo BT_SERIAL| BS["sdkconfig.Nmb.bt_serial"]
    RADIO -->|Solo BT_BLE| BB["sdkconfig.Nmb.bt_ble"]
    RADIO -->|ambas marcas BT| BT["sdkconfig.Nmb.bt"]
    RADIO -->|WiFi| WF["sdkconfig.Nmb.wifi"]
    RADIO -->|ninguno| SR["sdkconfig.Nmb.serial"]
```

### 4.5 Compilaciones paralelas

La compilación paralela se controla mediante la variable de entorno `CMAKE_BUILD_PARALLEL_LEVEL` (`idf.py` no tiene una opción `-j` en la CLI). Pase `--jobs=N` a través de `build_mgr.py`:

```bash
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

`common.py` extrae `--jobs=N` de `sys.argv` e inyecta el valor en el entorno del subproceso.

---

## 5. Gestión de artefactos de fábrica

Las variantes habituales de firmware dependen de los artefactos de factory-app (binario de bootloader personalizado, binarios de la tabla de particiones) producidos por la compilación de fábrica. Estos los gestiona `copy_factory_artifacts()`.

```mermaid
sequenceDiagram
    participant BV as build_variant()
    participant CAF as copy_factory_artifacts()
    participant FAD as Factory/installer/ESP3D-FACTORY_4or8MB/
    participant FBV as build_variant(factory_4/8mb)
    participant INST as installer/<config_name>/

    BV->>CAF: cmake_args
    CAF->>FAD: _factory_artifacts_complete()\ndirectorio presente ¿Y bootloader_*.bin presente?
    alt Artefactos presentes
        CAF->>INST: copiar bootloader_*.bin, partitions_*.bin, otadata_*.bin
        CAF->>INST: añadir entradas FACTORY a installer_history.log
    else Directorio faltante o vacío
        CAF->>FBV: _build_missing_factory()
        FBV-->>FAD: producir artefactos
        CAF->>INST: copiar artefactos
    end
```

**Comprobación de integridad**: `_factory_artifacts_complete()` verifica que haya al menos un `bootloader_*.bin` presente dentro del directorio. El `file(MAKE_DIRECTORY)` de CMake puede dejar un directorio vacío tras una compilación de fábrica fallida: la sola existencia del directorio no es suficiente.

El `size_report.txt` del instalador de fábrica **no** se copia, para evitar sobrescribir el informe de tamaño propio de la variante estándar.

> Para más detalles sobre la aplicación de fábrica, consulte [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md).  
> Para los hooks personalizados del bootloader, consulte [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 6. Estructura de la salida del instalador

Tras una compilación correcta de la variante estándar, el directorio del instalador es autónomo para la grabación:

```
installer/
└── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                                ← FACTORY
    ├── partitions_8MB.bin                                ← FACTORY
    ├── otadata_initial_8MB.bin                           ← FACTORY
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.bin  ← FIRMWARE — main app
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.elf  ← FIRMWARE — debug symbols
    ├── ui_resources_8mb_wifi_fluidnc.bin                 ← FIRMWARE — UI partition image
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.json ← flash map (addresses + files)
    ├── installer_history.log                             ← timestamped audit log
    ├── size_report.txt                                   ← ROM/RAM usage summary
    └── ui_resources_kit/
        ├── README.md                                     ← end-user customisation guide
        ├── build_ui_resources_from_manifest.py           ← standalone builder script
        ├── ui_resources_manifest_8mb_wifi_fluidnc.json   ← source file list + offsets
        └── res_320_240/                                  ← default PNG/font sources
```

`installer_history.log` marca cada archivo como `FACTORY` o `FIRMWARE` en cada ejecución de compilación, lo que crea una pista de auditoría con marca de tiempo útil para diagnosticar compilaciones parciales o no coincidentes.

```mermaid
graph LR
    FA["Factory/installer/\nESP3D-FACTORY_8MB/"]
    BD["build/8mb_wifi_fluidnc/\nsalida de idf.py"]
    GR["generate_resources.py\nbinario ui_resources"]
    PKG["package_user_resources_kit.py\nui_resources_kit/"]
    FM["flash_mgr.py\nJSON del mapa de flash"]

    FA -->|"copy_factory_artifacts"| INST
    BD -->|"cmake postbuild"| INST
    GR -->|"_copy_ui_resources_bin"| INST
    PKG -->|"_package_user_resources_kit"| INST
    FM -->|"generate_flash_map"| INST

    INST["installer/\nESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/"]
```

---

## 7. Referencia del diseño de particiones

Ambos diseños usan un bootloader personalizado que requiere `CONFIG_PARTITION_TABLE_OFFSET=0xC000` (bootloader de 44 KB, frente a los 32 KB predeterminados de ESP-IDF). La partición `ui_resources` (subtipo personalizado `0x42`) es el almacén de recursos de la interfaz de usuario; consulte [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

### Diseño de 4 MB — una sola ranura OTA

| Partición | Tipo | Desplazamiento | Tamaño | Notas |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | Ajustes respaldados por NVS (`ESP3DSettings`) |
| `otadata` | data/ota | `0x10000` | 8 KB | Selector de ranura OTA |
| `app0` | app/ota_0 | `0x20000` | 2,560 KB | Ranura de app única — la OTA sobrescribe en el sitio |
| `ui_resources` | data/`0x42` | `0x2A0000` | 256 KB | Iconos de la interfaz, fuentes, colores de temas, paquetes de idiomas, sonidos |
| `flashfs` | data/spiffs | `0x2E0000` | 768 KB | Almacenamiento de archivos de usuario en LittleFS |
| *(factory)* | app/factory | `0x3A0000` | 384 KB | Comentada en el CSV; la imagen de fábrica se graba allí |

### Diseño de 8 MB — doble OTA (A/B)

| Partición | Tipo | Desplazamiento | Tamaño | Notas |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | Ajustes respaldados por NVS |
| `otadata` | data/ota | `0x10000` | 8 KB | Selector de ranura OTA |
| `app0` | app/ota_0 | `0x20000` | 3,072 KB | Ranura OTA A |
| `app1` | app/ota_1 | `0x320000` | 3,072 KB | Ranura OTA B |
| `ui_resources` | data/`0x42` | `0x620000` | 256 KB | Iconos de la interfaz, fuentes, colores de temas, paquetes de idiomas, sonidos |
| `flashfs` | data/spiffs | `0x660000` | 1,152 KB | Almacenamiento de archivos de usuario en LittleFS |
| *(factory)* | app/factory | `0x780000` | 512 KB | Comentada en el CSV; la imagen de fábrica se graba allí |

> **4 MB frente a 8 MB**: El diseño de 4 MB tiene una sola ranura de app — la OTA la sobrescribe en el sitio. El diseño de 8 MB añade una ranura `app1` completa para una OTA A/B verdaderamente atómica. Ambos usan 256 KB para `ui_resources` (diseño rediseñado el 2026-10-21; se espera una `ui_resources` completa, ya que las ranuras de fuentes absorben el espacio libre). La línea de la partición de fábrica está comentada en ambos CSV: la app de fábrica se sitúa al final de la memoria flash, fuera de la tabla.

## Cambios en la compilación de a14

- El nombre del directorio del instalador procede de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y, como alternativa, recurre a `build_config_name()` antes de cualquier configuración.
- `build_config_name()` (sin sufijo de registro) se pasa a `generate_resources.py` como `--build-name` (pie de compilación; consulte [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)); `copy_factory_artifacts(cmake_args, build_dir)` usa el nombre de instalador de CMake.

---

## 8. Constantes de configuración de la placa

Definidas en `common.py` y `board_config.cmake`:

| Constante | Valor | Dónde se define |
|----------|-------|-----------|
| `EXPECTED_IDF_TARGET` | `esp32` | `common.py` |
| `RESOLUTION` | `res_320_240` | `common.py` → `board_config.cmake` |
| `IDF_PATH` predeterminado | `C:\Users\luc\esp\v5.4.3\esp-idf` | `common.py` (anulación mediante la variable de entorno `IDF_PATH`) |
| `TFT_TARGET` | `ESP32_PIBOT_CNC_PENDANT_V1` | `board_config.cmake` |
| `DEFAULT_ORIENTATION` | `PORTRAIT` | `board_config.cmake` |
| `DYNAMIC_ROTATION_FEATURE` | `OFF` | `board_config.cmake` |
| `FIXED_UI` | `ON` | `board_config.cmake` |
| `HARDWARE_BUTTONS` | `ON` | `board_config.cmake` |
| `HARDWARE_ENCODER` | `ON` | `board_config.cmake` |
| `HARDWARE_SWITCH` | `ON` | `board_config.cmake` |
| `HARDWARE_POTENTIOMETER` | `ON` | `board_config.cmake` |
| `TFT_BRIGHTNESS_CONTROL` | `ON` | `board_config.cmake` |
| `SHOW_MENU_FACTORY` | `OFF` | `board_config.cmake` |
| `ESP3D_HOSTNAME` | `PIBOT-CNC-PENDANT` | `board_config.cmake` |
| `ESP3D_FALLBACK_MODE` | `1` (permanece en WiFi STA si falla) | `board_config.cmake` |
| Chip de memoria flash | `esp32`, `dio`, `80 MHz` | `flash_params.json` |

**¿Por qué `FIXED_UI=ON`?**  
Los botones físicos, el codificador, el selector y el potenciómetro están conectados a posiciones fijas en la carcasa de la PCB. A diferencia de las placas solo táctiles, donde el diseño de la interfaz se puede rotar libremente, los controles virtuales en pantalla deben reflejar las posiciones de los controles físicos, por lo que el cambio de orientación en tiempo de ejecución está desactivado.

**¿Por qué `SHOW_MENU_FACTORY=OFF`?**  
El modo de fábrica es accesible mediante el comando `[ESP400]FACTORY` y manteniendo pulsado el botón de arranque físico. La entrada del menú de ajustes en pantalla en la que se basan otras placas resulta redundante aquí, por lo que se oculta.

**¿Por qué `ESP3D_FALLBACK_MODE=1`?**  
Cuando falla una conexión WiFi STA, la placa permanece en el modo `wifi_sta` en lugar de retroceder al modo AP. Esto permite al usuario reconectarse manualmente desde la pantalla de estado de la conexión, algo adecuado para un mando que siempre está dentro del alcance de la red de la propia máquina.

---

## 9. Integración de herramientas

### 9.1 `generate_resources.py`

Se invoca **antes** de `idf.py build` para que el binario de la partición `ui_resources` y la cabecera `esp3d_ui_offsets.h` estén disponibles cuando se compila el firmware. Esto garantiza que las constantes de desplazamiento del firmware compilado coincidan siempre con la partición que se va a grabar.

```bash
generate_resources.py
  --variant       8mb_wifi_fluidnc
  --resolution    res_320_240
  --partition-csv boards/pibot_pendant_v1_0/partitions_8mb.csv
  --out           build/8mb_wifi_fluidnc/
  [--board-resources  boards/pibot_pendant_v1_0/resources/]  # only when dir exists
```

La marca `--board-resources` aplica por encima de los valores predeterminados compartidos de `resources/` anulaciones específicas de la placa (logotipo de arranque con la marca PiBot, uno por cada destino de firmware). Consulte [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) para conocer el mecanismo de anulación.

### 9.2 `package_user_resources_kit.py`

Ensambla un kit autónomo que los usuarios finales pueden ejecutar sin clonar el repositorio completo para personalizar iconos, fuentes o colores del tema y reconstruir la partición `ui_resources` mediante una tarjeta SD.

```bash
package_user_resources_kit.py
  --variant   8mb_wifi_fluidnc
  --manifest  build/8mb_wifi_fluidnc/ui_resources_manifest_8mb_wifi_fluidnc.json
  --out       installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ui_resources_kit/
```

El fallo es **no fatal** — la compilación registra `WARN` y continúa.

### 9.3 `flash_mgr.py`

Genera `<config_name>.json` que describe el mapa de grabación completo (direcciones + rutas de los archivos binarios). Este archivo lo consumen el instalador web y `flash_mgr.py --flash`.

```bash
flash_mgr.py
  --variant-dir  installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
  --generate
  --flash-params boards/pibot_pendant_v1_0/flash_params.json
```

### 9.4 `build_mgr.py`

El gestor de compilación a nivel de repositorio (`tools/build_scripts/build_mgr.py`) detecta este módulo automáticamente al escanear `boards/*/build_scripts/variants.py` y delega en `build_one.py` las compilaciones de una única variante. Use `build_mgr.py` para operaciones por lotes con varias variantes o varias placas; use `build_one.py` para trabajos concretos con una única variante.

---

## 10. Referencia de uso

### Compilar una única variante

```bash
# Activate the ESP-IDF environment first
. $IDF_PATH/export.sh           # Linux/macOS
# $IDF_PATH/export.ps1          # Windows PowerShell

cd boards/pibot_pendant_v1_0/build_scripts

# Build one variant
python build_one.py 8mb_wifi_fluidnc

# Build with a fresh build directory
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Compilar mediante `build_mgr.py`

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build a specific variant (board-qualified to avoid ambiguity)
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Check all pibot variants — cmake configure only, fast
python tools/build_scripts/build_mgr.py --check_board pibot_pendant_v1_0

# Clean all pibot build + installer directories
python tools/build_scripts/build_mgr.py --clean_board pibot_pendant_v1_0

# Parallel build with 8 threads
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

### Grabación

```bash
# Full flash via flash map (factory + firmware + ui_resources)
python tools/flash_scripts/flash_mgr.py \
  --variant-dir installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ \
  --port /dev/ttyUSB0

# Flash factory app only
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash complete image (factory + firmware) in one step
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

### Compilación de desarrollo (registro detallado)

Añada `--dev` para omitir la marca cmake `PROD_BUILD=ON`, manteniendo el registro detallado activo en el firmware:

```bash
python build_one.py 8mb_serial_grblhal --dev
```

### Anular la ruta de IDF

```bash
export IDF_PATH=/opt/esp-idf-v5.4.3
python build_one.py 8mb_wifi_fluidnc
```

---

## 11. Relaciones entre componentes

Este módulo de compilación se sitúa en la intersección de varios módulos hermanos. Consume los artefactos de los submódulos de fábrica y controla la compilación del BSP y del firmware principal.

```mermaid
graph TB
    subgraph BUILD["pibot_pendant_v1_0_build (este módulo)"]
        BS["build_scripts\nbuild_one.py · common.py · variants.py"]
    end

    subgraph BOARD["Compatibilidad con la placa"]
        BSP["pibot_pendant_v1_0_bsp\nboard_init.c · control_event.h\ncontrol_types.c · esp3d_snapshot.h\nencoder / botones / táctil / interruptor / potenciómetro / init LVGL"]
    end

    subgraph FACTORY["Submódulos de Factory"]
        FACT["pibot_pendant_v1_0_factory_app\nFactory/main\nili9341 · táctil · botones\nbuzzer · sdcard · gfx · encoder"]
        BOOT["pibot_pendant_v1_0_bootloader\nFactory/custom_bootloader/hooks.c\ncopia de seguridad OTA · tonos del buzzer\ndetección física del botón"]
    end

    subgraph TOOLS["Herramientas a nivel de repositorio"]
        BMGR["tools/build_scripts/build_mgr.py\norquestación multiplaca"]
        GENR["tools/build_scripts/generate_resources.py\nbinario de la partición de UI"]
        PKGR["tools/build_scripts/package_user_resources_kit.py\nkit de usuario independiente"]
        FMGR["tools/flash_scripts/flash_mgr.py\nmapa de flash + flasheo"]
    end

    subgraph MAIN["Firmware principal"]
        MAINF["main\nentry_point · core_application\nui_core · cnc_shared_screens\nfluidnc_screens · grbl_screens · grblhal_screens"]
    end

    BMGR -->|"--build_board / --build_variant"| BS
    BS -->|"idf.py compila"| BSP
    BS -->|"idf.py compila"| MAINF
    BS -->|"compilar la variante factory_4/8mb"| FACT
    BS -->|"compilar la variante factory_4/8mb"| BOOT
    BS -->|"invoca la precompilación"| GENR
    BS -->|"invoca la postcompilación"| PKGR
    BS -->|"invoca la postcompilación"| FMGR
    BOOT -.->|"artefacto bootloader_*.bin"| BS
    FACT -.->|"artefacto de la aplicación factory"| BS
```

### Mapa de referencias cruzadas

| Módulo relacionado | Documentación | Relación |
|---------------|---------------|--------------|
| `pibot_pendant_v1_0_bsp` | [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | Componente BSP (codificador, botones, interruptor, potenciómetro, inicialización de LVGL, táctil) compilado en el firmware por este módulo de compilación |
| `pibot_pendant_v1_0_factory_app` | [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Aplicación de prueba de fábrica generada por las variantes `factory_4mb`/`factory_8mb`; su artefacto de bootloader se inyecta automáticamente en las variantes normales |
| `pibot_pendant_v1_0_bootloader` | [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Puntos de enganche personalizados del bootloader: `backup_and_erase_otadata`, tonos de confirmación del zumbador, detección del botón físico al arrancar |
| `build_system` | [build_system.md](tools_build_scripts.md) | El mismo patrón de tres archivos (`build_one.py`, `common.py`, `variants.py`) compartido por todas las placas; pibot añade pasos únicos (indicadores de entradas físicas, anulación de recursos de placa, protección de reconstrucción automática de la variante de fábrica) |
| `factory_tools` | [factory_tools.md](factory_tools.md) | `flash_all.py` y `flash_factory.py` en `Factory/tools/`: scripts de grabación de bajo nivel para la programación directa del chip, omitiendo `flash_mgr` |
| Recursos de UI | [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partición `ui_resources` generada antes de la compilación; anulaciones específicas de placa en `boards/pibot_pendant_v1_0/resources/` (logotipo de arranque de PiBot según el destino de firmware) |
| Matriz de características | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Documenta WiFi como transporte de CNC frente a WiFi como remoto; las variantes WiFi de pibot usan `SOCKET_CLIENT_SERVICE=ON` (CNC sobre TCP) |
| Restricciones de memoria | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 sin PSRAM; determina la restricción de 4 MB solo para FluidNC |
