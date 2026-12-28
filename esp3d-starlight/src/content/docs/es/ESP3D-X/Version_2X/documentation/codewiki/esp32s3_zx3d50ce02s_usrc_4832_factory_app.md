---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app

## Introducción

El `esp32s3_zx3d50ce02s_usrc_4832_factory_app` es el **firmware de fábrica/recuperación** para la placa **ESP32-S3 ZX3D50CE02S-USRC-4832**: un módulo de pantalla de 480×320 controlado a través del bus paralelo 8080/i80 (panel ST7796) con un controlador táctil capacitivo FT5x06 en I2C.

Esta aplicación se ejecuta desde la **partición de fábrica** (una ranura OTA dedicada y protegida) y proporciona un entorno de recuperación mínimo y autónomo. A diferencia de la mayoría de las demás placas de la colección Board Support Package, **esta placa no tiene botones físicos, ni codificador rotatorio, ni zumbador** (todos esos pines son `GPIO_NUM_NC`). La navegación se realiza íntegramente mediante la pantalla táctil, a través de tres botones virtuales en pantalla dibujados en la parte inferior de la pantalla. Todos los controladores omiten la operación silenciosamente cuando sus pines son `GPIO_NUM_NC`, de modo que la estructura del código permanece idéntica a la de las placas equipadas físicamente.

### Propósito

| Objetivo | Mecanismo |
|------|-----------|
| **Restauración OTA al arrancar** | Lee la copia de seguridad en el desplazamiento de flash `0xB000`, la vuelve a escribir en `otadata` en `0x10000` y después borra la copia de seguridad para que solo se ejecute una vez |
| **Actualización del firmware** | Graba `esp3dfw.bin` desde la tarjeta SD en `app0` o `app1` usando `esp_ota_begin/write/end` |
| **Actualización de los recursos** | Graba `ui_resources.bin` desde la tarjeta SD directamente en la partición de datos `ui_resources` |
| **Selección de arranque** | Llama a `esp_ota_set_boot_partition()` y `esp_restart()` para seleccionar `app0` o `app1` |

### Notas específicas de la placa

- **Entrada**: exclusivamente mediante el comando de software `[ESP444]FACTORY` enviado desde el firmware principal; no existe ningún botón físico de reset mantenido.
- **Sin bootloader personalizado**: `ENABLE_CUSTOM_BOOT_LOADER` está deshabilitado. El `esp444.cpp` del firmware principal gestiona por sí mismo la copia de seguridad de `otadata` y el cambio de partición.
- **Línea de reset compartida**: `TFT_RST_PIN` reinicia físicamente tanto el panel ST7796 como el controlador táctil FT5x06. `touch_init()` **debe** ejecutarse después de `st7796_i80_init()`, no antes.
- **Transferencias asíncronas i80**: a diferencia de las placas SPI o RGB en paralelo, el controlador i80 del ST7796 utiliza una cola de transferencias de estilo DMA. Un semáforo binario sincroniza la capa GFX con el callback de la ISR de finalizado del volcado del panel.

---

## Descripción general de la arquitectura

La aplicación de fábrica es una **aplicación ESP-IDF bare-metal**: sin LVGL y sin abstracción de SO más allá de las primitivas de FreeRTOS. Una biblioteca gráfica ligera personalizada (`gfx`) respaldada directamente por el controlador del panel ST7796 i80 representa un menú navegable con la pantalla táctil. Un asistente de OTA gestiona la grabación del firmware y de los recursos desde la tarjeta SD.

```mermaid
graph TD
    A[app_main] --> B[restore_otadata_from_backup]
    A --> C[st7796_i80_init\nControlador de pantalla]
    A --> D[gfx_init\nCapa gráfica]
    A --> E[touch_init\nFT5x06 vía I2C]
    A --> F[buttons_init / encoder_init / buzzer_init\ntodas sin efecto en esta placa]
    A --> G[probe_sd_files\nDetectar FW + RES en SD]
    A --> H[draw_menu\nRenderizado inicial]
    A --> I[Bucle principal de eventos]

    I --> J[encoder_read - sin efecto]
    I --> K[button_wait_press - sin efecto]
    I --> L[touch_read + touch_hint_hit_test]
    I --> M{dispatch_button}

    M --> N[menu_move\nUpdate selection]
    M --> O[execute_selected_action]

    O --> P[action_boot_partition\napp0 or app1]
    O --> Q[action_sd_update\nFirmware OTA flash]
    O --> R[action_sd_update_res\nResources flash]

    Q --> S[sdcard_mount]
    Q --> T[esp_ota_begin / write / end]
    R --> S
    R --> U[esp_partition_erase + write]

    P --> V[esp_ota_set_boot_partition + esp_restart]
    Q --> V
    R --> V
```

### Diagrama de interacción de componentes

```mermaid
graph LR
    subgraph Aplicación de fábrica
        MAIN[main.c\nMenu & OTA orchestration]
        GFX[gfx.c\nGraphics primitives]
        ST7796[st7796_i80.c\nDisplay driver wrapper]
        TOUCH[touch.c\nFT5x06 wrapper]
        BUTTONS[buttons.c\nGPIO buttons - no-op]
        ENCODER[encoder.c\nPCNT encoder - no-op]
        BUZZER[buzzer.c\nBit-bang buzzer - no-op]
        SDCARD[sdcard.c\nSPI SD card]
        FLOG[factory_log.h\nDebug log gate]
    end

    subgraph Controladores de hardware compartidos
        DRV_ST7796[disp_st7796_i80\nhardware/drivers_video_i80]
        DRV_TOUCH[touch_ft5x06\nhardware/common/drivers]
        DRV_I2C[bus_i2c\nhardware/common/drivers]
    end

    subgraph API de ESP-IDF
        OTA[esp_ota_ops]
        PART[esp_partition]
        FLASH[esp_flash]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> FLOG
    MAIN --> OTA
    MAIN --> PART
    MAIN --> FLASH
    GFX --> ST7796
    ST7796 --> DRV_ST7796
    TOUCH --> DRV_TOUCH
    TOUCH --> DRV_I2C
```

---

## Submódulos

### 1. Lógica de la aplicación principal
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)**

Orquesta toda la sesión de recuperación:
- `app_main()` — secuencia de inicialización, detección de particiones, construcción del menú, bucle de eventos
- `restore_otadata_from_backup()` — restaura el estado OTA desde la copia de seguridad en flash al arrancar
- `action_boot_partition()` / `action_sd_update()` / `action_sd_update_res()` — manejadores de acciones del menú con visualización del progreso
- Renderizado completo del menú: `draw_menu`, `draw_menu_item`, `draw_header`, `draw_footer_zone`, iconos de botones virtuales en pixel art
- Detección de pulsación táctil en la barra de botones virtuales: `touch_hint_hit_test()`
- Subsistema opcional de instantáneas (`snapshot_take`, `snapshot_check`) controlado por `ENABLE_SNAPSHOT`
- `factory_log.h` — control en tiempo de compilación `FACTORY_LOGD` y silenciador de la pila SD (`factory_log_silence_sd_stack`)

### 2. Pantalla
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)**

Todas las primitivas gráficas y la interfaz de hardware ST7796 i80:
- `gfx.c` — renderizador de búfer de líneas sin framebuffer: limpiar, rellenar, líneas horizontales/verticales, rectángulos, texto bitmap 8×16, captura opcional de instantáneas `.raw` en la tarjeta SD
- `st7796_i80.c` — envoltorio ligero sobre el componente compartido `disp_st7796_i80`; semáforo binario para la sincronización de transferencias asíncronas; intercambio de bytes por fila (big-endian de GFX → orden nativo del panel) en un búfer estático `scratch[]`

### 3. Entrada
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)**

Todas las fuentes de entrada físicas y virtuales; todas se anulan sin efecto en esta placa:
- `buttons.c` — sondeo de GPIO con antirrebote de 50 ms; omite `gpio_config()` si todos los pines son `GPIO_NUM_NC`
- `encoder.c` — decodificador de cuadratura basado en PCNT (4 pulsos/diente, límite ±1000, filtro de glitches de 1000 ns); omite la inicialización de PCNT cuando los pines del codificador son `GPIO_NUM_NC`
- `touch.c` / `touch.h` — envoltorio de sondeo I2C para FT5x06; `TOUCH_X_MAX`/`TOUCH_Y_MAX` fijos; coordenadas reescaladas a píxeles de la pantalla; sin reinicio independiente (comparte `TFT_RST_PIN`)
- `buzzer.c` — onda cuadrada por software (bit-bang) a 2700 Hz / 40 ms usando `esp_rom_delay_us`; omite `gpio_config()` cuando el pin del zumbador es `GPIO_NUM_NC`

### 4. Almacenamiento
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)**

Acceso a la tarjeta SD por SPI para el firmware y los archivos de recursos:
- `sdcard.c` — monta la SD mediante `esp_vfs_fat_sdspi_mount()` en `/sdcard`; conserva el bus SPI entre ciclos de desmontaje; montaje idempotente (devuelve `ESP_OK` si ya está montada)

### 5. Herramientas de desarrollo
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)**

Utilidades de Python para fabricación y desarrollo:
- `flash_all.py` — grabación completa de la placa (modos `--recovery` / `--full` / `--fw`); detecta automáticamente el puerto y el desplazamiento de fábrica desde el CSV
- `flash_factory.py` — grabación de fábrica de una sola partición con detección automática del CSV
- `generate_font/generate_font.py` — generador de código fuente C de fuentes bitmap (basado en Pillow, TTF → `font8x16.c/.h`)
- `raw2png/snap2png.py` — convierte archivos de instantáneas `.raw` RGB565 en PNG para su inspección visual

---

## Flujo de inicio y OTA

```mermaid
sequenceDiagram
    participant MF as Firmware principal
    participant Flash as Memoria flash
    participant FA as Aplicación de fábrica
    participant SD as Tarjeta SD

    MF->>Flash: Escribir la copia de seguridad de otadata en 0xB000
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    note over FA: ESP32-S3 arranca la partición de fábrica
    FA->>Flash: restore_otadata_from_backup()
    note over Flash: Leer 2 entradas de 32 bytes desde 0xB000,<br/>escribir en los sectores de otadata en 0x10000,<br/>borrar la copia de seguridad en 0xB000
    FA->>FA: st7796_i80_init() - pantalla + reinicio táctil compartido
    FA->>FA: gfx_init() + touch_init()
    FA->>SD: probe_sd_files() - detectar esp3dfw.bin + ui_resources.bin
    FA->>FA: draw_menu()

    loop Bucle de eventos
        alt Táctil: se pulsa el botón virtual Arriba/Abajo/OK
            FA->>FA: draw_button_hint_pressed() + buzzer_beep_short()
            FA->>FA: dispatch_button(vbtn)
        else Codificador girado
            FA->>FA: menu_move()
        end

        alt Actualización SD (firmware) seleccionada
            FA->>SD: sdcard_mount() + fopen(esp3dfw.bin)
            FA->>FA: draw_flashing_screen()
            FA->>Flash: esp_ota_begin/write (fragmentos de 1 KB) /end
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>SD: rename esp3dfw.bin → esp3dfw.ok
            FA->>FA: esp_restart()
        else Actualización SD (recursos) seleccionada
            FA->>SD: sdcard_mount() + fopen(ui_resources.bin)
            FA->>Flash: esp_partition_erase_range + esp_partition_write
            FA->>SD: rename ui_resources.bin → ui_resources.ok
            FA->>FA: esp_restart()
        else Partición de arranque seleccionada
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>FA: esp_restart()
        end
    end
```

---

## Diseño de la pantalla

La aplicación de fábrica utiliza la fuente de mapa de bits 8×16 integrada en un lienzo de 480×320 dividido en zonas fijas:

```
┌──────────────────────────────────────────────────────┐  y=0
│             Recovery v<VERSION>  (CYAN)              │  y=13
│  ──────────────────────────────────────────────────  │  y=40
│  Active: app0 (default)           (YELLOW)           │  y=45
│  SD: FW RES                       (indicators)       │  y=68
│  ──────────────────────────────────────────────────  │  y=88
│                                                      │
│  ┌──────────────────────────────────────────────┐   │  y=94
│  │  Boot app0                   (WHITE)         │   │
│  │► SD -> app0     ◄ selected   (BLUE BOX)      │   │  +34 px each
│  │  SD -> app1                  (GREEN)         │   │
│  │  SD -> resources             (CYAN)          │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ──────────────────────────────────────────────────  │  STATUS_Y-7
│         Power off to cancel                          │  STATUS_Y
│  ──────────────────────────────────────────────────  │  BTN_HINT_BASE_Y
│      ○↑ (BLUE)    ○↓ (BLUE)    ○✓ (GREEN)           │  y = BTN_HINT_CY
└──────────────────────────────────────────────────────┘  y=320
```

Las zonas de detección de los botones virtuales se dividen en los puntos medios entre los tres centros de los iconos (`BTN_HINT_CX1` = center−100, `BTN_HINT_CX2` = center, `BTN_HINT_CX3` = center+100), no en tercios iguales del ancho de pantalla.

---

## Mapa de la memoria flash (esta placa)

```
Offset     Size      Contents
─────────  ────────  ─────────────────────────────────────────────────────
0x00000    48 KB     Bootloader (standard ESP-IDF, no custom hooks)
0x0B000     4 KB     otadata BACKUP  ← written by main fw, restored+erased here
0x0C000     4 KB     Partition table
0x10000     8 KB     otadata (2 × 4 KB sectors, one per OTA slot)
0x20000    ~6.5 MB   app0  (main firmware, primary OTA slot)
  ...
0x7A0000   ~384 KB   factory  (this recovery application)
  ...                ui_resources  (data partition, size board-specific)
```

> **Crítico**: `OTADATA_BACKUP_OFFSET` (`0xB000`) debe coincidir con el valor en el `esp444.cpp` del firmware principal. El acceso directo a la flash por debajo de la tabla de particiones (`0x0C000`) requiere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` en el `sdkconfig` de fábrica — intencional para esta herramienta de recuperación privilegiada.

## Configuración de la compilación

| Opción de CMake | Predeterminado | Efecto |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON asigna `FACTORY_LOGD` a `ESP_LOGI`; OFF aplica `sdkconfig.prod_log` para suprimir los registros internos de ESP-IDF que se generan antes de `app_main()` |
| `ENABLE_SNAPSHOT` | OFF | ON habilita la captura de pantalla RGB565 en bruto en la SD (solo desarrollo / QA) |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | **Se mantiene en OFF** — esta placa no tiene botón físico de arranque |

---

## Decisiones de diseño clave

| Decisión | Justificación |
|----------|-----------|
| Sin LVGL | Mantiene la partición de fábrica pequeña y autónoma; evita la cadena completa de inicialización de LVGL |
| Capa `gfx` personalizada | Renderizador con búfer de líneas sin asignación en el heap por fotograma; mismo patrón que todas las demás aplicaciones de fábrica del BSP |
| Navegación solo táctil | `BUTTON_n_PIN`, `ENCODER_A/B_PIN`, `BUZZER_PIN` son todos `GPIO_NUM_NC`; tres botones virtuales dibujados en la barra inferior sustituyen a los controles físicos |
| Entrada a fábrica solo por software | Sin hook de bootloader personalizado (`ENABLE_CUSTOM_BOOT_LOADER=OFF`); el `esp444.cpp` del firmware principal gestiona la copia de seguridad y el cambio de partición |
| Bus SPI conservado entre desmontajes | `sdcard_unmount()` no libera el bus SPI para no interferir con otros periféricos SPI; se reutiliza de forma transparente en el siguiente montaje |
| Coordenadas máximas del táctil fijas | `TOUCH_X_MAX`/`TOUCH_Y_MAX` son constantes fijas en lugar de detectarse automáticamente; la detección automática de FT5x06 devuelve valores erróneos en la placa hermana `esp32s3_hmi43v3` |
| Semáforo para la sincronización asíncrona i80 | El semáforo binario se inicia ya dado; el primer volcado se ejecuta de inmediato; cada volcado posterior espera al callback DMA anterior antes de sobrescribir el búfer estático `scratch[]` |

---

## Documentación relacionada

| Documento | Relación |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP del firmware principal para esta placa (LVGL, `board_init`, eventos de control) |
| [`esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md`](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Scripts de automatización de la compilación de la variante |
| [`display_i80_drivers.md`](display_i80_drivers.md) | Componente de hardware compartido `disp_st7796_i80` que utiliza `st7796_i80.c` |
| [`touch_drivers.md`](touch_drivers.md) | Componente de hardware compartido `touch_ft5x06` que utiliza `touch.c` |
| [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) | Diseño de referencia del que deriva esta aplicación de fábrica (SPI ILI9341, botones/codificador/buzzer físicos) |
| [`esp32s3_hmi43v3_factory_app.md`](esp32s3_hmi43v3_factory_app.md) | Placa hermana: misma topología de bus i80, panel diferente (RM68120) y reset independiente (expansor de E/S TCA9554) |
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Diseño similar: panel ST7796, táctil GT911 |


## Documentos vinculados (análisis en profundidad)

- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md)
- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)


## Documentos de diseño (repositorio)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
