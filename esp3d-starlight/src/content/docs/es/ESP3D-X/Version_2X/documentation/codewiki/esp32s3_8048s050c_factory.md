---
title: "esp32s3_8048s050c_factory"
---

# esp32s3_8048s050c_factory

## Introducción

El módulo `esp32s3_8048s050c_factory` es la **aplicación de recuperación/partición de fábrica** para la placa ESP32S3-8048S050C. Se ejecuta como una imagen de firmware independiente desde una partición `factory` dedicada, completamente separada de la aplicación principal del mando CNC. Su propósito principal es ofrecer un entorno mínimo y seguro para:

- Restaurar los datos de arranque OTA respaldados por el firmware principal antes de transferir el control a la partición de fábrica
- Grabar un firmware actualizado (`esp3dfw.bin`) o los recursos de la interfaz (`ui_resources.bin`) desde una tarjeta SD
- Seleccionar la partición de arranque activa (`app0` / `app1`)

Esta placa **no tiene botones físicos, ni zumbador, ni codificador rotatorio** en su configuración predeterminada: los tres se definen como `GPIO_NUM_NC`. La navegación se realiza íntegramente de forma táctil, mediante tres botones virtuales en pantalla. El código es estructuralmente idéntico al de la implementación de referencia en [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md), por lo que funciona sin cambios si alguna vez esta variante de placa se popula con esas piezas físicas.

La aplicación de fábrica se accede exclusivamente mediante el disparador por software `[ESP444]FACTORY` en el firmware principal. A diferencia de placas como `pibot_pendant_v1_0`, **no hay un gancho de bootloader personalizado**, porque no existe ningún botón físico disponible para detectar en el momento del arranque. Consulte [`docs/Factory/factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) para conocer el contexto general del diseño de la partición de fábrica.

---

## Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Placa** | ESP32S3-8048S050C (panel RGB paralelo de 5,0 pulgadas, táctil capacitivo) |
| **MCU** | ESP32-S3 |
| **Partición** | `factory` (imagen de recuperación dedicada) |
| **Controlador de pantalla** | ST7262, RGB paralelo de 16 bits, búfer de fotogramas en PSRAM |
| **Controlador táctil** | GT911, I²C |
| **Botones físicos** | Ninguno (`GPIO_NUM_NC`) |
| **Codificador rotatorio** | Ninguno (`GPIO_NUM_NC`) |
| **Zumbador** | Ninguno (`GPIO_NUM_NC`) |
| **Tarjeta SD** | Interfaz SPI |
| **Bootloader personalizado** | No se usa (no hay botón físico de mantenimiento del arranque en esta placa) |
| **Ruta de origen** | `boards/esp32s3_8048s050c/Factory/main/` |

### Mapa de archivos

| Archivo | Propósito |
|---|---|
| `main.c` | Punto de entrada de la aplicación, restauración OTA, sistema de menús, todas las acciones, bucle principal |
| `gfx.c` | Primitivas gráficas por software (búfer de línea estático + enrutado opcional de instantáneas) |
| `st7262.c` | Envoltorio ligero sobre el controlador compartido del panel RGB paralelo |
| `touch.c` | Envoltorio del controlador táctil capacitivo GT911 con reescalado de coordenadas |
| `touch.h` | Estructura `touch_point_t` y API |
| `sdcard.c` | Montaje/desmontaje de la tarjeta SD mediante VFS SPI |
| `buttons.c` | Controlador de botones GPIO (operaciones nulas sin errores cuando todos los pines son `GPIO_NUM_NC`) |
| `buzzer.c` | Controlador de zumbador bit-bang (operaciones nulas sin errores cuando `BUZZER_PIN` es `GPIO_NUM_NC`) |
| `encoder.c` | Codificador rotatorio basado en PCNT (operaciones nulas sin errores cuando los pines son `GPIO_NUM_NC`) |
| `factory_log.h` | Puerta de registro en tiempo de compilación (`FACTORY_LOGD`) y silenciador de la pila SD |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Factory_App["Aplicación de fábrica  ·  partición de fábrica"]
        MAIN["main.c · app_main()"]
        GFX["gfx.c · Primitivas gráficas"]
        MENU["Sistema de menús\ndraw_menu / dispatch_button"]
        OTA["Gestor de OTA\nrestore_otadata / action_boot_partition"]
        SD_ACT["Acciones de SD\naction_sd_update / action_sd_update_res"]
        SNAP["Sistema de instantáneas\nENABLE_SNAPSHOT  (opcional)"]
    end

    subgraph Board_Drivers["Controladores a nivel de placa"]
        ST7262["st7262.c · Pantalla paralela RGB"]
        TOUCH["touch.c · Táctil GT911 I²C"]
        SDCARD["sdcard.c · Tarjeta SD SPI"]
        BTN["buttons.c · (GPIO_NUM_NC en esta placa)"]
        BUZ["buzzer.c · (GPIO_NUM_NC en esta placa)"]
        ENC["encoder.c · (GPIO_NUM_NC en esta placa)"]
    end

    subgraph Shared_HW["Componentes de hardware compartidos"]
        DISP_ST7262["hardware/drivers_video_rgb/\ndisp_st7262"]
        TOUCH_GT911["hardware/common/drivers/\ntouch_gt911"]
        BUS_I2C["hardware/common/drivers/\nbus_i2c"]
    end

    subgraph ESP_IDF["ESP-IDF / Capa de flash"]
        OTA_OPS["esp_ota_ops\nesp_partition"]
        FLASH["esp_flash\n(lectura/escritura directa de sector)"]
        VFS_FAT["esp_vfs_fat\nCapa VFS de SD"]
    end

    MAIN --> GFX
    MAIN --> MENU
    MAIN --> OTA
    MAIN --> SD_ACT
    MAIN --> SNAP
    MAIN --> ST7262
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BTN
    MAIN --> BUZ
    MAIN --> ENC

    GFX --> ST7262
    SNAP --> GFX
    SD_ACT --> SDCARD
    OTA --> OTA_OPS
    OTA --> FLASH

    ST7262 --> DISP_ST7262
    TOUCH --> TOUCH_GT911
    TOUCH --> BUS_I2C
    SDCARD --> VFS_FAT
```

---

## Secuencia de arranque

El orden de arranque es intencionado: los datos de OTA se restauran **antes** de que se inicialice la pantalla, de modo que incluso un fallo de la pantalla deja intacta la cadena de arranque.

```mermaid
sequenceDiagram
    participant ROM as ESP-IDF Bootloader
    participant APP as app_main()
    participant OTA as OTA / Grabación
    participant DISP as Pantalla ST7262
    participant GFX as gfx.c
    participant HW as Táctil / Botones / Codificador / Zumbador
    participant SD as Tarjeta SD (sonda)
    participant MENU as Sistema de menús

    ROM->>APP: Transferir el control a la partición de fábrica
    APP->>APP: factory_log_silence_sd_stack()
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Leer el valor mágico en OTADATA_BACKUP_OFFSET+0x40<br/>Si es válido: copiar las entradas de nuevo a 0x10000<br/>Borrar el sector de copia de seguridad en cualquier caso
    OTA-->>APP: true (restaurado) / false (sin copia de seguridad)

    APP->>DISP: st7262_init()
    DISP-->>APP: ESP_OK  (abort() si falla)
    APP->>DISP: st7262_backlight(true)
    APP->>GFX: gfx_init()

    APP->>HW: buttons_init()  [sin efecto - GPIO_NUM_NC]
    APP->>HW: encoder_init()  [sin efecto - GPIO_NUM_NC]
    APP->>HW: touch_init()    [GT911 vía I²C]
    APP->>HW: buzzer_init()   [sin operación - GPIO_NUM_NC]

    APP->>APP: Detectar la presencia de la partición app1
    APP->>SD: probe_sd_files()
    Note over SD: Montar → fopen esp3dfw.bin / ui_resources.bin → desmontar
    APP->>MENU: draw_menu()
    APP->>APP: Entrar en el bucle principal de eventos
```

---

## Detalles de los componentes

### `app_main()` — Punto de entrada y bucle principal

`app_main()` es el único punto de entrada. Tras inicializar el hardware, entra en un `while(1)` desnudo que sondea las tres fuentes de entrada y llama a `dispatch_button(button_id_t)` unificada:

```
[optional] snapshot_check()          — GPIO0 (BOOT button), ENABLE_SNAPSHOT
encoder_read()     → menu_move(±1)
button_wait_press(100 ms timeout)   → dispatch_button()
touch_read()
  → touch_hint_hit_test(x, y)
  → draw_button_hint_pressed(vbtn)  — visual feedback
  → buzzer_beep_short()             — audible feedback (no-op here)
  → 80 ms delay
  → draw_button_hints()             — restore hint bar
  → dispatch_button(vbtn)
```

`dispatch_button()` asigna acciones de menú a los identificadores de botón:

| Botón | Acción |
|---|---|
| `BTN_1` | `menu_move(-1)` — desplazar hacia arriba |
| `BTN_2` | `menu_move(+1)` — desplazar hacia abajo |
| `BTN_3` | `execute_selected_action()` — confirmar |

---

### Gestión de OTA / arranque

#### `restore_otadata_from_backup()`

Antes de renderizar nada, la aplicación comprueba si existe una copia de seguridad escrita por `esp444.cpp` del firmware principal. La copia de seguridad usa un centinela mágico de 4 bytes (`0xAA55AA55`) en `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`.

```mermaid
flowchart TD
    A["Leer magic en 0xB040"] --> B{"magic == 0xAA55AA55?"}
    B -- No --> Z["Devolver false - sin copia de seguridad"]
    B -- Sí --> C["Leer entry1 desde 0xB000\nLeer entry2 desde 0xB020"]
    C --> E{"¿Ambas entradas son todo 0xFF?"}
    E -- Sí --> F["Omitir escritura → ir a clear"]
    E -- No --> G["Borrar 0x10000  (4 KB)"]
    G --> H["Borrar 0x11000  (4 KB)"]
    H --> I{"¿entry1 no está vacío?"}
    I -- Sí --> J["Escribir entry1 en 0x10000"]
    I -- No --> K
    J --> K{"¿entry2 no está vacío?"}
    K -- Sí --> L["Escribir entry2 en 0x11000"]
    K -- No --> F
    L --> F["Borrar el sector de copia de seguridad en 0xB000"]
    F --> M["Devolver true: restaurado"]
```

**Tabla de offsets de memoria flash** — debe coincidir exactamente con `esp444.cpp` en el firmware principal:

| Símbolo | Offset | Restricción |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Partición de datos OTA estándar de ESP-IDF |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB por ranura de entrada OTA |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Después del final del bootloader; antes de la tabla de particiones (`0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Almacenado en `OTADATA_BACKUP_OFFSET + 0x40` |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor centinela |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** es obligatorio en el `sdkconfig` de fábrica. `esp_flash_erase_region()` apunta a `0xB000`, que está por debajo de la primera partición. ESP-IDF aborta esas llamadas de forma predeterminada (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). La aplicación de fábrica es una herramienta de recuperación privilegiada de forma intencionada.

#### `boot_partition(label)` y `action_boot_partition(label)`

`boot_partition()` llama a `esp_partition_find_first()` → `esp_ota_set_boot_partition()` → `esp_restart()`. `action_boot_partition()` la envuelve con la muestra del estado y gestiona el caso de error de partición no encontrada.

---

### Sistema de pantalla

#### `st7262.c` — Controlador de pantalla RGB en paralelo

`st7262.c` es un envoltorio ligero sobre el componente compartido `hardware/drivers_video_rgb/disp_st7262` (ver [display_rgb_drivers.md](display_rgb_drivers.md)). Propiedades clave de esta integración:

- **Bus RGB en paralelo de 16 bits** — 16 líneas GPIO de datos + HSYNC / VSYNC / DE / PCLK / retroiluminación
- **Búfer de fotogramas en PSRAM obligatorio** (`fb_in_psram = true`) — el controlador del panel RGB obtiene los píxeles de la PSRAM de forma continua mediante DMA; `esp_lcd_panel_draw_bitmap()` copia los datos en ese búfer
- **Orientación apaisada nativa** — `DISP_ST7262_ORIENTATION_LANDSCAPE` es una pasada pura sin `swap_xy` / `mirror`. Esto contrasta con `esp32s3_4827s043c`, donde el panel está montado físicamente rotado 90° y requiere una corrección de orientación en el controlador
- **Intercambio de bytes en `st7262_flush()`** — `gfx.c` almacena los píxeles en RGB565 big-endian SPI (convención compartida entre todas las placas). El bus RGB en paralelo requiere RGB565 nativo. `st7262_flush()` intercambia cada píxel en un búfer local `scratch[SCREEN_WIDTH]` antes de llamar a `esp_lcd_panel_draw_bitmap()`. Usar un búfer intermedio — en lugar de intercambiar en el sitio — evita la corrupción en operaciones de relleno de varias filas, donde `gfx_hline()` / `gfx_fill_rect()` reutilizan el mismo búfer de línea en varias llamadas sucesivas a `st7262_flush()`

```mermaid
sequenceDiagram
    participant GFX as gfx.c (quien llama)
    participant FLUSH as st7262_flush()
    participant SCRATCH as scratch[SCREEN_WIDTH]
    participant DRAW as esp_lcd_panel_draw_bitmap()
    participant PSRAM as Framebuffer de PSRAM

    GFX->>FLUSH: data[] RGB565 big-endian, número de píxeles
    FLUSH->>SCRATCH: intercambiar cada píxel a RGB565 nativo
    FLUSH->>DRAW: (x0, y0, x1+1, y1+1, scratch)
    DRAW->>PSRAM: copiar píxeles a la región del framebuffer
    Note over PSRAM: el DMA del panel RGB lee continuamente → pantalla
```

#### `gfx.c` — Capa de gráficos de software

`gfx.c` proporciona todas las primitivas de dibujo por encima del controlador del panel. Se reutiliza un único `line_buf[SCREEN_WIDTH]` estático para todas las operaciones de relleno horizontal, con el fin de evitar una asignación por fila.

| Función | Descripción |
|---|---|
| `gfx_init()` | No-op (la instantánea es puramente bajo demanda) |
| `gfx_clear(color)` | Relleno de pantalla completa mediante barrido horizontal con el búfer de línea |
| `gfx_draw_char(x,y,c,fg,bg)` | Carácter de fuente bitmap 12×24 (recortado a los límites de la pantalla) |
| `gfx_draw_string(x,y,str,fg,bg)` | Cadena terminada en nulo mediante llamadas repetidas a `gfx_draw_char()` |
| `gfx_hline(x,y,w,color)` | Línea horizontal — una llamada a `gfx_flush()` |
| `gfx_vline(x,y,h,color)` | Línea vertical — una llamada a `gfx_flush()` por fila |
| `gfx_rect(x,y,w,h,color)` | Contorno de rectángulo mediante cuatro llamadas a línea |
| `gfx_fill_rect(x,y,w,h,color)` | Rectángulo relleno mediante barrido horizontal de líneas |
| `gfx_snapshot_begin(path)` | Abre el archivo de instantánea, escribe la cabecera de 8 bytes y la rellena previamente con ceros |
| `gfx_snapshot_end()` | Cierra el archivo de instantánea |
| `snap_write(...)` | Dirige los datos de píxeles al desplazamiento de bytes correcto del archivo de instantánea |

Todas las llamadas de dibujo pasan por el envoltorio interno `gfx_flush()`, que llama a `st7262_flush()` y, cuando hay una instantánea activa, también llama a `snap_write()`.

---

### Sistema de entrada

Las tres fuentes de entrada convergen en una única llamada a `dispatch_button(button_id_t)`:

```mermaid
flowchart LR
    ENC["Codificador rotatorio\nencoder_read()"]
    PHY["Botones físicos\nbutton_wait_press(100 ms)"]
    TCH["Táctil\ntouch_read()"]
    HIT["touch_hint_hit_test(x, y)"]
    DISP["dispatch_button()"]
    UP["menu_move(-1)"]
    DOWN["menu_move(+1)"]
    EXEC["execute_selected_action()"]

    ENC -->|"clics > 0 → BTN_1"| DISP
    ENC -->|"clics < 0 → BTN_2"| DISP
    PHY --> DISP
    TCH --> HIT
    HIT -->|"BTN_1 / BTN_2 / BTN_3"| DISP
    DISP -->|BTN_1| UP
    DISP -->|BTN_2| DOWN
    DISP -->|BTN_3| EXEC
```

#### `touch.c` — Pantalla táctil capacitiva GT911

Envuelve el componente compartido `touch_gt911` (ver [touch_drivers.md](touch_drivers.md)) y `bus_i2c`. El GT911 informa de sus propios `x_max` / `y_max` a partir de registros de configuración internos. En esta placa, esos valores **no** coinciden con la resolución física del panel (medida aproximadamente en 468×253 en hardware real). Las coordenadas sin procesar se reescalan en `touch_read()`:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### `touch_hint_hit_test(x, y)` — Zonas táctiles de los botones virtuales

Se dibujan tres botones virtuales en `BTN_HINT_CX1`, `BTN_HINT_CX2` y `BTN_HINT_CX3` (agrupados en torno al centro horizontal de la pantalla). Las zonas de detección abarcan toda la altura de la barra de pistas. Los límites de columna usan **los puntos medios entre los centros de botones adyacentes** — no tercios iguales del ancho de la pantalla —, porque los tercios iguales asignarían la columna táctil incorrecta a cada botón en un lienzo apaisado ancho donde todos los iconos están agrupados cerca del centro:

```c
int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
```

#### `buttons.c` — Controlador de botones físicos

Calcula en tiempo de ejecución una máscara combinada de pines GPIO con `GPIO_IS_VALID_GPIO()`. Si los tres pines de los botones son `GPIO_NUM_NC`, la máscara es `0` y `buttons_init()` retorna de inmediato sin configurar ningún GPIO. A continuación, `button_wait_press()` agota el tiempo en cada ciclo de sondeo, lo que solo añade la latencia de tiempo de espera configurada al bucle principal.

#### `encoder.c` — Codificador rotatorio PCNT

Protege frente a `GPIO_NUM_NC` en ambos pines del codificador antes de crear una unidad PCNT. Cuando están definidos, utiliza decodificación completa en cuadratura con `PULSES_PER_DETENT = 4` y limpia el contador de hardware después de cada lectura. El tiempo de espera de 100 ms de `button_wait_press()` en el bucle principal determina el intervalo efectivo de sondeo del codificador.

#### `buzzer.c` — Zumbador bit-bang

Protege frente a `GPIO_NUM_NC` tanto en `buzzer_init()` como en `buzzer_beep_short()`. Cuando están definidos, genera una onda cuadrada de 2700 Hz durante 40 ms con `esp_rom_delay_us()`; no se necesita ningún periférico LEDC/PWM.

---

### Gestión de la tarjeta SD

#### `sdcard.c` — Tarjeta SD SPI

La monta en `/sdcard` mediante `esp_vfs_fat_sdspi_mount()`. El bus SPI se inicializa una sola vez y se mantiene activo a lo largo de los ciclos de montaje/desmontaje: liberarlo y volver a inicializarlo puede interferir con el bus SPI de la pantalla en placas con bus compartido. El puntero `card` se establece en `NULL` al desmontar para permitir un remontaje limpio tras cambiar la tarjeta.

**Archivos gestionados por la aplicación de fábrica:**

| Ruta | Función |
|---|---|
| `/sdcard/esp3dfw.bin` | Imagen principal de firmware a grabar |
| `/sdcard/esp3dfw.ok` | Renombrado desde `.bin` tras una grabación de firmware correcta |
| `/sdcard/esp3dfw.bad` | Renombrado desde `.bin` tras una grabación de firmware fallida |
| `/sdcard/ui_resources.bin` | Imagen de la partición de recursos de la UI |
| `/sdcard/ui_resources.ok` | Renombrado desde `.bin` tras una grabación de recursos correcta |
| `/sdcard/ui_resources.bad` | Renombrado desde `.bin` tras una grabación de recursos fallida |
| `/sdcard/snap###.raw` | Capturas de pantalla (opcional, `ENABLE_SNAPSHOT`) |

`probe_sd_files()` monta, comprueba la presencia de ambos archivos y después desmonta. Las banderas resultantes `sd_has_fw` y `sd_has_res` controlan la línea indicadora de la SD en la cabecera del menú.

---

### Sistema de menús

El menú es una lista plana de entradas `menu_item_t` con un cursor resaltado de modo inmediato. No hay ningún estado de widget retenido.

```mermaid
classDiagram
    class menu_item_t {
        +const char* label
        +menu_action_t action
        +uint16_t color
    }

    class menu_action_t {
        <<enumeration>>
        MENU_ACTION_BOOT_APP0
        MENU_ACTION_BOOT_APP1
        MENU_ACTION_SD_UPDATE_APP0
        MENU_ACTION_SD_UPDATE_APP1
        MENU_ACTION_SD_UPDATE_RES
    }

    menu_item_t --> menu_action_t
```

#### Diseño de la pantalla (lienzo lógico, orientación vertical en la carcasa del mando)

```
┌──────────────────────────────────────┐  y=0
│       Recovery vX.Y.Z                │  Title  (CYAN)
│  ────────────────────────────────    │  y=40  separator
│  Active: app0                        │  y=45  active partition (YELLOW)
│  SD: FW  RES                         │  y=68  SD file indicators
│  ────────────────────────────────    │  y=88  separator
│  ┌──────────────────────────────┐    │  y=94  MENU_START_Y
│  │  Boot app0                   │    │        34 px per item
│  ├──────────────────────────────┤    │
│  │  SD -> app0   ◀ HIGHLIGHTED  │    │        selected item
│  ├──────────────────────────────┤    │
│  │  SD -> resources             │    │
│  └──────────────────────────────┘    │
│  ────────────────────────────────    │  STATUS_Y − 7  separator
│      Power off to cancel             │  STATUS_Y  footer / status message
│  ────────────────────────────────    │  BTN_HINT_BASE_Y  separator
│  [↑ circle]  [↓ circle]  [✓ circle] │  Virtual button hints
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

Los elementos del menú se construyen dinámicamente a partir de los resultados de la detección de particiones:

| Etiqueta del elemento | Condición |
|---|---|
| `Boot app0` | Siempre presente |
| `Boot app1` | Solo si la partición `app1` existe en la memoria flash |
| `SD -> app0` | Siempre presente |
| `SD -> app1` | Solo si la partición `app1` existe en la memoria flash |
| `SD -> resources` | Siempre presente |

---

### Acciones de actualización desde SD

#### `action_sd_update(target_label)` — Flujo de grabación del firmware

```mermaid
flowchart TD
    A["Buscar partición por etiqueta"] --> B{"¿Partición encontrada?"}
    B -- No --> ERR1["show_status: Partición no encontrada"]
    B -- Sí --> C["sdcard_mount()"]
    C --> D{"¿Montada?"}
    D -- No --> ERR2["show_status: ¡No hay tarjeta SD!"]
    D -- Sí --> E["fopen /sdcard/esp3dfw.bin"]
    E --> F{"¿El archivo existe?"}
    F -- No --> ERR3["show_status: ¡No hay esp3dfw.bin en la SD!"]
    F -- Sí --> G["fseek → obtener el tamaño del archivo"]
    G --> H{"¿Tamaño válido\n> 0 y ≤ tamaño de la partición?"}
    H -- No --> ERR4["show_status: ¡Tamaño de firmware no válido!"]
    H -- Sí --> I["draw_flashing_screen()"]
    I --> J["esp_ota_begin()"]
    J --> K{"¿Inicio de OTA correcto?"}
    K -- No --> ERR5["show_status: ¡Error al iniciar OTA!"]
    K -- Sí --> L["Bucle de lectura/escritura: fragmentos de 1 KB\ndraw_progress(percent)"]
    L --> M{"¿Se han escrito todos los bytes?"}
    M -- No --> L
    M -- Sí --> N["esp_ota_end()"]
    N --> O["esp_ota_set_boot_partition()"]
    O --> P{"¿Todo correcto?"}
    P -- No --> FAIL["renombrar → .bad\ndraw_result(false)\nprobe_sd_files / draw_menu"]
    P -- Sí --> OK["renombrar → .ok\ndraw_result(true)\nesp_restart()"]
```

#### `action_sd_update_res()` — Grabación de recursos

Sigue la misma estructura, pero apunta a la partición de datos `ui_resources` usando `esp_partition_erase_range()` + `esp_partition_write()` en lugar de la API OTA. Antes de borrar, lee y registra una cabecera de compilación opcional de 16 bytes (magic `ESP3` + cadena de variante de 12 caracteres escrita por `generate_resources.py`) para permitir la detección temprana de discrepancias de variante sin efectos secundarios destructivos.

---

### Sistema de instantáneas (opcional — `ENABLE_SNAPSHOT`)

Cuando está habilitado, **GPIO0 (el botón BOOT)** actúa como disparador de instantáneas. Este pin está siempre disponible en los módulos ESP32-S3, independientemente de los periféricos poblados en la placa.

**Formato de archivo sin procesar:**

| Bytes | Contenido |
|---|---|
| 0–3 | `SCREEN_WIDTH` como `uint32_t` little-endian |
| 4–7 | `SCREEN_HEIGHT` como `uint32_t` little-endian |
| 8 … fin | Píxeles RGB565 sin procesar, orden de bytes nativo, orden por filas |

**Mecanismo de captura:** `gfx_snapshot_begin()` abre el archivo de salida, escribe la cabecera de 8 bytes y rellena previamente el área de píxeles con ceros. A continuación, quien llama realiza un **redibujado completo de la pantalla**: cada llamada a `gfx_flush()` envía los datos de píxeles de forma simultánea a la pantalla y a `snap_write()`. `snap_write()` invierte la convención de bytes big-endian que usa internamente `gfx.c` para volver al RGB565 nativo antes de escribir en el desplazamiento correcto del archivo de cada fila.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (botón BOOT)
    participant CHECK as snapshot_check()
    participant SNAP as snapshot_take()
    participant SD as Tarjeta SD
    participant GFX as gfx.c (todas las llamadas de dibujo)
    participant DISP as Pantalla

    GPIO0->>CHECK: level == 0 (presionado)
    CHECK->>CHECK: antirrebote de 50 ms
    CHECK->>SNAP: llamar a snapshot_take()
    SNAP->>SD: sdcard_mount()
    SNAP->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: Archivo abierto, cabecera de 8 bytes escrita, ceros rellenados previamente
    SNAP->>GFX: Redibujo completo (draw_menu o draw_flashing_screen + draw_progress)
    GFX->>DISP: st7262_flush() por región
    GFX->>SD: snap_write() por región (deshacer el intercambio de bytes, fseek al desplazamiento de fila, fwrite)
    SNAP->>GFX: gfx_snapshot_end()
    Note over SD: Archivo cerrado - s_snapshot_count++
    CHECK->>CHECK: Esperar a que se libere GPIO0 + antirrebote de 50 ms
```

Las instantáneas se pueden convertir a PNG con `snap2png.py` desde una placa que incluye la herramienta (p. ej. `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`).

---

### Sistema de registro

`factory_log.h` ofrece una compuerta de registro de dos niveles independiente de los niveles de registro de `sdkconfig`:

| Macro / Llamada | `FACTORY_LOG_LEVEL == 1` | `FACTORY_LOG_LEVEL == 0` |
|---|---|---|
| `FACTORY_LOGD(tag, fmt, …)` | → `ESP_LOGI()` | → `do {} while(0)` vacío |
| `ESP_LOGE` / `ESP_LOGW` | Siempre activo | Siempre activo |
| `factory_log_silence_sd_stack()` | Silencia 8 etiquetas SD/FAT en tiempo de ejecución | Silencia 8 etiquetas SD/FAT en tiempo de ejecución |

`FACTORY_LOG_LEVEL` se define en tiempo de compilación mediante `ENABLE_FACTORY_DEBUG_LOG` en `Factory/CMakeLists.txt`. Los registros internos de ESP-IDF emitidos antes de `app_main()` (banner de arranque, exploración de particiones, inicialización del controlador flash) se silencian por separado mediante `sdkconfig.prod_log`, aplicado por `cmake/targets.cmake` cuando el registro de depuración está desactivado: no se pueden filtrar en tiempo de ejecución porque se emiten antes de que se ejecute `app_main()`.

Consulte [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) para ver los principales patrones de registro del firmware.

---

## Diagramas de flujo de datos

### Ruta de datos de grabación del firmware

```mermaid
flowchart LR
    subgraph SD_Card["Tarjeta SD  (SPI VFS)"]
        BIN["/sdcard/esp3dfw.bin\nlectura binaria · bloques de 1 KB"]
    end
    subgraph CPU_Buf["CPU  (búfer de pila)"]
        BUF["uint8_t buf[1024]"]
    end
    subgraph Flash["Memoria flash interna"]
        OTA_PART["app0 / app1\npartición OTA"]
    end
    BIN -->|fread| BUF
    BUF -->|esp_ota_write| OTA_PART
    OTA_PART -.->|"esp_ota_set_boot_partition + esp_restart()"| OTA_PART
```

### Ruta de datos de píxeles de la pantalla

```mermaid
flowchart LR
    subgraph GFX_Layer["gfx.c"]
        LB["line_buf[SCREEN_WIDTH]\nstatic · RGB565 big-endian"]
    end
    subgraph ST7262_Layer["st7262.c · st7262_flush()"]
        SCR["scratch[SCREEN_WIDTH]\nRGB565 nativo tras el intercambio de bytes"]
        DRAW["esp_lcd_panel_draw_bitmap()"]
    end
    subgraph PSRAM_FB["PSRAM"]
        FB["Framebuffer del panel RGB\nDMA continuo a la LCD"]
    end
    LB -->|"gfx_flush() pasa un puntero"| SCR
    SCR -->|"(v >> 8) | (v << 8) por píxel"| SCR
    SCR --> DRAW
    DRAW --> FB
```

### Mapeo de coordenadas táctiles

```mermaid
flowchart LR
    subgraph GT911_HW["Hardware del GT911"]
        RAW["x / y sin procesar\n0..x_max / 0..y_max\n(~468 × 253 informados por el dispositivo)"]
    end
    subgraph TOUCH_C["touch.c"]
        SCALE["x = raw_x × SCREEN_WIDTH  / x_max\ny = raw_y × SCREEN_HEIGHT / y_max"]
    end
    subgraph MAIN_C["main.c"]
        HIT["touch_hint_hit_test(x, y)\n→ BTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    end
    RAW --> SCALE
    SCALE --> HIT
```

---

## Compilación y configuración

### Banderas de funciones de CMake (`Factory/CMakeLists.txt`)

| Bandera | Efecto |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1`; eleva el límite superior de registro de sdkconfig a `INFO` |
| `ENABLE_SNAPSHOT` | Añade la captura de pantalla activada por GPIO0 en la SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | **No se usa** en esta placa |

### Requisitos de `sdkconfig`

| Clave | Valor requerido | Motivo |
|---|---|---|
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | `y` | `esp_flash_erase_region()` apunta a una dirección por debajo de la primera partición (`0xB000`) |
| `CONFIG_SPIRAM` | `y` | El panel RGB ST7262 exige un búfer de fotogramas en PSRAM (`fb_in_psram = true`) |

---

## Relaciones con otros módulos

| Módulo | Relación |
|---|---|
| [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) | **Hermano** — BSP del firmware principal en la misma placa; comparte `hw_config.h`, `disp_st7262` y `touch_gt911`, pero ocupa una partición flash diferente |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | **Hermano casi idéntico** — misma arquitectura de fábrica (ST7262 + GT911, apaisado nativo) para la variante de 4,3 pulgadas |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | **Implementación de referencia** — estructuralmente idéntica; solo difiere en el controlador del panel (ILI9341 frente a ST7262), el controlador táctil (XPT2046 frente a GT911) y la población de periféricos |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | **Hermano** — mismo patrón de fábrica para la variante de 7 pulgadas |
| [display_rgb_drivers.md](display_rgb_drivers.md) | **Dependencia** — el componente `disp_st7262` envuelto por `st7262.c` |
| [touch_drivers.md](touch_drivers.md) | **Dependencia** — los componentes `touch_gt911` y `bus_i2c` envueltos por `touch.c` |
| [esp32s3_8048s050c_build_scripts.md](esp32s3_8048s050c_build_scripts.md) | **Hermano** — scripts de compilación de Python para las variantes de firmware de esta placa |

---

## Decisiones de diseño clave

### Sin bootloader personalizado

Las placas con un botón físico BOOT/RESET (p. ej. `pibot_pendant_v1_0`) detectan una pulsación larga en un hook del bootloader personalizado para cambiar de forma autónoma a la partición de fábrica. La ESP32S3-8048S050C no tiene dicho botón, por lo que se entra en la partición de fábrica **solo** mediante el comando `[ESP444]FACTORY` del firmware principal, que:

1. Copia de seguridad de los datos OTA actuales en `OTADATA_BACKUP_OFFSET`
2. Llama a `esp_ota_set_boot_partition("factory")` + `esp_restart()`

La lógica de `restore_otadata_from_backup()` es idéntica en todas las placas, independientemente de cómo entren en la partición de fábrica.

### Doble intercambio de bytes entre `gfx.c` y `st7262.c`

`gfx.c` se comparte en todas las apps de fábrica de este proyecto. Aplica el intercambio de bytes big-endian de SPI una sola vez, coincidiendo con la expectativa nativa de píxeles de todos los paneles conectados por SPI (ILI9341, ST7796, …). El bus paralelo RGB ST7262 es el único tipo de panel que requiere RGB565 little-endian nativo, por lo que `st7262.c` revierte el intercambio localmente en `st7262_flush()`, manteniendo `gfx.c` sin cambios en todas las variantes de placa.

### Los elementos del menú de SD siempre están presentes

Los elementos del menú de actualización por SD se compilan siempre, independientemente de si `probe_sd_files()` encontró los archivos al arrancar. La detección de la SD es una comprobación no exhaustiva; el usuario puede insertar la tarjeta SD después del arranque. Cuando falta un archivo en el momento de la acción, `action_sd_update()` y `action_sd_update_res()` muestran un estado de error claro y retornan sin ningún efecto secundario destructivo.
