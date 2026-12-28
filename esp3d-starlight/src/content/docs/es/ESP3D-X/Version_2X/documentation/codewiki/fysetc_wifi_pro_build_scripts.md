---
title: "FYSETC WiFi Pro — Scripts de compilación"
---

# FYSETC WiFi Pro — Scripts de compilación

## Introducción

El módulo `fysetc_wifi_pro_build_scripts` contiene la automatización de compilación basada en Python para la placa **FYSETC WiFi Pro**. Sigue el mismo patrón de tres archivos que todas las demás placas del proyecto (`build_one.py` / `common.py` / `variants.py`), pero refleja la identidad particular de esta placa: un **puente WiFi + SD headless**, sin pantalla, sin pantalla táctil, sin Bluetooth y sin conexión directa con el firmware CNC.

A diferencia de las placas tipo mando, como `pibot_pendant_v1_0`, o de la de pantalla grande `esp32s3_8048s070c`, el FYSETC WiFi Pro **no tiene aplicación Factory** ni **capa de interfaz**. Su única variante de firmware expone la WebUI integrada a través de WiFi para que el navegador de una máquina anfitriona pueda acceder al controlador CNC mediante el enlace serie del mando.

---

## Identidad de la placa

| Propiedad | Valor |
|---|---|
| SoC | ESP32 (Xtensa LX6, dual-core) |
| Flash | 4 MB |
| PSRAM | Ninguna |
| Pantalla / Táctil | Ninguna (headless) |
| Destino de IDF | `esp32` |
| Transporte CNC | Serie (UART) → controlador CNC |
| Rol de WiFi | Remoto (WebUI + WebDAV + mDNS + SSDP) |
| Bluetooth | No se usa (WiFi y BT son mutuamente exclusivos en esta placa) |
| Aplicación Factory | Ninguna |

> **Contexto de arquitectura:** Para el modelo de rol de WiFi frente al transporte CNC y las restricciones de memoria, consulte las notas a nivel de proyecto en `CLAUDE.md` y `docs/guides/esp32_memory_constraints.md`.

---

## Estructura del módulo

```
boards/fysetc_wifi_pro/build_scripts/
├── build_one.py   ← CLI entry point: build or check a single named variant
├── common.py      ← Shared helpers: idf.py orchestration, paths, flash-map generation
└── variants.py    ← Variant matrix: CMake flag sets and build directories
```

```mermaid
graph TD
    CLI["build_one.py\n(punto de entrada de CLI)"]
    CMN["common.py\n(orquestación de la compilación)"]
    VAR["variants.py\n(definiciones de variantes)"]
    IDF["idf.py\n(herramienta de compilación ESP-IDF)"]
    FM["tools/flash_scripts/flash_mgr.py\n(generador de mapa de flasheo)"]
    OUT["build/fysetc_4mb_wifi_generic/\n(artefactos de compilación)"]
    INST["installer/FYSETC_WIFI_PRO_4MB_wifi_generic/\n(binarios flasheables + mapa JSON)"]

    CLI -->|importa VARIANTS, FACTORY_VARIANTS| VAR
    CLI -->|llama a build_variant / check_variant| CMN
    CMN -->|subprocess: idf.py build / reconfigure / size| IDF
    CMN -->|subprocess: --generate| FM
    IDF --> OUT
    FM --> INST
```

---

## Referencia de componentes

### `build_one.py` — Punto de entrada de la CLI

**Símbolo exportado:** `main()`

`main()` es el punto de entrada del script. Realiza lo siguiente:

1. Combina `FACTORY_VARIANTS` y `VARIANTS` en un único diccionario de búsqueda.
2. Lee el primer argumento posicional que no sea una bandera como el nombre de la variante.
3. Termina mostrando la ayuda de uso (listando todos los nombres de variante) si no se facilita ningún nombre.
4. Dirige la ejecución a `check_variant` cuando se pasa `--check`, o a `build_variant` en caso contrario.

La bandera `--clean` no se analiza aquí: se reenvía de forma transparente a `build_variant` a través de `sys.argv`, donde `common.py` la inspecciona directamente.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Bandera | Efecto |
|---|---|
| *(ninguna)* | Compilación incremental completa |
| `--clean` | Elimina el directorio de compilación y el directorio del instalador, y después sale |
| `--check` | Solo reconfiguración de CMake (valida la configuración, sin compilación) |

---

### `common.py` — Orquestación de la compilación

**Símbolos exportados:** `build_variant(config)`, `check_variant(config)`

Este archivo contiene toda la lógica que es independiente de la variante específica que se esté compilando. Su grafo de llamadas interno es:

```mermaid
graph TD
    BV["build_variant(config)"]
    CV["check_variant(config)"]
    RCB["run_cmake_build(cmake_args, cwd, build_dir)"]
    RCC["run_cmake_check(cmake_args, cwd, build_dir)"]
    ECD["_ensure_clean_build_dir(build_dir)"]
    EI["ensure_idf_py()"]
    SR["_show_size_report(build_dir, cwd)"]
    GFM["generate_flash_map(config)"]
    CBD["clean_build_dir(build_dir)"]

    BV -->|"--clean"| CBD
    BV --> RCB
    BV --> SR
    BV --> GFM
    CV --> RCC
    RCB --> EI
    RCB --> ECD
    RCC --> EI
    RCC --> ECD
```

#### `build_variant(config)`

Pipeline de compilación completo para una variante:

1. **Limpieza** (indicador `--clean`): elimina el directorio de compilación y el directorio del instalador, y después retorna inmediatamente.
2. **Compilación con CMake** (`run_cmake_build`): invoca `idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build`.
3. **Informe de tamaño**: ejecuta `idf.py size` para imprimir un resumen del uso de memoria.
4. **Mapa de flash**: llama a `generate_flash_map` para (re)escribir `installer/<config>/<config>.json` mediante `flash_mgr.py`.

#### `check_variant(config)`

Validación ligera de la configuración: ejecuta `idf.py reconfigure` (solo CMake, sin compilación de C). Útil para comprobaciones previas de CI o para validar que una combinación de indicadores de CMake sea coherente sin esperar a una compilación completa.

#### IDF Target Guard

Cada directorio de compilación lleva un archivo de marcador `.idf_target`. Antes de cada compilación o comprobación, `_ensure_clean_build_dir` lee el marcador. Si el objetivo almacenado en caché difiere de `EXPECTED_IDF_TARGET` (`"esp32"`), se elimina todo el directorio de compilación para evitar la contaminación entre objetivos.

#### Indicador `PROD_BUILD`

Salvo que `--dev` esté presente en `sys.argv`, `-D PROD_BUILD=ON` se añade automáticamente a cada invocación de compilación o comprobación. Esto activa las rutas de CMake exclusivas de producción (por ejemplo, eliminar los símbolos de depuración, fijar los niveles de registro).

#### Compilaciones paralelas

`common.py` reconoce un argumento `--jobs=N` reenviado desde [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`). Como `idf.py` no tiene un indicador `-j` de CLI, el paralelismo se aplica mediante `CMAKE_BUILD_PARALLEL_LEVEL` en el entorno del subproceso.

#### `build_config_name(cmake_args)`

Obtiene la cadena de configuración canónica a partir de los indicadores de CMake, reflejando la variable `BUILD_CONFIG_NAME` que produce `cmake/postbuild.cmake`. Para esta placa el resultado es siempre:

```
FYSETC_WIFI_PRO_4MB_wifi_generic
```

Esta cadena se utiliza como nombre del subdirectorio del instalador.

#### `generate_flash_map(config)`

Tras una compilación correcta, esta función llama a `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` (opcionalmente con `--flash-params boards/fysetc_wifi_pro/flash_params.json` si ese archivo existe) para producir un layout de grabación en JSON que consume la herramienta de grabación basada en web.

---

### `variants.py` — Definiciones de variantes

**Símbolos exportados:** `make_variant_args(*on_flags)`, `VARIANTS`, `FACTORY_VARIANTS`

#### `make_variant_args(*on_flags)`

Implementa el patrón de *línea base todo en OFF* compartido por todas las placas de este proyecto:

1. Todas las opciones CMake conocidas en `ROOT_CMAKE_OPTIONS` se pasan como `-D OPTION=OFF`.
2. A continuación, cada bandera en `*on_flags` se añade como `-D FLAG` (quien llama aporta el sufijo `=ON`).

Esto garantiza que cambiar de placa nunca deje valores `ON` obsoletos de una configuración anterior en la caché de CMake, porque cada opción se restablece de forma explícita.

```mermaid
flowchart LR
    RC["ROOT_CMAKE_OPTIONS\n(lista completa de opciones)"]
    DEF["DEFAULT_OFF_CMAKE_ARGS\n[-D OPT=OFF, ...]"]
    MVA["make_variant_args(\n  'FYSETC_WIFI_PRO=ON',\n  'MEMORY_4_MB=ON', ...)"]
    OUT["Lista final de argumentos de CMake\n[-D ALL=OFF ... -D FYSETC_WIFI_PRO=ON ...]"]

    RC --> DEF
    DEF -->|"base"| MVA
    MVA --> OUT
```

#### `VARIANTS`

La placa expone **una única variante de firmware**:

| Clave | `4mb_wifi_generic` |
|---|---|
| Placa | `FYSETC_WIFI_PRO=ON` |
| Memoria | `MEMORY_4_MB=ON` |
| Destino CNC | `TARGET_FW_NONE=ON` |
| Transporte CNC | `SERIAL_SERVICE=ON` |
| Red | `WIFI_SERVICE=ON` |
| Descubrimiento | `MDNS_SERVICE=ON`, `SSDP_SERVICE=ON` |
| Hora | `TIME_SERVICE=ON` |
| Web | `WEB_SERVICES=ON`, `WEBUI_SERVER=ON`, `WEBDAV_SERVICES=ON` |
| Almacenamiento | `SD_CARD_SERVICE=ON`, `SD_SHARED_SERVICE=ON` |
| Mantenimiento | `UPDATE_SERVICE=ON` |
| Directorio de compilación | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Directorio de trabajo | `REPO_ROOT` (proyecto principal de firmware) |

**Omisiones notables** (todas explícitamente `OFF`):

| Categoría | Opciones desactivadas |
|---|---|
| Interfaz | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| Bluetooth | `BT_SERVICE` |
| Serie extendida | `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE` |
| Socket | `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| WebSocket | `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE` |
| Scripts | `LUA_INTERPRETER_SERVICE` |
| Notificaciones | `NOTIFICATIONS_SERVICE` |
| Autenticación | `ESP3D_AUTHENTICATION` |
| Cámara | `CAMERA_SERVICE` |
| HTTPS | `HTTPS_SERVICE` |

#### `FACTORY_VARIANTS`

Diccionario vacío `{}`. La FYSETC WiFi Pro **no tiene aplicación de fábrica**: no hay personalización del bootloader, ni menú de recuperación, ni firmware de pruebas de preproducción para esta placa. Compárelo con [`pibot_pendant_v1_0_build_scripts`](pibot_pendant_v1_0_build_scripts.md) o [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md), que ambos incluyen una aplicación de fábrica completa junto con su firmware principal.

---

## Flujo de compilación completo

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant B1 as build_one.py
    participant CM as common.py
    participant VR as variants.py
    participant IDF as idf.py (ESP-IDF)
    participant FM as flash_mgr.py

    Dev->>B1: python build_one.py 4mb_wifi_generic [--clean|--check]
    B1->>VR: consultar VARIANTS["4mb_wifi_generic"]
    VR-->>B1: config {name, cmake, cwd, build_dir}

    alt --check
        B1->>CM: check_variant(config)
        CM->>IDF: idf.py reconfigure (solo CMake)
        IDF-->>CM: código de salida
        CM-->>Dev: OK / FALLIDO
    else --clean
        B1->>CM: build_variant(config) con --clean
        CM->>CM: clean_build_dir(build_dir)
        CM-->>Dev: hecho
    else compilación normal
        B1->>CM: build_variant(config)
        CM->>CM: _ensure_clean_build_dir (protección de IDF_TARGET)
        CM->>IDF: idf.py -B build_dir <cmake_args> -D PROD_BUILD=ON build
        IDF-->>CM: código de salida
        CM->>IDF: idf.py size (informe de memoria)
        CM->>FM: flash_mgr.py --variant-dir installer/... --generate
        FM-->>CM: Mapa de memoria flash JSON escrito
        CM-->>Dev: OK / FALLIDO
    end
```

---

## Rutas y entorno

| Símbolo | Valor |
|---|---|
| `SCRIPT_DIR` | `boards/fysetc_wifi_pro/build_scripts/` |
| `BOARD_ROOT` | `boards/fysetc_wifi_pro/` |
| `REPO_ROOT` | Raíz del proyecto (dos niveles por encima de `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| Directorio de compilación | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Directorio del instalador | `<REPO_ROOT>/installer/FYSETC_WIFI_PRO_4MB_wifi_generic/` |
| `IDF_PATH` | variable de entorno `$IDF_PATH` (si no está definida, se usa `C:\Users\luc\esp\v5.4.3\esp-idf`) |
| `IDF_TARGET` | `esp32` (valor fijo; se aplica mediante el marcador `.idf_target`) |

---

## Conjunto de características habilitadas

El siguiente diagrama muestra qué subsistemas del firmware están activos en la variante `4mb_wifi_generic` y cómo se relacionan con los módulos más amplios de la arquitectura:

```mermaid
graph TB
    subgraph "FYSETC WiFi Pro Firmware (4mb_wifi_generic)"
        SER["Cliente serie\n(SERIAL_SERVICE)"]
        WIFI["Stack WiFi\n(WIFI_SERVICE)"]
        SD["Tarjeta SD\n(SD_CARD_SERVICE\nSD_SHARED_SERVICE)"]
        WEB["Servicios web\n(WEB_SERVICES)"]
        WUI["Servidor WebUI\n(WEBUI_SERVER)"]
        WDA["WebDAV\n(WEBDAV_SERVICES)"]
        MDNS["mDNS\n(MDNS_SERVICE)"]
        SSDP["SSDP\n(SSDP_SERVICE)"]
        TIME["Servicio de hora\n(TIME_SERVICE)"]
        UPD["Servicio de actualización\n(UPDATE_SERVICE)"]
        TARGET["TARGET_FW_NONE\n(host CNC genérico)"]
    end

    subgraph "Desactivado - placa sin pantalla"
        direction LR
        D1["TFT_UI / Táctil"]
        D2["BT / BLE"]
        D3["Cliente/servidor de socket"]
        D4["Servidor/cliente WebSocket"]
        D5["Lua / Cámara / HTTPS"]
        D6["Notificaciones / Autenticación"]
    end

    SER -->|"UART ↔ controlador CNC"| TARGET
    WIFI --> WEB
    WEB --> WUI
    WEB --> WDA
    WEB --> MDNS
    WEB --> SSDP
    WIFI --> TIME
    SD --> WDA
    SD --> UPD
```

---

## Cambios de compilación en a14

- El nombre del directorio del instalador procede de CMake (`cmake/build_config_name.cmake`, que añade el nivel de registro `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt` y, si no existe, recurre a `build_config_name()` antes de cualquier configuración.
- Esta placa no tiene pantalla: sin `ui_resources`, sin `--build-name`.

---

## Cómo se integra este módulo en el sistema de compilación más amplio

Los módulos `build_scripts/` por placa son los **nodos hoja** de la jerarquía del sistema de compilación. El orquestador de nivel superior es [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`), que detecta todos los scripts de compilación de las placas y dirige compilaciones paralelas multiplaca. El `build_one.py` de cada placa también puede invocarse de forma independiente para compilaciones de desarrollo de una sola variante.

```mermaid
graph TD
    BM["tools/build_scripts/build_mgr.py\n(orquestador de nivel superior)"]
    BO["boards/fysetc_wifi_pro/build_scripts/build_one.py\n(este módulo)"]
    CM["common.py"]
    VR["variants.py"]
    BSP["fysetc_wifi_pro_bsp\n(board_init.c)"]
    MAIN["Firmware principal\n(main/main.cpp → ESP3DX::begin())"]

    BM -->|"subprocess / import"| BO
    BO --> CM
    BO --> VR
    CM -->|"idf.py build"| MAIN
    MAIN -->|"#include placa BSP"| BSP
```

### Módulos relacionados

| Módulo | Relación |
|---|---|
| [`fysetc_wifi_pro_bsp`](fysetc_wifi_pro_bsp.md) | BSP complementario (`board_init.c`); se compila en el firmware que generan estos scripts |
| [`tools_build_scripts`](tools_build_scripts.md) | Proporciona `build_mgr.py` (orquestación multiplaca) y `flash_mgr.py` (invocado por `generate_flash_map`) |
| [`Network_&_Web_Services`](Network_and_Web_Services.md) | Módulos de WiFi, HTTP, WebDAV, mDNS, SSDP y Time que constituyen la mayor parte del firmware compilado |
| [`Communication_Transports`](Communication_Transports.md) | Transporte `serial_client` (`SERIAL_SERVICE`) que conecta el WiFi con el UART del controlador CNC |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DX`, `ESP3DSettings` y `ESP3DValues`: el núcleo del firmware que compila `idf.py build` |

---

## Guía para desarrolladores

### Requisitos previos

- ESP-IDF v5.4.3 instalado y la variable de entorno `IDF_PATH` definida.
- Python 3 en el `PATH`.

### Compilación de la variante

```bash
cd boards/fysetc_wifi_pro/build_scripts

# Full incremental build
python build_one.py 4mb_wifi_generic

# Clean then rebuild
python build_one.py 4mb_wifi_generic --clean
python build_one.py 4mb_wifi_generic

# CMake config validation only (no compilation)
python build_one.py 4mb_wifi_generic --check

# List all available variants
python build_one.py
```

### Grabación

Tras una compilación correcta, los binarios listos para grabar y el mapa de grabación JSON se escriben en:

```
installer/FYSETC_WIFI_PRO_4MB_wifi_generic/
```

Utilice `tools/flash_scripts/flash_mgr.py` o la herramienta de grabación web para programar el dispositivo.

### Añadir una nueva variante

1. Abra `variants.py`.
2. Defina la nueva configuración llamando a `make_variant_args(...)` con los indicadores `ON` deseados.
3. Añada una entrada a `VARIANTS` (o a `FACTORY_VARIANTS` si se trata de una compilación en modo de fábrica — actualmente no existe ninguna para esta placa).
4. Elija una ruta `build_dir` única bajo `BUILD_BASE`.

```python
VARIANTS = {
    "4mb_wifi_generic": { ... },          # existing
    "4mb_wifi_grbl": {                     # new example
        "name": "4mb_wifi_grbl",
        "cmake": make_variant_args(
            "FYSETC_WIFI_PRO=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBL=ON",
            "SERIAL_SERVICE=ON",
            "WIFI_SERVICE=ON",
            "MDNS_SERVICE=ON",
            "WEB_SERVICES=ON",
            "WEBUI_SERVER=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "fysetc_4mb_wifi_grbl"),
    },
}
```

> **Recordatorio de restricción:** No active `BT_SERVICE` y `WIFI_SERVICE` al mismo tiempo en esta placa — el ESP32 no tiene PSRAM y no puede sostener ambas pilas de radio. Consulte `cmake/sanity_check.cmake` para ver las exclusiones mutuas impuestas.

### Ejecución mediante el gestor de compilación de nivel superior

```bash
# From the project root — builds all boards in parallel
python tools/build_scripts/build_mgr.py --jobs=4
```

`build_mgr.py` detecta `build_one.py` en el directorio `build_scripts/` de cada placa y lo invoca como subproceso, por lo que esta placa participa automáticamente.
