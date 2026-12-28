---
title: "Módulo de placa ESP32_C3_BARE"
---

# Módulo de placa ESP32_C3_BARE

El módulo de compatibilidad con la placa **ESP32_C3_BARE** proporciona scripts de compilación, definiciones BSP y configuración de hardware para un puente mínimo de WiFi a serie basado en ESP32-C3. A diferencia de las placas con pantalla de este repositorio (consulte [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) o [esp32_3248s035r.md](esp32_3248s035r.md)), esta placa **carece de interfaz**: no lleva TFT, ni controlador táctil, ni interfaz LVGL. Su único propósito es tender un puente entre un controlador CNC (Grbl / grblHAL / FluidNC) por UART y un cliente remoto de Web UI por WiFi.

---

## Tabla de contenidos

1. [Propósito y alcance](#1-propósito-y-alcance)
2. [Perfil de hardware](#2-perfil-de-hardware)
3. [Arquitectura del módulo](#3-arquitectura-de-módulos)
4. [Componente BSP](#4-componente-bsp)
5. [Sistema de compilación](#5-sistema-de-compilación)
6. [Variantes de compilación](#6-variantes-de-compilación)
7. [Distribución de la memoria flash](#7-diseño-de-flash)
8. [Mapa de tareas de FreeRTOS](#8-mapa-de-tareas-de-freertos)
9. [Restricciones de funciones](#9-restricciones-de-características)
10. [Flujo de trabajo de compilación](#10-flujo-de-compilación)
11. [Comparación de capacidades con otras placas](#11-comparación-de-capacidades-con-otras-placas)
12. [Documentación relacionada](#12-documentación-relacionada)

---

## 1. Propósito y alcance

El ESP32-C3-BARE actúa como **puente WiFi sin interfaz** entre un PC anfitrión que ejecuta la Web UI y una máquina CNC conectada por serie UART. La arquitectura es deliberadamente mínima:

- **WiFi** → sirve la Web UI integrada, gestiona HTTP + WebSocket, mDNS, SSDP y las actualizaciones OTA.
- **Serie (UART0)** → reenvía los comandos GCode al controlador CNC y transmite las respuestas de vuelta.

No existe ninguna interfaz de usuario local de ningún tipo. Toda la interacción con el usuario se produce de forma remota a través de un navegador.

```mermaid
graph LR
    PC["PC / Navegador\n(interfaz web)"]
    C3["ESP32-C3-BARE\n(Puente WiFi)"]
    CNC["Controlador CNC\n(Grbl / grblHAL / FluidNC)"]

    PC <-->|"HTTP / WebSocket\n(WiFi 802.11)"| C3
    C3 <-->|"UART0 (serie)\nTX=GPIO21 RX=GPIO20\n115200 baudios"| CNC
```

---

## 2. Perfil de hardware

| Propiedad | Valor |
|---|---|
| SoC | ESP32-C3 (RISC-V de un núcleo, 160 MHz) |
| Memoria flash | 4 MB (DIO, 80 MHz) |
| PSRAM | Ninguna |
| Pantalla | Ninguna (headless) |
| Táctil | Ninguno |
| Bluetooth | No se usa (variantes solo WiFi) |
| USB | Solo USB-JTAG/CDC (sin USB OTG) |
| UART (CNC) | UART0 — TX: GPIO21, RX: GPIO20 |
| Baudios UART | 115200, 8N1, sin control de flujo |
| Tarjeta SD | SPI mediante multiplexor — **pines pendientes de definir, implementación aplazada** |
| Nombre de host de la placa | `ESP32-C3-BARE` |
| Respaldo WiFi | Modo 1 (permanece en STA si falla la conexión) |
| Cadena de nombre de la placa | `"ESP32-C3-BARE"` |
| Versión de la placa | `"v1.0"` |

---

## 3. Arquitectura de módulos

### 3.1 Estructura de directorios del repositorio

```
boards/ESP32_C3_BARE/
├── board_config.cmake          # IDF_TARGET, sdkconfig selection, feature overrides
├── flash_params.json           # esptool flash parameters (chip, mode, freq, reset)
├── partitions_4mb.csv          # Single-OTA partition table for 4MB flash
├── sdkconfig.4mb.wifi          # Default sdkconfig for 4MB WiFi build
├── build_scripts/
│   ├── build_one.py            # CLI entry-point: build or check a single variant
│   ├── common.py               # Shared build helpers: build_variant, check_variant
│   └── variants.py             # Variant definitions and make_variant_args()
└── components/
    └── bsp/
        ├── CMakeLists.txt      # BSP IDF component registration
        ├── board_config.h      # Pin assignments and hardware constants
        ├── board_init.h / .c   # board_init(), board_get_name(), board_get_version()
        ├── serial_def.h        # Extern declaration of esp3dSerialConfig
        ├── sd_def.h            # SD card config (SPI via multiplexer, pins NC)
        └── tasks_def.h         # FreeRTOS task sizes, priorities, and buffer sizes
```

### 3.2 Relaciones entre componentes

```mermaid
graph TD
    subgraph Build_Scripts["Scripts de compilación"]
        B1["build_one.py\nmain()"]
        B2["common.py\nbuild_variant()\ncheck_variant()"]
        B3["variants.py\nmake_variant_args()\nVARIANTS{}"]
        B1 --> B2
        B1 --> B3
        B2 --> B3
    end

    subgraph BSP["Componente BSP (components/bsp/)"]
        H1["board_config.h\nDefiniciones de pines, parámetros UART"]
        H2["tasks_def.h\nTamaños de pila, prioridades"]
        H3["board_init.c\nboard_init()"]
        H4["serial_def.h\nesp3dSerialConfig"]
        H5["sd_def.h\nesp3dSdConfig"]
        H3 --> H1
        H4 --> H1
        H4 --> H2
        H5 --> H1
    end

    subgraph Config["Configuración de la placa"]
        C1["board_config.cmake\nIDF_TARGET, sdkconfig,\nfunciones forzadas a OFF"]
        C2["sdkconfig.4mb.wifi\nCPU, WiFi, HTTP, RTOS\ndefaults"]
        C3["partitions_4mb.csv\nFlash layout"]
        C4["flash_params.json\nDIO 80MHz esp32c3"]
        C1 --> C2
        C1 --> C3
    end

    Build_Scripts -->|"invokes idf.py with\nCMake -D flags"| Config
    Config -->|"carga las rutas de inclusión del BSP"| BSP
    BSP -->|"utilizado por"| CORE["Core Platform\n(esp3d_core, serial_client,\nnetwork, http_service)"]
```

---

## 4. Componente BSP

El BSP de esta placa es intencionadamente mínimo — no hay pantalla, no hay controlador táctil, no hay codificador y no hay aplicación de recuperación de fábrica.

### 4.1 `board_init.c`

```c
esp_err_t board_init(void)       // logs board name and returns ESP_OK
const char* board_get_name()     // returns "ESP32-C3-BARE"
const char* board_get_version()  // returns "v1.0"
```

A diferencia de las placas con pantalla (que llaman a `init_lvgl()`, `init_touch_controller()`, `lvgl_flush_cb()`, etc.), este BSP no realiza ninguna inicialización de periféricos en el arranque. Todo el hardware que necesita el firmware (UART, WiFi, pila HTTP) se inicializa en los respectivos módulos de la plataforma base.

### 4.2 `board_config.h` — Asignación de pines

| Constante | Valor | Descripción |
|---|---|---|
| `UART_TX_PIN` | `GPIO_NUM_21` | UART0 TX → CNC RX |
| `UART_RX_PIN` | `GPIO_NUM_20` | UART0 RX ← CNC TX |
| `UART_BAUD_RATE_BPS` | `115200` | Velocidad de baudios predeterminada de CNC |
| `UART_PORT_IDX` | `UART_NUM_0` | Puerto UART de hardware |
| `UART_RX_BUFFER_SIZE` | `512` | Búfer circular de RX de UART |
| `UART_RX_FLUSH_TIMEOUT` | `1500` ms | Tiempo de espera de vaciado en reposo |
| `SD_MISO/MOSI/CLK/CS` | `GPIO_NUM_NC` | **No conectada — SD aplazada** |
| `SD_SPI_FREQ_KHZ` | `4000` | Frecuencia SPI cuando se implemente SD |

### 4.3 `tasks_def.h` — Dimensionamiento de FreeRTOS

Dado que el ESP32-C3 es de **un solo núcleo**, todas las tareas usan el Core 0. No existe la separación Core 1 / Core 0 que hay en las placas de doble núcleo (Xtensa / ESP32-S3).

Consulte [§8 Mapa de tareas de FreeRTOS](#8-mapa-de-tareas-de-freertos) para ver la tabla completa.

### 4.4 `sd_def.h` — Tarjeta SD (aplazada)

La tarjeta SD usa SPI a través de un multiplexor. Los cuatro pines SPI son actualmente `GPIO_NUM_NC`. La estructura de configuración `esp3dSdConfig` está presente y con el tipo correcto, pero el hardware aún no está cableado. No active `SD_CARD_SERVICE` hasta que el diseño del multiplexor esté finalizado y los pines asignados.

### 4.5 Dependencias de CMake

El componente BSP declara los siguientes requisitos de componentes de IDF:

```
esp_timer  |  esp3d_log  |  nvs_flash  |  driver  |  esp3d_activity_manager
```

No existen dependencias de LVGL, de controlador de pantalla ni de controlador táctil.

---

## 5. Sistema de compilación

### 5.1 Responsabilidades de los scripts

| Script | Función |
|---|---|
| `build_one.py` | Punto de entrada de CLI: analiza el nombre de la variante y las banderas, y delega en `build_variant()` o `check_variant()` |
| `common.py` | Motor de compilación de bajo nivel: invoca `idf.py`, aplica `IDF_TARGET=esp32c3`, gestiona los directorios de compilación y genera el mapa de flash |
| `variants.py` | Capa de datos: define el diccionario `VARIANTS` y la factoría `make_variant_args()` |

### 5.2 Patrón de `make_variant_args()`

Todas las opciones de CMake listadas en `ROOT_CMAKE_OPTIONS` se establecen primero en `OFF` y después se activan en `ON` las banderas específicas de cada variante. Este patrón explícito de lista blanca y posterior activación evita que valores obsoletos o heredados de la caché de CMake activen funciones no deseadas.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:          # e.g. "WIFI_SERVICE=ON"
        args.extend(["-D", flag])
    return args
```

### 5.3 Flujo de compilación

```mermaid
flowchart TD
    CLI["python build_one.py\n<variant> [--clean] [--check]"]
    PARSE["Analizar el nombre de la variante\ndesde VARIANTS + FACTORY_VARIANTS"]
    CHECK{"¿Indicador --check?"}
    CLEAN{"¿Indicador --clean?"}
    RM["Eliminar el directorio de compilación\ny el directorio del instalador"]
    RECONF["idf.py reconfigure\n(solo configuración de CMake)"]
    BUILD["idf.py build\n(IDF_TARGET=esp32c3 forzado)"]
    SIZE["idf.py size\n(imprimir informe de tamaño)"]
    MAP["generate_flash_map()\n→ installer/<config>/<config>.json"]
    OK["Salida 0 - OK"]
    FAIL["Salida distinta de 0 - FALLÓ"]

    CLI --> PARSE --> CHECK
    CHECK -->|Sí| RECONF
    CHECK -->|No| CLEAN
    CLEAN -->|Sí| RM --> OK
    CLEAN -->|No| BUILD
    RECONF -->|"rc == 0"| OK
    RECONF -->|"rc != 0"| FAIL
    BUILD -->|"rc != 0"| FAIL
    BUILD -->|"rc == 0"| SIZE --> MAP --> OK
```

### 5.4 Aplicación obligatoria del destino de IDF

`common.py` escribe un archivo marcador `.idf_target` en el directorio de compilación. En la siguiente invocación, si el destino almacenado en caché difiere de `"esp32c3"`, todo el directorio de compilación se **elimina** antes de reconfigurar. Esto evita una corrupción sutil de la caché de CMake entre destinos.

```python
EXPECTED_IDF_TARGET = "esp32c3"

def _ensure_clean_build_dir(build_dir):
    marker = os.path.join(build_dir, ".idf_target")
    if os.path.isdir(build_dir):
        cached = open(marker).read().strip() if os.path.isfile(marker) else None
        if cached != EXPECTED_IDF_TARGET:
            shutil.rmtree(build_dir)   # wipe stale build
```

### 5.5 Compilaciones de producción y de desarrollo

| Opción | Efecto |
|---|---|
| *(predeterminado)* | `PROD_BUILD=ON` se inyecta automáticamente |
| `--dev` pasado al script | `PROD_BUILD` no se añade — el registro de depuración y las aserciones están activos |

### 5.6 Compatibilidad con compilación paralela

El argumento `--jobs=N` se reenvía mediante `CMAKE_BUILD_PARALLEL_LEVEL` (no mediante `idf.py -j`, que no está admitido). `build_mgr.py` lo transmite cuando orquesta compilaciones paralelas con varias placas (consulte [tools_build_scripts.md](tools_build_scripts.md)).

### 5.7 Directorios de salida

```
<repo_root>/
├── build/
│   ├── c3_4mb_wifi_grblhal/     ← idf.py build output
│   ├── c3_4mb_wifi_grbl/
│   └── c3_4mb_wifi_fluidnc/
└── installer/
    └── ESP32_C3_BARE_4MB_wifi_<firmware>/
        └── ESP32_C3_BARE_4MB_wifi_<firmware>.json   ← flash map
```

## 6. Variantes de compilación

Esta placa **no tiene variantes de fábrica** (`FACTORY_VARIANTS = {}`). No hay un bootloader personalizado, no hay una aplicación de recuperación de fábrica ni un mecanismo de copia de seguridad/restauración de datos OTA en el arranque, cosas que sí existen en placas con mando CNC completo como `pibot_pendant_v1_0`.

### 6.1 Referencia de variantes

| Nombre de la variante | Firmware CNC | WiFi | Serie | mDNS | SSDP | WebUI | Hora | Actualización | Dir. de compilación |
|---|---|---|---|---|---|---|---|---|---|
| `4mb_wifi_grblhal` | grblHAL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grblhal` |
| `4mb_wifi_grbl` | Grbl | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grbl` |
| `4mb_wifi_fluidnc` | FluidNC | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_fluidnc` |
| `4mb_wifi_marlin` | Marlin (base para a14) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_marlin` |

Las cuatro variantes comparten un conjunto de funciones idéntico: la única diferencia es la marca `TARGET_FW_*`, que determina qué analizador de respuestas CNC y qué lógica de control de flujo GCode se compilan. Consulte [cnc_grbl.md](cnc_grbl.md), [cnc_grblhal.md](cnc_grblhal.md) y [cnc_fluidnc.md](cnc_fluidnc.md) para conocer las diferencias a nivel de analizador.

### 6.2 Conjunto de funciones habilitado (todas las variantes)

```mermaid
graph LR
    subgraph ON["Siempre activado"]
        WIFI["WIFI_SERVICE"]
        SER["SERIAL_SERVICE"]
        WEB["WEB_SERVICES\n+ WEBUI_SERVER"]
        MDNS["MDNS_SERVICE"]
        SSDP["SSDP_SERVICE"]
        TIME["TIME_SERVICE"]
        UPD["UPDATE_SERVICE"]
    end

    subgraph OFF["Siempre desactivado (limitaciones de la placa)"]
        HTTPS["HTTPS_SERVICE\n(sin PSRAM)"]
        USB["USB_SERIAL_SERVICE\n(sin OTG)"]
        TFT["TFT_UI_SERVICE\n(sin pantalla)"]
        BT["BT_SERVICE"]
        SD["SD_CARD_SERVICE\n(pines por determinar)"]
    end
```

---

**a14:** el nombre del directorio del instalador procede de CMake (`installer_config_name(cmake_args, build_dir)` lee `<build_dir>/build_config_name.txt`, que lleva el sufijo `_LOG_<LEVEL>`; si no, se recurre a `build_config_name()`). Esta placa no tiene pantalla, así que no hay `ui_resources` ni `--build-name`.

## 7. Diseño de flash

El esquema de particiones utiliza **una única ranura OTA** sin partición `ota_1`, lo que sacrifica la seguridad de las actualizaciones redundantes a cambio de una región de aplicación más grande y de un volumen SPIFFS amplio para los recursos de WebUI y los archivos de usuario.

```
4MB Flash (0x000000 – 0x3FFFFF)
┌─────────────────────────────────────────────────────────────────┐
│ 0x0000  – 0x8FFF  │  Bootloader + Partition Table  (36 KB)      │
├─────────────────────────────────────────────────────────────────┤
│ 0x9000  – 0xBFFF  │  nvs          (12 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0xC000  – 0xDFFF  │  otadata      ( 8 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0x10000 – 0x1CFFF │  app0 / ota_0  (1.75 MB)  ← firmware image │
├─────────────────────────────────────────────────────────────────┤
│ 0x1D0000– 0x3FFFFF│  flashfs (SPIFFS)  (2.1875 MB) ← WebUI     │
└─────────────────────────────────────────────────────────────────┘
```

> **Nota:** No existe la partición `ota_1`. Las actualizaciones OTA sobrescriben `ota_0` directamente. Si una actualización se interrumpe, el dispositivo puede que no arranque hasta que se vuelva a grabar el firmware por USB.

### Parámetros de flash (`flash_params.json`)

| Parámetro | Valor |
|---|---|
| chip | `esp32c3` |
| flash_mode | `dio` |
| flash_freq | `80m` |
| before | `default_reset` |
| after | `hard_reset` |

---

## 8. Mapa de tareas de FreeRTOS

El ESP32-C3 es de **un solo núcleo** — todas las tareas están fijadas al núcleo 0. No hay tarea de LVGL (núcleo 1), ni tarea de renderizado de la interfaz, ni interrupción de volcado de pantalla. El modelo de planificación es más simple que en las placas de doble núcleo.

```mermaid
graph TD
    subgraph Core0["Núcleo 0 - Todas las tareas"]
        T1["Tarea de red (tftNetwork)\nPila: 4096 B | Prioridad: 0"]
        T2["Tarea de stream (tftStream)\nPila: 8192 B | Prioridad: 0"]
        T3["UART RX (esp3d_serial_rx_task)\nPila: 4096 B | Prioridad: 10"]
        T4["Host de GCode (esp3d_gcode_host_task)\nPila: 4096 B | Prioridad: 14"]
        T5["Socket RX (esp3d_socket_rx_task)\nPila: 4096 B | Prioridad: 5"]
        T6["WS RX / WS Client\nPila: 4096-8192 B | Prioridad: 5"]
        T7["RX de renderizado\nPila: 4096 B | Prioridad: 5"]
        T8["Daemon HTTP (httpd)\nPila: 6144 B"]
        T9["Efímeras: wifi_scan, server_scan\nPila: 4096 B | Prioridad: 1"]
    end
```

### Task Size Reference

| Tarea | Stack | Prioridad | Núcleo |
|---|---|---|---|
| Network (`tftNetwork`) | 4096 B | 0 | 0 |
| Stream (`tftStream`) | 8192 B | 0 | 0 |
| UART RX | 4096 B | 10 | 0 |
| GCode host | 4096 B | 14 | 0 |
| Socket RX | 4096 B | 5 | 0 |
| WS RX | 4096 B | 5 | 0 |
| WS client | 8192 B | 5 | 0 |
| Rendering RX | 4096 B | 5 | 0 |
| HTTP daemon | 6144 B | — | 0 |
| wifi_scan / server_scan | 4096 B | 1 | 0 |

**Tamaño de fragmento:** `STREAM_CHUNK_SIZE = 1024 B` (sin PSRAM; se amplía en placas con PSRAM).

**Límites de HTTP (sin PSRAM):**

| Constante | Valor |
|---|---|
| `ESP3D_HTTP_MAX_OPEN_SOCKETS` | 4 |
| `ESP3D_HTTP_BACKLOG` | 4 |
| `ESP3D_HTTP_STACK_SIZE` | 6144 B |
| `ESP3D_HTTP_UPLOAD_READ_SIZE` | 256 B |
| `ESP3D_HTTP_UPLOAD_WRITE_SIZE` | 256 B |
| `ESP3D_HTTP_HEADER_MAX_LEN` | 300 B |

---

## 9. Restricciones de características

Las siguientes características están **desactivadas de forma permanente** por `board_config.cmake` con independencia de las opciones de CMake que pase quien invoque la compilación:

| Indicador de característica | Motivo por el que se fuerza a OFF |
|---|---|
| `HTTPS_SERVICE` | Los búferes TLS (~50 KB/conexión) requieren PSRAM; el C3 no tiene ninguna |
| `USB_SERIAL_SERVICE` | El ESP32-C3 solo tiene USB-JTAG/CDC; sin periférico USB OTG |
| `TFT_UI_SERVICE` | Sin hardware de pantalla en esta placa |

Las siguientes características **no aparecen en ninguna definición de variante** (OFF por omisión):

| Característica | Nota |
|---|---|
| `BT_SERVICE` | No se usa; WiFi y BT son mutuamente excluyentes en el C3 debido a las restricciones de RAM |
| `SD_CARD_SERVICE` | El hardware SD aún no está conectado (consulte [§4.4](#44-sd_defh--tarjeta-sd-aplazada)) |
| `LUA_INTERPRETER_SERVICE` | No es necesario para un puente sin interfaz |
| `SOCKET_CLIENT_SERVICE` | No aplica: WiFi es el enlace *remoto*, no el enlace *CNC* |
| `WS_CLIENT_SERVICE` | No se requiere |
| `NOTIFICATIONS_SERVICE` | No se requiere |
| `CAMERA_SERVICE` | Sin hardware de cámara |

Para la tabla de restricciones de todo el sistema (WiFi frente a BT, SOCKET_CLIENT frente a WEB_SERVICES, etc.), consulte [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## 10. Flujo de compilación

### 10.1 Requisitos previos

- ESP-IDF v5.4.3 instalado y con el entorno cargado (o con la variable de entorno `IDF_PATH` definida).
- Python 3.x disponible en la ruta del sistema.

### 10.2 Compilar una única variante

```bash
# From the board's build_scripts directory:
python build_one.py 4mb_wifi_grblhal
python build_one.py 4mb_wifi_grbl
python build_one.py 4mb_wifi_fluidnc

# Clean build (remove build dir, then exit — no compilation):
python build_one.py 4mb_wifi_fluidnc --clean

# Config check only (CMake reconfigure, no compilation):
python build_one.py 4mb_wifi_grblhal --check

# Development build (PROD_BUILD=OFF, debug logging active):
python build_one.py 4mb_wifi_grbl --dev

# With parallel jobs (passed as CMAKE_BUILD_PARALLEL_LEVEL):
python build_one.py 4mb_wifi_grblhal --jobs=8
```

### 10.3 Compilación mediante Build Manager

```bash
# From repo root — build all variants across all boards:
python tools/build_scripts/build_mgr.py

# Target this board specifically:
python tools/build_scripts/build_mgr.py --board ESP32_C3_BARE
```

Consulte [tools_build_scripts.md](tools_build_scripts.md) para obtener la documentación de `build_mgr.py`.

### 10.4 Grabación

```bash
# Using idf.py directly:
idf.py -B build/c3_4mb_wifi_grblhal flash monitor

# Using flash_mgr (after build — uses generated flash map JSON):
python tools/flash_scripts/flash_mgr.py \
    --variant-dir installer/ESP32_C3_BARE_4MB_wifi_grblhal \
    --port /dev/ttyUSB0
```

### 10.5 Gestión de sdkconfig

El archivo `sdkconfig.4mb.wifi` contiene los valores `CONFIG_*` predeterminados para esta placa. Se aplica **solo una vez** — cuando el archivo `build/<variant>/sdkconfig` aún no existe. Después de la primera compilación, los cambios de `menuconfig` se conservan entre nuevas ejecuciones de `cmake`.

Para restablecer los valores predeterminados de la placa:

```bash
rm build/c3_4mb_wifi_<firmware>/sdkconfig
python build_one.py <variant>
```

> **No edite** `build/<variant>/sdkconfig` directamente para realizar cambios permanentes — edite `sdkconfig.4mb.wifi` en su lugar.

---

## 11. Comparación de capacidades con otras placas

| Capacidad | ESP32_C3_BARE | pibot_pendant_v1_0 | esp32_2432s028r | esp32s3_8048s043c |
|---|---|---|---|---|
| SoC | ESP32-C3 (RISC-V) | ESP32-S3 | ESP32 (Xtensa) | ESP32-S3 |
| Núcleos | 1 | 2 | 2 | 2 |
| Flash | 4 MB | 16 MB | 4 MB | 8 MB |
| PSRAM | Ninguna | 8 MB | Ninguna | 8 MB |
| Pantalla | Ninguna (sin pantalla) | ILI9341 SPI | ILI9341 SPI | Paralelo RGB |
| Táctil | Ninguno | XPT2046 | XPT2046 | GT911 |
| LVGL / UI | No | Sí | Sí | Sí |
| WiFi | Sí | Sí | Sí | Sí |
| Bluetooth | No se usa | BT SPP / BLE | — | — |
| HTTPS | No (sin PSRAM) | Sí | No (sin PSRAM) | Sí |
| Puerto serie USB | No (sin OTG) | No | No | Sí |
| Aplicación de fábrica | No | Sí | Sí | Sí |
| Cargador de arranque personalizado | No | Sí | No | No |
| Codificador | No | Sí | No | No |
| Zumbador | No | Sí | No | Sí |

---

## 12. Documentación relacionada

| Documento | Relevancia |
|---|---|
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilidad de funciones, modelo de uso de WiFi/CNC, «tickets» de recursos |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matriz completa de funciones de hardware × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Montón, fragmentación, presupuesto de RAM de WiFi frente a BT |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenciones generales de compilación de placas |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `flash_mgr.py` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Arquitectura del servicio host de GCode |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Máquina de estados del streaming de GCode y control de flujo |
| [cnc_grbl.md](cnc_grbl.md) | Destino Grbl: analizador, manejo de respuestas |
| [cnc_grblhal.md](cnc_grblhal.md) | Destino grblHAL: analizador, control de flujo |
| [cnc_fluidnc.md](cnc_fluidnc.md) | Destino FluidNC: analizador, streaming de archivos |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte y modelo de estado |
| [mdns.md](mdns.md) | Referencia de los servicios registrados en mDNS |
| [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP de mando completo (referencia de contraste) |
| [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Herramientas de desarrollo (puente serie, prueba de WebSocket, simuladores) |
