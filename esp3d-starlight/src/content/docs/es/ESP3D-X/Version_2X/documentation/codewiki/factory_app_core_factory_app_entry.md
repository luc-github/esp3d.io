---
title: "Factory App Core — Punto de entrada (`factory_app_core_factory_app_entry`)"
---

# Factory App Core — Punto de entrada (`factory_app_core_factory_app_entry`)

## Introducción

Este módulo es el **punto de entrada de la aplicación ESP-IDF** para el firmware de recuperación de fábrica. Implementa el único símbolo exportado que requiere ESP-IDF — `app_main` — en las cinco variantes de placa con compatibilidad activa del grupo `factory_app_core`. Su responsabilidad es:

1. Restaurar la gestión de la partición OTA desde una copia de seguridad en flash (antes de cualquier otra tarea).
2. Iniciar el hardware de pantalla y de entrada en el orden correcto específico de cada placa.
3. Detectar las particiones flash disponibles y los archivos de carga útil de la tarjeta SD.
4. Construir y renderizar el menú de recuperación.
5. Ejecutar un bucle de eventos infinito que acepta entrada de botones físicos, un codificador rotatorio y la pantalla táctil.

El módulo existe como cinco archivos fuente casi idénticos, uno por placa, que se compilan en binarios independientes. Las diferencias se limitan a la llamada al controlador LCD, las constantes de geometría de la pantalla y — en dos placas — pasos adicionales de inicialización del bus/expansor impuestos por restricciones de uso compartido de hardware.

| Archivo fuente de la placa | Controlador de pantalla | Método de entrada de fábrica |
|---|---|---|
| `boards/esp32s3_8048s070c/Factory/main/main.c` | EK9716 (RGB paralelo, 800 × 480) | Comando de software `[ESP444]FACTORY` |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | ST7796 (SPI, 320 × 480) | Comando de software `[ESP444]FACTORY` |
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | RM68120 (i80 paralelo) | Comando de software `[ESP444]FACTORY` |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | ST7796 (i80 paralelo) | Comando de software `[ESP444]FACTORY` |
| `boards/pibot_pendant_v1_0/Factory/main/main.c` | ILI9341 (SPI, 240 × 320) | Hook personalizado del bootloader (botón mantenido al encender) **o** comando de software |

---

## Módulo en contexto

`factory_app_core_factory_app_entry` es una hoja del subárbol `factory_core`. Todo el contexto de nivel superior está en [factory_core.md](factory_core.md) y [factory_app.md](factory_app.md). Los submódulos hermanos a los que `app_main` delega en tiempo de ejecución son:

| Documentación del módulo hermano | Responsabilidad |
|---|---|
| [factory_menu_system.md](factory_menu_system.md) | Modelo de datos del menú, navegación, renderizado |
| [factory_update_actions.md](factory_update_actions.md) | Grabación de firmware/recursos, selección de partición OTA |
| [factory_visual_feedback.md](factory_visual_feedback.md) | Barra de progreso, pantalla flash, visualización del resultado |
| [factory_snapshot.md](factory_snapshot.md) | Captura de pantalla de depuración en la tarjeta SD |
| [factory_input_dispatch.md](factory_input_dispatch.md) | Despacho unificado de botones/táctil/codificador |
| [factory_hardware_drivers.md](factory_app.md) | Controladores de LCD, táctil, botones, codificador y zumbador de la placa |
| [factory_graphics.md](factory_graphics.md) | Dibujo de píxeles de bajo nivel (`gfx_*`) |
| [factory_sdcard.md](factory_sdcard.md) | Montaje / desmontaje de SD / detección de presencia de archivos |
| [factory_logging.md](factory_logging.md) | Utilidades para silenciar el registro |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "factory_app_core_factory_app_entry - app_main"
        A[app_main] --> B[restore_otadata_from_backup]
        A --> C[Inicialización de hardware]
        A --> D[Detección de partición]
        A --> E[Construcción del menú]
        A --> F[Bucle principal de eventos]
    end

    subgraph "Inicialización de hardware - ordenada"
        C --> C1[factory_log_silence_sd_stack]
        C --> C2["Bus I2C + Expansor de E/S TCA9554\nsolo hmi43v3"]
        C --> C3[Inicialización del controlador de pantalla]
        C --> C4[Activación de la retroiluminación]
        C --> C5[gfx_init]
        C --> C6[buttons_init]
        C --> C7[encoder_init]
        C --> C8[touch_init]
        C --> C9[buzzer_init]
    end

    subgraph "Bucle principal de eventos"
        F --> F1["snapshot_check()\nif ENABLE_SNAPSHOT"]
        F --> F2[encoder_read]
        F --> F3["button_wait_press(100 ms)"]
        F --> F4[touch_read]
        F2 --> G[menu_move]
        F3 --> H[dispatch_button]
        F4 --> I[touch_hint_hit_test]
        I --> H
    end

    subgraph "Módulos hermanos"
        H --> J[factory_input_dispatch]
        J --> K[factory_menu_system]
        J --> L[factory_update_actions]
    end
```

---

## Rutas de entrada a la partición de fábrica

La forma en que el dispositivo alcanza `app_main` en la partición de fábrica difiere entre la placa pibot y todas las demás:

```mermaid
flowchart LR
    subgraph "pibot_pendant_v1_0"
        PB1["Power on\n+ button held"] --> PB2["Custom bootloader hook\nbootloader_before_init in hooks.c"]
        PB2 --> PB3["backup_and_erase_otadata()\nat offset 0xB000"]
        PB3 --> PB4["Establecer arranque → partición de fábrica"]
        PB4 --> PB5["esp_restart()"]
        PB5 --> PB6["app_main - partición de fábrica"]
    end

    subgraph "Todas las demás placas"
        OB1["Firmware principal en ejecución"] --> OB2["User sends\n[ESP444]FACTORY command"]
        OB2 --> OB3["esp444.cpp:\n1. Back up otadata → 0xB000\n2. Erase otadata\n3. Set boot → factory\n4. esp_restart()"]
        OB3 --> OB4["app_main - partición de fábrica"]
    end
```

> **Invariante clave:** En ambas rutas, quien llama copia la `otadata` actual en el desplazamiento de flash `0xB000` *antes* de cambiar el puntero de arranque a la partición de fábrica. `restore_otadata_from_backup()` dentro de `app_main` es simétrico con respecto a ambas rutas.

---

## Restauración de los datos OTA

La primera acción de `app_main` — antes de la pantalla, antes de cualquier interacción del usuario — es `restore_otadata_from_backup()`. Esto restaura el selector de ranura OTA de ESP-IDF para que, al reiniciar la alimentación desde dentro del modo de recuperación, se vuelva a la partición de aplicación que estaba activa previamente y no a la partición de fábrica.

### Disposición de la memoria flash (región de copia de seguridad)

```
0x00000  Bootloader
         ...
0x0B000  ◄── OTADATA_BACKUP_OFFSET (4 KB sector, below partition table)
         [0x00 – 0x1F]  OTA Entry 1     (32 bytes)
         [0x20 – 0x3F]  OTA Entry 2     (32 bytes)
         [0x40 – 0x43]  BACKUP_MAGIC    = 0xAA55AA55
         ...
0x0C000  Partition table
0x0D000  NVS
         ...
0x10000  ◄── OTADATA_OFFSET (active otadata — two 4 KB sectors)
0x11000
```

> **⚠ Se requiere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.** El offset `0xB000` está por debajo de la primera partición normal. ESP-IDF aborta las escrituras en esa zona de forma predeterminada. La aplicación de fábrica es una herramienta de recuperación intencionadamente privilegiada.

### Diagrama de flujo de decisión de restauración

```mermaid
flowchart TD
    A[app_main se inicia] --> B["esp_flash_read magic\nen 0xB040"]
    B --> C{magic ==\n0xAA55AA55?}
    C -- No --> D[Copia de seguridad no válida: se omite la restauración]
    C -- Sí --> E["Leer Entry1 de 32 bytes desde 0xB000\nLeer Entry2 de 32 bytes desde 0xB020"]
    E --> F{¿Ambas entradas\nvalen 0xFF?}
    F -- Sí --> G[Omitir escritura: la memoria flash ya está borrada]
    F -- No --> H["Borrar el sector 0x10000\nBorrar el sector 0x11000"]
    H --> I["Write Entry1 → 0x10000 if not empty\nWrite Entry2 → 0x11000 if not empty"]
    I --> J[Otadata restaurado]
    J --> K["Erase backup sector 0xB000\nprevent retrigger"]
    G --> K
    D --> L[Continuar la inicialización del hardware]
    K --> L
```

### Constantes OTA (idénticas en las cinco placas)

| Constante | Valor | Propósito |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Dirección flash del otadata activo |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Tamaño de sector de 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes por descriptor de slot OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dirección del sector de copia de seguridad |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset de la palabra mágica dentro del sector de copia de seguridad |
| `BACKUP_MAGIC` | `0xAA55AA55` | Centinela que confirma que existe una copia de seguridad válida |

> Estas constantes **deben coincidir exactamente** con los valores utilizados en `esp444.cpp` del firmware principal (todas las placas excepto pibot) o en `hooks.c` (pibot).

---

## Secuencia de inicialización de hardware

`app_main` inicializa el hardware en un orden estricto. Desviarse de este orden provoca fallos invisibles (pantalla en blanco, táctil que no responde).

### Secuencia compartida (todas las placas)

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant AM as app_main
    participant LOG as factory_log
    participant FL as esp_flash / OTA API
    participant DISP as Controlador de pantalla de la placa
    participant GFX as capa gfx
    participant HW as Botones / Codificador / Táctil / Zumbador

    RTOS->>AM: app_main() invocado
    AM->>LOG: factory_log_silence_sd_stack()
    AM->>FL: restore_otadata_from_backup()
    FL-->>AM: hecho (copia de seguridad encontrada o ausente: en ambos casos es seguro)
    Note over AM,DISP: Aquí pueden ejecutarse extras específicos de la placa: consulte la siguiente sección
    AM->>DISP: <board>_init()
    DISP-->>AM: ESP_OK o abort()
    AM->>DISP: <board>_backlight(true)
    AM->>GFX: gfx_init()
    AM->>HW: buttons_init()
    AM->>HW: encoder_init()
    AM->>HW: touch_init()
    AM->>HW: buzzer_init()
    AM->>AM: detección de partición + construcción del menú + draw_menu()
    AM->>AM: entrar en el bucle infinito de eventos
```

### Restricciones de orden específicas de cada placa

Dos placas imponen restricciones de orden adicionales debido a que comparten hardware:

```mermaid
graph LR
    subgraph "esp32s3_hmi43v3"
        H1["bus_i2c_init()\nBus I2C compartido"] --> H2["io_tca9554_configure()\nControles TCA9554:\n• Bit de retroiluminación LCD\n• Bit de reinicio del controlador táctil"]
        H2 --> H3["rm68120_init()\nInicio de la pantalla"]
        H3 --> H4["touch_init()\nBus I2C ya activo"]
    end

    subgraph "esp32s3_zx3d50ce02s_usrc_4832"
        Z1["st7796_i80_init()\nEl pulso de reinicio del panel se emite aquí"] --> Z2["GPIO TFT_LED a nivel alto\nRetroiluminación por GPIO simple"]
        Z2 --> Z3["touch_init()\nDEBE seguir a la pantalla:\nTFT_RST_PIN compartido"]
    end

    subgraph "Todas las demás placas"
        O1["<board>_init()\nInicio de la pantalla"] --> O2["<board>_backlight(true)"]
        O2 --> O3["touch_init()"]
    end
```

**Justificación de hmi43v3:** El amplificador de E/S TCA9554 controla tanto el bit de habilitación de la retroiluminación de la LCD como la línea de reinicio por hardware del controlador táctil. El amplificador debe configurarse antes de la inicialización de la pantalla (o la pantalla no será visible) y antes de `touch_init()` (o el CI táctil permanecerá en reinicio).

**Justificación de zx3d50ce02s_usrc_4832:** El panel de la pantalla y el controlador táctil FT6336U comparten un único `TFT_RST_PIN` físico. La rutina `st7796_i80_init()` emite un pulso de reinicio que libera simultáneamente el CI táctil del estado de reinicio. Llamar a `touch_init()` antes de la inicialización de la pantalla entraría en conflicto con esta secuencia de reinicio.

---

## Flujo de inicio

```mermaid
flowchart TD
    Start([ESP-IDF llama a app_main]) --> SilenceLog[factory_log_silence_sd_stack]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> BoardInit["inicialización de la pantalla de la placa\nretroiluminación de la placa activada"]
    BoardInit --> Abort{La inicialización devolvió\n¿ESP_OK?}
    Abort -- No --> Die["error de esp3d_log_e\nvTaskDelay 200 ms\nabort()"]
    Abort -- Sí --> GFX[gfx_init]
    GFX --> Input["buttons_init\nencoder_init\ntouch_init"]
    Input --> Buzzer[buzzer_init]
    Buzzer --> Parts["esp_partition_find_first app1\n→ indicador has_app1"]
    Parts --> BuildMenu[Construir la matriz menu_items]
    BuildMenu --> ProbeSD["probe_sd_files()\n→ sd_has_fw / sd_has_res"]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config GPIO_NUM_0\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Bucle principal de eventos])
```

---

## Detección de la partición y construcción del menú

Tras la inicialización del hardware, `app_main` detecta el diseño de la memoria flash y construye el menú en consecuencia:

```mermaid
flowchart TD
    A[Construcción del menú de inicio] --> B["Añadir: Arrancar app0 - siempre"]
    B --> C{app1 partition\nexists?}
    C -- Sí --> D["Añadir: Arrancar app1"]
    C -- No --> E
    D --> E["Añadir: Grabar firmware SD → app0 - siempre"]
    E --> F{¿Existe app1?}
    F -- Sí --> G["Añadir: Grabar firmware SD → app1"]
    F -- No --> H
    G --> H["Añadir: Grabar recursos de UI SD - siempre"]
    H --> I["probe_sd_files()\nMontar SD, comprobar esp3dfw.bin\ny ui_resources.bin, desmontar"]
    I --> J[draw_menu\nmostrar los indicadores FW / RES en la cabecera]
```

`probe_sd_files()` monta la tarjeta SD, comprueba la existencia de los archivos y a continuación la desmonta de inmediato. Los resultados (`sd_has_fw`, `sd_has_res`) controlan los indicadores visuales "FW" y "RES" en la línea de cabecera del menú. Las convenciones de nombres de los archivos SD están documentadas en [factory_sdcard.md](factory_sdcard.md).

---

## Bucle principal de eventos

Tras la inicialización, `app_main` entra en un bucle de sondeo infinito. No se crean tareas RTOS adicionales; toda la aplicación de fábrica se ejecuta dentro de la única tarea `app_main`.

```mermaid
flowchart TD
    LOOP["while (1)"] --> SNAP{"ENABLE_SNAPSHOT\n¿definido?"}
    SNAP -- Sí --> SC["snapshot_check()\nantirrebote del botón GPIO0 / BOOT\n+ captura en SD"]
    SNAP -- No --> ENC
    SC --> ENC

    ENC["encoder_read()\nsin bloqueo"] --> ENC_UP{enc > 0?}
    ENC_UP -- Sí --> MU["menu_move(-1)  desplazar hacia arriba"]
    ENC_UP -- No --> ENC_DN{enc < 0?}
    ENC_DN -- Sí --> MD["menu_move(+1)  desplazar hacia abajo"]
    ENC_DN -- No --> BTN
    MU --> BTN
    MD --> BTN

    BTN["button_wait_press(100 ms)\nbloqueante con tiempo límite"] --> DB["dispatch_button(btn)"]
    DB --> TCH

    TCH["touch_read()\nno bloqueante"] --> TP{"pressed &&\n!touch_was_pressed?"}
    TP -- No --> TWP
    TP -- Sí --> HT["touch_hint_hit_test(x, y)"]
    HT --> VB{vbtn != BTN_NONE?}
    VB -- No --> TWP
    VB -- Sí --> VFDB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay 80 ms\ndraw_button_hints()"]
    VFDB --> DB2["dispatch_button(vbtn)"]
    DB2 --> TWP
    TWP["touch_was_pressed = touch.pressed"] --> LOOP
```

### Fuentes de entrada unificadas por `dispatch_button`

Las tres fuentes de entrada se resuelven en `dispatch_button(button_id_t)`:

| Fuente de entrada | Condición | Se asigna a |
|---|---|---|
| `BTN_1` físico | pulsación | `menu_move(-1)` — desplazar hacia arriba |
| `BTN_2` físico | pulsación | `menu_move(+1)` — desplazar hacia abajo |
| `BTN_3` físico | pulsación | `execute_selected_action()` — confirmar |
| Paso horario del codificador | `encoder_read() > 0` | `menu_move(-1)` |
| Paso antihorario del codificador | `encoder_read() < 0` | `menu_move(+1)` |
| Zona táctil BTN_1 | toque | `menu_move(-1)` |
| Zona táctil BTN_2 | toque | `menu_move(+1)` |
| Zona táctil BTN_3 | toque | `execute_selected_action()` |

En las placas ESP32-S3 sin hardware físico, `BUTTON_n_PIN` y `ENCODER_n_PIN` son `GPIO_NUM_NC`. Las llamadas de inicialización y de lectura correspondientes no ejecutan ninguna operación de forma silenciosa; el táctil es la única entrada operativa.

Para ver los detalles de la implementación del despacho, consulte [factory_input_dispatch.md](factory_input_dispatch.md).

### Antirrebote táctil

Un detector de flanco de subida evita que se dispare de nuevo mientras se mantiene el dedo apoyado:

```c
touch_point_t touch = touch_read();
if (touch.pressed && !touch_was_pressed) {
    /* rising edge only — handle once per press */
    button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
    if (vbtn != BTN_NONE) {
        draw_button_hint_pressed(vbtn);
        buzzer_beep_short();
        vTaskDelay(pdMS_TO_TICKS(80));
        draw_button_hints();
        dispatch_button(vbtn);
    }
}
touch_was_pressed = touch.pressed;
```

La pausa de 80 ms entre `draw_button_hint_pressed` y `dispatch_button` proporciona una respuesta visible de pulsación antes de ejecutar la acción.

### Estrategia de prueba de impacto táctil

Las tres zonas de botones virtuales cubren la parte inferior de la pantalla. La prueba de impacto utiliza diferentes estrategias de límites de columna según el ancho del lienzo:

| Ancho del lienzo | Estrategia |
|---|---|
| ≤ 320 px (vertical) | Tercios simples: `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, si no BTN_3 |
| ≥ 480 px (horizontal / grande) | Límites en el punto medio entre las coordenadas X reales de los centros de los círculos renderizados: evita asignaciones incorrectas de zona en pantallas anchas, donde una división simple en tercios no se alinea con los iconos renderizados |

---

## Subsistema opcional de instantáneas

Cuando se define `ENABLE_SNAPSHOT`, `app_main` configura `GPIO_NUM_0` (botón BOOT) como una entrada adicional. Pulsarlo en cualquier momento captura la pantalla completa en un archivo `.raw` numerado en la tarjeta SD. Esta es una función de control de calidad/depuración; las compilaciones de producción dejan `ENABLE_SNAPSHOT` sin definir.

```mermaid
flowchart LR
    GPIO0["GPIO_NUM_0 pulsado"] --> SC["snapshot_check()"]
    SC --> ST["snapshot_take()"]
    ST --> MNT["sdcard_mount()"]
    MNT --> FN["snap_find_next_number()\nescanear snap000.raw … snap999.raw"]
    FN --> GB["gfx_snapshot_begin(filepath)"]
    GB --> RD{"¿Grabando\nahora?"}
    RD -- Sí --> RF["draw_flashing_screen()\ndraw_progress(last %)"]
    RD -- No --> RM["draw_menu()"]
    RF --> GE["gfx_snapshot_end()\ncerrar archivo, desmontar"]
    RM --> GE
```

Para más detalle, consulte [factory_snapshot.md](factory_snapshot.md).

---

## Convención de nombres de archivos en SD

| Ruta | Significado |
|---|---|
| `/sdcard/esp3dfw.bin` | Imagen de firmware para grabar |
| `/sdcard/esp3dfw.ok` | Renombrado desde `.bin` tras una grabación correcta |
| `/sdcard/esp3dfw.bad` | Renombrado desde `.bin` tras una grabación fallida |
| `/sdcard/ui_resources.bin` | Imagen de la partición de recursos de la interfaz de usuario |
| `/sdcard/ui_resources.ok` | Renombrado tras una grabación correcta |
| `/sdcard/ui_resources.bad` | Renombrado tras una grabación fallida |
| `/sdcard/snap000.raw` … | Instantáneas de pantalla de depuración (solo en compilaciones con `ENABLE_SNAPSHOT`) |

---

## Adaptación a una nueva placa

Al añadir una nueva placa:

1. **Copie** el `main.c` existente más cercano (coincida con el tipo de bus de pantalla: SPI, i80 o RGB).
2. **Sustituya** la inclusión de la pantalla y la llamada de inicialización (`<board>_init()`, `<board>_backlight()`).
3. **Comprueba si comparten el reset:** si la pantalla y el táctil comparten un pin de reset, `touch_init()` **debe** ir después de la inicialización de la pantalla (consulte `zx3d50ce02s_usrc_4832`).
4. **Comprueba el amplificador de E/S:** si algún amplificador controla el retroiluminado o el reset del táctil, añade la inicialización del bus y del amplificador antes de la inicialización de la pantalla (consulte `hmi43v3`).
5. **Mantenga `OTADATA_BACKUP_OFFSET` sincronizado** con el valor del `esp444.cpp` del firmware principal (o de `hooks.c` en placas basadas en bootloader). Recalcúlelo si el bootloader de la nueva placa se extiende más allá de `0xB000`.
6. **Asegúrese** de que el `sdkconfig` de fábrica establezca `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.
7. **Escale las constantes de diseño** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `BTN_CIRCLE_R`, límites de las columnas táctiles) para la resolución de destino. Los comentarios en el código de los archivos existentes documentan las proporciones de escalado utilizadas.

---

## Gráfico de dependencias de componentes

```mermaid
graph TD
    AM["factory_app_core_factory_app_entry\napp_main()"]

    AM --> ESPAPI["ESP-IDF\nesp_flash · esp_ota_ops\nesp_partition · esp_system"]
    AM --> FLOG["factory_logging\nfactory_log_silence_sd_stack"]
    AM --> DISP["Board display driver\nfactory_hardware_drivers"]
    AM --> GFX["factory_graphics\ngfx_init"]
    AM --> BTN["factory_buttons\nbuttons_init / button_wait_press"]
    AM --> ENC["factory_encoder\nencoder_init / encoder_read"]
    AM --> TCH["factory_touch\ntouch_init / touch_read"]
    AM --> BUZ["factory_buzzer\nbuzzer_init / buzzer_beep_short"]

    AM --> MENU["factory_menu_system\ndraw_menu / menu_move"]
    AM --> UPD["factory_update_actions\nexecute_selected_action"]
    AM --> VIS["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    AM --> SNAP["factory_snapshot\nsnapshot_check"]
    AM --> INP["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    MENU --> GFX
    UPD --> ESPAPI
    SNAP --> GFX
    INP --> MENU
    INP --> UPD

    subgraph "solo hmi43v3"
        AM --> I2C["esp_lcd I2C bus\nbus_i2c_init"]
        AM --> EXPR["TCA9554 IO expander\nio_tca9554_configure"]
    end
```
