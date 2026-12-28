---
title: "esp32s3_hmi43v3_factory_app — Aplicación de fábrica / recuperación"
---

# esp32s3_hmi43v3_factory_app — Aplicación de fábrica / recuperación

## Introducción

El `esp32s3_hmi43v3_factory_app` es un firmware de recuperación autónomo para la
placa ESP32-S3 HMI 4.3" v3. Ocupa la partición OTA `factory` y se ejecuta
cuando el firmware principal del mando provoca un arranque de recuperación
mediante el comando por software `[ESP444]FACTORY`. La aplicación ofrece un
menú navegable con la pantalla táctil que puede arrancar cualquier slot OTA,
grabar firmware nuevo desde una tarjeta SD y actualizar la partición de
recursos de la interfaz, todo ello sin necesidad de conectar un PC.

Esta placa **no tiene botones físicos, ni codificador rotatorio, ni zumbador**.
Cada acción de navegación se realiza mediante tres iconos virtuales en pantalla
que se dibujan en una barra de pistas fija en la parte inferior de la pantalla y
que controla el controlador táctil capacitivo FT5x06. El código del controlador
de hardware de los botones, el codificador y el zumbador se conserva sin cambios
de las placas hermanas (consulte
[pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)) y se
anula sin efectos cuando todos los pines son `GPIO_NUM_NC`.

---

## Descripción general del módulo

| Propiedad | Valor |
|---|---|
| MCU de destino | ESP32-S3 |
| Controlador de pantalla | RM68120, bus i80 de 16 bits (paralelo 8080) |
| Orientación del panel físico | 480 × 272 apaisado |
| Lienzo lógico (rotado 90° en la carcasa) | 272 × 480 vertical |
| Controlador táctil | FT5x06 (I2C) |
| Expansor de E/S | TCA9554 (I2C) — habilitación de la retroiluminación, reinicio del táctil |
| Botones físicos | **Ninguno** (todos `GPIO_NUM_NC`) |
| Codificador rotatorio | **Ninguno** (todos `GPIO_NUM_NC`) |
| Zumbador | **Ninguno** (`GPIO_NUM_NC`) |
| Interfaz de tarjeta SD | SPI (`SD_SPI_HOST`) |
| Entrada de recuperación | Solo disparo por software (comando `[ESP444]FACTORY` del firmware principal) |
| Enganche de bootloader personalizado | **Ninguno** — `ENABLE_CUSTOM_BOOT_LOADER` está desactivado |
| Autor de la copia de seguridad OTA | Firmware principal (`esp444.cpp`) |
| Función de depuración de instantánea | Opcional (`ENABLE_SNAPSHOT`), disparo por GPIO0 |

---

## Arquitectura

```mermaid
graph TD
    subgraph "Main Firmware (cualquier destino)"
        ESP444["[ESP444]FACTORY command\n(esp444.cpp)"]
        BACKUP["Backup otadata → 0xB000\n(esp_flash_write)"]
        SETBOOT["Set boot partition → factory\n(esp_ota_set_boot_partition)"]
    end

    subgraph "Partición de fábrica - esp32s3_hmi43v3_factory_app"
        APPMAIN["app_main()"]
        RESTORE["restore_otadata_from_backup()\nReads 0xB000, re-writes 0x10000\nClears backup sector"]
        HW_INIT["Hardware Init\n(I2C → TCA9554 → RM68120 → GFX → Touch)"]
        MENU["Recovery Menu\ndraw_menu()"]
        INPUT["Input Loop\n(touch / encoder / buttons)"]

        subgraph "Actions"
            BOOT["action_boot_partition(label)\nesp_ota_set_boot_partition + restart"]
            FWFLASH["action_sd_update(label)\nSD → OTA API → restart"]
            RESFLASH["action_sd_update_res()\nSD → esp_partition_write → restart"]
        end
    end

    ESP444 --> BACKUP --> SETBOOT --> APPMAIN
    APPMAIN --> RESTORE
    RESTORE --> HW_INIT
    HW_INIT --> MENU
    MENU --> INPUT
    INPUT --> BOOT
    INPUT --> FWFLASH
    INPUT --> RESFLASH
```

---

## Referencia de componentes

```mermaid
graph LR
    subgraph "Fuente de la app de fábrica  boards/esp32s3_hmi43v3/Factory/main/"
        MAIN["main.c\nMenú de recuperación, interfaz, acciones"]
        GFX["gfx.c\nBiblioteca de gráficos sencilla"]
        RM68120C["rm68120.c\nWrapper del controlador RM68120"]
        TOUCH["touch.c / touch.h\nControlador de sondeo FT5x06"]
        BTN["buttons.c\nControlador de botones GPIO - NC en esta placa"]
        ENC["encoder.c\nControlador de codificador PCNT - NC en esta placa"]
        BUZ["buzzer.c\nZumbador bit-bang - NC en esta placa"]
        SD["sdcard.c\nMontaje/desmontaje SD SPI"]
        LOG["factory_log.h\nCompuerta de registro en tiempo de compilación"]
    end

    subgraph "Controladores de hardware compartidos"
        RM68120_DRV["disp_rm68120\nver display_drivers_i80.md"]
        FT5X06_DRV["touch_ft5x06\nsee touch_drivers.md"]
        TCA9554_DRV["io_tca9554\nsee io_expander_drivers.md"]
        I2C_BUS["bus_i2c\nsee communication_bus_drivers.md"]
    end

    subgraph "Herramientas  Factory/tools/"
        FLASH_ALL["flash_all.py\n--recovery / --full / --fw"]
        FLASH_FACT["flash_factory.py\nFactory partition only"]
    end

    MAIN --> GFX
    MAIN --> RM68120C
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> RM68120C
    RM68120C --> RM68120_DRV
    TOUCH --> FT5X06_DRV
    TOUCH --> I2C_BUS
    MAIN --> TCA9554_DRV
    MAIN --> I2C_BUS
```

### `main.c` — Núcleo de la aplicación de recuperación

El punto de entrada y el orquestador. Responsabilidades:

- Llamar a `restore_otadata_from_backup()` antes que a cualquier otra operación.
- Inicializar los periféricos en el orden correcto: bus I2C → TCA9554 → RM68120 → GFX → botones → codificador → táctil → zumbador.
- Sondear la SD en busca de `esp3dfw.bin` / `ui_resources.bin` y construir el menú en consecuencia.
- Ejecutar el bucle de entrada: los clics del codificador, los botones físicos (sin operación) y los eventos táctiles pasan todos por `dispatch_button()`.
- Ejecutar la acción de menú seleccionada en BTN_3 (botón OK virtual).

Tipos y funciones clave:

| Símbolo | Descripción |
|---|---|
| `menu_item_t` | `{ label, action, color }` — una entrada del menú |
| `restore_otadata_from_backup()` | Lee la copia de seguridad en `0xB000`, la vuelve a escribir en `0x10000` y borra el sector de la copia de seguridad |
| `boot_partition(label)` | Llama a `esp_ota_set_boot_partition` y después a `esp_restart` |
| `probe_sd_files()` | Monta la SD, comprueba si existen `esp3dfw.bin` y `ui_resources.bin` y desmonta |
| `draw_menu()` | Redibuja la pantalla completa: cabecera, información de la partición activa, indicadores de SD, todos los elementos, pie de página y barra de indicaciones |
| `draw_menu_item(index)` | Redibuja un solo elemento; dibuja un recuadro resaltado cuando está seleccionado |
| `menu_move(direction)` | Hace circular el índice de selección y redibuja los dos elementos afectados |
| `dispatch_button(btn)` | Dirige BTN_1→arriba, BTN_2→abajo, BTN_3→ejecutar |
| `touch_hint_hit_test(x, y)` | Asigna un punto táctil a BTN_1/2/3 usando los puntos medios entre los centros de los iconos (no los tercios de la pantalla) |
| `draw_button_hints()` | Dibuja los tres iconos circulares de la barra de indicaciones inferior |
| `draw_button_hint_pressed(btn)` | Cambia brevemente el color de un icono para dar retroalimentación visual de la pulsación táctil |
| `show_status(msg, color)` | Escribe un mensaje en la zona del pie de página |
| `clear_status()` | Restaura el pie de página predeterminado "Power off to cancel" |
| `draw_progress(percent)` | Dibuja una barra de progreso y una etiqueta con el porcentaje durante la grabación |
| `action_boot_partition(label)` | Arranca la partición indicada; muestra un error si no la encuentra |
| `action_sd_update(label)` | Graba `esp3dfw.bin` en la partición OTA indicada |
| `action_sd_update_res()` | Graba `ui_resources.bin` en la partición de datos `ui_resources` |
| `snapshot_take()` | Depuración: captura el redibujado de la pantalla completa en la SD como un archivo `.raw` |
| `snapshot_check()` | Sondea GPIO0 y llama a `snapshot_take()` al pulsar |

---

### `gfx.c` — Biblioteca de gráficos

Una capa de dibujo mínima con renderizado por software que trabaja con una **línea
de barrido horizontal** cada vez mediante un array estático `line_buf[SCREEN_WIDTH]`.
Sin asignación en el heap; todas las operaciones escriben en `line_buf` y envían
los datos mediante `gfx_flush()`.

**Codificación de píxeles**: Cada píxel se almacena como **RGB565 big-endian**
(convención SPI: `swapped = (color >> 8) | (color << 8)`). El envoltorio `rm68120.c`
invierte los bytes de vuelta al orden nativo antes de enviarlos al controlador de
la pantalla. Esta convención es común al `gfx.c` de todas las placas; el envoltorio
de pantalla de cada placa se encarga de deshacer el intercambio.

| Función | Descripción |
|---|---|
| `gfx_init()` | Operación nula; deja abierta la posibilidad de ampliaciones |
| `gfx_clear(color)` | Rellena la pantalla línea por línea |
| `gfx_hline(x, y, w, color)` | Línea horizontal; recorta a los límites de la pantalla |
| `gfx_vline(x, y, h, color)` | Línea vertical; una llamada a `gfx_flush()` por píxel |
| `gfx_rect(x, y, w, h, color)` | Contorno de cuatro lados mediante cuatro llamadas a línea |
| `gfx_fill_rect(x, y, w, h, color)` | Rectángulo relleno, fila por fila |
| `gfx_draw_char(x, y, c, fg, bg)` | Glifo de mapa de bits de 12×24 de la tabla `font12x24` integrada |
| `gfx_draw_string(x, y, str, fg, bg)` | Llama a `gfx_draw_char` por cada carácter; se detiene en el borde de la pantalla |
| `gfx_flush(x0,y0,x1,y1,data,count)` | **Interno**: llama a `rm68120_flush` y, opcionalmente, a `snap_write` |
| `gfx_snapshot_begin(filepath)` | Abre el archivo `.raw`, escribe una cabecera de 8 bytes y la rellena de negro de antemano |
| `gfx_snapshot_end()` | Cierra el archivo `.raw` |
| `gfx_snapshot_is_capturing()` | Devuelve `true` mientras haya un archivo de instantánea abierto |
| `snap_write(...)` | Invierte los bytes de los píxeles big-endian al orden nativo, se sitúa en el desplazamiento del píxel y escribe |

---

### `rm68120.c` — Envoltorio del controlador de pantalla RM68120

Envuelve el componente compartido `disp_rm68120` (consulte
[display_drivers_i80.md](display_drivers_i80.md)) con la lógica de sincronización
que requiere el modelo de dibujo síncrono de la aplicación de fábrica.

El bus i80 del RM68120 utiliza **transferencias asíncronas**:
`esp_lcd_panel_draw_bitmap()` encola la transferencia y devuelve de inmediato; el
callback de la ISR se activa cuando se completa. La aplicación de fábrica no debe
sobrescribir el búfer compartido `scratch[]` hasta que finalice la transferencia
anterior.

**La sincronización** utiliza un semáforo binario dado de antemano:

```
Init:             xSemaphoreGive(s_flush_done_sem)      ← pre-given; first flush proceeds immediately
rm68120_flush():
  1.              xSemaphoreTake(s_flush_done_sem)       ← block until previous done
  2.              byte-swap pixels into scratch[]
  3.              esp_lcd_panel_draw_bitmap(...)          ← queue new transfer
rm68120_flush_ready_cb() [ISR, IRAM_ATTR]:
                  xSemaphoreGiveFromISR(s_flush_done_sem) ← unblock next flush
```

Esta es la equivalencia, en la app de fábrica, del patrón
`i80_flush_ready_cb()` → `lv_display_flush_ready()` orientado a LVGL del BSP
(consulte [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)).

La cadena de callbacks de la ISR:

```
ESP-LCD i80 transfer done
  → disp_rm68120_notify_flush_ready()   (internal, registered with esp-lcd)
    → rm68120_flush_ready_cb()          (factory app, passed as user_ctx)
      → xSemaphoreGiveFromISR()
```

**Intercambio de bytes**: `gfx.c` produce RGB565 big-endian; el panel i80
necesita el orden de bytes nativo. `rm68120_flush()` deshace el intercambio en
un búfer estático `scratch[SCREEN_WIDTH]` (sin asignación en el heap) antes de
llamar a `esp_lcd_panel_draw_bitmap()`. El número de píxeles se limita a
`SCREEN_WIDTH` como medida de seguridad.

| Símbolo | Descripción |
|---|---|
| `rm68120_init()` | Crea el semáforo (ya entregado), llama a `disp_rm68120_configure()` y obtiene el identificador del panel |
| `rm68120_flush_ready_cb()` (IRAM_ATTR) | ISR: entrega `s_flush_done_sem` con `portYIELD_FROM_ISR` |
| `rm68120_flush(x0,y0,x1,y1,data,len)` | Toma el semáforo, intercambia los bytes en `scratch[]` y llama a `esp_lcd_panel_draw_bitmap()` |

---

### `touch.c` / `touch.h` — Controlador táctil FT5x06

Envoltorio ligero sobre el componente compartido `touch_ft5x06` (consulte
[touch_drivers.md](touch_drivers.md)).

**Particularidades notables de esta placa**:

- Los valores máximos de x/y que el FT5x06 detecta automáticamente **no son
  fiables en este hardware**. En su lugar se usan los valores fijos
  `TOUCH_X_MAX` y `TOUCH_Y_MAX` de `hw_config.h`.
- El bus I2C ya está activo cuando se ejecuta `touch_init()` (la inicialización
  del TCA9554 en `app_main()` lo activa primero). `bus_i2c_init()` dentro de
  `touch_init()` es idempotente y devuelve `ESP_OK` sin reinicializar.
- El pin de reset del táctil está conectado al expander de E/S TCA9554. La
  máscara `initial_output` del TCA9554 libera el reset antes de que se llame a
  `touch_init()`, por lo que el FT5x06 ya está fuera de reset cuando el
  controlador lo configura.

```c
typedef struct {
    bool     pressed;
    int16_t  x;   /* screen pixel column  (0 … SCREEN_WIDTH-1)  */
    int16_t  y;   /* screen pixel row     (0 … SCREEN_HEIGHT-1) */
} touch_point_t;
```

Mapeo de coordenadas aplicado en `touch_read()`:

```
x_screen = data.x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
y_screen = data.y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

---

### `buttons.c` — Controlador de botones

Implementa `buttons_init()`, `button_is_pressed()` y `button_wait_press()`.
En esta placa todos los pines de los botones son `GPIO_NUM_NC`;
`buttons_init()` calcula una máscara de pines a cero y devuelve sin tocar el
hardware GPIO. `button_wait_press(100 ms)` se llama en cada iteración del
bucle principal y siempre devuelve `BTN_NONE`, por lo que `dispatch_button` no
realiza ninguna operación. El código se conserva sin cambios de las placas
hermanas por motivos de portabilidad.

La función auxiliar `pin_bit()` convierte un `gpio_num_t` en tiempo de ejecución
usando `GPIO_IS_VALID_GPIO()` para evitar un comportamiento indefinido derivado de
un desplazamiento negativo sobre `GPIO_NUM_NC` (que equivale a `-1`).

---

### `buzzer.c` — Controlador del zumbador

Zumbador de onda cuadrada por bit-bang (2 700 Hz, 40 ms). Misma técnica que la
`beep_short()` del bootloader personalizado de pibot_pendant_v1_0 (consulte
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)). En
esta placa `BUZZER_PIN` es `GPIO_NUM_NC`; tanto `buzzer_init()` como
`buzzer_beep_short()` comprueban `GPIO_IS_VALID_GPIO(BUZZER_PIN)` y retornan
de inmediato.

---

### `encoder.c` — Controlador del codificador rotatorio

Decodificador de cuadratura basado en PCNT (100 posiciones, `PULSES_PER_DETENT = 4`,
filtro antirrebote de 1 000 ns). En esta placa `ENCODER_A_PIN` y `ENCODER_B_PIN` son
`GPIO_NUM_NC`; `encoder_init()` lo detecta y devuelve `ESP_OK` sin tocar el
periférico PCNT. `encoder_read()` comprueba `s_initialized` y siempre devuelve `0`.
En el bucle principal: CW → `menu_move(-1)` (arriba), CCW → `menu_move(+1)`
(abajo).

---

### `sdcard.c` — Controlador de la tarjeta SD

Tarjeta SD en modo SPI mediante `esp_vfs_fat_sdspi_mount()` de ESP-IDF.

| Decisión de diseño | Detalle |
|---|---|
| Montaje idempotente | La guarda `card != NULL` evita un doble montaje |
| Ciclo de vida del bus SPI | Se inicializa una sola vez (guarda `spi_bus_inited`); **nunca se libera** al desmontar: liberarlo puede interferir con el SPI del TFT; se reutiliza al volver a montar |
| Punto de montaje | `/sdcard` |
| Máximo de archivos abiertos | 4 |
| Formateo en caso de error | `false`: la app de fábrica nunca formatea una tarjeta |

---

### `factory_log.h` — Compuerta de log

Compuerta del nivel de log en tiempo de compilación, independiente de `sdkconfig`:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` se establece mediante `ENABLE_FACTORY_DEBUG_LOG` en
`Factory/CMakeLists.txt`. Los avisos y los errores (`ESP_LOGW` / `ESP_LOGE`) están
siempre activos, independientemente de esta condición.

`factory_log_silence_sd_stack()` silencia en tiempo de ejecución ocho etiquetas de
registro de los controladores SD/FAT de ESP-IDF (`sdmmc`, `vfs_fat_sdmmc`,
`sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`). Esto es
necesario en las compilaciones de depuración en las que el límite superior de registro
de sdkconfig se eleva a `INFO`: sin ello, la pila SD inunda la UART con mensajes
internos que no resultan útiles para depurar la aplicación de fábrica.

---

## Sistema de pantalla

```mermaid
flowchart TD
    APP["main.c\ndraw_menu / draw_progress / draw_flashing_screen"]
    GFX["gfx.c\ngfx_hline / gfx_fill_rect / gfx_draw_string\nbig-endian RGB565 in line_buf"]
    RM["rm68120.c  rm68120_flush()\n1. xSemaphoreTake\n2. byte-swap big-endian → native in scratch[]\n3. esp_lcd_panel_draw_bitmap()"]
    ISR["rm68120_flush_ready_cb()  ISR\nxSemaphoreGiveFromISR"]
    DRV["disp_rm68120 component\n(display_drivers_i80)"]
    HW["RM68120 Panel\n16-bit i80 parallel bus\nnative RGB565"]

    APP --> GFX
    GFX -->|"gfx_flush()"| RM
    RM --> DRV
    DRV --> HW
    HW -->|"interrupción de transferencia completada"| DRV
    DRV -->|"disp_rm68120_notify_flush_ready()"| ISR
    ISR -->|"dar semáforo"| RM
```

### Convención de endian de píxel

```
gfx.c layer     big-endian     (color >> 8) | (color << 8)
rm68120.c        un-swap        (v >> 8) | (v << 8)  into scratch[]
Panel            native RGB565  transmitted on i80 bus
```

### Resolución física vs. lógica

El panel RM68120 es físicamente de 480 × 272 (apaisado). La carcasa del mando
lo monta rotado 90°, por lo que el lienzo lógico de la aplicación de fábrica es de
**272 de ancho × 480 de alto** (vertical). Todas las constantes de diseño
(`SCREEN_WIDTH`, `SCREEN_HEIGHT`, `MENU_START_Y`, etc.) de `hw_config.h` reflejan las
dimensiones **lógicas** verticales. El controlador RM68120 se configura con
`DISP_RM68120_ORIENTATION_LANDSCAPE`, que gestiona la rotación física.

---

## Sistema de entrada

Esta placa es **solo táctil**. Los tres iconos de navegación virtuales que se
dibujan en la barra de pistas inferior funcionan como BTN_1 (▲ arriba), BTN_2 (▼ abajo) y BTN_3 (✔ confirmar).

```mermaid
flowchart LR
    TC["FT5x06\nI2C via shared bus"]
    TR["touch_read()\nrescale → screen pixels"]
    EDGE{"leading edge?\ntouch_was_pressed flag"}
    HT["touch_hint_hit_test(x, y)\nBTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    FB["Visual feedback\ndraw_button_hint_pressed(vbtn)\n80 ms delay\ndraw_button_hints()"]
    DB["dispatch_button(vbtn)\nBTN_1 → menu_move(-1)\nBTN_2 → menu_move(+1)\nBTN_3 → execute_selected_action()"]

    TC --> TR --> EDGE
    EDGE -->|"nueva pulsación"| HT --> FB --> DB
    EDGE -->|"mantenida / liberada"| TC
```

### Detección de toques

Tres centros de icono se encuentran en posiciones horizontales fijas:

```
BTN_HINT_CX1 = SCREEN_WIDTH/2 - 100    ▲  Up
BTN_HINT_CX2 = SCREEN_WIDTH/2          ▼  Down
BTN_HINT_CX3 = SCREEN_WIDTH/2 + 100    ✔  OK / Select
```

Las regiones de detección usan **los puntos medios entre los centros de los iconos**, no los tercios del ancho de pantalla.
En un lienzo de 272 px de ancho, los iconos ocupan aproximadamente los 200 px centrales; una
división en tercios asignaría zonas incorrectas a BTN_1 y BTN_3.

```
x < (CX1+CX2)/2   →  BTN_1
x < (CX2+CX3)/2   →  BTN_2
x ≥ (CX2+CX3)/2   →  BTN_3
```

Un indicador `touch_was_pressed` evita que se dispare repetidamente al mantener un toque;
`dispatch_button` se activa solo en el **flanco de subida** de cada pulsación.

---

## Entrada en recuperación y copia de seguridad / restauración OTA

### Comparación de rutas de entrada

| Placas con botones físicos | esp32s3_hmi43v3 |
|---|---|
| Un bootloader personalizado (`hooks.c`) hace una copia de seguridad y borra otadata al arrancar cuando se mantiene pulsado el botón | Sin bootloader personalizado |
| La partición de recuperación arranca cuando otadata está borrada | Recuperación activada por el comando `[ESP444]FACTORY` del firmware principal |
| Copia de seguridad escrita por el bootloader (`esp_rom_spiflash_write`) | Copia de seguridad escrita por el firmware principal (`esp444.cpp`, `esp_flash_write`) |

Consulte [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) para ver
los detalles de la copia de seguridad en el lado del bootloader.

### Disposición del sector de copia de seguridad (desplazamiento de flash `0xB000`, sector de 4 KB)

```
Offset  Size  Content
0x00    32    entry1 — first OTA data record
0x20    32    entry2 — second OTA data record
0x40     4    magic  — 0xAA55AA55 (confirms valid backup)
0x44    …    0xFF padding
```

El sector de copia de seguridad se sitúa entre el final del bootloader y la tabla de particiones
(`0xC000`), que es un espacio libre de particiones en todos los diseños de flash admitidos.

### Flujo de `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A["Leer magic desde 0xB040"]
    B{¿magic == 0xAA55AA55?}
    C["No se encontró copia de seguridad\nreturn false"]
    D["Leer entry1 desde 0xB000\nLeer entry2 desde 0xB020"]
    E{"¿Ambas entradas\nson 0xFF?"}
    F["otadata vacía - omitir la restauración"]
    G["Borrar el sector de otadata 0x10000\nBorrar el sector de otadata 0x11000"]
    H["Escribir entry1 → 0x10000\nEscribir entry2 → 0x11000"]
    I["Borrar el sector de copia de seguridad 0xB000\n(evita una nueva restauración en el próximo arranque)"]
    J["return true"]

    A --> B
    B -->|No| C
    B -->|Sí| D --> E
    E -->|Sí| F --> I
    E -->|No| G --> H --> I
    I --> J
```

> **Requisito de sdkconfig**: El sdkconfig de la app de fábrica debe
> establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`.
> `esp_flash_erase_region(NULL, 0xB000, …)` apunta a una dirección por debajo de
> la primera partición; ESP-IDF aborta de forma predeterminada para esas
> direcciones. Esto es intencionado — la app de fábrica es una herramienta de
> recuperación privilegiada que gestiona la memoria flash directamente.

---

## Menú de recuperación

```mermaid
stateDiagram-v2
    [*] --> DrawMenu : app_main() completado
    DrawMenu --> Idle : draw_menu() - renderizado de pantalla completa

    state Idle {
        [*] --> WaitInput
        WaitInput --> MoveUp   : BTN_1 o codificador CW
        WaitInput --> MoveDown : BTN_2 o codificador CCW
        WaitInput --> Execute  : BTN_3
        MoveUp   --> WaitInput : menu_move(-1) + redibujar dos elementos
        MoveDown --> WaitInput : menu_move(+1) + redibujar dos elementos
    }

    Execute --> BootPartition  : "Boot app0/app1" seleccionado
    Execute --> FlashFirmware  : "SD → app0/app1" seleccionado
    Execute --> FlashResources : "SD → resources" seleccionado

    BootPartition  --> [*]      : esp_restart()
    FlashFirmware  --> [*]      : éxito → esp_restart() después de 2 s
    FlashFirmware  --> DrawMenu : fallo → retardo de 3 s, redibujar
    FlashResources --> [*]      : éxito → esp_restart() tras 2 s
    FlashResources --> DrawMenu : fallo → retardo de 3 s, redibujar
```

### Elementos del menú

Los elementos se construyen dinámicamente al inicio en función de las particiones detectadas y del
contenido de la SD:

| Etiqueta | Enum de acción | Color | Condición |
|---|---|---|---|
| Arrancar app0 | `MENU_ACTION_BOOT_APP0` | Blanco | Siempre |
| Arrancar app1 | `MENU_ACTION_BOOT_APP1` | Blanco | Solo si existe la partición `app1` |
| SD → app0 | `MENU_ACTION_SD_UPDATE_APP0` | Verde | Siempre (la SD se detecta en tiempo de ejecución) |
| SD → app1 | `MENU_ACTION_SD_UPDATE_APP1` | Verde | Solo si existe la partición `app1` |
| SD → recursos | `MENU_ACTION_SD_UPDATE_RES` | Cian | Siempre |

El elemento seleccionado se resalta con un recuadro azul oscuro (`MENU_HIGHLIGHT`) y un texto azul
brillante (`MENU_HIGHLIGHT_TXT`). Todos los demás elementos usan el `color` asignado.

### Diseño de la pantalla (lienzo lógico vertical de 272 × 480)

```
┌──────────────────────────────────────────┐  y=0
│  Recovery vX.Y.Z              (header)   │  y=13
├──────────────────────────────────────────┤  y=40
│  Active: app0 (default)  SD: FW RES      │  y=45–68
├──────────────────────────────────────────┤  y=88
│  ┌──────────────────────────────────┐    │  MENU_START_Y=94
│  │  Boot app0    ← selected, blue  │    │  MENU_ITEM_H=34
│  ├──────────────────────────────────┤    │
│  │  SD → app0                      │    │
│  ├──────────────────────────────────┤    │
│  │  SD → resources                 │    │
│  └──────────────────────────────────┘    │
├──────────────────────────────────────────┤  STATUS_Y
│  Power off to cancel  (or status msg)    │  footer zone
├──────────────────────────────────────────┤  BTN_HINT_BASE_Y
│   (▲ BTN_1)  (▼ BTN_2)  (✔ BTN_3)      │  hint bar (BTN_HINT_H px)
└──────────────────────────────────────────┘  SCREEN_HEIGHT=480
     CX1=36      CX2=136     CX3=236        (SCREEN_WIDTH=272)
```

---

## Operaciones de grabación

### Grabación de firmware — `action_sd_update(label)`

```mermaid
sequenceDiagram
    participant APP as app_main
    participant SD  as sdcard
    participant OTA as ESP-IDF OTA API
    participant GFX as gfx / rm68120

    APP->>SD:  sdcard_mount()
    SD-->>APP: ESP_OK
    APP->>SD:  fopen("/sdcard/esp3dfw.bin")
    APP->>GFX: draw_flashing_screen()
    APP->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop leer fragmentos de 1 KB hasta EOF
        APP->>SD:  fread(buf, 1, 1024, fw_file)
        APP->>OTA: esp_ota_write(handle, buf, read_len)
        APP->>GFX: draw_progress(percent)
    end
    APP->>OTA: esp_ota_end(handle)
    APP->>OTA: esp_ota_set_boot_partition(update_part)
    APP->>SD:  rename("esp3dfw.bin" → "esp3dfw.ok")
    APP->>SD:  sdcard_unmount()
    APP->>GFX: draw_result(true, "Success! Rebooting...")
    APP->>APP: vTaskDelay(2 s) → esp_restart()
```

En caso de error, el manejo de OTA se aborta mediante `esp_ota_abort()`, el archivo se
renombra a `esp3dfw.bad` y el menú se vuelve a dibujar tras un retraso de 3 s.

### Grabación de recursos — `action_sd_update_res()`

Utiliza `esp_partition_erase_range()` + `esp_partition_write()` en lugar de la API de OTA
(la partición `ui_resources` tiene el tipo `DATA`, no `APP`).

| Paso | Detalle |
|---|---|
| Localizar la partición | `esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")` |
| Comprobación de la variante | Se leen y registran los 16 primeros bytes: magia `ESP3` + cadena de variante de 12 caracteres |
| Borrar | `esp_partition_erase_range(res_part, 0, res_part->size)` |
| Escribir | `esp_partition_write(res_part, offset, buf, len)` en fragmentos de 1 KB |
| Renombrar al tener éxito | `ui_resources.bin` → `ui_resources.ok` |
| Renombrar al fallar | `ui_resources.bin` → `ui_resources.bad` |

---

## Sistema de instantáneas (depuración, `ENABLE_SNAPSHOT`)

Cuando se compila con esta opción, GPIO0 (el botón BOOT de la placa) sirve como
disparador de instantáneas. `snapshot_check()` se sondea al inicio de cada iteración del
bucle principal y durante las actualizaciones de progreso de la grabación.

```mermaid
flowchart TD
    POLL["snapshot_check()\nse llama en el bucle principal + durante la grabación"]
    GPIO{"¿GPIO0 == 0?"}
    DEB["vTaskDelay(50 ms) + nueva comprobación"]
    STILL{"¿Sigue en 0?"}
    MOUNT["sdcard_mount()"]
    NUM["snap_find_next_number()\nescanea /sdcard/snap000.raw … snap999.raw"]
    OPEN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nescribe la cabecera de 8 bytes + relleno previo en negro"]
    REDRAW["Redibujado completo de la pantalla\ndraw_menu()  O  draw_flashing_screen + draw_progress()"]
    CLOSE["gfx_snapshot_end()\nfclose + incremento del contador"]
    WAIT["Esperar la liberación de GPIO0 + antirrebote de 50 ms"]

    POLL --> GPIO
    GPIO -->|No| POLL
    GPIO -->|Sí| DEB --> STILL
    STILL -->|No| POLL
    STILL -->|Sí| MOUNT --> NUM --> OPEN --> REDRAW --> CLOSE --> WAIT --> POLL
```

### Formato de archivo sin procesar

```
Offset   Size      Content
0        4 bytes   uint32_t width  (little-endian) = SCREEN_WIDTH
4        4 bytes   uint32_t height (little-endian) = SCREEN_HEIGHT
8        W×H×2     Native RGB565 pixels, row-major
```

Tamaño total para 272 × 480: `8 + 272 × 480 × 2 = 261,128 bytes`.

`snap_write()` convierte de big-endian (la convención SPI que utiliza `gfx.c`) al
orden de bytes nativo antes de escribir, de modo que el archivo contiene un RGB565
real, decodificable sin procesamiento adicional.

Consulte [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) para obtener la
referencia completa del pipeline de snapshots.

---

## Secuencia de inicialización

```mermaid
flowchart TD
    START["app_main()"]
    SILENCE["factory_log_silence_sd_stack()"]
    RESTORE["restore_otadata_from_backup()"]
    I2C["bus_i2c_init(TOUCH_I2C_PORT_IDX, SDA, SCL, freq)"]
    TCA["io_tca9554_configure()\ndirection_mask + initial_output\n→ retroiluminación ON, RST táctil liberado"]
    DISP["rm68120_init()\ncrear semáforo → disp_rm68120_configure()\n→ obtener el identificador del panel"]
    GFX["gfx_init()  (sin operación)"]
    BTN["buttons_init()  - sin operación (todos los pines NC)"]
    ENC["encoder_init()  - sin operación (todos los pines NC)"]
    TOUCH["touch_init()\nbus_i2c_init (idempotente) → touch_ft5x06_configure()"]
    BUZ["buzzer_init()   - sin operación (pin NC)"]
    PART["Detectar la partición app1\n(esp_partition_find_first)"]
    PROBE["probe_sd_files()\nMontar SD, comprobar esp3dfw.bin + ui_resources.bin"]
    BUILD["Construir menu_items[]"]
    MENU["draw_menu()"]
    SNAP["(ENABLE_SNAPSHOT)\ngpio_config(GPIO_NUM_0)"]
    LOOP["Bucle principal de entrada"]

    START --> SILENCE --> RESTORE --> I2C --> TCA --> DISP --> GFX
    GFX --> BTN --> ENC --> TOUCH --> BUZ --> PART --> PROBE --> BUILD --> MENU --> SNAP --> LOOP
```

> **Restricción de orden**: el TCA9554 debe inicializarse antes de `rm68120_init()`
> (la activación de la retroiluminación está en el registro `initial_output` del
> expander) y antes de `touch_init()` (el reinicio táctil también pasa por el
> expander). Por lo tanto, el bus I2C compartido debe estar activo antes que ambos.

---

## Herramientas de grabación

### `flash_all.py`

Herramienta de grabación multimodo que utiliza `esptool` mediante un subprocess de Python.

| Modo | Archivos grabados | Caso de uso |
|---|---|---|
| `--recovery` | bootloader + particiones + factory | Aprovisionamiento inicial de la placa |
| `--full --fw <bin>` | bootloader + particiones + factory + firmware | Configuración completa de factory |
| `--fw <bin>` | solo firmware (app0 en `0x20000`) | Iteraciones de desarrollo |

Todos los modos:
- Detecta automáticamente el puerto serie a partir de los descriptores `CP210x`, `CH340`, `CH910`, `FTDI` o `USB Serial`; si no, utiliza el primer puerto disponible.
- Detecta automáticamente el desplazamiento de la partición factory a partir de `partitions*.csv` (si no, usa `0x7A0000`).
- Los archivos proceden de forma predeterminada del subdirectorio `installer/`.
- Desplazamientos fijos: bootloader `0x1000`, tabla de particiones `0xC000`, app0 `0x20000`.

### `flash_factory.py`

Herramienta de un solo propósito para grabar únicamente la partición factory, útil
cuando se itera sobre la app de recuperación sin volver a grabar el bootloader ni el
firmware.

- Detecta automáticamente el desplazamiento de factory a partir del CSV de particiones (misma lógica de búsqueda en el CSV que `flash_all.py`).
- `--offset` anula la detección automática.
- Utiliza `installer/factory.bin` de forma predeterminada.
- `--port`, `--baud`, `--bin` anulan los valores predeterminados de la detección automática.

---

## Diferencias clave frente a otras apps factory

| Característica | **esp32s3_hmi43v3** | pibot_pendant_v1_0 | esp32_3248s035r |
|---|---|---|---|
| Bus de pantalla | i80 paralelo de 16 bits (RM68120) | SPI (ILI9341) | SPI (ST7796) |
| Archivo del controlador de pantalla | `rm68120.c` | `ili9341.c` | `st7796.c` |
| Sincronización del flush | Semáforo binario — i80 asíncrono | SPI síncrono | SPI síncrono |
| Controlador táctil | FT5x06 (I2C, capacitivo) | XPT2046 (SPI, resistivo) | XPT2046 (SPI, resistivo) |
| Máx. x/y táctil | **Fijo** (la detección automática da valores erróneos) | Leído del chip | Calibrado |
| Expansor de E/S | TCA9554 — retroiluminación + RST táctil | Ninguno | Ninguno |
| Botones físicos | **Ninguno** (todos `GPIO_NUM_NC`) | 3 × GPIO | 3 × GPIO |
| Codificador rotatorio | **Ninguno** (todos `GPIO_NUM_NC`) | Codificador PCNT | Codificador PCNT |
| Zumbador | **Ninguno** (`GPIO_NUM_NC`) | GPIO bit-bang | GPIO bit-bang |
| Bootloader personalizado | **No** | Sí — hace copia de seguridad y borra otadata | Sí |
| Acceso a la recuperación | Solo software `[ESP444]FACTORY` | Mantener pulsado el botón al arrancar | Mantener pulsado el botón al arrancar |
| Autor de la copia de seguridad OTA | Firmware principal (`esp444.cpp`) | Bootloader personalizado (`hooks.c`) | Bootloader personalizado (`hooks.c`) |

---

## Documentación relacionada

| Documento | Relevancia |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP `board_init.c` — la misma pila RM68120 + FT5x06 + TCA9554 que utiliza el firmware principal |
| [esp32s3_hmi43v3_build.md](esp32s3_hmi43v3_build_scripts.md) | Scripts de compilación de la variante para esta placa |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implementación hermana con botones físicos, codificador, zumbador y bootloader personalizado |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook del bootloader personalizado que realiza la copia de seguridad de otadata que esta placa omite |
| [display_drivers_i80.md](display_drivers_i80.md) | Componente compartido `disp_rm68120` envuelto por `rm68120.c` |
| [touch_drivers.md](touch_drivers.md) | Componente compartido `touch_ft5x06` envuelto por `touch.c` |
| [io_expander_drivers.md](io_expanders.md) | Componente `io_tca9554` utilizado para activar la retroiluminación y el reinicio táctil |
| [docs/Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Diseño general de la app factory; patrones compartidos entre todas las placas |
| [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Referencia del pipeline de captura de snapshots |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Arquitectura de controladores SPI frente a RGB/i80 paralelo; cálculo de rotación y orientación |
