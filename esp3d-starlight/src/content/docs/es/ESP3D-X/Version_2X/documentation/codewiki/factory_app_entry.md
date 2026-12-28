---
title: "Punto de entrada de la aplicación de fábrica (`factory_app_entry`)"
---

# Punto de entrada de la aplicación de fábrica (`factory_app_entry`)

El módulo `factory_app_entry` es el **punto de entrada de la aplicación** del firmware de recuperación de fábrica. Implementa `app_main()` — la función que ESP-IDF llama inmediatamente después de que se inicia el planificador de RTOS — para cada variante de placa compatible. Su única función es interconectar todos los subsistemas de fábrica y ejecutar el bucle interactivo del menú de recuperación.

Este módulo es una hoja de la jerarquía de `factory_core`. Depende de todos los demás submódulos de fábrica, pero no contiene lógica reutilizable propia; toda la lógica de menús, flash, visual y de entrada reside en los módulos hermanos documentados en [factory_app.md](factory_app.md).

---

## Jerarquía de módulos

```
Factory_Application_&_Bootloader
└── factory_app
    └── factory_core
        ├── factory_app_entry          ← THIS MODULE (app_main per board)
        ├── factory_menu_system
        ├── factory_update_actions
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

---

## Variantes de placa admitidas

Cada placa tiene su propio `boards/<board>/Factory/main/main.c`, que se compila en un binario independiente. La lógica del punto de entrada es estructuralmente idéntica en todas las placas; las diferencias se limitan al controlador LCD, la geometría de la pantalla y la inicialización opcional del expansor de E/S.

| Placa | Controlador de pantalla | Resolución lógica | Hardware especial |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 (SPI) | 240 × 320 en vertical | — |
| `esp32_3248s035c` | ST7796 (SPI) | 320 × 480 en vertical | — |
| `esp32_3248s035r` | ST7796 (SPI) | 320 × 480 en vertical | — |
| `esp32s3_4827s043c` | ILI9485 (SPI) | 272 × 480 (vidrio rotado) | — |
| `esp32s3_8048s043c` | ST7262 (RGB) | 480 × 272 (vidrio rotado) | — |
| `esp32s3_8048s050c` | ST7262 (RGB) | 480 × 272 (vidrio rotado) | — |
| `esp32s3_8048s070c` | ST7262 (RGB) | 480 × 272 (vidrio rotado) | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | 800 × 480 | **Expansor de E/S CH422G** (SD_CS mediante EXIO3) |
| `esp32s3_bzm_tft35_gt911` | ST7796 (SPI) | 320 × 480 en vertical | — |
| `esp32s3_hmi43v3` | RM68120 (I80) | varía | Bus paralelo I80 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 (I80) | varía | Bus paralelo I80 |
| `pibot_pendant_v1_0` | ILI9341 (SPI) | 240 × 320 en vertical | Botones físicos + codificador + potenciómetro |

---

## Cómo se accede a la aplicación de fábrica

La aplicación de recuperación de fábrica se ejecuta desde la **partición de fábrica** de ESP-IDF — una región de memoria flash dedicada, separada de `app0`/`app1`. Hay dos mecanismos de entrada:

```mermaid
flowchart LR
    A([Encendido / Reinicio])
    A --> B{¿Bootloader personalizado\npresente?}

    B -- "Sí (pibot_pendant_v1_0)" --> C[Enganche del bootloader\nComprueba el botón físico]
    C -- Botón mantenido --> D[El bootloader borra otadata\n→ factory pasa a ser el arranque predeterminado]
    C -- Botón no mantenido --> E[Arranque normal\n→ firmware principal]

    B -- "No (todas las demás placas)lacas)" --> E

    E --> F[Firmware principal en ejecución]
    F -- "El usuario envía [ESP444]FACTORY" --> G["esp444.cpp:\n1. Copia de seguridad de otadata → 0xB000\n2. Establecer factory como partición de arranque\n3. esp_restart()"]
    G --> H

    D --> H([Se inicia factory app_main])
```

> **Invariante clave:** El firmware principal siempre respalda el `otadata` actual en el offset de flash `0xB000` *antes* de cambiar la partición de arranque a la de fábrica. Esto garantiza que un reinicio de la alimentación desde dentro de la recuperación vuelva a la ranura OTA correcta, y no solo a `app0`.

---

## Respaldo / restauración de los datos OTA

Una de las primeras acciones de `app_main()` — antes de la pantalla, antes de cualquier interacción con el usuario — es `restore_otadata_from_backup()`. Esta función lee y escribe directamente en la flash en bruto mediante las API `esp_flash_*`.

### Disposición de la memoria flash

```
0x0000  ┌──────────────────────────────┐
        │ Bootloader                   │
        │     ...                      │
0xB000  ├──────────────────────────────┤  ← OTADATA_BACKUP_OFFSET (4 KB sector)
        │ [0x00 – 0x1F] OTA Entry 1   │  (32 bytes)
        │ [0x20 – 0x3F] OTA Entry 2   │  (32 bytes)
        │ [0x40 – 0x43] BACKUP_MAGIC  │  = 0xAA55AA55
        │     ...                      │
0xC000  ├──────────────────────────────┤  Partition table
0xD000  ├──────────────────────────────┤  NVS
        │     ...                      │
0x10000 ├──────────────────────────────┤  ← OTADATA_OFFSET
        │ OTA data sector 0 (4 KB)     │  slot 0 descriptor
0x11000 ├──────────────────────────────┤
        │ OTA data sector 1 (4 KB)     │  slot 1 descriptor
        │     ...                      │
```

### Lógica de decisión de restauración

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{Leer el valor mágico en\n0xB040}
    B -- "≠ 0xAA55AA55" --> C([Sin copia válida - devolver false])
    B -- "== 0xAA55AA55" --> D[Leer Entry1 desde 0xB000\nLeer Entry2 desde 0xB020]
    D --> E{¿Ambas entradas\nson 0xFF?}
    E -- Sí --> F[Omitir la escritura - la memoria flash ya está limpia]
    E -- No --> G[Borrar los sectores de otadata\n0x10000 y 0x11000]
    G --> H[Escribir Entry1 → 0x10000\nEscribir Entry2 → 0x11000]
    H --> F
    F --> I[Borrar el sector de copia de seguridad 0xB000\npara que no pueda volver a activarse]
    I --> J([return true])
```

> **⚠ NOTA DE PORTABILIDAD:** `OTADATA_BACKUP_OFFSET` (`0xB000`) debe estar alineado a 4 KB y situado después del bootloader y antes de la tabla de particiones. Este valor **debe coincidir exactamente** con la constante utilizada en el `esp444.cpp` del firmware principal. El `sdkconfig` de fábrica debe incluir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` porque este sector se encuentra por debajo de la primera partición de usuario.

### Referencia de constantes OTA

Todas las placas comparten los mismos valores. Deben permanecer sincronizados con `esp444.cpp`:

| Constante | Valor | Descripción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección de flash de la partición de datos OTA activa |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Tamaño de un sector de datos OTA (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Tamaño de un descriptor de ranura OTA (bytes) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dirección de flash del sector de respaldo |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset dentro del sector de respaldo donde se encuentra la palabra mágica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Palabra mágica que confirma que existe un respaldo válido |

---

## Secuencia de inicialización

`app_main()` realiza una inicialización estricta y ordenada. La secuencia es estructuralmente idéntica en todas las placas; las llamadas a controladores específicas de cada placa aparecen en el paso de inicialización de la pantalla.

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant Entry as app_main()
    participant Flash as esp_flash / OTA API
    participant LCD as Controlador LCD de la placa
    participant GFX as capa gfx
    participant HW as Botones / Codificador / Táctil / Zumbador
    participant IO as Expansor de E/S CH422G
    participant SD as Tarjeta SD / Menú

    RTOS->>Entry: app_main() invocado
    Entry->>Entry: factory_log_silence_sd_stack()
    Note over Entry,Flash: Debe ser lo primero - protege otadata antes de cualquier otra acción
    Entry->>Flash: restore_otadata_from_backup()
    Flash-->>Entry: copia de seguridad restaurada (o ausente - ambas opciones son seguras)
    Entry->>LCD: <board>_init()
    Note over Entry,LCD: abort() si esto devuelve != ESP_OK
    Entry->>LCD: <board>_backlight(true)
    Entry->>GFX: gfx_init()
    Entry->>HW: buttons_init()
    Entry->>HW: encoder_init()
    Entry->>HW: touch_init()
    opt La placa requiere un expansor de IO (esp32s3_8048_touch_lcd_7)
        Entry->>IO: io_ch422g_configure()
        Note over Entry,IO: Debe ejecutarse después de touch_init() (bus I2C) y antes del acceso a SD
    end
    Entry->>HW: buzzer_init()
    Entry->>Flash: esp_partition_find_first(APP, "app1")
    Entry->>SD: probe_sd_files()
    Entry->>SD: draw_menu()
    opt ENABLE_SNAPSHOT definido
        Entry->>HW: gpio_config(GPIO_NUM_0) - el botón BOOT como disparador de instantánea
    end
    Entry->>Entry: entrar en un bucle de eventos infinito
```

---

## Resumen del flujo de inicio

```mermaid
flowchart TD
    Start([ESP-IDF llama a app_main]) --> SilenceLog[Silenciar los registros de la pila SD]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> InitLCD[board_init - inicialización de LCD + retroiluminación activada]
    InitLCD --> Abort{¿Inicialización correcta?}
    Abort -- No --> Die["espera de 200 ms → abort()"]
    Abort -- Sí --> InitGFX[gfx_init]
    InitGFX --> InitInput["buttons_init\nencoder_init\ntouch_init"]
    InitInput --> InitIO["io_ch422g_configure()\nsi la placa lo requiere"]
    InitIO --> InitBuzz[buzzer_init]
    InitBuzz --> DetectParts["esp_partition_find_first('app1')\n→ indicador has_app1"]
    DetectParts --> BuildMenu[Construir la matriz menu_items]
    BuildMenu --> ProbeSD[probe_sd_files]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config(GPIO_NUM_0)\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Bucle principal de eventos - infinito])
```

---

## Bucle principal de eventos

Después de la inicialización, `app_main()` entra en un bucle de sondeo infinito. No se crean tareas RTOS adicionales; toda la aplicación de fábrica se ejecuta dentro de la única tarea `app_main`.

```mermaid
flowchart TD
    L([Inicio del bucle]) --> S{ENABLE_SNAPSHOT?}
    S -- Sí --> SC["snapshot_check()\nAntirrebote de GPIO0 + captura en bruto en SD"]
    S -- No --> ENC
    SC --> ENC["encoder_read() - no bloqueante"]
    ENC -- CW > 0 --> MU["menu_move(-1)  ↑"]
    ENC -- CCW < 0 --> MD["menu_move(+1)  ↓"]
    ENC -- 0 --> BTN
    MU --> BTN
    MD --> BTN
    BTN["button_wait_press(100 ms)"] -- "BTN_1 / BTN_2 / BTN_3" --> DISP["dispatch_button(btn)"]
    BTN -- BTN_NONE --> TCH
    DISP --> TCH
    TCH["touch_read() - no bloqueante"] -- "pressed && !was_pressed" --> HIT["touch_hint_hit_test(x, y)"]
    TCH -- no hay nueva pulsación --> DONE
    HIT -- BTN_NONE --> DONE
    HIT -- vbtn --> FB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FB --> VD["dispatch_button(vbtn)"]
    VD --> DONE[Actualizar touch_was_pressed]
    DONE --> L
```

### Fuentes de entrada y temporización

| Fuente | Método de sondeo | Latencia máx. |
|---|---|---|
| Botón BOOT (solo instantánea) | Lectura directa de GPIO + antirrebote por software | ~50 ms |
| Codificador rotatorio | `encoder_read()` no bloqueante | < 1 ms |
| Botones físicos | `button_wait_press(100 ms)` bloqueante | 100 ms |
| Pantalla táctil (botones virtuales) | `touch_read()` no bloqueante + detección de pulsación | < 1 ms |

> Las placas sin botones físicos ni codificador siguen llamando a `buttons_init()` / `encoder_init()` con todos los pines configurados como `GPIO_NUM_NC`, lo que convierte esas llamadas en no-ops seguros. Esto mantiene `app_main()` estructuralmente idéntico entre familias de placas.

---

## Distribución de botones

Todas las fuentes de entrada convergen en una única llamada a `dispatch_button()` que asigna un ID de botón lógico a una acción de menú:

```mermaid
flowchart LR
    EncCW["Codificador CW → BTN_1"] --> DB["dispatch_button(btn)"]
    EncCCW["Codificador CCW → BTN_2"] --> DB
    PhysBtns["Físico BTN_1 / BTN_2 / BTN_3"] --> DB
    Touch["Táctil → hit-test → vbtn"] --> DB

    DB -- BTN_1 --> MU["menu_move(-1)  ↑"]
    DB -- BTN_2 --> MD["menu_move(+1)  ↓"]
    DB -- BTN_3 --> EA["execute_selected_action()"]
    EA --> UpdateActions["factory_update_actions"]
```

Consulte [factory_app.md](factory_app.md) → `factory_input_dispatch` y `factory_update_actions` para conocer la lógica de las acciones posteriores.

---

## Construcción del menú

La lista de elementos del menú se construye de forma dinámica en `app_main()` en función del hardware detectado (OTA de doble ranura frente a ranura única) y de los resultados del sondeo de la tarjeta SD:

```mermaid
flowchart TD
    A([Construcción del menú de inicio]) --> B["Añadir siempre: Boot app0"]
    B --> C{¿La partición app1\nexiste?}
    C -- Sí --> D["Añadir: Boot app1"]
    C -- No --> E
    D --> E["Añadir siempre: Grabar firmware desde SD → app0"]
    E --> F{¿app1 existe?}
    F -- Sí --> G["Añadir: Grabar firmware desde SD → app1"]
    F -- No --> H
    G --> H["Añadir siempre: Grabar recursos de UI desde SD"]
    H --> I["probe_sd_files()\n→ establece los indicadores fw_found / res_found"]
    I --> J["draw_menu() - renderiza la pantalla completa"]
```

Los indicadores de presencia de archivos en la SD (`FW` / `RES`) aparecen en la cabecera del menú. Se reevalúan cada vez que se vuelve a montar la tarjeta SD (por ejemplo, tras un intento de grabación fallido).

---

## Diferencias específicas de cada placa

### Inicialización del controlador LCD

Cada placa llama a un par de controladores distinto al iniciar:

| Grupo de placas | Llamada a `_init()` | Tipo de bus |
|---|---|---|
| `esp32_2432s028r`, `pibot_pendant_v1_0` | `ili9341_init()` | SPI |
| `esp32_3248s035c/r`, `esp32s3_bzm_tft35_gt911` | `st7796_init()` | SPI |
| `esp32s3_4827s043c` | `ili9485_init()` | SPI |
| `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7` | `st7262_init()` | Paralelo RGB |
| `esp32s3_hmi43v3` | RM68120 init | Paralelo I80 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 I80 init | Paralelo I80 |

Si `<board>_init()` devuelve algo distinto de `ESP_OK`, `app_main()` registra el error, espera 200 ms a que se vacíe el búfer UART y después llama a `abort()`. No existe ninguna vía de recuperación ante un fallo de la pantalla dentro de la aplicación de fábrica.

### Expandido de E/S CH422G (solo `esp32s3_8048_touch_lcd_7`)

Esta placa conecta SD_CS a través de un expandido de E/S I2C CH422G (EXIO3). El `app_main()` de fábrica debe llamar a `io_ch422g_configure()` **después** de `touch_init()` (que inicializa el bus I2C compartido) y **antes** del primer acceso a la SD mediante `probe_sd_files()`. La máscara de bits `CH422G_INITIAL_OUTPUT` (`0x2E & ~(1<<3)`) debe coincidir exactamente con `board_init.c` del firmware principal para evitar conflictos en el bus.

### Estrategia de prueba de contacto

Los tres círculos de botones virtuales (BTN_1 = ↑, BTN_2 = ↓, BTN_3 = ✓) se dibujan en la parte inferior de la pantalla. La prueba de contacto divide el área táctil en zonas:

| Ancho de pantalla | Estrategia |
|---|---|
| ≤ 320 px (vertical) | Tercios simples: `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, si no BTN_3 |
| ≥ 480 px (horizontal / grande) | Límites en el punto medio entre las coordenadas X reales de los centros de los botones: evita asignaciones incorrectas de zonas en pantallas anchas, donde una división simple en tercios no se alinearía con los círculos dibujados |

### Constantes de escalado del diseño

Las constantes de renderizado se escalan por placa para mantener proporciones consistentes entre distintos tamaños de pantalla:

| Placa / Resolución lógica | Tamaño de fuente | `BTN_CIRCLE_R` | `MENU_START_Y` | `MENU_ITEM_H` |
|---|---|---|---|---|
| 240 × 320 (ILI9341) | 8 × 16 | 20 | predeterminado | predeterminado |
| 320 × 480 (ST7796 SPI) | 11 × 21 (×4/3) | 27 | 111 | 40 |
| 272 × 480 (ILI9485) | 8 × 16 | 22 | 94 | 34 |
| 480 × 272 / 800 × 480 (ST7262) | 12 × 24 | 30 | específico de la placa | específico de la placa |

---

## Constantes de ruta de archivos SD

| Constante | Ruta | Estado |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Entrada: binario de firmware a grabar |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Renombrado tras una grabación correcta |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Renombrado tras una grabación fallida |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Entrada: binario de recursos de la interfaz de usuario |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Renombrado tras una grabación correcta |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Renombrado tras una grabación fallida |

---

## Grafo de dependencias de componentes

```mermaid
graph TD
    Entry["factory_app_entry\napp_main()"]

    Entry --> FLog["factory_logging\nfactory_log_silence_sd_stack"]
    Entry --> OTA["ESP-IDF esp_flash / esp_ota_ops\nrestore_otadata_from_backup"]
    Entry --> LCD["Controladores LCD de la placa\nboard_init / board_backlight"]
    Entry --> GFX["factory_graphics\ngfx_init"]
    Entry --> Btn["factory_buttons\nbuttons_init / button_wait_press"]
    Entry --> Enc["factory_encoder\nencoder_init / encoder_read"]
    Entry --> Tch["factory_touch\ntouch_init / touch_read"]
    Entry --> Buz["factory_buzzer\nbuzzer_init / buzzer_beep_short"]
    Entry --> IOExp["Controlador BSP CH422G\nio_ch422g_configure\nsolo específico de la placa"]

    Entry --> Menu["factory_menu_system\ndraw_menu / menu_move"]
    Entry --> Upd["factory_update_actions\nexecute_selected_action"]
    Entry --> Vis["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    Entry --> Snap["factory_snapshot\nsnapshot_check"]
    Entry --> Inp["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    Menu --> GFX
    Upd --> OTA
    Snap --> GFX
    Inp --> Menu
    Inp --> Upd
```

## Documentación relacionada

| Documento | Relación |
|---|---|
| [factory_app.md](factory_app.md) | Módulo padre — describe el alcance completo de la app de fábrica y todos los submódulos hermanos |
| [docs/Factory/](Factory/) | Notas de diseño complementarias de la app de fábrica e integración del bootloader |
| [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Contrasta con el modelo de pantalla LVGL del firmware principal; la app de fábrica usa GFX bare-metal sin LVGL |
| [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Distribución de particiones y estrategia de ranuras OTA de las que depende el mecanismo de copia de seguridad/restauración |
| [docs/hardware/pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Cableado físico de los botones y del codificador para `pibot_pendant_v1_0` |
