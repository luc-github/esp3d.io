---
title: "FYSETC WiFi Pro — Board Support Package (BSP)"
---

# FYSETC WiFi Pro — Board Support Package (BSP)

## Introducción

El módulo `fysetc_wifi_pro_bsp` es el Board Support Package de la placa **FYSETC WiFi Pro**. A diferencia de todas las demás placas compatibles de este proyecto, el FYSETC WiFi Pro es un **puente WiFi + SD sin pantalla**: no tiene pantalla, ni pantalla táctil, ni controles de entrada físicos. Su única función es ofrecer conectividad inalámbrica a una máquina CNC compartiendo la ranura de tarjeta SD de la máquina a través de WiFi (WebUI, WebDAV, mDNS, SSDP).

Como no hay hardware de pantalla, este BSP es el más pequeño del código: `board_init()` simplemente registra la identidad de la placa y devuelve `ESP_OK`. Toda la complejidad reside en la distribución de los pines del hardware, en el esquema de multiplexión de la SD y en el ajuste de sdkconfig centrado en WiFi.

---

## Descripción general de la placa

| Propiedad                  | Valor                                               |
|---------------------------|----------------------------------------------------|
| **MCU**                   | ESP32 (Xtensa LX6 de doble núcleo, 240 MHz)        |
| **Memoria flash**         | 4 MB (DIO, 80 MHz)                                 |
| **PSRAM**                 | Ninguna                                            |
| **Pantalla**              | Ninguno                                            |
| **Táctil**                | Ninguno                                            |
| **Entrada de hardware**   | Ninguno (sin botones, codificador, potenciómetro)  |
| **Conectividad**          | WiFi (STA + respaldo), UART (consola/serie)        |
| **Almacenamiento**        | Tarjeta SD vía SPI (compartida con el MCU de la CNC) |
| **Hostname predeterminado** | `FYSETC-WIFI-PRO`                                |
| **Identificador de placa** | `FYSETC_WIFI_PRO`                                 |
| **Versión**               | v1.0                                               |

---

## Arquitectura

### Contexto del sistema

El FYSETC WiFi Pro se sitúa entre una máquina CNC y la red WiFi del usuario. Se conecta físicamente al zócalo de la tarjeta SD de la máquina CNC y multiplexa el bus SPI de la SD entre él mismo y el MCU de la CNC.

```mermaid
graph TD
    subgraph WiFi["Red WiFi"]
        Browser["Navegador / WebUI"]
        WebDAVClient["Cliente WebDAV"]
        Discovery["Descubrimiento mDNS / SSDP"]
    end

    subgraph FYSETC["FYSETC WiFi Pro (ESP32)"]
        direction TB
        WiFiStack["Stack WiFi (STA)"]
        WebServer["Servidor HTTP / WebUI"]
        WebDAVSvc["Servicio WebDAV"]
        mDNSSvc["mDNS + SSDP"]
        SDShared["Servicio compartido SD\n(SPI MUX)"]
        Serial["UART serie"]
        BSP["BSP: board_init()"]
    end

    subgraph CNC["Máquina CNC"]
        CNCMCU["CNC MCU\n(Marlin / grbl / FluidNC ...)"]
        SDCard["Tarjeta SD"]
    end

    Browser -->|HTTP| WebServer
    WebDAVClient -->|WebDAV| WebDAVSvc
    Discovery -.->|descubrimiento| mDNSSvc
    WebServer --> WiFiStack
    WebDAVSvc --> SDShared
    SDShared -->|SPI MUX mediante GPIO26| SDCard
    CNCMCU -->|SPI CS| SDCard
    CNCMCU -->|UART| Serial
    BSP --> SDShared
    BSP --> Serial
```

### Arquitectura de módulos

```mermaid
graph TD
    subgraph BSP["fysetc_wifi_pro_bsp"]
        board_init["board_init()\nboard_config.h: pines\ntasks_def.h: tareas\nsd_def.h: configuración SD\nserial_def.h: configuración UART"]
    end

    subgraph Platform["Plataforma central"]
        esp3d_log["esp3d_log"]
        ESP3DX["ESP3DX::begin()"]
    end

    subgraph Services["Servicios de aplicación"]
        Network["ESP3DNetwork\n(WiFi STA)"]
        HTTP["ESP3DHttpService\n(WebUI + WebDAV)"]
        SD["ESP3DSD\n(SPI compartido)"]
        SerialClient["ESP3DSerialClient\n(UART0)"]
        Discovery2["ESP3DmDNS + ESP3Dssdp"]
        Update["ESP3DUpdateService"]
    end

    board_init -->|registra la identidad| esp3d_log
    board_init -->|devuelve ESP_OK| ESP3DX
    ESP3DX --> Network
    ESP3DX --> HTTP
    ESP3DX --> SD
    ESP3DX --> SerialClient
    ESP3DX --> Discovery2
    ESP3DX --> Update
    SD -->|configuración de sd_def.h| board_init
    SerialClient -->|configuración de serial_def.h| board_init
```

---

## Estructura de archivos del BSP

```
boards/fysetc_wifi_pro/
├── board_config.cmake          # CMake board selection & capability flags
├── flash_params.json           # esptool flash parameters
├── partitions_4mb.csv          # Custom partition table
├── sdkconfig.4mb.wifi          # IDF sdkconfig defaults
├── build_scripts/
│   ├── build_one.py            # Single-variant build entry point
│   ├── common.py               # Shared build/check helpers
│   └── variants.py             # Variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── CMakeLists.txt      # IDF component registration
        ├── board_init.h        # Public API: board_init, board_get_name/version
        ├── board_init.c        # Implementation (minimal: logs and returns)
        ├── board_config.h      # GPIO assignments, UART, SD pin config
        ├── sd_def.h            # esp3dSdConfig struct (SPI mode)
        ├── serial_def.h        # esp3dSerialConfig extern declaration
        └── tasks_def.h         # FreeRTOS task sizes, priorities, cores
```

---

## API pública del BSP

### `board_init.h`

```c
esp_err_t   board_init(void);        // Initialize board hardware
const char *board_get_name(void);    // Returns "FYSETC WiFi Pro"
const char *board_get_version(void); // Returns "v1.0"
```

`board_init()` es el único punto de entrada obligatorio que llama `ESP3DX::begin()`. En esta placa es intencionadamente mínimo: registra el nombre y la versión de la placa y devuelve `ESP_OK` de inmediato. No hay ninguna pantalla, LVGL, control táctil ni subsistema de control de hardware que inicializar.

> **¿Por qué tan mínimo?**
> Todas las demás placas de este proyecto inicializan LVGL, el controlador de su pantalla y un controlador táctil dentro de `board_init()`. La FYSETC WiFi Pro no tiene ninguno de esos periféricos, por lo que la función no hace nada más allá de registrar la identificación. Toda la inicialización real la gestiona la capa de aplicación (`ESP3DX::begin()`).

### Stubs de pantalla (`#if ESP3D_DISPLAY_FEATURE`)

`board_init.h` protege los stubs `get_lvgl_display()` y `get_lvgl_lock()` detrás del indicador de compilación `ESP3D_DISPLAY_FEATURE`. Ese indicador está siempre en `OFF` para esta placa (forzado en `board_config.cmake`), por lo que estos stubs nunca se compilan en producción.

---

## Configuración de hardware (`board_config.h`)

### UART (consola / enlace serie CNC)

| Symbol                  | Value           | Description                   |
|-------------------------|-----------------|-------------------------------|
| `UART_TX_PIN`           | GPIO_NUM_1      | Transmisión                      |
| `UART_RX_PIN`           | GPIO_NUM_3      | Recepción                       |
| `UART_PORT_IDX`         | UART_NUM_0      | Puerto UART de hardware            |
| `UART_BAUD_RATE_BPS`    | 115200          | Velocidad en baudios predeterminada             |
| `UART_RX_BUFFER_SIZE`   | 512 bytes       | Búfer circular RX de hardware       |
| `UART_TX_BUFFER_SIZE`   | 0 (sin búfer)  | Las escrituras son síncronas        |
| `UART_RX_FLUSH_TIMEOUT` | 1500 ms         | Tiempo de espera de vaciado RX en reposo         |

### SPI de la tarjeta SD

| Symbol                  | Value        | Description                           |
|-------------------------|--------------|---------------------------------------|
| `SD_MISO_PIN`           | GPIO_NUM_2   | SPI MISO (D0)                         |
| `SD_MOSI_PIN`           | GPIO_NUM_15  | SPI MOSI (CMD)                        |
| `SD_CLK_PIN`            | GPIO_NUM_14  | Reloj SPI (CLK)                       |
| `SD_CS_PIN`             | GPIO_NUM_26  | Selección de chip SPI / **línea de selección del MUX** |
| `SD_SPI_HOST_IDX`       | SPI2_HOST    | Host SPI de ESP-IDF                      |
| `SD_SPI_FREQ_HZ`        | 20 MHz       | Frecuencia de reloj SPI                   |
| `SD_MAX_TRANSFER_SIZE`  | 4096 bytes   | Límite de transferencia DMA                    |
| `SD_ALLOCATION_SIZE`    | 4096 bytes   | Unidad de asignación de clúster de FatFS         |

### Bus SD compartido (MUX)

La FYSETC WiFi Pro utiliza un esquema de **multiplexación por software** para compartir la tarjeta SD entre el ESP32 y el MCU de la CNC. No hay ningún CIR MUX discreto: la propia línea CS actúa como árbitro del bus.

| Symbol                       | Value       | Description                                        |
|------------------------------|-------------|----------------------------------------------------|
| `SD_SHARED_MUX_PIN`          | GPIO_NUM_26 | Igual que CS — controla la selección del MUX                     |
| `SD_SHARED_MUX_ESP_VALUE`    | LOW (0)     | El ESP32 posee el bus SD                              |
| `SD_SHARED_MUX_IDLE_VALUE`   | HIGH (1)    | El MCU de la CNC posee el bus SD (el ESP32 en reposo)              |
| `SD_SHARED_SWITCH_DELAY_MS`  | 10 ms       | Retardo de estabilización tras el cambio de MUX                    |
| `SD_WATCHDOG_MS`             | 300 000 ms  | Tiempo máximo de retención antes de la liberación forzada                |
| `SD_CS_SENSE_PIN`            | GPIO_NUM_32 | Detecta la actividad del CS del MCU de la CNC — LOW significa que el MCU está ocupado |
| `SD_CS_SENSE_ACTIVE_VALUE`   | LOW (0)     | Indica que el MCU está controlando activamente la línea CS de la SD   |
| `SD_POWER_PIN`               | GPIO_NUM_27 | Control de alimentación de la tarjeta SD                              |
| `SD_POWER_ACTIVE_VALUE`      | LOW (0)     | LOW = SD alimentada                                |
| `SD_SHARED_D1_PIN`           | GPIO_NUM_4  | Aislamiento de SDIO D1 (INPUT_PULLUP cuando el MCU posee el bus) |
| `SD_SHARED_D2_PIN`           | GPIO_NUM_12 | Aislamiento de SDIO D2 (INPUT_PULLUP cuando el MCU posee el bus) |

> Para ver la máquina de estados completa de arbitraje de la SD compartida y el protocolo de propiedad, consulte [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Bus SD compartido — flujo de datos

```mermaid
sequenceDiagram
    participant ESP as ESP32 (WiFi Pro)
    participant MUX as GPIO26 (CS / MUX)
    participant SENSE as GPIO32 (detección de CS)
    participant SD as Tarjeta SD
    participant MCU as MCU CNC

    Note over ESP,MCU: Estado en reposo: el MCU posee el bus (GPIO26 ALTO)

    MCU->>MUX: Activar CS en nivel BAJO (inicia una transacción SPI)
    SENSE-->>ESP: GPIO32 pasa a BAJO, el ESP detecta que el MCU está ocupado
    MCU->>SD: Transacción SPI (lectura / escritura)
    MCU->>MUX: Liberar CS en nivel ALTO (transacción finalizada)
    SENSE-->>ESP: GPIO32 pasa a ALTO, el bus está libre

    ESP->>MUX: Fijar GPIO26 en BAJO (el ESP reclama el bus)
    ESP->>SD: Transacción SPI (lectura / escritura WebDAV)
    ESP->>MUX: Poner GPIO26 a nivel ALTO (liberar el bus)

    Note over MCU: El MCU puede recuperar el bus en cualquier momento
```

---

## Comparación con las placas de pantalla

Este BSP está intencionadamente reducido en comparación con todas las demás placas del proyecto. La tabla siguiente lo compara con una placa de pantalla típica (p. ej., `pibot_pendant_v1_0_bsp`):

| Capacidad del BSP                | FYSETC WiFi Pro | Placas de pantalla (típicas) |
|----------------------------------|:---------------:|:----------------------------:|
| `board_init()`                   | ✓               | ✓                            |
| `init_lvgl()`                    | —               | ✓                            |
| `lvgl_flush_cb()`                | —               | ✓                            |
| `notify_lvgl_flush_ready()`      | —               | ✓ (placas de pantalla SPI)   |
| `disp_on_vsync_event()`          | —               | ✓ (placas de pantalla RGB)   |
| `increase_lvgl_tick()`           | —               | ✓                            |
| `init_touch_controller()`        | —               | ✓                            |
| `touch_read_cb()`                | —               | ✓                            |
| `button_read_cb()`               | —               | ✓ (solo pibot)               |
| `encoder_read_cb()`              | —               | ✓ (solo pibot)               |
| `potentiometer_read_cb()`        | —               | ✓ (solo pibot)               |
| `control_event_t`                | —               | ✓                            |
| `control_events_init()`          | —               | ✓                            |
| Tarjeta SD (SPI, MUX compartido) | ✓               | Opcional (algunas placas)    |
| Aplicación de fábrica            | —               | ✓ (la mayoría de las placas) |
| Bootloader personalizado         | —               | ✓ (pibot, placas cam)        |
| `TFT_UI_SERVICE`                 | OFF (forzado)   | ON                           |
| `TFT_TOUCH_SERVICE`              | OFF (forzado)   | ON                           |
| `BUZZER_SERVICE`                 | OFF (forzado)   | Opcional                     |
| `WIFI_SERVICE`                   | ON              | Opcional                     |

El sistema de interfaz de usuario, la tarea de LVGL y la documentación del controlador de pantalla **no son aplicables** a esta placa. Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) y [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para esos sistemas.

---

## Sistema de compilación

### Selección de placa en CMake (`board_config.cmake`)

Cuando se pasa `FYSETC_WIFI_PRO=ON` a CMake:

- El destino queda fijado en `esp32`.
- `MEMORY_4_MB=ON` es **obligatorio**: cualquier otro tamaño de memoria provoca un error fatal de CMake.
- `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` y `BUZZER_SERVICE` se **fuerzan a OFF**.
- `SD_CARD_SERVICE` y `SD_SHARED_SERVICE` se **fuerzan a ON**.
- Todas las banderas de entrada de hardware (`HARDWARE_BUTTONS`, `HARDWARE_ENCODER`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) se fijan en OFF.
- Definiciones de compilación: `-DESP3D_HOSTNAME="FYSETC-WIFI-PRO"`, `-DESP3D_FALLBACK_MODE="1"`.

### Componente IDF (`components/bsp/CMakeLists.txt`)

El componente BSP tiene dependencias mínimas: sin controladores de pantalla, sin LVGL y sin bibliotecas táctiles:

```
Requires: esp_timer, esp3d_log, nvs_flash, driver
Sources:  board_init.c
```

### Variantes de compilación (`build_scripts/variants.py`)

Esta placa tiene **una variante de producción** y **ninguna variante de fábrica**:

| Nombre de la variante | Descripción                                                                   |
|-----------------------|---------------------------------------------------------------------------------|
| `4mb_wifi_generic`    | Puente WiFi completo: serie + WiFi + mDNS + SSDP + WebUI + WebDAV + SD + OTA |

```
Build output: build/fysetc_4mb_wifi_generic/
```

**Funciones activadas en `4mb_wifi_generic`:**

```
FYSETC_WIFI_PRO=ON    MEMORY_4_MB=ON       TARGET_FW_NONE=ON
SERIAL_SERVICE=ON     WIFI_SERVICE=ON
MDNS_SERVICE=ON       SSDP_SERVICE=ON      TIME_SERVICE=ON
WEB_SERVICES=ON       WEBUI_SERVER=ON      WEBDAV_SERVICES=ON
SD_CARD_SERVICE=ON    SD_SHARED_SERVICE=ON
UPDATE_SERVICE=ON
```

> **`TARGET_FW_NONE`** significa que el firmware no analiza las respuestas específicas de CNC (sin seguimiento de posición, sin máquina de estados del host de GCode). La placa actúa únicamente como un puente WiFi SD transparente con una WebUI. Consulte [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) para ver cuándo está activo un destino de firmware CNC.

### Compilación

```bash
# Using the board build script (from repo root):
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic

# With options:
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --clean
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --check

# Or directly via idf.py from repo root:
idf.py -DFYSETC_WIFI_PRO=ON -DMEMORY_4_MB=ON \
       -DTARGET_FW_NONE=ON -DWIFI_SERVICE=ON \
       -DWEBUI_SERVER=ON -DWEBDAV_SERVICES=ON \
       -DSD_CARD_SERVICE=ON -DSD_SHARED_SERVICE=ON \
       build

idf.py flash monitor
```

## Distribución de particiones

La memoria flash de 4 MB utiliza una tabla de particiones personalizada. El bootloader se amplía a 48 KB (la tabla de particiones comienza en el desplazamiento `0xC000`) para adaptarse al tamaño del bootloader de IDF 5.x:

| Nombre    | Tipo | SubTipo | Offset    | Tamaño  | Propósito                       |
|-----------|------|---------|-----------|---------|---------------------------------|
| nvs       | data | nvs     | 0x00D000  | 12 KB   | Ajustes de ESP3D (NVS)          |
| otadata   | data | ota     | 0x010000  | 8 KB    | Selección de slot OTA           |
| app0      | app  | ota_0   | 0x020000  | 3 MB    | Aplicación principal            |
| flashfs   | data | spiffs  | 0x320000  | 576 KB  | WebUI + archivos de configuración (SPIFFS) |

```
0x00000  ┌──────────────────────────────┐
         │  Bootloader  (48 KB)         │
0x0C000  ├──────────────────────────────┤
         │  Partition Table             │
0x0D000  ├──────────────────────────────┤
         │  nvs  (12 KB)                │
0x10000  ├──────────────────────────────┤
         │  otadata  (8 KB)             │
0x20000  ├──────────────────────────────┤
         │                              │
         │  app0 / ota_0  (3 MB)        │
         │                              │
0x320000 ├──────────────────────────────┤
         │  flashfs / SPIFFS  (576 KB)  │
0x400000 └──────────────────────────────┘
```

> **Importante:** `CONFIG_PARTITION_TABLE_OFFSET=0xC000` debe establecerse en sdkconfig. Ya viene preconfigurado en `sdkconfig.4mb.wifi` y se aplica automáticamente en una compilación nueva.

---

## Distribución de tareas de FreeRTOS

> **Sin tarea de LVGL.** Esta placa no ejecuta ninguna tarea de interfaz de usuario. Ambos núcleos quedan completamente disponibles para la red y el procesamiento de datos.

| Tarea                         | Pila     | Núcleo | Prioridad | Grupo de símbolos de configuración |
|-------------------------------|----------|------|----------|---------------------------|
| `networkTask`                 | 4 096 B  | 0    | 0        | `NETWORK_*`               |
| `esp3d_serial_rx_task`        | 4 096 B  | 0    | 10       | `UART_*`                  |
| `esp3d_socket_rx_task`        | 4 096 B  | 0    | 5        | `ESP3D_SOCKET_*`          |
| `esp3d_socket_client_rx`      | 8 192 B  | 0    | 5        | `ESP3D_SOCKET_CLIENT_*`   |
| `esp3d_rendering_rx_task`     | 4 096 B  | 1    | 5        | `ESP3D_RENDERING_*`       |
| `esp3d_gcode_host_task`       | 4 096 B  | 1    | 14       | `ESP3D_GCODE_HOST_*`      |
| `streamTask`                  | 8 192 B  | 1    | 0        | `STREAM_*`                |
| httpd (interno de IDF)        | 8 192 B  | cualquiera  | —        | `ESP3D_HTTP_STACK_SIZE`   |
| wifi_scan / server_scan       | 4 096 B  | cualquiera  | idle+1   | efímero, sin asignar a un núcleo       |

```mermaid
graph LR
    subgraph Core0["Núcleo 0: Red"]
        N["networkTask\npri=0, 4 KB"]
        U["serial_rx_task\npri=10, 4 KB"]
        S["socket_rx_task\npri=5, 4 KB"]
        SC["socket_client_rx\npri=5, 8 KB"]
    end
    subgraph Core1["Núcleo 1: Procesamiento de datos"]
        R["rendering_rx_task\npri=5, 4 KB"]
        G["gcode_host_task\npri=14, 4 KB"]
        ST["streamTask\npri=0, 8 KB"]
    end
    subgraph Unpinned["Sin asignar (efímero)"]
        W["wifi_scan\n4 KB, idle+1"]
        SS["server_scan\n4 KB, idle+1"]
    end
```

El tamaño del fragmento de stream escala con la PSRAM. Como esta placa no tiene PSRAM, `STREAM_CHUNK_SIZE` es de 1024 bytes (consulte `tasks_def.h`).

---

## Aspectos destacados de sdkconfig (`sdkconfig.4mb.wifi`)

| Ajuste                                 | Valor   | Justificación                                    |
|----------------------------------------|---------|--------------------------------------------------|
| `CONFIG_ESPTOOLPY_FLASHSIZE`           | 4MB     | Restricción de la placa                          |
| `CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240`  | y       | Frecuencia máxima de CPU para el rendimiento    |
| `CONFIG_PARTITION_TABLE_OFFSET`        | 0xC000  | Acomoda el bootloader de 48 KB                   |
| `CONFIG_SPIRAM` (not set)              | —       | Sin PSRAM en esta placa                          |
| `CONFIG_FATFS_LFN_STACK`               | y       | Nombres de archivo largos sin asignación en el heap |
| `CONFIG_FATFS_SECTOR_4096`             | y       | Tamaño de sector moderno de la tarjeta SD        |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN`         | 1024    | WebUI necesita cabeceras de solicitud grandes    |
| `CONFIG_HTTPD_WS_SUPPORT`              | y       | Compatibilidad con WebSocket en httpd            |
| `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM` | 5       | Búferes WiFi estáticos: reduce la fragmentación del heap |
| `CONFIG_ESP_WIFI_STATIC_TX_BUFFER`     | y       | Búferes TX estáticos                             |
| `CONFIG_SPI_MASTER_ISR_IN_IRAM`        | y       | El ISR SPI de la SD resiste la presión de la caché WiFi |
| `CONFIG_UART_ISR_IN_IRAM`              | y       | El ISR UART resiste los fallos de caché de flash |
| `CONFIG_COMPILER_CXX_EXCEPTIONS`       | y       | Necesario para capturar `std::bad_alloc`         |
| `CONFIG_ESP_GDBSTUB_ENABLED`           | y       | Compatibilidad con la depuración remota GDB      |

Para conocer las implicaciones de fragmentación del heap de los búferes WiFi estáticos, consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Configuración del servicio compartido de SD (`sd_def.h`)

La cabecera `sd_def.h` define la estructura `esp3dSdConfig` que utiliza `ESP3DSD::begin()`:

```c
esp3d_sd_config_t esp3dSdConfig = {
    .interface_type = ESP3D_SD_INTERFACE_SPI,
    .detect_pin     = GPIO_NUM_NC,   // no hardware card-detect pin
    .detect_value   = 0,
    .freq           = 20000000,      // 20 MHz SPI clock
    .spi = {
        .mosi_pin        = GPIO_NUM_15,
        .miso_pin        = GPIO_NUM_2,
        .clk_pin         = GPIO_NUM_14,
        .cs_pin          = GPIO_NUM_26,
        .host            = SPI2_HOST,
        .speed_divider   = 1,
        .max_transfer_sz = 4096,
        .allocation_size = 4096,
    }
};
```

La lógica de arbitraje compartido de la SD (detección de CS en `GPIO32`, control de alimentación en `GPIO27`, aislamiento de D1/D2 en `GPIO4`/`GPIO12`) la gestiona la capa SD Shared Service situada por encima del BSP. El BSP no llama directamente a ninguna función de arbitraje. Consulte [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) para conocer el protocolo completo de propiedad.

---

## Parámetros de memoria flash (`flash_params.json`)

```json
{
  "chip":       "esp32",
  "flash_mode": "dio",
  "flash_freq": "80m",
  "before":     "default_reset",
  "after":      "hard_reset"
}
```

Los utiliza `build_one.py` al invocar `esptool.py`. El modo DIO es obligatorio para este ESP32 clásico (no para el ESP32-S3, que utiliza QIO).

---

## Flujo de inicialización

```mermaid
flowchart TD
    A["app_main()\nmain/main.cpp"] --> B["ESP3DX::begin()"]
    B --> C["board_init()\nboards/fysetc_wifi_pro/components/bsp/board_init.c"]
    C --> D["esp3d_log: FYSETC WiFi Pro v1.0\nPlaca WiFi+SD sin pantalla"]
    D --> E["return ESP_OK"]
    E --> F["ESP3DSettings::begin()\nInicialización de NVS"]
    F --> G["ESP3DValues::begin()\nInicialización del sistema observable"]
    G --> H["ESP3DNetwork::begin()\nInicio de WiFi STA"]
    H --> I["Inicio de los servicios de red\nmDNS / SSDP / HTTP+WebUI / WebDAV / SD / OTA"]
    I --> J["ESP3DSerialClient::begin()\nUART0 para el enlace serie de CNC"]
```

La responsabilidad del BSP termina en el paso E. Todo lo posterior lo controla el núcleo de la aplicación (`ESP3DX`). Esto es intencional: una placa sin pantalla no tiene hardware de visualización que configurar, y todos los demás servicios (SD, UART, WiFi) se inicializan por sí mismos a partir de las estructuras de configuración definidas en los archivos de cabecera del BSP.

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Protocolo de arbitraje del bus SD entre ESP32 y el MCU de CNC |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilidad de funciones, modelo de uso del transporte WiFi/CNC |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matriz completa de hardware/conectividad/servicios x SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentación del heap, presupuesto de RAM de WiFi, estrategia de búfer estático |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Cómo añadir o modificar los BSP de las placas |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte y sistema de estado de conexión |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Host de GCode (no activo en el modo TARGET_FW_NONE) |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Arquitectura del controlador de pantalla (no aplicable a esta placa) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema de pantallas de la interfaz de usuario (no aplicable a esta placa) |
