---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_main

Punto de entrada y lógica de orquestación de la aplicación de recuperación de fábrica para la placa **ESP32S3-ZX3D50CE02S-USRC-4832** (480×320, ST7796 mediante Intel 8080). Este módulo implementa el menú completo de recuperación: puesta en marcha del hardware, restauración de la copia de seguridad OTA, menú con navegación táctil, grabación del firmware desde la tarjeta SD, grabación de los recursos de la interfaz y captura opcional de instantáneas de la pantalla.

---

## Tabla de contenidos

1. [Rol y alcance del módulo](#1-rol-y-alcance-del-módulo)
2. [Contexto de la placa](#2-contexto-de-la-placa)
3. [Descripción general de la arquitectura](#3-descripción-general-de-la-arquitectura)
4. [Descomposición del módulo](#4-descomposición-del-módulo)
5. [Secuencia de inicialización del hardware](#5-secuencia-de-inicialización-de-hardware)
6. [Mecanismo de restauración de la copia de seguridad OTA](#6-mecanismo-de-restauración-de-copia-de-seguridad-ota)
7. [Sistema de menús](#7-sistema-de-menús)
8. [Operaciones de grabación](#8-operaciones-de-grabación)
9. [Diseño de la pantalla](#9-diseño-de-la-pantalla)
10. [Sistema de botones virtuales y táctil](#10-sistema-de-botones-virtuales-y-táctil)
11. [Sistema de instantáneas](#11-sistema-de-instantáneas)
12. [Sistema de registro](#12-sistema-de-registro)
13. [Constantes y configuración clave](#13-constantes-y-configuración-clave)
14. [Flujo de datos](#14-flujo-de-datos)
15. [Módulos relacionados](#15-módulos-relacionados)

---

## 1. Rol y alcance del módulo

Este módulo es el **orquestador de más alto nivel** de la aplicación de recuperación de fábrica para la placa ZX3D50CE02S-USRC-4832. Se ejecuta desde la partición OTA `factory` del ESP32-S3 y se accede a él exclusivamente mediante el comando por software `[ESP444]FACTORY` emitido por el firmware del mando principal, **no** mediante un botón físico mantenido pulsado al arrancar (la placa no tiene botones físicos).

**Lo que este módulo gestiona:**

| Responsabilidad | Función |
|---|---|
| Punto de entrada de la aplicación | `app_main()` |
| Orquestación de la inicialización del hardware | Inicialización ordenada de pantalla → retroiluminación → gfx → botones → codificador → táctil → zumbador |
| Restauración de la copia de seguridad OTA | `restore_otadata_from_backup()` |
| Renderizado y navegación del menú | `draw_menu()`, `menu_move()`, `menu_select()` |
| Cambio de partición de arranque | `boot_partition()`, `action_boot_partition()` |
| Grabación OTA del firmware desde SD | `action_sd_update()` |
| Grabación de los recursos de la interfaz desde SD | `action_sd_update_res()` |
| Distribución de entradas (táctil + físico) | `dispatch_button()`, `touch_hint_hit_test()` |
| Renderizado de progreso y resultado | `draw_progress()`, `draw_result()` |
| Instantánea de la pantalla (opcional) | `snapshot_take()`, `snapshot_check()` |

**Lo que este módulo NO gestiona** (delegado a los módulos hermanos):

- Controlador de pantalla sin procesar y primitivas de dibujo a nivel de píxel → ver [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)
- Controladores de botones, codificador, táctil y zumbador → ver [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)
- Montaje/desmontaje de la tarjeta SD → ver [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)
- Herramientas de grabación y despliegue de fábrica → ver [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)

---

## 2. Contexto de la placa

| Propiedad | Valor |
|---|---|
| SoC | ESP32-S3 |
| ID de la placa | ESP32S3-ZX3D50CE02S-USRC-4832 |
| Pantalla | 480×320, controlador ST7796 mediante bus paralelo Intel 8080 (I80) |
| Controlador de pantalla | `st7796_i80` (ver [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) |
| Controlador táctil | Capacitivo (comparte el GPIO de RESET con la pantalla) |
| Botones físicos | **Ninguno** — todos `GPIO_NUM_NC` |
| Codificador físico | **Ninguno** — `GPIO_NUM_NC` |
| Zumbador | **Ninguno** — `GPIO_NUM_NC` |
| Expansor de E/S | **Ninguno** (a diferencia de esp32s3\_hmi43v3, que usa TCA9554) |
| Retroiluminación | GPIO simple activo en alto (`TFT_LED`) |
| Bootloader personalizado | **Ninguno** — no existe ningún mecanismo físico de activación |
| Vía de entrada a fábrica | Solo software: comando `[ESP444]FACTORY` del firmware principal |

La ausencia de entradas físicas es la principal diferencia de diseño respecto a placas como `pibot_pendant_v1_0` o `esp32s3_hmi43v3`. Toda la interacción del usuario se produce a través de los **indicadores de botones virtuales** que se dibujan en la parte inferior de la pantalla táctil.

---

## 3. Descripción general de la arquitectura

```mermaid
graph TB
    subgraph "Firmware principal (aplicación de mando)"
        ESP444["[ESP444]comando FACTORY"]
    end

    subgraph "Partición de recuperación de fábrica"
        AppMain["app_main()\nmain.c"]
    end

    subgraph "Puesta en marcha del hardware"
        DisplayInit["st7796_i80_init()\n(también reinicia la pantalla táctil)"]
        BacklightGPIO["gpio_config / gpio_set_level\n(TFT_LED, activo en nivel alto)"]
        GFXInit["gfx_init()"]
        InputInit["buttons_init() / encoder_init()\ntouch_init() / buzzer_init()"]
    end

    subgraph "Lógica de recuperación (main.c)"
        OtaRestore["restore_otadata_from_backup()"]
        MenuBuild["Construir menu_items[]"]
        ProbeSD["probe_sd_files()"]
        DrawMenu["draw_menu()"]
        MainLoop["Bucle principal de eventos"]
    end

    subgraph "Fuentes de entrada del usuario"
        TouchInput["touch_read()"]
        ButtonInput["button_wait_press()"]
        EncoderInput["encoder_read()"]
    end

    subgraph "Acciones"
        BootAction["action_boot_partition()\nboot_partition()"]
        FWFlash["action_sd_update()\nGrabación de firmware mediante API OTA"]
        ResFlash["action_sd_update_res()\nEscritura directa de la partición"]
    end

    subgraph "Módulos hermanos"
        DisplayMod["factory_app_display\ngfx + st7796_i80"]
        InputMod["factory_app_input\nbotones/codificador/táctil/zumbador"]
        StorageMod["factory_app_storage\nsdcard_mount/unmount"]
    end

    ESP444 -->|"fija la partición de arranque en la de fábrica\nhace una copia de seguridad de otadata"| AppMain
    AppMain --> DisplayInit
    DisplayInit --> BacklightGPIO
    BacklightGPIO --> GFXInit
    GFXInit --> InputInit
    InputInit --> OtaRestore
    OtaRestore --> MenuBuild
    MenuBuild --> ProbeSD
    ProbeSD --> DrawMenu
    DrawMenu --> MainLoop

    MainLoop --> TouchInput
    MainLoop --> ButtonInput
    MainLoop --> EncoderInput

    TouchInput -->|"touch_hint_hit_test()"| MainLoop
    ButtonInput --> MainLoop
    EncoderInput --> MainLoop

    MainLoop -->|"dispatch_button()"| BootAction
    MainLoop -->|"dispatch_button()"| FWFlash
    MainLoop -->|"dispatch_button()"| ResFlash

    AppMain -.->|"llamadas a gfx_*()"| DisplayMod
    AppMain -.->|"buttons_*, touch_*, encoder_*"| InputMod
    AppMain -.->|"sdcard_mount/unmount"| StorageMod
```

---

## 4. Descomposición del módulo

El módulo `esp32s3_zx3d50ce02s_usrc_4832_factory_app_main` consta exactamente de dos archivos fuente:

```mermaid
graph LR
    subgraph "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
        MainC["main.c\nToda la lógica de recuperación\nDibujo de la UI, OTA, flash SD"]
        FactoryLog["factory_log.h\nRegistro de depuración condicional\nSilencio de la pila SD"]
    end

    MainC -->|"#include"| FactoryLog
```

### `main.c` — Grupos funcionales

```mermaid
graph TB
    subgraph "Grupos funcionales de main.c"
        G1["Copia de seguridad/restauración de OTA\nrestore_otadata_from_backup()"]
        G2["Funciones auxiliares de partición\nboot_partition()\nget_active_ota_label()"]
        G3["Sondeo de SD\nprobe_sd_files()"]
        G4["Sistema de menús\nmenu_item_t, menu_move()\nmenu_select(), draw_menu_item()"]
        G5["Dibujo de la interfaz\ndraw_header(), draw_menu()\ndraw_footer_zone(), draw_progress()\ndraw_flashing_screen(), draw_result()\ndraw_sd_indicators()"]
        G6["Iconos de indicación de botones\ndraw_circle(), draw_up_arrow()\ndraw_down_arrow(), draw_check_mark()\ndraw_button_hint_at(), draw_button_hints()\ndraw_button_hint_pressed()"]
        G7["Navegación táctil\ntouch_hint_hit_test()"]
        G8["Acciones\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        G9["Despacho de entradas\ndispatch_button()\nexecute_selected_action()"]
        G10["Captura (opcional)\nsnap_find_next_number()\nsnapshot_take()\nsnapshot_check()"]
        G11["Punto de entrada\napp_main()"]
        G12["Barra de estado\nshow_status(), clear_status()"]
    end
```

### `factory_log.h` — Compuerta de log en tiempo de compilación

| Símbolo | Comportamiento |
|---|---|
| `FACTORY_LOGD(tag, fmt, ...)` | Se expande a `ESP_LOGI` si `FACTORY_LOG_LEVEL != 0`; en caso contrario, a `do {} while (0)` |
| `FACTORY_LOG_LEVEL` | Definido por `ENABLE_FACTORY_DEBUG_LOG` en `Factory/CMakeLists.txt`; valor predeterminado `0` (silencioso) |
| `factory_log_silence_sd_stack()` | Llama a `esp_log_level_set()` en 8 etiquetas de controladores SD/FAT para suprimir el ruido en tiempo de ejecución |

`ESP_LOGW` y `ESP_LOGE` permanecen siempre activos independientemente de `FACTORY_LOG_LEVEL`.

---

## 5. Secuencia de inicialización de hardware

El orden de inicialización en `app_main()` está **estrictamente restringido** por las líneas de hardware compartidas:

```mermaid
sequenceDiagram
    participant App as app_main()
    participant Display as st7796_i80_init()
    participant BL as GPIO de retroiluminación
    participant GFX as gfx_init()
    participant Btn as buttons_init()
    participant Enc as encoder_init()
    participant Touch as touch_init()
    participant Buzz as buzzer_init()

    App->>Display: st7796_i80_init()
    Note over Display,Touch: CRÍTICO: el GPIO de RESET de la pantalla está<br/>físicamente compartido con el RESET del controlador táctil.<br/>st7796_i80_init() emite el pulso de reinicio del panel<br/>que también saca del reinicio al controlador táctil.
    Display-->>App: ESP_OK o abort()

    App->>BL: gpio_config(TFT_LED, OUTPUT)
    App->>BL: gpio_set_level(TFT_LED, 1)
    Note over BL: Activo alto, sin expansor de E/S,<br/>sin PWM en esta placa

    App->>GFX: gfx_init()
    Note over GFX: Configuración del búfer de fotogramas y de la fuente

    App->>Btn: buttons_init()
    Note over Btn: Sin efecto - BUTTON_n_PIN todos NC

    App->>Enc: encoder_init()
    Note over Enc: Sin efecto - ENCODER_n_PIN todos NC

    App->>Touch: touch_init()
    Note over Touch: Debe ejecarse DESPUÉS de st7796_i80_init().<br/>El rst_pin de touch.c es NC.

    App->>Buzz: buzzer_init()
    Note over Buzz: Sin efecto - BUZZER_PIN es NC
```

> **Restricción crítica:** En esta placa, `touch_init()` debe llamarse siempre después de `st7796_i80_init()`. La pantalla y el controlador táctil comparten el mismo GPIO `TFT_RST_PIN`. Si `touch_init()` intentara conmutar el reset de forma independiente antes de la inicialización de la pantalla, podría corromper el estado del panel. Esto es distinto en las placas con un expansor de E/S (por ejemplo, `esp32s3_hmi43v3` con TCA9554), donde las líneas se pueden controlar de forma independiente.

---

## 6. Mecanismo de restauración de copia de seguridad OTA

### Propósito

El firmware principal del mando CNC escribe una copia de seguridad de los metadatos OTA del ESP32 (partición `otadata`) en un sector de memoria flash reservado **antes** de cambiar la partición de arranque a `factory`. Esto garantiza que, si el dispositivo se apaga durante la recuperación, un arranque posterior apunte de nuevo a la partición de firmware principal correcta (`app0`) en lugar de volver al modo factory de forma indefinida.

### Disposición de la memoria flash

```
Flash address space
┌────────────────────┬──────────┐
│ 0x0000  Bootloader │          │
├────────────────────┤          │
│ 0x8000  ... (gap)  │          │
├────────────────────┤          │
│ 0xB000  BACKUP     │ ← OTADATA_BACKUP_OFFSET (4 KB sector)
│         sector     │   Written by main firmware (esp444.cpp)
│  +0x00  entry1[32] │   Magic at +0x40 = 0xAA55AA55
│  +0x20  entry2[32] │
│  +0x40  MAGIC[4]   │
├────────────────────┤          │
│ 0xC000  Partition  │          │
│         table      │          │
├────────────────────┤          │
│ 0xD000  NVS part.  │          │
├────────────────────┤          │
│ 0x10000 otadata    │ ← OTADATA_OFFSET (2×4 KB)
│  entry1[32]        │   Restored to here from backup
│  entry2[32]        │
├────────────────────┤          │
│ ...     app0       │          │
│ ...     app1       │          │
│ ...     factory    │ ← We are here
│ ...     ui_res     │          │
└────────────────────┘
```

### Flujo de restauración

```mermaid
flowchart TD
    Start["restore_otadata_from_backup()"]
    ReadMagic["esp_flash_read(NULL, &magic,\nOTADATA_BACKUP_OFFSET + 0x40, 4)"]
    CheckMagic{magic == 0xAA55AA55?}
    LogNoBackup["FACTORY_LOGD: No backup found\nreturn false"]
    ReadEntries["Leer entry1[32] y entry2[32]\ndesde OTADATA_BACKUP_OFFSET"]
    CheckEmpty{¿Ambas entradas\nson todo 0xFF?}
    LogEmpty["ESP_LOGW: empty backup\ngoto clear_backup"]
    EraseOtadata["esp_flash_erase_region(NULL,\n0x10000, 0x1000)\nesp_flash_erase_region(NULL,\n0x11000, 0x1000)"]
    WriteEntry1{¿entry1 no está vacío?}
    WriteE1["esp_flash_write(NULL, entry1, 0x10000, 32)"]
    WriteEntry2{¿entry2 no está vacío?}
    WriteE2["esp_flash_write(NULL, entry2, 0x11000, 32)"]
    ClearBackup["esp_flash_erase_region(NULL,\n0xB000, 0x1000)\n(evita una nueva restauración en el próximo arranque)"]
    ReturnTrue["return true"]

    Start --> ReadMagic
    ReadMagic --> CheckMagic
    CheckMagic -->|No| LogNoBackup
    CheckMagic -->|Sí| ReadEntries
    ReadEntries --> CheckEmpty
    CheckEmpty -->|Sí| LogEmpty
    LogEmpty --> ClearBackup
    CheckEmpty -->|No| EraseOtadata
    EraseOtadata --> WriteEntry1
    WriteEntry1 -->|Sí| WriteE1
    WriteE1 --> WriteEntry2
    WriteEntry1 -->|No| WriteEntry2
    WriteEntry2 -->|Sí| WriteE2
    WriteE2 --> ClearBackup
    WriteEntry2 -->|No| ClearBackup
    ClearBackup --> ReturnTrue
```

### Restricciones importantes

| Restricción | Detalle |
|---|---|
| Alineación de `OTADATA_BACKUP_OFFSET` | Debe estar alineado a 4 KB |
| Rango de `OTADATA_BACKUP_OFFSET` | Después del final del bootloader, antes de la tabla de particiones en `0xC000` |
| Sin solapamiento de particiones | La primera partición (NVS) comienza en `0xD000` |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | Requerido en el `sdkconfig` de fábrica: se escribe directamente en las direcciones situadas por debajo de la primera partición. La app de fábrica es una herramienta de recuperación privilegiada; esto es intencionado. |
| Debe coincidir con el firmware principal | Los valores `OTADATA_BACKUP_OFFSET` y `BACKUP_MAGIC` **deben ser idénticos** tanto en `main.c` como en el `esp444.cpp` del firmware principal. |

---

## 7. Sistema de menús

### Elementos del menú

Los elementos del menú se construyen dinámicamente al inicio, en función de las particiones detectadas y de la estructura estática `menu_item_t`:

```c
typedef struct {
    const char *label;      // Display label
    menu_action_t action;   // Action enum
    uint16_t color;         // Text color when not selected
} menu_item_t;
```

| Condición | Elementos añadidos |
|---|---|
| Siempre | `"Boot app0"` (MENU_ACTION_BOOT_APP0) |
| `has_app1 == true` | `"Boot app1"` (MENU_ACTION_BOOT_APP1) |
| Siempre | `"SD -> app0"` (MENU_ACTION_SD_UPDATE_APP0) |
| `has_app1 == true` | `"SD -> app1"` (MENU_ACTION_SD_UPDATE_APP1) |
| Siempre | `"SD -> resources"` (MENU_ACTION_SD_UPDATE_RES) |

`has_app1` se detecta con `esp_partition_find_first(APP, ANY, "app1")` al arrancar. En esta variante de placa, solo se incluye `app0` de forma predeterminada.

### Estado del menú

```
Static state:
  menu_items[]      — array of up to MENU_MAX_ITEMS (8) items
  menu_count        — actual item count (3 without app1, 5 with app1)
  menu_selected     — index of currently highlighted item
  last_status_msg   — footer status text (or "" for default message)
  last_status_color — footer text color
  sd_has_fw         — true if /sdcard/esp3dfw.bin exists
  sd_has_res        — true if /sdcard/ui_resources.bin exists
  has_app1          — true if app1 partition found
```

### Lógica de navegación

```mermaid
flowchart LR
    subgraph "Navegación (menu_move)"
        MoveUp["menu_move(-1)\ndirección = -1"]
        MoveDown["menu_move(+1)\ndirección = +1"]
        CalcTarget["objetivo = seleccionado + dirección"]
        WrapTop{objetivo < 0?}
        WrapBot{objetivo >= cantidad?}
        SetBottom["objetivo = cantidad - 1"]
        SetTop["objetivo = 0"]
        MenuSelect["menu_select(target)"]
    end

    MoveUp --> CalcTarget
    MoveDown --> CalcTarget
    CalcTarget --> WrapTop
    WrapTop -->|Sí| SetBottom
    WrapTop -->|No| WrapBot
    WrapBot -->|Sí| SetTop
    WrapBot -->|No| MenuSelect
    SetBottom --> MenuSelect
    SetTop --> MenuSelect
```

`menu_select()` llama además a `clear_status()` si hay un mensaje de estado visible y, a continuación, redibuja solo los dos elementos de menú afectados (la selección anterior y la nueva) en lugar de la pantalla completa.

---

## 8. Operaciones de grabación

### 8.1 Grabación de firmware (`action_sd_update`)

Graba `esp3dfw.bin` desde la tarjeta SD en una partición OTA de destino mediante la API OTA de ESP-IDF.

```mermaid
sequenceDiagram
    participant Main as action_sd_update()
    participant Part as esp_partition_find_first()
    participant SD as sdcard_mount()
    participant File as fopen(FW_FILENAME)
    participant OTA as esp_ota_begin/write/end
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Buscar la partición de destino por etiqueta
    Part-->>Main: update_part o NULL → show_status error

    Main->>SD: sdcard_mount()
    SD-->>Main: ESP_OK o → show_status error

    Main->>File: fopen("/sdcard/esp3dfw.bin", "rb")
    File-->>Main: fw_file o NULL → show_status error

    Main->>Main: Validar fw_size (>0, ≤tamaño de la partición)

    Main->>Display: draw_flashing_screen()

    Main->>OTA: esp_ota_begin(update_part, fw_size, &handle)

    loop Fragmentos de 1 KB hasta que se escriba fw_size
        Main->>File: fread(buf, 1, 1024, fw_file)
        File-->>Main: read_len bytes
        Main->>OTA: esp_ota_write(handle, buf, read_len)
        Main->>Display: draw_progress(percent) al cambiar
    end

    Main->>OTA: esp_ota_end(handle)
    Main->>OTA: esp_ota_set_boot_partition(update_part)
    Main->>Main: renombrar esp3dfw.bin → esp3dfw.ok (o .bad)
    Main->>SD: sdcard_unmount()
    Main->>Main: draw_result(ok, ...) y luego esp_restart() o draw_menu()
```

**Manejo de errores:** Si algún paso falla, se llama a `esp_ota_abort()`, el archivo se renombra a `.bad` y se vuelve a dibujar el menú de recuperación. El tamaño del heap se registra antes y después de montar la SD para ayudar a diagnosticar fallos de asignación en compilaciones con recursos limitados.

### 8.2 Grabación de recursos (`action_sd_update_res`)

Graba `ui_resources.bin` desde la tarjeta SD en la partición `ui_resources` mediante escritura directa en la partición (no con la API OTA, ya que se trata de una partición de datos).

```mermaid
sequenceDiagram
    participant Main as action_sd_update_res()
    participant Part as esp_partition_find_first(DATA, ANY, "ui_resources")
    participant SD as sdcard_mount()
    participant File as fopen(RES_FILENAME)
    participant Flash as esp_partition_erase_range + escritura
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Buscar la partición de datos "ui_resources"
    Main->>SD: sdcard_mount()
    Main->>File: fopen("/sdcard/ui_resources.bin", "rb")

    Note over File: Lee los primeros 16 bytes para comprobar la cabecera de compilación:<br/>magia 'ESP3' + cadena de variante de 12 caracteres.<br/>Registra la variante para detectar discrepancias.

    Main->>Main: Validar res_size (>0, ≤ tamaño de la partición)
    Main->>Display: draw_flashing_screen()
    Main->>Flash: esp_partition_erase_range(res_part, 0, res_part->size)

    loop Bloques de 1 KB hasta escribir res_size
        Main->>File: fread(buf, 1, 1024, res_file)
        Main->>Flash: esp_partition_write(res_part, offset, buf, read_len)
        Main->>Display: draw_progress(percent) al cambiar
    end

    Main->>Main: renombrar ui_resources.bin → .ok o .bad
    Main->>SD: sdcard_unmount()
    Main->>Main: esp_restart() en caso de éxito, o draw_menu() en caso de error
```

**Comprobación de la cabecera de compilación:** Los primeros 16 bytes de `ui_resources.bin` contienen `"ESP3"` + una cadena de variante de 12 caracteres (generada por `generate_resources.py`). Esto se registra para detectar pronto incompatibilidades entre placa y transporte: la incompatibilidad no bloquea la grabación, solo se registra un aviso.

### Convención de nombres de archivos

| Etapa | Nombre de archivo del firmware | Nombre de archivo de los recursos |
|---|---|---|
| Antes de la grabación | `esp3dfw.bin` | `ui_resources.bin` |
| Tras el éxito | `esp3dfw.ok` | `ui_resources.ok` |
| Tras un fallo | `esp3dfw.bad` | `ui_resources.bad` |

Esto evita volver a grabar un binario defectuoso en accesos posteriores si el renombrado se completa antes del reinicio.

---

## 9. Diseño de la pantalla

La interfaz de recuperación usa **font8×16** (no font12×24) porque el lienzo de 480 px es más estrecho que el de las placas que usan la fuente más ancha (p. ej., `esp32s3_hmi43v3` con 800 px). El alto de 320 px ofrece más espacio vertical que en otras placas (p. ej., `esp32s3_4827s043c` con 272 px), lo que deja un margen adicional con las mismas constantes de diseño.

```
┌──────────────────────────────────────────────────┐ y=0
│          Recovery v1.x.x   (COLOR_CYAN)          │ y=13
│──────────────────────────────────────── y=40 ────│
│        Active: app0 (default)  (YELLOW)           │ y=45
│ SD:  FW  RES  (right-aligned, GREEN/CYAN)         │ y=68
│──────────────────────────────────────── y=88 ────│
│ ┌────────────────────────────────────┐            │ y=94  MENU_START_Y
│ │  Boot app0   ← highlight box      │ item 0     │       MENU_ITEM_H=34
│ └────────────────────────────────────┘            │
│   Boot app1                                       │ item 1
│   SD -> app0                                      │ item 2
│   SD -> app1                                      │ item 3
│   SD -> resources                                 │ item 4
│                                                   │
│─────────────────────────────── STATUS_Y-7 ───────│
│    Power off to cancel  (or status message)       │ STATUS_Y
│─────────────────────────────── BTN_HINT_BASE_Y ──│
│     ↑              ↓              ✓               │ BTN_HINT_CY
│  (BTN_1/blue)  (BTN_2/blue)  (BTN_3/green)       │
└──────────────────────────────────────────────────┘ y=319
 x=0                                            x=479
```

### Constantes de diseño

| Constante | Valor | Descripción |
|---|---|---|
| `MENU_START_Y` | 94 | Y del primer elemento del menú |
| `MENU_ITEM_H` | 34 | Altura por elemento del menú (incluida la separación) |
| `MENU_PAD_X` | 20 | Relleno izquierdo/derecho de los elementos del menú |
| `FONT_WIDTH` | 8 | Ancho en píxeles de un carácter |
| `FONT_HEIGHT` | 16 | Alto en píxeles de un carácter |
| `BTN_CIRCLE_R` | 22 | Radio de los círculos de los botones virtuales |
| `BTN_HINT_H` | 53 | Altura total de la barra de pistas de botones (2×22+9) |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y de la línea de estado/pie |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Y del separador superior de la barra de pistas |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Y central de todos los círculos de pistas |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` = 140 | X central: botón de subir |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 240 | X central: botón de bajar |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 340 | X central: botón OK |

### Paleta de colores

| Constante | Valores RGB | Uso |
|---|---|---|
| `MENU_HIGHLIGHT` | `GFX_RGB565(0,80,160)` | Relleno del cuadro de selección |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)` | Texto del elemento seleccionado |
| `BTN_NAV_COLOR` | `GFX_RGB565(100,160,255)` | Iconos de los botones de subir/bajar |
| `BTN_OK_COLOR` | `GFX_RGB565(100,220,100)` | Icono del botón OK/seleccionar |
| `BTN_PRESSED_COLOR` | `GFX_RGB565(180,80,220)` | Destello de retroalimentación de la pulsación táctil |

---

## 10. Sistema de botones virtuales y táctil

Como la placa no tiene botones físicos, la única entrada real es la pantalla táctil capacitiva. La aplicación de recuperación dibuja tres **pistas de botones virtuales** en la parte inferior de la pantalla y les asigna las coordenadas táctiles.

### Mapeo de botones virtuales

| Botón virtual | Icono | Acción | X central del círculo |
|---|---|---|---|
| `BTN_1` | ↑ Flecha hacia arriba | `menu_move(-1)` | 140 (`SCREEN_WIDTH/2 - 100`) |
| `BTN_2` | ↓ Flecha hacia abajo | `menu_move(+1)` | 240 (`SCREEN_WIDTH/2`) |
| `BTN_3` | ✓ Marca de verificación | `execute_selected_action()` | 340 (`SCREEN_WIDTH/2 + 100`) |

### Prueba de impacto táctil

La prueba de impacto utiliza **los puntos medios de las columnas entre los centros de los botones**, no los tercios de la pantalla, porque los iconos están agrupados en torno al centro de la pantalla. Usar los tercios de la pantalla asignaría BTN_1 y BTN_3 a las columnas equivocadas.

```mermaid
flowchart TD
    Touch["touch_hint_hit_test(x, y)"]
    CheckY{y < BTN_HINT_BASE_Y?}
    ReturnNone["return BTN_NONE"]
    Boundary12["boundary_1_2 = (CX1 + CX2) / 2\n= (140 + 240) / 2 = 190"]
    Boundary23["boundary_2_3 = (CX2 + CX3) / 2\n= (240 + 340) / 2 = 290"]
    CheckX1{x < 190?}
    CheckX2{x < 290?}
    RetBtn1["return BTN_1 (arriba)"]
    RetBtn2["return BTN_2 (abajo)"]
    RetBtn3["return BTN_3 (OK)"]

    Touch --> CheckY
    CheckY -->|Sí| ReturnNone
    CheckY -->|No| Boundary12
    Boundary12 --> Boundary23
    Boundary23 --> CheckX1
    CheckX1 -->|Sí| RetBtn1
    CheckX1 -->|No| CheckX2
    CheckX2 -->|Sí| RetBtn2
    CheckX2 -->|No| RetBtn3
```

### Procesamiento de eventos táctiles (bucle principal)

```mermaid
flowchart TD
    ReadTouch["touch = touch_read()"]
    WasPressed{touch.pressed &&\n!touch_was_pressed?}
    HitTest["vbtn = touch_hint_hit_test(touch.x, touch.y)"]
    ValidBtn{vbtn != BTN_NONE?}
    PressFeedback["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80ms)"]
    RedrawHints["draw_button_hints()"]
    Dispatch["dispatch_button(vbtn)"]
    UpdateState["touch_was_pressed = touch.pressed"]

    ReadTouch --> WasPressed
    WasPressed -->|Sí| HitTest
    WasPressed -->|No| UpdateState
    HitTest --> ValidBtn
    ValidBtn -->|Sí| PressFeedback
    ValidBtn -->|No| UpdateState
    PressFeedback --> RedrawHints
    RedrawHints --> Dispatch
    Dispatch --> UpdateState
```

La detección de flanco de `touch_was_pressed` (`pressed && !was_pressed`) evita activaciones repetidas cuando se mantiene el dedo apoyado. El destello violeta (`BTN_PRESSED_COLOR`) y el retardo de 80 ms ofrecen una retroalimentación visual equivalente a la háptica antes de que se ejecute la acción.

### Primitivas de dibujo de iconos

Todas las primitivas de iconos se construyen únicamente con segmentos `gfx_hline()` (no se requiere compatibilidad con líneas diagonales):

| Función | Icono | Geometría |
|---|---|---|
| `draw_circle(cx,cy,r,color)` | Contorno de círculo | Algoritmo del punto medio, simetría de 8 vías |
| `draw_up_arrow(cx,cy,color)` | ↑ Flecha | Cabeza de 7 filas + tallo de 10 filas; cabe dentro de r=22 |
| `draw_down_arrow(cx,cy,color)` | ↓ Flecha | Tallo de 10 filas + cabeza de 7 filas; cabe dentro de r=22 |
| `draw_check_mark(cx,cy,color)` | ✓ Marca de verificación | 4 px de grosor, dos brazos con fila de unión |

Cada círculo de botón se dibuja dos veces (con los radios `r` y `r-1`) para obtener un contorno más grueso sin relleno.

---

## 11. Sistema de instantáneas

El sistema de instantáneas se **compila condicionalmente** mediante `#ifdef ENABLE_SNAPSHOT`. Cuando está activado, pulsar GPIO0 (el botón BOOT del ESP32-S3 en la placa de desarrollo) captura el estado actual de la pantalla en un archivo `.raw` de la tarjeta SD. Esto es principalmente una ayuda para el desarrollo y la documentación.

```mermaid
flowchart TD
    Check["snapshot_check()\nse llama en cada iteración del bucle principal\ny en hitos clave de grabación"]
    GPIO0{"gpio_get_level(GPIO_NUM_0) == 0?"}
    Debounce["vTaskDelay(50ms)"]
    Recheck{¿Sigue pulsado?}
    Take["snapshot_take()"]
    WaitRelease["Esperar a que se suelte GPIO0\n+ antirrebote de 50ms"]
    Return["return (sin instantánea)"]

    Check --> GPIO0
    GPIO0 -->|No| Return
    GPIO0 -->|Sí| Debounce
    Debounce --> Recheck
    Recheck -->|No| Return
    Recheck -->|Sí| Take
    Take --> WaitRelease
    WaitRelease --> Return
```

### Secuencia de captura de instantáneas

```mermaid
sequenceDiagram
    participant Snap as snapshot_take()
    participant SD as sdcard_mount()
    participant GFX as gfx_snapshot_begin/end()
    participant Draw as Redibujado completo de la pantalla

    Snap->>SD: sdcard_mount()
    Snap->>Snap: snap_find_next_number() en la primera llamada\n(escanea /sdcard/snap000.raw .. snap999.raw)
    Snap->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: Todas las llamadas gfx_* posteriores<br/>escriben los píxeles tanto en la pantalla como en el archivo
    Snap->>Draw: draw_menu() - o - draw_flashing_screen() + draw_progress()
    Snap->>GFX: gfx_snapshot_end()
    Snap->>Snap: s_snapshot_count++
```

### Variables de estado de la instantánea

| Variable | Propósito |
|---|---|
| `s_snap_in_flash` | `true` durante la grabación de OTA/recursos; la instantánea vuelve a dibujar la pantalla de progreso de la grabación en lugar del menú |
| `s_flash_last_percent` | Último porcentaje de progreso; se pasa a `draw_progress()` al volver a dibujar durante una instantánea de grabación |
| `s_snapshot_count` | Se incrementa de forma monótona después de cada captura; se inicializa en la primera instantánea escaneando los archivos existentes |

`snapshot_check()` también se llama en estos puntos de control estratégicos de la grabación: después de `draw_flashing_screen()`, en cada actualización del porcentaje de progreso y después de `draw_result()`.

---

## 12. Sistema de registro

### Diseño de `factory_log.h`

```mermaid
graph LR
    ENABLE_FLAG["ENABLE_FACTORY_DEBUG_LOG\n(opción de Factory/CMakeLists.txt)"]
    LOG_LEVEL["FACTORY_LOG_LEVEL\n(definición de compilación:\n0=silencioso, 1=activo)"]
    LOGD_MACRO["FACTORY_LOGD(tag, fmt, ...)\n→ ESP_LOGI si el nivel≠0\n→ do {} while(0) si el nivel=0"]
    SILENCE_FN["factory_log_silence_sd_stack()\n→ esp_log_level_set() × 8 etiquetas\n→ ESP_LOG_NONE en tiempo de ejecución"]

    ENABLE_FLAG -->|"ON → =1"| LOG_LEVEL
    ENABLE_FLAG -->|"OFF → =0"| LOG_LEVEL
    LOG_LEVEL --> LOGD_MACRO
```

### Etiquetas de la pila SD silenciadas en tiempo de ejecución

`factory_log_silence_sd_stack()` (primera llamada en `app_main`) establece estas etiquetas en `ESP_LOG_NONE`:

```
"sdmmc"         "vfs_fat_sdmmc"   "sdmmc_periph"   "sdmmc_req"
"sdmmc_common"  "fatfs"           "sdspi"          "sd_diskio"
```

Se silencian porque:
- **Compilaciones de producción (nivel 0):** `sdkconfig.prod_log` ya las suprime, pero el silenciado en tiempo de ejecución garantiza la corrección si se llegara a cambiar la línea base de sdkconfig.
- **Compilaciones de depuración (nivel 1):** el límite de `sdkconfig` se eleva a `INFO` para todo, lo que hace que la pila SD sea verbosa y oculta la lógica propia de la aplicación de fábrica.

Los registros internos de inicio de ESP-IDF emitidos antes de `app_main()` se gestionan por separado mediante `sdkconfig.prod_log`, no este mecanismo en tiempo de ejecución.

---

## 13. Constantes y configuración clave

### Constantes del diseño de la memoria flash

| Constante | Valor | Notas |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección estándar de otadata en ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes por entrada OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | **Debe coincidir con `esp444.cpp` en el firmware principal** |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento en bytes dentro del sector de copia de seguridad para la palabra mágica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Centinela; **debe coincidir con el firmware principal** |

### Rutas de archivos SD

| Constante | Ruta | Descripción |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binario del firmware principal |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Destino del renombrado al tener éxito |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Destino del renombrado al fallar |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binario de recursos de la interfaz de usuario |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Destino del renombrado al tener éxito |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Destino del renombrado al fallar |

### Búfer de flash

```c
uint8_t buf[1024];   // 1 KB static read buffer — shared by both flash operations
```

Un búfer estático de 1 KB evita la fragmentación del heap durante la recuperación. Tanto `action_sd_update()` como `action_sd_update_res()` reutilizan este patrón con declaraciones locales separadas.

### Límites del menú

| Constante | Valor | Descripción |
|---|---|---|
| `MENU_MAX_ITEMS` | 8 | Número máximo total de entradas de menú (tamaño de la matriz) |
| Recuento típico (sin app1) | 3 | Boot app0, SD→app0, SD→resources |
| Recuento típico (con app1) | 5 | + Boot app1, SD→app1 |

---

## 14. Flujo de datos

### Bucle principal de eventos

```mermaid
flowchart TD
    Start["app_main() - inicialización completa\nmenú dibujado"]
    Loop["Bucle principal (infinito)"]

    Snap["snapshot_check()\nsi ENABLE_SNAPSHOT"]
    Enc["encoder_read()"]
    EncUp{enc > 0?}
    EncDown{enc < 0?}
    MoveUp["menu_move(-1)\nCW = arriba"]
    MoveDown["menu_move(+1)\nCCW = abajo"]

    Btn["button_wait_press(100ms de espera)"]
    DispBtn["dispatch_button(btn)"]

    Touch["touch_read()"]
    EdgeDetect{pressed &&\n!was_pressed?}
    HitTest["touch_hint_hit_test(x,y)"]
    ValidBtn{BTN_NONE?}
    Feedback["draw_button_hint_pressed\nbuzzer_beep_short\nvTaskDelay(80ms)\ndraw_button_hints"]
    DispTouch["dispatch_button(vbtn)"]
    UpdateWas["touch_was_pressed = touch.pressed"]

    Start --> Loop
    Loop --> Snap
    Snap --> Enc
    Enc --> EncUp
    EncUp -->|Sí| MoveUp
    EncUp -->|No| EncDown
    EncDown -->|Sí| MoveDown
    EncDown -->|No| Btn
    MoveUp --> Btn
    MoveDown --> Btn
    Btn --> DispBtn
    DispBtn --> Touch
    Touch --> EdgeDetect
    EdgeDetect -->|No| UpdateWas
    EdgeDetect -->|Sí| HitTest
    HitTest --> ValidBtn
    ValidBtn -->|Sí, ninguno| UpdateWas
    ValidBtn -->|No, encontrado| Feedback
    Feedback --> DispTouch
    DispTouch --> UpdateWas
    UpdateWas --> Loop
```

### Ruta de ejecución de acciones

```mermaid
flowchart TD
    Dispatch["dispatch_button(btn)"]
    BTN1{BTN_1?}
    BTN2{BTN_2?}
    BTN3{BTN_3?}
    MenuUp["menu_move(-1)"]
    MenuDown["menu_move(+1)"]
    Execute["execute_selected_action()"]
    GetAction["switch(menu_items[selected].action)"]
    BootApp0["action_boot_partition('app0')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    BootApp1["action_boot_partition('app1')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    SDApp0["action_sd_update('app0')\n→ escritura de la API OTA\n→ esp_restart() si OK"]
    SDApp1["action_sd_update('app1')\n→ escritura de la API OTA\n→ esp_restart() si OK"]
    SDRes["action_sd_update_res()\n→ escritura directa de la partición\n→ esp_restart() si OK"]

    Dispatch --> BTN1
    BTN1 -->|Sí| MenuUp
    BTN1 -->|No| BTN2
    BTN2 -->|Sí| MenuDown
    BTN2 -->|No| BTN3
    BTN3 -->|Sí| Execute
    Execute --> GetAction
    GetAction --> BootApp0
    GetAction --> BootApp1
    GetAction --> SDApp0
    GetAction --> SDApp1
    GetAction --> SDRes
```

---

## 15. Módulos relacionados

Este módulo orquesta la aplicación de recuperación llamando a todos los módulos hermanos de `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Documentación de cada subsistema:

| Módulo | Documentación | Responsabilidad |
|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_display` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Capa de abstracción GFX (`gfx_*`) y controlador ST7796 I80 (`st7796_i80_init`, `st7796_i80_flush_ready_cb`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_input` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Controladores de entrada física: botones, codificador, táctil (`touch_read`, `touch_point_t`), zumbador — todos son operaciones nulas en esta placa |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) | Montaje/desmontaje de la tarjeta SD (`sdcard_mount`, `sdcard_unmount`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md) | Herramientas para el host: `flash_all.py`, `flash_factory.py`, generador de fuentes, conversor de raw a PNG |
| `esp32s3_zx3d50ce02s_usrc_4832_bsp` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_bsp.md](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Paquete de soporte de placa para el firmware del mando principal (integración de LVGL, `board_init`, callback de sincronización vertical I80) — independiente de la aplicación de fábrica |

Para aplicaciones de fábrica análogas en otras placas:

- **PiBot Pendant v1.0** (tiene botones físicos, codificador, zumbador y pantalla ILI9341 SPI): [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md)
- **esp32s3\_hmi43v3** (pantalla I80 como esta placa, pero usa un expander de E/S TCA9554 para el reinicio independiente de la pantalla y del táctil, y controlador RM68120): [esp32s3\_hmi43v3\_factory\_app\_main.md](esp32s3_hmi43v3_factory_app_main.md)

Para la documentación de referencia a nivel de proyecto:

- `docs/Factory/` — documentación de la aplicación de fábrica y del bootloader
- `docs/guides/esp32_memory_constraints.md` — referencia sobre el heap y la fragmentación
- `docs/guides/board_build_guidelines.md` — configuración de compilación por placa
- `docs/ui_resources/development.md` — formato binario de la partición `ui_resources` y mecanismos de actualización
