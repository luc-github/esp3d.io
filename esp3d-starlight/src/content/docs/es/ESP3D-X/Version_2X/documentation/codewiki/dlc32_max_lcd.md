---
title: "DLC32 MAX LCD — Paquete de soporte de placa"
---

# DLC32 MAX LCD — Paquete de soporte de placa

El BSP del **DLC32 MAX LCD** está dirigido a un mando CNC compacto basado en ESP32 que combina un ESP32-WROOM-32U-N8 de 8 MB con una pantalla SPI táctil capacitiva de 3.5″ 320 × 480 (vertical) (controlador ST7796). La placa es la MKS ESP-TFT35 V4.1 con un panel TS35; los ajustes de la pantalla se confirmaron en hardware el 2026-09-30. Es una placa solo de pantalla y táctil: no hay tarjeta SD, ni codificador rotatorio, ni potenciómetro, ni zumbador habilitados de forma predeterminada. Toda la entrada del usuario se realiza mediante la pantalla táctil.

El BSP se encuentra en `boards/dlc32_max_lcd/` y es uno de los hermanos de la familia de placas documentadas junto con el [BSP pibot\_pendant\_v1\_0](pibot_pendant_v1_0.md) y las [placas de pantalla esp32s3](esp32s3_8048s043c.md). Se integra con los [controladores de periféricos de hardware](Hardware_Peripheral_Drivers.md) compartidos, la [plataforma principal](Core_Platform_and_Infrastructure.md) y el [marco de interfaz de usuario](UI_Framework_and_Screens.md).

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#1-descripción-general-de-la-arquitectura)
2. [Especificación de hardware](#2-especificación-de-hardware)
3. [Estructura de los componentes del BSP](#3-estructura-de-componentes-del-bsp)
4. [Secuencia de inicialización de la placa](#4-secuencia-de-inicialización-de-la-placa)
5. [Subsistema de pantalla](#5-subsistema-de-pantalla)
6. [Subsistema táctil](#6-subsistema-táctil)
7. [Eventos de control](#7-eventos-de-control)
8. [Organización de las tareas de FreeRTOS](#8-organización-de-tareas-de-freertos)
9. [Organización de las particiones de memoria flash](#9-distribución-de-la-partición-flash)
10. [Sistema de compilación](#10-sistema-de-compilación)
11. [Variantes de firmware](#11-variantes-de-firmware)
12. [Variantes de sdkconfig](#12-variantes-de-sdkconfig)
13. [Diferencias clave con otras placas](#13-diferencias-clave-con-otras-placas)

---

## 1. Descripción general de la arquitectura

```mermaid
graph TD
    subgraph BSP["BSP - boards/dlc32_max_lcd/"]
        BC[board_config.h\nConstantes de pines y de temporización]
        BI[board_init.c\nInicialización de hardware]
        CT[control_types.h/.c\nEventos personalizados de LVGL]
        CE[control_event.h\ncontrol_event_t]
        LVGL_CONF[lv_conf.h\nConfiguración de compilación de LVGL]
        TASKS[tasks_def.h\nTamaños y prioridades de tareas]
        DEFS[disp_st7796_spi_def.h\ntouch_ft6336u_def.h\nserial_def.h ...\nInstancias de controladores]
    end

    subgraph HW_DRIVERS["Controladores de periféricos de hardware"]
        ST7796[disp_st7796_spi\nControlador de pantalla SPI]
        FT6336[touch_ft6336u\nControlador táctil I2C]
        BL[disp_backlight\nRetroiluminación GPIO]
        I2C[bus_i2c\nBus I2C compartido]
    end

    subgraph CORE["Plataforma principal"]
        ACT[activity_manager\nGestión de despertar / inactividad]
        SNAP[esp3d_snapshot\nCaptura de pantalla]
        LOG[esp3d_log]
    end

    subgraph UI["Framework de interfaz de usuario (Core 1)"]
        LVGL[LVGL]
        UIMan[UIManager / ESP3DXUi]
        SCREENS[Pantallas]
    end

    BI --> BC
    BI --> ST7796
    BI --> FT6336
    BI --> BL
    BI --> I2C
    BI --> ACT
    BI --> LVGL
    BI --> CT
    FT6336 --> I2C
    LVGL --> UIMan --> SCREENS
    BI --> SNAP
    BI --> LOG
```

El BSP es la única capa específica de la placa. Todo lo que está por encima (UIManager, pantallas, host GCode, transportes de comunicación) es compartido por todas las placas. `board_init()` es el único punto de entrada, llamado por `ESP3DX::begin()` antes de que se inicie la tarea de la UI.

---

## 2. Especificación de hardware

| Componente | Detalle |
|---|---|
| **SoC** | ESP32-WROOM-32U-N8 (Xtensa LX6 de doble núcleo, 240 MHz) |
| **Memoria flash** | 8 MB (sin PSRAM) |
| **Pantalla** | 3.5″ 320 × 480 SPI TFT, en modo vertical fijo — ST7796 |
| **Táctil** | Controlador capacitivo FT6336U, I2C |
| **Retroiluminación** | GPIO 5, activo en bajo (invertido), atenuación PWM |
| **Serie CNC** | UART2 (hardware) |
| **Entradas físicas** | 1 botón físico (GPIO 35); 3 botones virtuales mediante la interfaz táctil |
| **Tarjeta SD** | Ninguna (deshabilitada en la configuración de la placa) |
| **Zumbador** | Huella para GPIO 22 — deshabilitado de forma predeterminada |
| **Codificador** | No instalado |
| **Potenciómetro** | No instalado |

### Asignación de pines GPIO

| Función | GPIO | Notas |
|---|---|---|
| LCD MOSI (SDA) | 23 | SPI3_HOST |
| LCD MISO (SDO) | 19 | SPI3_HOST |
| LCD SCLK | 18 | SPI3_HOST |
| LCD CS | 25 | |
| LCD DC/RS | 33 | |
| LCD RST | 27 | |
| Retroiluminación | 5 | Activo en bajo (invertido), PWM LEDC de 5 kHz |
| Touch SDA | 0 | I2C0 |
| Touch SCL | 4 | I2C0 |
| Touch INT | 21 | |
| Touch RST | 14 | |
| UART2 RX | 16 | Entrada serie CNC |
| UART2 TX | 17 | Salida serie CNC |
| Botón físico | 35 | Solo entrada, sin pull-up |
| Zumbador | 22 | Reserva de GPIO, no habilitado |

---

## 3. Estructura de componentes del BSP

```
boards/dlc32_max_lcd/
├── board_config.cmake          # CMake board selection & capabilities
├── partitions_8mb.csv          # Custom partition table (dual OTA, no factory)
├── flash_params.json           # Flash parameters for esptool
├── README.md                   # Quick-start reference
├── sdkconfig.8mb.wifi          # SDK defaults — WiFi transport
├── sdkconfig.8mb.bt            # SDK defaults — BT Serial + BLE
├── sdkconfig.8mb.bt_serial     # SDK defaults — BT Serial only
├── sdkconfig.8mb.bt_ble        # SDK defaults — BLE only
├── sdkconfig.8mb.serial        # SDK defaults — Serial only
├── build_scripts/
│   ├── build_one.py            # Build a single named variant
│   ├── common.py               # Build helpers (build_variant, check_variant, ...)
│   └── variants.py             # All 12 variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── board_config.h          # All pin/timing constants
        ├── board_init.h/.c         # board_init() and LVGL callbacks
        ├── control_event.h         # control_event_t struct
        ├── control_types.h/.c      # control_family_t + custom LVGL events
        ├── tasks_def.h             # FreeRTOS task sizes and priorities
        ├── lv_conf.h               # Board-level LVGL configuration
        ├── disp_st7796_spi_def.h   # ST7796 driver instance config
        ├── disp_backlight_def.h    # Backlight config instance
        ├── touch_ft6336u_def.h     # FT6336U driver instance config
        ├── serial_def.h            # UART2 config instance
        ├── bt_serial_def.h         # BT Serial config instance
        └── bt_ble_def.h            # BLE config instance
```

Los archivos `*_def.h` contienen estructuras de configuración de controlador `const` instanciadas directamente a partir de las constantes de `board_config.h`. Este patrón evita la configuración dinámica y mantiene todas las constantes de hardware en un único lugar.

---

## 4. Secuencia de inicialización de la placa

`board_init()` se ejecuta una sola vez en el Core 0 antes de que se cree la tarea de LVGL. Inicializa el hardware en un orden estricto de dependencias.

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant BI  as board_init()
    participant ACT as activity_manager
    participant BL  as disp_backlight
    participant ST  as st7796_spi
    participant FT  as touch_ft6336u (I2C)
    participant LV  as LVGL
    participant CT  as control_events

    App->>BI: board_init()
    BI->>ACT: activity_manager_init()
    Note over ACT: Comienza el seguimiento de inactividad/despertar

    alt ESP3D_DISPLAY_FEATURE
        alt ESP3D_BRIGHTNESS_CONTROL_FEATURE
            BI->>BL: backlight_configure() y después backlight_set(0)
            Note over BL: Retroiluminación apagada durante la inicialización
        end

        BI->>ST: st7796_spi_configure()
        Note over ST: SPI3 @ 20 MHz, 320x480 vertical
        BI->>ST: esp_lcd_panel_mirror(panel, true, false)
        Note over ST: solo espejo-X (específico de la placa)

        alt ESP3D_TOUCH_FEATURE
            BI->>FT: bus_i2c_init() y luego touch_ft6336u_configure()
            Note over FT: I2C0 @ 400 kHz, dir 0x38
        end

        BI->>LV: lv_init() y luego lv_display_create(320,480)
        LV-->>BI: lvgl_display
        BI->>LV: asignar el búfer de dibujo DMA (único, 8 líneas)
        BI->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
        BI->>LV: esp_timer_start_periodic (tick de LVGL, 20 ms)
        BI->>ST: registrar on_color_trans_done para notify_lvgl_flush_ready
        alt ESP3D_TOUCH_FEATURE
            BI->>LV: lv_indev_create(POINTER) con touch_read_cb
            Note over LV: Período de sondeo táctil: 10 ms
        end
        BI->>CT: control_events_init()
        Note over CT: Registra códigos de eventos LVGL personalizados
    end

    BI-->>App: ESP_OK
```

### Comportamiento ante fallos

Cada paso devuelve `ESP_OK` o registra un error y retorna inmediatamente. Si algún paso falla, la aplicación no llegará a la tarea de la interfaz; el fallo es visible en el registro serie antes de que la pantalla esté activa.

---

## 5. Subsistema de pantalla

### Configuración del controlador

| Parámetro | Valor |
|---|---|
| Controlador | ST7796 (modo SPI) |
| Host SPI | SPI3_HOST |
| Velocidad de reloj | 20 MHz (40 MHz produce una pantalla negra uniforme con la retroiluminación encendida y sin ningún error en los registros; 10 MHz también funciona) |
| Resolución | 320 × 480 px (vertical) |
| Profundidad de color | RGB565 de 16 bits |
| Intercambio de bytes | Activado (`DISPLAY_SWAP_COLOR_FLAG = 1`) |
| Orientación | Vertical (`DISPLAY_ORIENTATION = 0`), fija: `DYNAMIC_ROTATION_FEATURE` OFF, `DEFAULT_ORIENTATION` `PORTRAIT`, `FIXED_UI` OFF |
| Espejo | Solo Mirror-X, aplicado en `board_init()` con `esp_lcd_panel_mirror(st7796_spi_get_panel_handle(), true, false)` |
| Inversión de color | Activada (`DISPLAY_INVERT_FLAG = 1`) |
| Control de retroiluminación | GPIO 5, activo en bajo, PWM (`BACKLIGHT_PWM_ENABLED_FLAG = 1`, 5 kHz, 8 bits, temporizador LEDC 0 / canal 0) |

El enum de orientación del controlador ST7796 compartido tiene cuatro combinaciones y no puede expresar solo el espejo en X, por lo que `DISPLAY_ORIENTATION` se mantiene en vertical simple y la placa aplica el espejo por sí misma, como `esp32_3248s035c`. La interfaz usa el conjunto de recursos `res_480_320`, cuyo diseño está pensado para la orientación vertical (consulte [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)).

> **Pantalla negra en una placa SPI nueva:** con la retroiluminación encendida y sin ningún error, pruebe primero una frecuencia SPI baja (10 MHz); en esta placa el síntoma parecía un controlador equivocado o un cableado incorrecto, y era la frecuencia SPI.

### Estrategia de búfer de LVGL

```mermaid
graph LR
    LVGL["LVGL\n(Núcleo 1)"] -->|"renderizado parcial\n(8 líneas x 320 px = 5120 B)"| BUF["búfer DMA\n(MALLOC_CAP_DMA)"]
    BUF -->|SPI DMA| ST7796["ST7796\npanel"]
    ST7796 -->|"on_color_trans_done\nISR"| READY["notify_lvgl_flush_ready()\n→ lv_display_flush_ready()"]
    READY --> LVGL
```

La placa utiliza un búfer de renderizado parcial **único** (8 líneas de barrido de 320 px, 5 120 bytes). El doble búfer está desactivado explícitamente (`DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0`) para conservar memoria heap en el ESP32 sin PSRAM. El callback `notify_lvgl_flush_ready` se dispara desde la ISR de finalización de la DMA SPI y libera LVGL para iniciar el siguiente ciclo de renderizado.

### Integración de instantáneas

Cuando `ESP3D_SNAPSHOT_FEATURE` está habilitado, `lvgl_flush_cb` intercepta cada transferencia DMA y envía los datos de píxeles sin procesar a un archivo antes de reenviarlos al panel, lo que permite hacer capturas de pantalla completas sin un búfer de fotogramas separado.

---

## 6. Subsistema táctil

### Configuración del controlador

| Parámetro | Valor |
|---|---|
| Controlador | FT6336U |
| Interfaz | I2C0 |
| Dirección I2C | `0x38` |
| Velocidad I2C | 400 kHz |
| SDA / SCL | GPIO 0 / GPIO 4 |
| INT | GPIO 21 |
| RST | GPIO 14 |
| Intercambio XY | No |
| Espejo X/Y | No |
| Periodo de sondeo | 10 ms |

### Consumo táctil para el despertar

El `touch_read_cb` implementa un patrón de **toque consumido para el despertar** para evitar que la primera pulsación tras la inactividad de la pantalla active accidentalmente una acción de la interfaz web:

```mermaid
stateDiagram-v2
    [*] --> IDLE: pantalla inactiva / toque liberado
    IDLE --> FIRST_PRESS: toque pulsado
    FIRST_PRESS --> WAKEUP_CONSUMED: activity_process_event() devuelve false\n(la pantalla estaba en suspensión)
    FIRST_PRESS --> NORMAL_PRESS: activity_process_event() devuelve true\n(la pantalla ya estaba activa)
    WAKEUP_CONSUMED --> IDLE: toque liberado (ignorado)
    NORMAL_PRESS --> IDLE: toque liberado\n(activity_process_event notificado)
    NORMAL_PRESS --> NORMAL_PRESS: toque mantenido
    WAKEUP_CONSUMED --> WAKEUP_CONSUMED: toque mantenido (se envió state=RELEASED a LVGL)
```

`activity_process_event()` es llamado por el componente [Activity Manager](Core_Platform_and_Infrastructure.md), que controla el temporizador de pantalla y el ciclo de vida de atenuado/despertar.

---

## 7. Eventos de control

### `control_event_t`

Todos los eventos de entrada de hardware de esta placa pasan por una estructura unificada:

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle
    uint32_t         btn_id;         // Button / control index
    lv_indev_type_t  type;           // LV_INDEV_TYPE_POINTER, etc.
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS / TOUCH / ...
    int32_t          steps;          // Encoder steps (unused on this board)
    uint32_t         press_duration; // Press duration in milliseconds
} control_event_t;
```

### Enumeración `control_family_t`

| Valor | Significado | Usado en esta placa |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | Botones físicos | ✓ (GPIO 35 + 2 virtuales) |
| `CONTROL_FAMILY_SWITCH` | Interruptor de 4 posiciones | ✗ |
| `CONTROL_FAMILY_TOUCH` | Pantalla táctil | ✓ (entrada principal) |
| `CONTROL_FAMILY_ENCODER` | Codificador rotatorio | ✗ |
| `CONTROL_FAMILY_POTENTIOMETER` | Potenciómetro analógico | ✗ |

### Eventos personalizados de LVGL

`control_events_init()` registra tres códigos de evento personalizados después de `lv_init()`:

| Código de evento | Disparador |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Interruptor posicional pulsado (no instalado) |
| `LV_EVENT_SWITCH_RELEASED` | Interruptor posicional liberado (no instalado) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Valor analógico cambiado (no instalado) |

Estas ranuras se declaran para la compatibilidad con la interfaz BSP. No generan eventos de hardware en esta placa, pero son necesarias para que el código de interfaz compartido se compile sin guardias `#ifdef`. Consulte [Arquitectura del sistema de entrada](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) para ver cómo las pantallas consumen los eventos de control.

---

## 8. Organización de tareas de FreeRTOS

```mermaid
graph LR
    subgraph CORE0["Núcleo 0"]
        NET["tftNetwork\nprio 0 / 4 KB"]
        UART["esp3d_serial_rx_task\nprio 10 / 4 KB"]
        SOCK["esp3d_socket_*\nprio 5 / 4-8 KB"]
    end
    subgraph CORE1["Núcleo 1"]
        UI["tftUI (LVGL)\nprio 15 / 12 KB"]
        STREAM["tftStream\nprio 0 / 8 KB"]
        GCODE["esp3d_gcode_host_task\nprio 14 / 4 KB"]
        RENDER["esp3d_rendering_rx_task\nprio 5 / 4 KB"]
    end
    subgraph TIMERS["esp_timer (cualquier núcleo)"]
        TICK["lvgl_tick\n20 ms period"]
    end
```

| Tarea | Núcleo | Prioridad | Pila |
|---|---|---|---|
| Red (`tftNetwork`) | 0 | 0 | 4 096 B |
| Serie RX | 0 | 10 | 4 096 B |
| Cliente de socket RX | 0 | 5 | 8 192 B |
| Servidor de socket RX | 0 | 5 | 4 096 B |
| Interfaz LVGL (`tftUI`) | 1 | 15 | 12 288 B |
| Host GCode | 1 | 14 | 4 096 B |
| Renderizado RX | 1 | 5 | 4 096 B |
| Stream (`tftStream`) | 1 | 0 | 8 192 B |

> **Importante:** LVGL se ejecuta exclusivamente en el núcleo 1 con la prioridad más alta. Todas las llamadas `lv_obj_*` deben originarse en la tarea de la interfaz (o bajo `lvgl_api_lock`). Consulte la documentación de [Screens Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para ver los patrones seguros.

No hay PSRAM instalada; `STREAM_CHUNK_SIZE` se reduce a 1 024 B (la rama `< 2 MB` en `tasks_def.h`).

---

## 9. Distribución de la partición flash

La tabla de particiones es personalizada, con la propia tabla reubicada en `0xC000` (frente al `0x8000` estándar) para alojar un área de bootloader más grande (~44 KB frente a los 32 KB estándar).

```
Address    Name          Type   SubType   Size        Notes
─────────────────────────────────────────────────────────────
0x01000    [bootloader]  —      —         ~44 KB      Standard ESP32 bootloader
0x0C000    [pt table]   —      —         —           Partition table (custom offset)
0x0D000    nvs           data   nvs       12 KB       NVS key-value store
0x10000    otadata       data   ota        8 KB       OTA selection metadata
0x20000    app0          app    ota_0      3.1 MB     Active firmware slot
0x340000   app1          app    ota_1      3.1 MB     OTA update slot
0x660000   ui_resources  data   0x42       212 KB     LVGL icon/font/theme assets
0x695000   flashfs       data   spiffs     1.42 MB    LittleFS user filesystem
```

> **Sin partición de fábrica** — no hay tarjeta SD y, por lo tanto, no existe ningún mecanismo de recuperación para un firmware inutilizado. El OTA dual (`app0` / `app1`) es la única vía de recuperación. Grabe el firmware inicial con el comando completo de esptool; las actualizaciones posteriores se realizan mediante el mecanismo OTA.

La partición `ui_resources` está gestionada por el [pipeline de compilación de UI Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). La partición `flashfs` almacena la configuración del usuario, las macros y los paquetes de idiomas.

---

## 10. Sistema de compilación

```mermaid
flowchart TD
    BOM["build_one.py\nmain()"] -->|"validates variant name\nfrom VARIANTS dict"| BV["common.py\nbuild_variant()"]
    BV -->|"indicador --clean"| CLEAN["clean_build_dir()\nclean installer_dir()"]
    BV -->|compilación normal| PREP["prepare_build_dir()\n(IDF_TARGET marker check)"]
    PREP --> GEN["generate_resources()\ngenerate_resources.py\n--variant  --resolution res_480_320\n--partition-csv partitions_8mb.csv\n--build-name"]
    GEN -->|"binario de la variante + encabezado de desplazamientos"| BUILD["run_cmake_build()\nidf.py -B build_dir ...cmake_args... build"]
    BUILD --> SIZE["_show_size_report()\nidf.py size"]
    SIZE --> COPY["_copy_ui_resources_bin()\ninstaller/<variant>/"]
    COPY --> KIT["_package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/"]
    KIT --> MAP["generate_flash_map()\nflash_mgr.py --generate"]
```

### Funciones clave de `common.py`

| Función | Propósito |
|---|---|
| `build_variant(config)` | Pipeline de compilación completo: clean → resources → cmake → informe de tamaño → copia del instalador |
| `check_variant(config)` | Solo `reconfigure` de CMake: valida las opciones sin compilar |
| `generate_resources(cmake_args, build_dir)` | Deriva la cadena `--variant` a partir de las opciones de cmake y llama a `generate_resources.py` |
| `resource_variant_string(cmake_args)` | Asocia las opciones de cmake → cadena `{mem}mb_{transport}_{fw}` (p. ej. `8mb_wifi_fluidnc`) |
| `build_config_name(cmake_args)` | Deriva el nombre de la configuración (sin sufijo de log); también se pasa a `generate_resources.py` como `--build-name`, de modo que un binario de recursos encaja con la variante con o sin logs |
| `installer_config_name(cmake_args, build_dir)` | Nombre del directorio del instalador tal como lo calcula CMake (`cmake/build_config_name.cmake`, que añade el nivel de log `_LOG_<LEVEL>`), leído de `<build_dir>/build_config_name.txt`; antes de cualquier configuración recurre a `build_config_name()` |
| `prepare_build_dir(build_dir)` | Escribe el marcador `.idf_target`; vacía el directorio de compilación si el destino ha cambiado |
| `installer_dir_for(config)` | Devuelve la ruta `installer/<installer_config_name>/` cuando `cwd == REPO_ROOT` |

### Invocación

```bash
# From the board build-scripts directory:
cd boards/dlc32_max_lcd/build_scripts

# Build a single variant
python build_one.py 8mb_wifi_fluidnc

# Build and clean first
python build_one.py 8mb_bt_grblhal --clean

# Validate cmake flags only (no compile)
python build_one.py 8mb_serial_grbl --check

# List available variants (no args)
python build_one.py
```

Para compilar todas las variantes a la vez, use `tools/build_scripts/build_mgr.py` a nivel de repositorio, que recorre las placas y llama a `build_one.py` por cada variante.

---

## 11. Variantes de firmware

Todas las variantes requieren `MEMORY_8_MB=ON`. La placa lo impone en `board_config.cmake`: cualquier otro ajuste de memoria produce un `FATAL_ERROR`.

WiFi y Bluetooth son mutuamente excluyentes (no hay PSRAM; las dos pilas no pueden coexistir). `cmake/sanity_check.cmake` lo impone en el momento de la configuración.

```mermaid
graph TD
    ROOT["DLC32_MAX_LCD\nMEMORY_8_MB"] --> FLUIDNC["FluidNC"]
    ROOT --> GRBLHAL["grblHAL"]
    ROOT --> GRBL["grbl"]
    ROOT --> MARLIN["Marlin (trabajo previo)"]

    FLUIDNC --> FW["8mb_wifi_fluidnc\nWiFi + Socket client + MDNS + Lua"]
    FLUIDNC --> FB["8mb_bt_fluidnc\nBT serie + BLE"]
    FLUIDNC --> FBS["8mb_bt_serial_fluidnc\nSolo BT serie"]
    FLUIDNC --> FBLE["8mb_bt_ble_fluidnc\nSolo BLE"]
    FLUIDNC --> FS["8mb_serial_fluidnc\nSolo UART2"]

    GRBLHAL --> GW["8mb_wifi_grblhal\nWiFi + Socket client + MDNS"]
    GRBLHAL --> GB["8mb_bt_grblhal\nBT serie + BLE"]
    GRBLHAL --> GBS["8mb_bt_serial_grblhal\nSolo serie BT"]
    GRBLHAL --> GBLE["8mb_bt_ble_grblhal\nSolo BLE"]
    GRBLHAL --> GS["8mb_serial_grblhal\nSolo UART2"]

    GRBL --> GRBLSERIAL["8mb_serial_grbl\nSolo UART2"]
    MARLIN --> MS["8mb_serial_marlin\nSolo UART2"]
```

### Matriz de características por variante

| Variante | FW | Radio | UART2 | Cliente de socket | MDNS | Lua |
|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | FluidNC | WiFi | ✓ | ✓ | ✓ | ✓ |
| `8mb_bt_fluidnc` | FluidNC | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_fluidnc` | FluidNC | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_fluidnc` | FluidNC | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_fluidnc` | FluidNC | Ninguno | ✓ | ✗ | ✗ | ✗ |
| `8mb_wifi_grblhal` | grblHAL | WiFi | ✓ | ✓ | ✓ | ✗ |
| `8mb_bt_grblhal` | grblHAL | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_grblhal` | grblHAL | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_grblhal` | grblHAL | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grblhal` | grblHAL | Ninguno | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grbl` | grbl | Ninguno | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_marlin` | Marlin | Ninguno | ✓ | ✗ | ✗ | ✗ |

`8mb_serial_marlin` (`TARGET_FW_MARLIN=ON`, `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`) es el objetivo de compilación de la base para impresora 3D / Marlin añadida en a14 (consulte [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) y [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)).

> **Sin variantes de fábrica.** `FACTORY_VARIANTS = {}` en `variants.py`. La placa no tiene tarjeta SD, por lo que la recuperación de la app de fábrica no está implementada.

---

## 12. Variantes de sdkconfig

Cinco archivos de valores predeterminados de sdkconfig cubren las cinco combinaciones de radio. El sistema de compilación selecciona el apropiado en `board_config.cmake` en función de las banderas `BT_SERVICE` / `WIFI_SERVICE` activas. El archivo se aplica solo en la **primera** configuración (cuando no existe un archivo `sdkconfig` en el directorio de compilación); las configuraciones posteriores conservan cualquier cambio realizado con `menuconfig`.

| Archivo | Se aplica cuando |
|---|---|
| `sdkconfig.8mb.wifi` | `WIFI_SERVICE=ON` |
| `sdkconfig.8mb.bt` | `BT_SERVICE=ON` con `BT_SERIAL_SERVICE` y `BT_BLE_SERVICE` activadas |
| `sdkconfig.8mb.bt_serial` | `BT_SERVICE=ON`, `BT_SERIAL_SERVICE=ON`, `BT_BLE_SERVICE=OFF` |
| `sdkconfig.8mb.bt_ble` | `BT_SERVICE=ON`, `BT_BLE_SERVICE=ON`, `BT_SERIAL_SERVICE=OFF` |
| `sdkconfig.8mb.serial` | Ni WiFi ni BT activo |

Todos los sdkconfig comparten estos ajustes clave:

| Ajuste | Valor |
|---|---|
| `IDF_TARGET` | `esp32` |
| `CONFIG_ESPTOOLPY_FLASHSIZE` | `8MB` |
| `CONFIG_ESPTOOLPY_FLASHFREQ` | `80m` |
| `CONFIG_ESPTOOLPY_FLASHMODE` | `dio` |
| `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` | `boards/dlc32_max_lcd/partitions_8mb.csv` |
| `CONFIG_PARTITION_TABLE_OFFSET` | `0xC000` |
| `CONFIG_COMPILER_OPTIMIZATION_SIZE` | `y` |

---

## 13. Diferencias clave con otras placas

| Característica | DLC32 MAX LCD | PiBot Pendant v1.0 | ESP32-3248S035C |
|---|---|---|---|
| SoC | ESP32 (Xtensa) | ESP32 (Xtensa) | ESP32 |
| Memoria flash | 8 MB (sin PSRAM) | 4 MB u 8 MB (sin PSRAM) | 4 MB |
| Pantalla | 320×480 SPI ST7796, vertical | 240×320 SPI ILI9341 | 320×480 SPI ST7796, vertical |
| Táctil | FT6336U (capacitivo) | FT6336U (capacitivo) | GT911 (capacitivo) |
| Botones físicos | 1 | 3 | ✗ (solo táctil) |
| Codificador | ✗ | ✓ | ✗ |
| Potenciómetro | ✗ | ✓ | ✗ |
| Tarjeta SD | ✗ | ✓ | ✓ |
| App de fábrica | ✗ | ✓ | ✓ |
| Zumbador | ✗ (solo huella) | ✓ | ✗ |
| Coexistencia de BT y WiFi | ✗ | ✗ (sin PSRAM) | ✗ |
| Modo de reserva WiFi | Solo STA (sin AP) | STA con reserva AP | STA con reserva AP |
| Nombre de host | `DLC32-MAX-LCD` | `ESP3D-TFT` | específico de la placa |
| Búfer LVGL | Único / 8 líneas | Único / configurable | Único / configurable |

### Comportamiento de reserva WiFi

Esta placa establece `ESP3D_FALLBACK_MODE="1"` (permanecer en `wifi_sta` si la conexión falla) en lugar de la reserva AP predeterminada. Esto significa que una conexión WiFi fallida mantiene el mando en modo STA, y el usuario se reconecta manualmente mediante la [pantalla de estado de la conexión](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Documentación relacionada

- [Hardware — PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
- [Arquitectura de los controladores de pantalla](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Arquitectura de las pantallas](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [Flujo de transición de pantalla](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
- [Sistema de entrada](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
- [Gestión de conexiones](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [Desarrollo de recursos de la interfaz de usuario](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Guía de recursos de la interfaz de usuario](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Restricciones de memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Matriz de recursos por característica](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [Guía de esp3d\_log](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
