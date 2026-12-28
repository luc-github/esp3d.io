---
title: "esp32_3248s035c — Aplicación de recuperación de fábrica"
---

# esp32_3248s035c — Aplicación de recuperación de fábrica

## Introducción

El módulo `esp32_3248s035c_factory` es el **firmware de recuperación independiente** de la placa ESP32-3248S035C, un panel TFT de 320×480 con táctil capacitivo. Reside íntegramente dentro de `boards/esp32_3248s035c/Factory/` y se compila como un proyecto ESP-IDF aparte, completamente independiente del firmware principal del mando.

A diferencia de las placas con botones físicos de recuperación (p. ej. `pibot_pendant_v1_0`), la ESP32-3248S035C **no tiene botones físicos conectados a nivel de GPIO** (`BUTTON_n_PIN = GPIO_NUM_NC`). Se entra en recuperación exclusivamente mediante el **comando de software `[ESP444]FACTORY`** desde el firmware principal, que hace una copia de seguridad de los datos OTA y cambia la partición de arranque. Después, la aplicación de fábrica restaura esa copia al arrancar, antes de presentar el menú navegable por táctil.

**Responsabilidades clave:**
- Restaurar los datos de la partición OTA escritos por el firmware principal antes de la entrada
- Presentar un menú de recuperación navegable por táctil en la pantalla ST7796
- Grabar actualizaciones de firmware desde la tarjeta SD (`esp3dfw.bin` → `app0` / `app1`)
- Grabar actualizaciones de recursos de la interfaz desde la tarjeta SD (`ui_resources.bin` → `ui_resources`)
- Reiniciar en la partición OTA seleccionada bajo demanda

---

## Perfil de hardware

| Característica | Detalle |
|---|---|
| SoC | ESP32 (PCNT de un solo núcleo, sin PSRAM) |
| Pantalla | ST7796 SPI TFT — 320 × 480 px, vertical |
| Táctil | GT911 capacitivo (I2C) — coordenadas precalibradas por el IC |
| Botones físicos | **Ninguno** — `BUTTON_1/2/3_PIN = GPIO_NUM_NC` |
| Codificador rotatorio | **Ninguno** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Zumbador | **Ninguno** — `BUZZER_PIN = GPIO_NUM_NC` |
| Tarjeta SD | SPI (host separado del SPI de la pantalla) |
| Fuente | Bitmap 11 × 21 px (`font11x21`) |
| Bootloader personalizado | **No** — la entrada de arranque es solo por software mediante `[ESP444]` |

> **Patrón de stub periférico:** Los controladores de los botones, el codificador y el zumbador se inicializan y se consultan en `app_main` exactamente igual que en las placas que _sí_ tienen esas piezas. Cada controlador se protege frente a `GPIO_NUM_NC` y se convierte en un no-op seguro. Esto permite que el árbol de fuentes de Factory sea idéntico entre variantes de placa con una sobrecarga mínima de `#ifdef`.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Factory["Aplicación de fábrica - boards/esp32_3248s035c/Factory/"]
        MAIN["main.c\napp_main · sistema de menús\nAcciones OTA · dibujo de la interfaz"]
        GFX["gfx.c\nRenderizado de píxeles\nCaptura de instantáneas"]
        ST7796["st7796.c\nControlador de pantalla SPI"]
        TOUCH["touch.c\nEnvoltura de sondeo GT911"]
        SDCARD["sdcard.c\nMontaje VFS de SD SPI"]
        BUTTONS["buttons.c\nStubs GPIO (NC)"]
        ENCODER["encoder.c\nStubs PCNT (NC)"]
        BUZZER["buzzer.c\nStubs GPIO (NC)"]
        FACTLOG["factory_log.h\nPuerta de registro de depuración"]
    end

    subgraph Shared["Controladores de hardware compartidos"]
        GT911["touch_gt911\nhardware/common/drivers"]
        I2C["bus_i2c\nhardware/common/drivers"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        OTA["esp_ota_ops"]
        FLASH["esp_flash / esp_partition"]
        SPI["controlador maestro SPI"]
        VFS["esp_vfs_fat / sdspi"]
        PCNT["pulse_cnt"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> FACTLOG
    MAIN --> OTA
    MAIN --> FLASH

    GFX --> ST7796
    ST7796 --> SPI

    TOUCH --> GT911
    GT911 --> I2C

    SDCARD --> VFS
    ENCODER --> PCNT
```

---

## Relaciones entre componentes

```mermaid
graph LR
    subgraph "Canal de renderizado"
        MAIN_DRAW["draw_menu()\ndraw_progress()\ndraw_result()"]
        GFX_API["gfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_string"]
        LINEBUF["line_buf[320] estático\n(evita asignación en el heap)"]
        GFX_FLUSH["gfx_flush()\n(interno)"]
        ST7796_FLUSH["st7796_flush()\nEscritura SPI por fragmentos"]
        SNAP_WRITE["snap_write()\nEspejo de píxeles a archivo"]
    end

    MAIN_DRAW --> GFX_API
    GFX_API --> LINEBUF
    GFX_API --> GFX_FLUSH
    GFX_FLUSH --> ST7796_FLUSH
    GFX_FLUSH -.->|"ENABLE_SNAPSHOT"| SNAP_WRITE

    subgraph "Canal de entrada"
        LOOP["Bucle principal"]
        ENC["encoder_read()"]
        BTN["button_wait_press()"]
        TCH["touch_read()"]
        HIT["touch_hint_hit_test()"]
        DISPATCH["dispatch_button()"]
    end

    LOOP --> ENC
    LOOP --> BTN
    LOOP --> TCH
    TCH --> HIT
    HIT --> DISPATCH
    ENC --> DISPATCH
    BTN --> DISPATCH
```

---

## Secuencia de arranque e inicialización

La función `app_main` sigue un orden estricto. Los datos de OTA deben restaurarse **antes** de cualquier inicialización de la pantalla o de los periféricos para garantizar un estado de partición correcto incluso si se corta la alimentación del dispositivo durante la sesión de recuperación.

```mermaid
sequenceDiagram
    participant FW as Firmware principal<br/>(esp444.cpp)
    participant BL as Bootloader
    participant APP as app_main

    FW->>FW: Copia de seguridad de otadata → 0xB000
    FW->>BL: esp_ota_set_boot_partition("factory")
    FW->>FW: esp_restart()
    BL->>APP: Arrancar la partición de fábrica

    APP->>APP: factory_log_silence_sd_stack()
    APP->>APP: restore_otadata_from_backup()
    note over APP: Leer el valor mágico @ 0xB040<br/>Restaurar → 0x10000<br/>Borrar el sector de copia de seguridad

    APP->>APP: st7796_init() + retroiluminación activada
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init()
    APP->>APP: touch_init() [GT911 vía I2C]
    APP->>APP: buzzer_init()

    APP->>APP: Detectar las particiones app0/app1
    APP->>APP: probe_sd_files()
    note over APP: Montar SD, comprobar<br/>esp3dfw.bin & ui_resources.bin<br/>Desmontar SD

    APP->>APP: Construir menu_items[]
    APP->>APP: draw_menu()
    APP->>APP: Entrar en el bucle principal de eventos
```

---

## Mecanismo de copia de seguridad / restauración de OTA

Este mecanismo garantiza que la placa pueda volver a la aplicación OTA correcta incluso después de un corte de alimentación durante la recuperación. El firmware principal escribe la copia de seguridad; la aplicación de fábrica la lee y la restaura.

```mermaid
flowchart TD
    A["El firmware principal recibe\n[ESP444]FACTORY"] --> B["esp444.cpp:\nLeer otadata → 0x10000\nEscribir respaldo → 0xB000\nEscribir valor mágico 0xAA55AA55 @ 0xB040"]
    B --> C["esp_ota_set_boot_partition('factory')\nesp_restart()"]
    C --> D["app_main() de Factory:\nrestore_otadata_from_backup()"]
    D --> E{Valor mágico @ 0xB040\n== 0xAA55AA55?}
    E -- No --> F["Omitir restauración\n(no hay respaldo)"]
    E -- Sí --> G["Leer entradas desde 0xB000"]
    G --> H{Ambas entradas\n¿todas 0xFF?}
    H -- Sí --> I["Omitir escritura\n(el respaldo estaba vacío)"]
    H -- No --> J["Borrar 0x10000 (2 sectores)\nVolver a escribir las entradas"]
    J --> K["Borrar el sector de copia de seguridad 0xB000\n(evitar una doble restauración)"]
    I --> K
    F --> L["Continuar la inicialización"]
    K --> L
```

> **Restricciones de direcciones de memoria flash (no cambiar sin recalcular):**
>
> | Símbolo | Valor | Función |
> |---|---|---|
> | `OTADATA_BACKUP_OFFSET` | `0xB000` | Dónde se almacena la copia de seguridad |
> | `OTADATA_OFFSET` | `0x10000` | Ubicación real de los datos de OTA |
> | `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento de la palabra mágica dentro del sector de copia de seguridad |
> | `BACKUP_MAGIC` | `0xAA55AA55` | Centinela para detectar una copia de seguridad válida |
>
> El sector de copia de seguridad se sitúa entre el final del bootloader y la tabla de particiones (`0xC000`). El `sdkconfig` de fábrica debe establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` porque borrar por debajo de la primera partición normalmente está bloqueado por ESP-IDF. Estos valores deben coincidir exactamente con `esp444.cpp` en el firmware principal.

---

## Sistema de menús

### Estructura

El menú es una lista indexada simple de entradas `menu_item_t`, construida dinámicamente al arrancar en función de las particiones detectadas y del contenido de la SD.

```c
typedef struct {
    const char *label;     // display text
    menu_action_t action;  // enum: BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | ...
    uint16_t color;        // RGB565 text color (when not selected)
} menu_item_t;
```

### Elementos construidos en tiempo de ejecución

| Condición | Elemento añadido |
|---|---|
| Siempre | `Boot app0` |
| Existe la partición `app1` | `Boot app1` |
| Siempre | `SD -> app0` |
| Existe la partición `app1` | `SD -> app1` |
| Siempre | `SD -> resources` |

### Diseño de pantalla (320 × 480 px)

```
┌──────────────────────────────┐  ← y=0
│  Recovery v1.x.x             │  y=13  (title, cyan)
│──────────────────────────────│  y=40  (separator)
│  Active: app0                │  y=53  (yellow)
│  SD: FW RES                  │  y=81  (SD indicators)
│──────────────────────────────│  y=104 (separator)
│ ▶ Boot app0                  │  y=111 (menu item 0, highlighted)
│   Boot app1                  │  y=151 (menu item 1)
│   SD -> app0                 │  y=191 (menu item 2)
│   SD -> app1                 │  y=231 (menu item 3)
│   SD -> resources            │  y=271 (menu item 4)
│                              │
│──────────────────────────────│  y=377 (separator before status)
│  Power off to cancel         │  y=384 (status / footer zone)
│──────────────────────────────│  y=417 (button bar separator)
│   [↑]      [↓]      [✓]    │  y=449 (circle icon centers)
└──────────────────────────────┘  ← y=480
```

### Navegación táctil

Como esta placa no tiene botones físicos, tres zonas de botones virtuales ocupan toda la barra inferior (`y ≥ 417`). Las columnas táctiles son mucho más anchas que los círculos dibujados para asegurar un objetivo táctil fiable.

```mermaid
flowchart LR
    subgraph "Barra inferior (y ≥ 417)"
        Z1["Columna 0..106\nBTN_1 = ARRIBA ↑"]
        Z2["Columna 107..213\nBTN_2 = ABAJO ↓"]
        Z3["Columna 214..320\nBTN_3 = OK ✓"]
    end

    touch_read --> touch_hint_hit_test
    touch_hint_hit_test --> Z1 & Z2 & Z3
    Z1 & Z2 & Z3 --> dispatch_button
    dispatch_button --> menu_move & execute_selected_action
```

**Secuencia de retroalimentación de la pulsación táctil:**
1. Redibujar el círculo presionado en `BTN_PRESSED_COLOR` (violeta)
2. Llamar a `buzzer_beep_short()` — silencioso en esta placa (zumbador NC)
3. Retardo de 80 ms para la confirmación perceptiva
4. Restaurar la barra de indicaciones a los colores normales
5. Llamar a `dispatch_button(vbtn)`

---

## Operaciones de grabación desde la tarjeta SD

Ambas operaciones siguen el mismo patrón: montar → verificar → grabar en bloques de 1 KB → renombrar el archivo de resultado → reiniciar.

```mermaid
flowchart TD
    subgraph "Flasheo de firmware - action_sd_update(etiqueta)"
        A1["sdcard_mount()"] --> B1{esp3dfw.bin\n¿existe?}
        B1 -- No --> ERR1["show_status: No hay esp3dfw.bin"]
        B1 -- Sí --> C1["Validar tamaño ≤ tamaño de la partición"]
        C1 --> D1["draw_flashing_screen()"]
        D1 --> E1["esp_ota_begin()"]
        E1 --> F1["Bucle: fread 1 KB\n→ esp_ota_write()\n→ draw_progress()"]
        F1 --> G1["esp_ota_end()"]
        G1 --> H1["esp_ota_set_boot_partition(label)"]
        H1 --> I1["renombrar → esp3dfw.ok\nesp_restart()"]
        G1 -- fallo --> J1["esp_ota_abort()\nrenombrar → esp3dfw.bad\ndraw_menu()"]
    end

    subgraph "Flasheo de recursos - action_sd_update_res()"
        A2["sdcard_mount()"] --> B2{ui_resources.bin\n¿existe?}
        B2 -- No --> ERR2["show_status: No hay ui_resources.bin"]
        B2 -- Sí --> B2H["Leer y registrar la cabecera\nde compilación de 16 bytes\n('ESP3' + cadena de variante)"]
        B2H --> C2["Validar que el tamaño ≤ tamaño de la partición"]
        C2 --> D2["draw_flashing_screen()"]
        D2 --> E2["esp_partition_erase_range()\n(partición ui_resources completa)"]
        E2 --> F2["Bucle: fread 1 KB\n→ esp_partition_write()\n→ draw_progress()"]
        F2 --> I2["renombrar → ui_resources.ok\nesp_restart()"]
        F2 -- fallo --> J2["renombrar → ui_resources.bad\ndraw_menu()"]
    end
```

**Ciclo de vida del archivo en SD:**

| Archivo SD | Si tiene éxito | Si falla |
|---|---|---|
| `esp3dfw.bin` | Renombrado → `esp3dfw.ok` | Renombrado → `esp3dfw.bad` |
| `ui_resources.bin` | Renombrado → `ui_resources.ok` | Renombrado → `ui_resources.bad` |

El patrón de renombrado según el resultado evita una grabación accidental de nuevo en la siguiente sesión de recuperación y, al mismo tiempo, conserva el binario para su inspección posterior.

**Cabecera de compilación de `ui_resources.bin`:** La acción de grabación de recursos lee los primeros 16 bytes del archivo antes de grabarlo. Si el archivo comienza con `ESP3`, los 12 bytes siguientes se registran como cadena de variante (`FACTORY_LOGD`). Esto permite detectar de forma temprana un binario de variante incorrecta (tipo de firmware CNC o transporte incorrecto) sin abortar la grabación; por ahora se trata solo de un aviso en el registro.

---

## Subsistema de gráficos

### Modelo de renderizado

Todo el dibujo se realiza mediante un único búfer estático `line_buf[320]`: no hay asignación dinámica. Cada primitiva de dibujo rellena el búfer y llama a `gfx_flush()`, que serializa los datos a la ST7796 vía SPI y, opcionalmente, duplica el contenido en el archivo de instantánea.

```mermaid
flowchart LR
    Primitive["gfx_hline / gfx_fill_rect\ngfx_draw_char / gfx_rect"] --> LineBuf["line_buf[320]\nRGB565 big-endian"]
    LineBuf --> gfx_flush["gfx_flush(x0,y0,x1,y1,data,count)"]
    gfx_flush --> SPI["st7796_flush()\nSPI DMA por fragmentos"]
    gfx_flush -.->|"s_snap_file != NULL"| snap_write["snap_write()\nfseek + fwrite\nun-swap por píxel"]
```

**Nota sobre el intercambio de bytes:** los píxeles RGB565 se almacenan en big-endian para el bus SPI (`(color >> 8) | (color << 8)`). `snap_write` revierte este intercambio antes de escribir en el archivo, de modo que el archivo de captura en bruto contiene píxeles RGB565 little-endian nativos.

### Sistema de instantáneas (`ENABLE_SNAPSHOT`)

La función de instantáneas es una opción de compilación exclusiva para depuración. Cuando está activada, pulsar **GPIO0** (el botón BOOT físico, independiente de los botones virtuales en pantalla) provoca una captura de pantalla completa en la tarjeta SD.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (botón BOOT)
    participant snap as snapshot_check()
    participant gfx as gfx_snapshot_begin/end
    participant draw as Redibujo completo
    participant SD as Archivo de la tarjeta SD

    GPIO0->>snap: Nivel LOW detectado
    snap->>snap: Antirrebote de 50ms
    snap->>SD: sdcard_mount()
    snap->>snap: snap_find_next_number()
    snap->>gfx: gfx_snapshot_begin("/sdcard/snap001.raw")
    gfx->>SD: Escribir cabecera: [width:u32][height:u32]
    gfx->>SD: Prellenar SCREEN_W×SCREEN_H×2 bytes con 0x00
    snap->>draw: draw_menu() O draw_flashing_screen()+draw_progress()
    draw-->>gfx: Todas las llamadas a gfx_flush() también invocan a snap_write()
    snap->>gfx: gfx_snapshot_end()
    gfx->>SD: fclose()
    snap->>GPIO0: Esperar la liberación + antirrebote de 50ms
```

**Formato de archivo sin procesar:**

```
Offset   Size      Content
0        4 bytes   width  (uint32_t, little-endian) = 320
4        4 bytes   height (uint32_t, little-endian) = 480
8        307200 B  Raw RGB565 pixels, native endian, row-major
                   Total: 8 + 320×480×2 = 307,208 bytes
```

> Los archivos se pueden convertir a PNG con la utilidad `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` (compartida entre placas).

Durante una operación de grabación, `s_snap_in_flash = true` y `s_flash_last_percent` registran el estado actual para que una instantánea tomada a mitad de la grabación capture una vista de progreso significativa en lugar de un fotograma de menú obsoleto.

---

## Controlador de pantalla ST7796

El controlador de `st7796.c` se reimplementa de forma independiente, sin dependencia de `esp_lcd` ni de `esp3d_log`, para reducir al mínimo el uso de memoria de la aplicación de fábrica. La secuencia de inicialización replica el componente compartido `hardware/common/drivers/disp_st7796` que utiliza el firmware principal. Consulte [display_spi_drivers](display_spi_drivers.md) para ver el equivalente en el firmware principal.

```mermaid
sequenceDiagram
    participant APP as st7796_init()
    participant SPI as maestro SPI de ESP-IDF
    participant LCD as Panel ST7796

    APP->>SPI: spi_bus_free() [limpiar el estado anterior del firmware principal]
    APP->>SPI: spi_bus_initialize(TFT_HOST)
    APP->>SPI: spi_bus_add_device(freq=TFT_SPI_FREQ_HZ)

    alt TFT_RST es un GPIO válido
        APP->>LCD: RST LOW 10ms → HIGH 120ms
    else TFT_RST == GPIO_NUM_NC
        APP->>LCD: CMD 0x01 (reinicio de software) + 150ms
    end

    APP->>LCD: CMD 0x11 (salida de suspensión) + 120ms
    APP->>LCD: CMD 0x36 MADCTL = 0x48 (vertical, BGR)
    APP->>LCD: CMD 0x3A formato de píxel = 0x55 (RGB565)
    APP->>LCD: CMD 0xF0 / 0xE0 / 0xE1 (ajuste de gamma)
    APP->>LCD: CMD 0x29 (pantalla ON) + 50ms
```

**Escritura de píxeles (st796_flush):**
- Establece el rango de direcciones de columna (0x2A) y el rango de direcciones de fila (0x2B)
- Envía el comando de escritura de memoria (0x2C)
- Transmite los datos de píxeles en bloques de sondeo SPI de ≤4096 bytes

**Manejo del reinicio:** En esta variante de placa `TFT_RST` puede ser `GPIO_NUM_NC`. El controlador lo detecta en tiempo de ejecución mediante `GPIO_IS_VALID_GPIO()` y recurre al comando de reinicio por software del ST7796 (0x01), igual que el comportamiento del controlador compartido del firmware principal.

---

## Controlador táctil GT911

`touch.c` es un envoltorio ligero de sondeo sobre el componente compartido `hardware/common/drivers/touch_gt911`. A diferencia del homólogo resistivo (`esp32_3248s035r`), que requiere una calibración en tiempo de ejecución mediante `calibrate()` y lecturas en bruto de `read_reg12()`, el GT911 informa directamente de coordenadas precalibradas y precisas al píxel. Consulte [touch_drivers](touch_drivers.md) para conocer la API completa del controlador.

```mermaid
flowchart LR
    touch_init --> bus_i2c_init
    touch_init --> touch_gt911_configure
    touch_read --> touch_gt911_read
    touch_gt911_read --> pt["touch_point_t\n{pressed, x, y}"]
```

El `touch_gt911_config_t` pasa `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG` y `TOUCH_MIRROR_Y_FLAG` desde `hw_config.h` directamente al controlador compartido — no es necesario ningún remapeo de coordenadas a nivel de la aplicación de fábrica.

---

## Stubs de periféricos

El ESP32-3248S035C se entrega sin botones físicos, codificador ni zumbador. Los tres controladores se protegen contra `GPIO_NUM_NC` con el mismo patrón de protección `pin_bit()` utilizado en todo el código:

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Esto evita un aviso de desplazamiento negativo en tiempo de compilación con `GPIO_NUM_NC` (= -1) cuando el valor se usa en expresiones `1ULL << pin`. Los controladores siguen siendo totalmente funcionales si se llegaran a ocupar pines.

| Comportamiento | `buttons_init()` | `encoder_init()` | `buzzer_init()` |
|---|---|---|---|
| Máscara de pin = 0 | Sale de forma anticipada, sin `gpio_config` | Sale de forma anticipada (`!GPIO_IS_VALID_GPIO`) | Sale de forma anticipada |
| Llamada de lectura | `button_wait_press()` → `BTN_NONE` tras el tiempo de espera | `encoder_read()` → `0` | `buzzer_beep_short()` → retorno inmediato |

---

## Sistema de registro de fábrica

`factory_log.h` proporciona una puerta de depuración en tiempo de compilación independiente de los niveles de registro de `sdkconfig`, controlada por la opción de CMake `ENABLE_FACTORY_DEBUG_LOG`.

| Modo de compilación | `FACTORY_LOG_LEVEL` | Comportamiento de `FACTORY_LOGD` |
|---|---|---|
| Producción (`OFF`) | `0` | Se compila fuera (coste nulo) |
| Depuración (`ON`) | `1` | Se expande a `ESP_LOGI` |

`factory_log_silence_sd_stack()` es la primera llamada en `app_main`. Silencia en tiempo de ejecución las etiquetas muy locuaces del subsistema SD de ESP-IDF, evitando que contaminen la salida UART incluso cuando `FACTORY_LOG_LEVEL=1` eleva globalmente el límite de registro de sdkconfig a INFO.

| Etiqueta silenciada | Subsistema |
|---|---|
| `sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common` | Controlador del host SD |
| `sdspi`, `sd_diskio` | Interfaz SPI SD |
| `vfs_fat_sdmmc`, `fatfs` | Capa FAT VFS |

---

## Bucle principal de eventos

```mermaid
flowchart TD
    START["Entrar en el bucle principal"]
    SNAP{"ENABLE_SNAPSHOT:\n¿GPIO0 pulsado?"}
    ENC["encoder_read()\ndevuelve ±1 clic"]
    BTN["button_wait_press(100ms)\ndevuelve BTN_NONE en esta placa"]
    TCH["touch_read() - no bloqueante"]
    HIT["touch_hint_hit_test(x, y)"]
    FEEDBACK["Dibujar círculo presionado\nbuzzer_beep_short()\nRetardo de 80ms\nRestaurar indicaciones"]
    DISPATCH["dispatch_button(btn)"]
    MENU_UP["menu_move(-1)"]
    MENU_DN["menu_move(+1)"]
    ACTION["execute_selected_action()"]

    START --> SNAP
    SNAP -- Sí --> snapshot_take --> ENC
    SNAP -- No --> ENC
    ENC -- enc gt 0 --> MENU_UP --> BTN
    ENC -- enc lt 0 --> MENU_DN --> BTN
    ENC -- enc eq 0 --> BTN
    BTN -- BTN_NONE --> TCH
    BTN -- BTN_1 o BTN_2 o BTN_3 --> DISPATCH
    TCH -- presionado y nueva pulsación --> HIT
    HIT -- BTN_NONE --> START
    HIT -- BTN_1 o BTN_2 o BTN_3 --> FEEDBACK --> DISPATCH
    TCH -- no presionado o mantenido --> START
    DISPATCH -- BTN_1 --> MENU_UP --> START
    DISPATCH -- BTN_2 --> MENU_DN --> START
    DISPATCH -- BTN_3 --> ACTION --> START
```

El tiempo de espera de 100 ms de `button_wait_press` en una placa sin botones físicos es intencionado — proporciona un intervalo de sondeo no bloqueante que mantiene el codificador receptivo mientras el controlador de botones devuelve `BTN_NONE` de inmediato en cada llamada.

---

## Comparación con placas hermanas

| Característica | `esp32_3248s035c` (esta) | `esp32_3248s035r` | `pibot_pendant_v1_0` |
|---|---|---|---|
| Pantalla | ST7796 SPI 320×480 | ST7796 SPI 320×480 | ILI9341 SPI 240×320 |
| Táctil | GT911 capacitivo (sin calibración) | XPT2046 resistivo + `calibrate()` | FT5x06 capacitivo |
| Botones físicos | Ninguno (NC) | Ninguno (NC) | GPIO físico |
| Codificador rotatorio | Ninguno (NC) | Ninguno (NC) | PCNT físico |
| Zumbador | Ninguno (NC) | Ninguno (NC) | GPIO físico |
| Bootloader personalizado | **No** | **No** | **Sí** |
| Entrada de recuperación | `[ESP444]` solo por software | `[ESP444]` solo por software | Mantener pulsado el botón al arrancar O `[ESP444]` |
| Tamaño de fuente | 11 × 21 px | 11 × 21 px | 8 × 16 px (escala de referencia) |
| Disparador de instantánea | GPIO0 (botón BOOT) | GPIO0 (botón BOOT) | GPIO0 (botón BOOT) |

---

## Referencia de archivos

| Archivo | Propósito |
|---|---|
| `Factory/main/main.c` | Punto de entrada, sistema de menús, acciones OTA, todo el dibujo de la interfaz |
| `Factory/main/gfx.c` | Primitivas gráficas, renderizado de fuentes, captura de instantáneas |
| `Factory/main/st7796.c` | Controlador ST7796 SPI independiente (init, flush, retroiluminación) |
| `Factory/main/touch.c` | Envoltura de sondeo I2C para GT911 |
| `Factory/main/touch.h` | Definición del tipo `touch_point_t` |
| `Factory/main/sdcard.c` | Montaje/desmontaje SPI de la tarjeta SD mediante VFS FAT |
| `Factory/main/buttons.c` | Controlador de botones GPIO (stub sin efecto en esta placa) |
| `Factory/main/buzzer.c` | Controlador de zumbador bit-bang (stub sin efecto en esta placa) |
| `Factory/main/encoder.c` | Decodificador de cuadratura PCNT (stub sin efecto en esta placa) |
| `Factory/main/factory_log.h` | Interruptor de depuración en tiempo de compilación + silenciador de la pila SD |
| `Factory/main/hw_config.h` | Definiciones de pines GPIO/SPI/I2C específicas de la placa |
| `Factory/main/version.h` | Cadena de versión del firmware |

---

## Documentación relacionada

- [esp32_3248s035c_bsp](esp32_3248s035c_bsp.md) — BSP para el firmware del mando principal en esta placa (LVGL, táctil GT911, eventos de control)
- [esp32_3248s035c_build_scripts](esp32_3248s035c_build_scripts.md) — Scripts de variantes de compilación para esta placa
- [esp32_3248s035r_factory](esp32_3248s035r_factory.md) — Placa hermana con táctil resistivo y calibración XPT2046
- [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) — Implementación de referencia con bootloader personalizado, ILI9341 y botones físicos
- [display_spi_drivers](display_spi_drivers.md) — Controladores ST7796 / ILI9341 compartidos que utiliza el firmware principal
- [touch_drivers](touch_drivers.md) — Componentes de controlador compartidos GT911 / XPT2046
- `docs/Factory/` — Notas de diseño de la app Factory y del bootloader
- `docs/guides/board_build_guidelines.md` — Procedimientos de compilación y grabación de placas
- `docs/guides/ui_resources_guide.md` — Cómo compilar y grabar `ui_resources.bin`
