---
title: "Descripción general del módulo `factory_core`"
---

# Descripción general del módulo `factory_core`

## Propósito

`factory_core` es la capa de lógica de aplicación del firmware de recuperación de fábrica. Se ejecuta como una aplicación ESP-IDF independiente desde la partición flash dedicada `factory`, completamente separada del firmware principal e independiente de LVGL. Sus responsabilidades son:

- Presentar un menú de recuperación interactivo en la pantalla inmediatamente después del encendido en modo de recuperación.
- Grabar nuevo firmware (`esp3dfw.bin`) o recursos de la interfaz (`ui_resources.bin`) desde una tarjeta SD en las particiones OTA.
- Cambiar la partición de arranque activa (`app0` / `app1`) y reiniciar.
- Restaurar el sector de datos OTA del ESP32 desde una copia de seguridad escrita por el firmware principal antes de ceder el control a la recuperación.

El módulo es deliberadamente mínimo: sin framework de interfaz basado en el heap, sin tareas en segundo plano, una única tarea FreeRTOS `app_main` y búferes estáticos en todo el módulo.

---

## Arquitectura

### Ubicación en el código base

```
Factory_Application_&_Bootloader
└── factory_app  (ESP32 boards)  /  factory_app_core  (ESP32-S3 boards)
    └── factory_core  ◄── this module
        ├── factory_app_entry
        ├── factory_menu_system
        ├── factory_update_actions
        │   ├── factory_update_actions_otadata
        │   ├── factory_update_actions_sd_flash
        │   └── factory_update_actions_dispatch
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

Módulos de soporte consumidos por `factory_core` pero externos a él:

```
factory_graphics  ·  factory_buttons  ·  factory_touch
factory_encoder   ·  factory_buzzer   ·  factory_sdcard
factory_lcd_drivers  ·  factory_logging
```

### Interacción de módulos

```mermaid
graph TD
    BSP["Placa BSP\n(controlador LCD, GPIO)"]
    GFX["factory_graphics\n(gfx.c - capa de píxeles sin procesar)"]
    HW["factory_buttons\nfactory_encoder\nfactory_touch\nfactory_buzzer"]
    SD["factory_sdcard\nsdcard_mount/unmount"]

    ENTRY["factory_app_entry\napp_main()"]
    MENU["factory_menu_system\ndraw_menu, menu_move"]
    UPDATE["factory_update_actions\naction_sd_update\nrestore_otadata_from_backup"]
    VFB["factory_visual_feedback\ndraw_progress, draw_result"]
    SNAP["factory_snapshot\nsnapshot_check"]
    DISP["factory_input_dispatch\ndispatch_button\ntouch_hint_hit_test"]

    ENTRY --> MENU
    ENTRY --> DISP
    ENTRY --> UPDATE
    DISP --> MENU
    DISP --> UPDATE
    UPDATE --> VFB
    UPDATE --> SD
    MENU --> VFB
    MENU --> GFX
    VFB --> GFX
    SNAP --> GFX
    GFX --> BSP
    DISP --> HW
```

### Secuencia de inicio

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant E as app_main
    participant F as esp_flash OTA API
    participant LCD as Controlador de LCD de la placa
    participant HW as Botones/Codificador/Táctil/Zumbador
    participant SD as Tarjeta SD / Menú

    RTOS->>E: app_main() invocado
    E->>E: factory_log_silence_sd_stack()
    E->>F: restore_otadata_from_backup()
    E->>LCD: <board>_init() + retroiluminación ON
    E->>E: gfx_init()
    E->>HW: buttons_init(), encoder_init(), touch_init()
    E->>HW: buzzer_init()
    E->>F: esp_partition_find_first("app1") → indicador has_app1
    E->>SD: probe_sd_files()
    E->>SD: draw_menu()
    E->>E: entrar en el bucle infinito de eventos
```

### Bucle principal de eventos

```mermaid
flowchart TD
    L([Bucle]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- Sí --> SC[snapshot_check\nantirrebote de GPIO0]
    SNAP -- No --> ENC
    SC --> ENC[encoder_read]
    ENC -- delta --> MV[menu_move ±1]
    ENC -- 0 --> BTN
    MV --> BTN
    BTN[button_wait_press 100ms] -- BTN_1/2/3 --> DB[dispatch_button]
    BTN -- ninguno --> TCH
    DB --> TCH
    TCH[touch_read] -- nueva pulsación --> HIT[touch_hint_hit_test]
    HIT -- vbtn --> FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms delay\ndraw_button_hints]
    FB --> DB2[dispatch_button vbtn]
    DB2 --> DONE
    TCH -- sin pulsación --> DONE
    DONE --> L
```

### Flujo de copia de seguridad / restauración de datos OTA

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{magic @ 0xB040\n== 0xAA55AA55?}
    B -- No --> Z([return false - omitir])
    B -- Sí --> D[Leer las entradas de 0xB000 y 0xB020]
    D --> E{¿Ambas son todas 0xFF?}
    E -- Sí --> I
    E -- No --> G[Borrar 0x10000 + 0x11000\nVolver a escribir las entradas]
    G --> I[Borrar el sector de copia de seguridad 0xB000]
    I --> J([return true])
```

---

## Submódulos

| Submódulo | Ruta | Responsabilidad |
|---|---|---|
| `factory_app_entry` | `boards/*/Factory/main/main.c::app_main` | Inicialización de hardware, restauración OTA, arranque del menú, bucle de eventos infinito |
| `factory_menu_system` | `main.c::draw_menu, menu_move, menu_select, …` | Renderizar el menú de recuperación desplazable; gestionar la navegación; mostrar el estado |
| `factory_update_actions` | `main.c::action_sd_update, action_sd_update_res, boot_partition, …` | Grabar firmware/recursos desde SD; cambiar la partición de arranque; restauración de datos OTA |
| `factory_visual_feedback` | `main.c::draw_flashing_screen, draw_progress, draw_result, …` | Barra de progreso, pantalla de advertencia de grabación, banner de éxito/fallo, indicadores de SD |
| `factory_snapshot` | `main.c::snapshot_check, snapshot_take, snap_find_next_number` | Herramienta de desarrollo: captura RGB565 sin procesar a pantalla completa en SD activada por GPIO0 (opt-in en tiempo de compilación) |
| `factory_input_dispatch` | `main.c::dispatch_button, touch_hint_hit_test` | Normalizar codificador / botón físico / pantalla táctil en `button_id_t`; enrutar al menú o a las acciones de actualización |

---

## Variantes de placa compatibles

El módulo se duplica por placa. Todas las placas comparten la misma lógica; las diferencias se limitan al controlador LCD, las dimensiones de la pantalla y la inicialización del expansor de E/S.

| Placa | Pantalla | Bus | Especial |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | SPI | — |
| `esp32_3248s035c/r` | ST7796 | SPI | — |
| `esp32s3_4827s043c` | ILI9485 | SPI | — |
| `esp32s3_8048s043c/050c/070c` | ST7262 | RGB | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 | RGB | Expansor de E/S CH422G para SD_CS |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | — |
| `esp32s3_hmi43v3` | RM68120 | I80 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 | I80 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | Botones físicos + codificador + potenciómetro |

---

## Constantes clave (todas las placas, deben coincidir con `esp444.cpp`)

| Constante | Valor | Descripción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección de la partición de datos OTA activa |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sector de copia de seguridad anterior a la tabla de particiones |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valida que exista una copia de seguridad real |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Entrada binaria de firmware |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Entrada binaria de recursos de la interfaz de usuario |

> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` es obligatorio en el `sdkconfig` de factory porque el sector de copia de seguridad en `0xB000` se encuentra por debajo de la primera entrada de la tabla de particiones.

---

## Referencias

| Documento | Tema |
|---|---|
| `docs/Factory/factory_app_technical_doc.md` | Diseño de la app factory, integración con el bootloader |
| `docs/features/feature_resource_matrix.md` | Diseño de particiones y estrategia de slots OTA |
| `docs/architecture/display_drivers.md` | Arquitectura de controladores SPI / I80 / RGB, orientación/rotación |
| `docs/guides/esp32_memory_constraints.md` | Restricciones del heap que fundamentan el enfoque de búfer estático |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Cableado de botones físicos y codificador para `pibot_pendant_v1_0` |
