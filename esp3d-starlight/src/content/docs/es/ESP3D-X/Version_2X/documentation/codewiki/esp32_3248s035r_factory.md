---
title: "esp32_3248s035r_factory"
---

# esp32_3248s035r_factory

## Descripción general

El módulo `esp32_3248s035r_factory` es la **aplicación de la partición de fábrica/recuperación** para la placa ESP32-3248S035R, una placa con pantalla de 3,5″ 320×480 y **pantalla táctil resistiva XPT2046** (el sufijo `-r` la distingue de la variante capacitiva `-c`). Funciona como una aplicación C de ESP-IDF independiente y autónoma, sin dependencia de LVGL, que ocupa la ranura OTA `factory` en la memoria flash y ofrece un menú de recuperación navegable con la pantalla táctil.

Se accede a la aplicación de recuperación exclusivamente mediante un **disparador de software** desde el firmware principal (comando `[ESP444]FACTORY`). A diferencia de la placa [pibot_pendant_v1_0](pibot_pendant_v1_0_factory_app.md), la ESP32-3248S035R **no tiene ningún botón físico mantenido al arrancar**, por lo que no existe un gancho personalizado en el bootloader. El firmware principal hace una copia de seguridad de `otadata` antes de cambiar de partición, y la aplicación de fábrica la restaura al iniciarse.

Sus cuatro responsabilidades principales son:

1. **Restaurar el puntero OTA** al iniciarse, de modo que reiniciar la alimentación desde el modo de recuperación devuelva siempre a la partición de aplicación correcta.
2. **Grabar firmware** (`esp3dfw.bin`) desde la tarjeta SD en `app0` o `app1`.
3. **Grabar los recursos de la interfaz** (`ui_resources.bin`) desde la tarjeta SD en la partición `ui_resources`.
4. **Selección de la partición de arranque**: cambiar manualmente entre `app0` y `app1`.

---

## Arquitectura

```mermaid
graph TD
    subgraph "Disposición de la memoria flash de ESP32"
        BL["Bootloader\n0x1000"]
        PT["Partition Table\n0xC000"]
        BACKUP["OTA Backup Sector\n0xB000"]
        OTA["otadata\n0x10000"]
        FACTORY["factory partition\n(this app)"]
        APP0["app0"]
        APP1["app1 (opcional)"]
        UIRES["ui_resources"]
    end

    subgraph "esp32_3248s035r_factory Aplicación"
        MAIN["main.c\napp_main()"]
        GFX["gfx.c\nMinimal Graphics"]
        ST7796["st7796.c\nControlador SPI TFT"]
        TOUCH["touch.c\nControlador XPT2046"]
        BTN["buttons.c\nBotones GPIO"]
        ENC["encoder.c\nCodificador PCNT"]
        BUZ["buzzer.c\nZumbador Bit-bang"]
        SD["sdcard.c\nMontaje SD SPI"]
        LOG["factory_log.h\nControl de depuración"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> ST7796

    MAIN -->|"restaurar otadata"| BACKUP
    MAIN -->|"grabar firmware"| APP0
    MAIN -->|"grabar firmware"| APP1
    MAIN -->|"grabar recursos"| UIRES
    MAIN -->|"establecer partición de arranque"| OTA
```

### Decisiones de arquitectura clave

| Decisión | Justificación |
|---|---|
| Sin dependencia de LVGL | La recuperación debe arrancar incluso si el firmware principal o la partición `ui_resources` están dañados. La independencia total es obligatoria. |
| Bus SPI compartido (pantalla + táctil) | El XPT2046 está conectado al mismo bus SPI por hardware que el ST7796 en esta placa, usando su propio pin CS. El controlador de fábrica refleja exactamente el cableado del firmware principal. |
| Todos los pines periféricos valen `GPIO_NUM_NC` por defecto | Las rutas de código para los botones, el codificador y el zumbador son idénticas a pibot_pendant_v1_0. Las protecciones en `GPIO_IS_VALID_GPIO()` convierten esos subsistemas en operaciones nulas silenciosas sin acumulación de `#ifdef`. |
| Sector de copia de seguridad de datos OTA en `0xB000` | Por debajo de la tabla de particiones (0xC000), alineado a 4 KB, sin solapamiento de particiones. Requiere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` porque ESP-IDF rechaza las escrituras por debajo de la tabla de particiones de forma predeterminada. |
| Navegación solo táctil | Los botones virtuales Arriba/Abajo/OK se dibujan en la parte inferior de la pantalla; `touch_hint_hit_test()` asigna columnas de toque de ancho completo a identificadores de botón, lo que facilita tocarlos en la pantalla pequeña. |

---

## Gráfico de dependencias entre componentes

```mermaid
graph LR
    subgraph "Capa de aplicación"
        MAIN["main.c"]
    end

    subgraph "Capa de interfaz de usuario"
        GFX["gfx.c\nPrimitivas de dibujo\nInstantánea"]
        ST7796["st7796.c\nControlador SPI ST7796\nControl de retroiluminación"]
        FONT["font11x21\n(bitmap incrustado)"]
    end

    subgraph "Capa de entrada"
        TOUCH["touch.c\nXPT2046 polling\n(shared SPI)"]
        BTN["buttons.c\nGPIO + debounce\n(NC on this board)"]
        ENC["encoder.c\nPCNT quadrature\n(NC on this board)"]
    end

    subgraph "Capa periférica"
        BUZ["buzzer.c\nBit-bang square wave\n(NC on this board)"]
        SD["sdcard.c\nVFS FAT / SPI"]
    end

    subgraph "Support"
        LOG["factory_log.h\nCompile-time log gate"]
        HW["hw_config.h\nPin & calibration constants"]
    end

    subgraph "Servicios de ESP-IDF"
        OTA_API["esp_ota_ops\nesp_partition\nesp_flash"]
        SPI["controlador spi_master"]
        GPIO["controlador gpio"]
        PCNT["controlador pulse_cnt"]
        VFS["esp_vfs_fat / sdmmc"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> OTA_API

    GFX --> ST7796
    GFX --> FONT

    ST7796 --> SPI
    ST7796 --> GPIO
    ST7796 --> HW

    TOUCH --> SPI
    TOUCH --> HW

    BTN --> GPIO
    BTN --> HW

    ENC --> PCNT
    ENC --> GPIO
    ENC --> HW

    BUZ --> GPIO
    BUZ --> HW

    SD --> VFS
    SD --> SPI
    SD --> HW
```

---

## Estructura de archivos

```
boards/esp32_3248s035r/Factory/main/
├── main.c            ← Recovery menu, OTA logic, input dispatch
├── st7796.c          ← ST7796 SPI display driver (standalone, no esp_lcd)
├── gfx.c             ← Minimal graphics: fill, lines, text, snapshot
├── touch.c           ← XPT2046 resistive touch (shared SPI bus)
├── touch.h           ← touch_point_t struct, API declarations
├── buttons.c         ← GPIO button driver with debounce
├── encoder.c         ← PCNT-based rotary encoder
├── buzzer.c          ← Bit-bang buzzer (short feedback beep)
├── sdcard.c          ← SPI SD card VFS FAT mount/unmount
└── factory_log.h     ← Compile-time debug log gate (FACTORY_LOGD)
```

---

## Componentes del módulo

### `main.c` — Aplicación de recuperación

La aplicación de nivel superior. Orquesta la secuencia de arranque, construye el menú, controla el bucle principal de entrada e implementa todas las operaciones de grabación.

#### Secuencia de arranque

```mermaid
flowchart TD
    START(["app_main()"])
    SIL["factory_log_silence_sd_stack()\nMute SD/FAT log tags at runtime"]
    RESTORE["restore_otadata_from_backup()\nCheck magic at 0xB000+0x40"]
    DISP["st7796_init()\nst7796_backlight(true)"]
    INPUTS["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PROBE_PART["Probe partition table\n(has_app1 flag)"]
    PROBE_SD["probe_sd_files()\nMount SD, check esp3dfw.bin\nand ui_resources.bin"]
    BUILD_MENU["Build menu_items[]\nDraw initial menu"]
    SNAP_GPIO["ENABLE_SNAPSHOT only:\nConfigure GPIO0 as snapshot trigger"]
    LOOP(["Bucle principal de entrada"])

    START --> SIL --> RESTORE --> DISP --> INPUTS --> PROBE_PART --> PROBE_SD --> BUILD_MENU --> SNAP_GPIO --> LOOP
```

**Restauración de datos OTA** (`restore_otadata_from_backup`): Lee la palabra mágica `0xAA55AA55` desde el desplazamiento `+0x40` dentro del sector de copia de seguridad en `0xB000`. Si la encuentra, copia las dos entradas `otadata` de 32 bytes de nuevo a `0x10000` (borrando antes esos sectores) y después borra el sector de copia de seguridad. Esto se ejecuta antes de la inicialización de la pantalla — incluso si la pantalla falla tras la restauración, la memoria flash queda en un estado coherente.

#### Sistema de menús

El menú es una matriz estática de estructuras `menu_item_t` construida en el arranque. Los elementos se añaden condicionalmente en función del mapa de particiones y del contenido de la tarjeta SD detectado al iniciar:

| Elemento del menú | Condición | Acción |
|---|---|---|
| Arrancar app0 | siempre | `MENU_ACTION_BOOT_APP0` |
| Arrancar app1 | partición `app1` presente en la memoria flash | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | siempre | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | partición `app1` presente en la memoria flash | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → recursos | siempre | `MENU_ACTION_SD_UPDATE_RES` |

La navegación llama a `menu_move(±1)`, que da la vuelta al llegar a los límites de la lista. El elemento seleccionado se resalta con un recuadro azul (`MENU_HIGHLIGHT`) y un texto azul brillante (`MENU_HIGHLIGHT_TXT`). Los indicadores de archivos SD (`FW` / `RES`) aparecen en la zona de cabecera.

#### Despacho de entradas

Las tres fuentes de entrada convergen en una única llamada a `dispatch_button()`:

```mermaid
flowchart LR
    BUTTONS["button_wait_press(100ms)\n(sin efecto: pines NC)"] --> DISPATCH
    ENCODER["encoder_read()\n(sin efecto: pines NC)"] -->|"enc>0 → BTN_1\nenc<0 → BTN_2"| DISPATCH
    TOUCH["touch_read()\n+ touch_hint_hit_test()"] --> DISPATCH

    DISPATCH["dispatch_button(btn_id)"]
    DISPATCH -->|"BTN_1"| UP["menu_move(-1)\nArriba"]
    DISPATCH -->|"BTN_2"| DOWN["menu_move(+1)\nAbajo"]
    DISPATCH -->|"BTN_3"| EXEC["execute_selected_action()"]
```

**Respuesta táctil**: Al pulsar, `draw_button_hint_pressed(vbtn)` recolorea el círculo de violeta, `buzzer_beep_short()` proporciona una respuesta audible (aquí no hace nada), un retardo de 80 ms da tiempo de permanencia visual y después `draw_button_hints()` vuelve a dibujar la barra en los colores normales antes de que `dispatch_button()` ejecute la acción.

#### Máquina de estados de grabación del firmware

```mermaid
stateDiagram-v2
    [*] --> Mount: action_sd_update(label)
    Mount --> OpenFile: sdcard_mount() OK
    Mount --> ErrorSD: Error al montar
    OpenFile --> ValidateSize: fopen /sdcard/esp3dfw.bin
    OpenFile --> ErrorNoFile: Archivo no encontrado
    ValidateSize --> DrawFlashing: 0 < size ≤ partition.size
    ValidateSize --> ErrorSize: Tamaño no válido
    DrawFlashing --> OtaBegin: draw_flashing_screen()
    OtaBegin --> WriteLoop: esp_ota_begin()
    OtaBegin --> ErrorOta: begin falló
    WriteLoop --> WriteLoop: fread(1024B) → esp_ota_write\ndraw_progress(%)
    WriteLoop --> OtaEnd: written == fw_size
    WriteLoop --> ErrorWrite: Error de E/S
    OtaEnd --> SetBoot: esp_ota_end()
    SetBoot --> Rename: set_boot_partition()\nrename → esp3dfw.ok
    Rename --> Reboot: vTaskDelay(2s)\nesp_restart()
    ErrorSD --> [*]: show_status red
    ErrorNoFile --> [*]: show_status red
    ErrorSize --> [*]: show_status red
    ErrorOta --> [*]: show_status red
    ErrorWrite --> AbortOta: esp_ota_abort()\nrename → esp3dfw.bad
    AbortOta --> [*]: draw_menu()
```

La grabación de recursos (`action_sd_update_res`) sigue el mismo patrón usando `esp_partition_erase_range` + `esp_partition_write` en lugar de la API OTA, dirigiéndose a la partición de datos `ui_resources` por su nombre. Ambas operaciones renombran el archivo de origen en la tarjeta SD al completarse: `.bin` → `.ok` (éxito) o `.bin` → `.bad` (fallo).

#### Diseño de pantalla (320×480 en vertical)

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════╗    │
│  ║    Recovery vX.Y.Z          ║    │  title at y=13
│  ╚══════════════════════════════╝    │
│  ─────────────────────────────────  │  y=40
│  Active: app0                        │  y=53
│  SD: FW  RES                         │  y=81
│  ─────────────────────────────────  │  y=104
│                                      │
│  ┌──────────────────────────────┐   │  MENU_START_Y=111
│  │ ▶  Boot app0                 │   │  item height=40px
│  └──────────────────────────────┘   │
│     SD -> app0                       │
│     SD -> resources                  │
│  ─────────────────────────────────  │  STATUS_Y-7
│        Power off to cancel           │  STATUS_Y (or status msg)
│  ─────────────────────────────────  │  BTN_HINT_BASE_Y
│   ⬆ (Up)    ⬇ (Down)    ✓ (OK)    │  virtual touch buttons
└──────────────────────────────────────┘  y=480
```

Fuente: mapa de bits incrustado de 11×21 px (`font11x21`). Los círculos de los botones virtuales tienen un radio de 27 px, pero las zonas de toque abarcan **el ancho completo en tres columnas iguales** (~107 px cada una) para facilitar la selección táctil.

#### Función de instantánea (`ENABLE_SNAPSHOT`)

Cuando se compila con `ENABLE_SNAPSHOT`, pulsar el botón BOOT (GPIO0) dispara una captura de pantalla cruda en la tarjeta SD. `gfx_snapshot_begin(filepath)` abre el archivo y escribe una cabecera de 8 bytes (ancho + alto como uint32 LE), prellenada de negro. Todas las llamadas posteriores a `gfx_flush()` escriben los datos de píxeles (con los bytes intercambiados de nuevo a RGB565 nativo) en el archivo junto con la pantalla. `gfx_snapshot_end()` cierra el archivo. Los archivos se llaman `snap000.raw`, `snap001.raw`, etc., y se pueden convertir a PNG con `tools/images_converter/raw2png.py`.

---

### `st7796.c` — Controlador de pantalla SPI ST7796

Un controlador maestro SPI mínimo e independiente para el controlador TFT ST7796. **No** utiliza `esp_lcd` ni ningún sistema de registro de ESP3D — autocontenido de forma intencionada para que la aplicación de fábrica no dependa de los componentes del firmware principal.

| Función | Descripción |
|---|---|
| `st7796_init()` | Libera+reinicializa el bus SPI (TFT_HOST), adjunta el dispositivo, reinicio por hardware mediante el pin RST, envía la secuencia de inicialización: sleep-out, MADCTL, formato de píxel 0x55, ajuste de gamma |
| `st7796_backlight(bool on)` | Pone el GPIO `TFT_LED` a nivel alto (encendido) o bajo (apagado) |
| `st7796_flush(x0,y0,x1,y1,data,len)` | Establece las ventanas de dirección de columna (0x2A) + dirección de fila (0x2B), envía los datos de píxel 0x2C en bloques DMA de 4096 bytes |
| `lcd_cmd(uint8_t cmd)` | Pone DC a nivel bajo, transmite un comando de 1 byte mediante sondeo SPI |
| `lcd_data(uint8_t *data, int len)` | Pone DC a nivel alto, transmite N bytes mediante sondeo SPI |
| `lcd_data_byte(uint8_t val)` | Envoltura cómoda de un solo byte para `lcd_data` |

**Mapeo de orientación MADCTL**: La placa requiere MADCTL `0x88` (vertical, solo espejo en Y). La secuencia de inicialización elige de un `rotation_map[]` de 4 entradas indexado por `SCREEN_ROTATION` de `hw_config.h`. Esto coincide con la corrección del BSP principal: `esp_lcd_panel_mirror(handle, false, true)` aplicada después de `st7796_spi_configure()`.

**Limpieza del bus SPI en la reentrada**: Se llama a `spi_bus_free(TFT_HOST)` antes de `spi_bus_initialize()` para descartar el estado dejado por la imagen de firmware anterior. Esto es seguro si el bus nunca se ha inicializado.

> **Ver también:** [`display_spi_drivers.md`](display_spi_drivers.md) para el controlador de proveedor compartido `disp_st7796` que utiliza el firmware principal. La secuencia de inicialización del controlador de fábrica está derivada de esa fuente, pero reimplementada sin la abstracción de panel `esp_lcd`.

---

### `gfx.c` — Biblioteca gráfica mínima

Una biblioteca gráfica orientada a filas y sin framebuffer. Todo el dibujo envía los datos de píxel directamente a `st7796_flush()` línea a línea, usando un único `line_buf[SCREEN_WIDTH]` estático — sin asignación en el montículo.

#### API de dibujo

| Función | Descripción |
|---|---|
| `gfx_init()` | No hace nada (diseño sin framebuffer; la instantánea se genera bajo demanda) |
| `gfx_clear(color)` | Rellena toda la pantalla 320×480 con un color, línea a línea |
| `gfx_fill_rect(x,y,w,h,color)` | Rectángulo relleno con recorte en los límites de la pantalla |
| `gfx_rect(x,y,w,h,color)` | Rectángulo de contorno mediante 4 llamadas a `hline`/`vline` |
| `gfx_hline(x,y,w,color)` | Línea horizontal usando `line_buf` |
| `gfx_vline(x,y,h,color)` | Línea vertical, una llamada a `flush` por píxel |
| `gfx_draw_char(x,y,c,fg,bg)` | Dibuja un carácter de 11×21 desde la fuente de mapa de bits integrada |
| `gfx_draw_string(x,y,str,fg,bg)` | Dibuja una cadena terminada en nulo, se detiene en el borde de la pantalla |
| `gfx_snapshot_begin(path)` | Abre el archivo SD, escribe la cabecera de 8 bytes, la rellena de negro |
| `gfx_snapshot_end()` | Cierra el archivo de instantánea |
| `gfx_snapshot_is_capturing()` | Devuelve `true` mientras haya un archivo de instantánea abierto |

**Codificación de color**: Los colores se pasan como RGB565 nativo en el orden de bytes del host. La biblioteca invierte los bytes internamente (`swapped = (c >> 8) | (c << 8)`) antes de enviarlos por SPI. La macro `GFX_RGB565(r,g,b)` empaqueta 5/6/5 bits.

**Ruta de escritura de píxeles de la instantánea** (`snap_write`): Recibe datos de píxel con los bytes invertidos (tal como se envían por SPI), los vuelve a invertir píxel a píxel al RGB565 nativo y a continuación hace `fseek` a la posición correcta del archivo (`8 + row × SCREEN_WIDTH × 2 + col × 2`) y escribe. Esto permite capturar mientras se controla la pantalla simultáneamente.

---

### `touch.c` / `touch.h` — Controlador táctil resistivo XPT2046

A diferencia de [`esp32_2432s028r`](esp32_2432s028r.md), que utiliza un bus SPI dedicado por software (bit-banged) para el XPT2046, el ESP32-3248S035R conecta el XPT2046 al **mismo bus SPI hardware** que el ST7796, con su propio pin CS (`TOUCH_SPI_CS_PIN`). El dispositivo táctil se añade como segundo esclavo SPI mediante `spi_bus_add_device()` después de que `st7796_init()` haya inicializado el bus.

#### Tipos de datos

```c
typedef struct {
    bool    pressed;   // true if touch detected above pressure threshold
    int16_t x;         // calibrated screen X coordinate [0, SCREEN_WIDTH)
    int16_t y;         // calibrated screen Y coordinate [0, SCREEN_HEIGHT)
} touch_point_t;
```

#### Flujo de datos de lectura táctil

```mermaid
sequenceDiagram
    participant Main as bucle de main.c
    participant Touch as touch.c
    participant SPI as Maestro SPI (TFT_HOST)
    participant XPT as CI XPT2046

    Main->>Touch: touch_read()
    Touch->>SPI: read_reg12(0xB0) Z1
    SPI->>XPT: [0xB0, 0x00, 0x00] (TOUCH_CS activado)
    XPT-->>SPI: rx[1:2] → z1 = (rx[1]<<8 | rx[2]) >> 3
    Touch->>SPI: read_reg12(0xC0) Z2
    XPT-->>SPI: z2
    Touch->>Touch: z = z1 + 4095 - z2\nz < 300 → no pulsado, retornar
    Touch->>SPI: read_reg12(0xD0) X
    XPT-->>SPI: raw_x (ADC de 12 bits)
    Touch->>SPI: read_reg12(0x90) Y
    XPT-->>SPI: raw_y (ADC de 12 bits)
    Touch->>Touch: aplicar los indicadores SWAP_XY / MIRROR\ncalibrate() → coordenadas de píxel
    Touch-->>Main: touch_point_t {pressed=true, x, y}
```

**Detección de presión**: Utiliza la fórmula `z = Z1 + 4095 − Z2`. Un umbral de 300 discrimina los toques reales del ruido.

**Calibración** (`calibrate()`): Mapeo lineal desde el rango ADC bruto de 12 bits `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` hasta los píxeles de la pantalla `[0, SCREEN_WIDTH]`. Las constantes y los indicadores de intercambio/espejo se definen en `hw_config.h`.

**`read_reg12(cmd)`**: Una transacción de 24 bits a dúplex completo — un byte de comando seguido de dos bytes de relleno — genera el reloj para leer la respuesta de 16 bits, y después `>> 3` extrae el valor ADC de 12 bits. Esto coincide con la convención que utiliza `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12` en el BSP principal.

> **Resistiva vs capacitiva**: La variante `-r` requiere constantes de calibración y detección de presión. La variante capacitiva `-c` ([esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)) informa directamente de las coordenadas de píxel y no necesita calibración.

---

### `buttons.c` — Controlador de botones GPIO

Admite hasta tres botones (`BTN_1`, `BTN_2`, `BTN_3`) mapeados a pines GPIO de `hw_config.h`. En el ESP32-3248S035R, todos los pines de los botones son `GPIO_NUM_NC`.

| Función | Descripción |
|---|---|
| `buttons_init()` | Calcula `pin_mask`; omite por completo la configuración GPIO si la máscara es 0 |
| `button_is_pressed(btn)` | Devuelve `true` si el nivel GPIO es LOW (activo en bajo); protege los pines no válidos |
| `button_wait_press(timeout_ms)` | Sondea a intervalos de 20 ms; antirrebote de 50 ms; espera a que se suelte; devuelve el ID o `BTN_NONE`. `timeout_ms=0` significa infinito. |
| `pin_bit(gpio_num)` | Devuelve `1ULL << pin` si es válido, y `0ULL` en caso contrario — evita un comportamiento indefinido por un desplazamiento negativo sobre `GPIO_NUM_NC` |

El tiempo de espera de 100 ms que se usa en el bucle principal mantiene receptivo el sondeo del codificador y del táctil incluso cuando no se pulsa ningún botón.

---

### `encoder.c` — Controlador del codificador rotatorio

Utiliza el periférico **PCNT** (contador de pulsos) de ESP-IDF para la decodificación en cuadratura. Se configuran dos canales:
- **Canal A**: flancos en `ENCODER_A_PIN`, nivel desde `ENCODER_B_PIN`
- **Canal B**: flancos en `ENCODER_B_PIN`, nivel desde `ENCODER_A_PIN`

Decodificación en cuadratura: el canal A aumenta en el flanco de subida cuando B está a nivel bajo y disminuye en el flanco de bajada; el canal B invierte eso. Un filtro de glitches de 1000 ns coincide con la configuración PCNT del firmware principal.

`encoder_read()` devuelve los **clics de detente** acumulados (`raw_count / PULSES_PER_DETENT`, valor predeterminado 4) desde la última llamada, y después limpia el contador. En el bucle principal, la rotación en sentido horario se mapea a `menu_move(-1)` (arriba) y la antihoraria a `menu_move(+1)` (abajo).

En el ESP32-3248S035R, ambos pines del codificador son `GPIO_NUM_NC`: `encoder_init()` devuelve `ESP_OK` de inmediato y `encoder_read()` siempre devuelve 0.

---

### `buzzer.c` — Zumbador bit-bang

Genera un pitido corto de onda cuadrada mediante la conmutación directa de GPIO (sin PWM/LEDC). Parámetros: 2700 Hz, duración de 40 ms (~108 ciclos de semiperiodo). `buzzer_beep_short()` utiliza `esp_rom_delay_us()`, una **llamada bloqueante (~40 ms)**, que se usa solo para la respuesta al pulsar la pantalla táctil, donde una breve pausa es aceptable.

En el ESP32-3248S035R, `BUZZER_PIN` es `GPIO_NUM_NC`: ambas funciones están protegidas por `GPIO_IS_VALID_GPIO()` y se convierten en operaciones nulas silenciosas.

---

### `sdcard.c` — Controlador de la tarjeta SD SPI

Monta un sistema de archivos FAT en la tarjeta SD mediante `sdspi_host`. El bus SPI se inicializa una sola vez (indicador `spi_bus_inited`) y se reutiliza en los ciclos de montaje/desmontaje. El host SPI de la SD (`SD_SPI_HOST`) es distinto del host de la pantalla (`TFT_HOST`).

| Función | Descripción |
|---|---|
| `sdcard_mount()` | Inicializa el bus SPI (una vez), configura el CS del dispositivo y la frecuencia, llama a `esp_vfs_fat_sdspi_mount()` en `/sdcard` |
| `sdcard_unmount()` | Llama a `esp_vfs_fat_sdcard_unmount()`, establece `card = NULL`; el bus SPI permanece inicializado para no interferir con el SPI del TFT |

Tras un montaje correcto, la E/S de archivos POSIX estándar funciona en `/sdcard/`. Así se accede a todos los archivos de firmware y de recursos.

---

### `factory_log.h` — Puerta de registro de depuración

Una puerta de registro en tiempo de compilación, controlada de forma independiente de los niveles de registro de `sdkconfig` mediante la opción de CMake `ENABLE_FACTORY_DEBUG_LOG`.

```c
// Enabled only when ENABLE_FACTORY_DEBUG_LOG=ON
#if FACTORY_LOG_LEVEL
    #define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
    #define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`factory_log_silence_sd_stack()` silencia 8 etiquetas de registro SD/FAT/SDMMC en tiempo de ejecución mediante `esp_log_level_set(..., ESP_LOG_NONE)`. Esto es necesario en las compilaciones de depuración (`FACTORY_LOG_LEVEL=1` eleva el límite superior de registro del sdkconfig) para evitar que la verbosidad interna de la pila SD oculte los registros de la propia aplicación de fábrica. Se llama como la primera operación en `app_main()`.

---

## Mecanismo de copia de seguridad / restauración de datos OTA

El invariante más crítico del sistema de recuperación. La interacción entre el firmware principal y la aplicación de fábrica debe ser perfectamente simétrica.

```mermaid
sequenceDiagram
    participant Main as Firmware principal\n(esp444.cpp)
    participant Flash as Flash SPI
    participant Factory as App de fábrica\n(restore_otadata_from_backup)

    Note over Main: El usuario activa [ESP444]FACTORY
    Main->>Flash: Leer las entradas actuales de otadata (0x10000, 64B)
    Main->>Flash: Escribir entry1 en el sector de copia de seguridad (0xB000, 32B)
    Main->>Flash: Escribir entry2 en el sector de copia de seguridad (0xB000+32, 32B)
    Main->>Flash: Escribir el magic 0xAA55AA55 en (0xB000+0x40)
    Main->>Flash: esp_ota_set_boot_partition("factory")
    Main->>Main: esp_restart()

    Note over Factory: app_main() - primera operación
    Factory->>Flash: Leer el magic en (0xB000+0x40)
    Flash-->>Factory: 0xAA55AA55 → existe la copia de seguridad
    Factory->>Flash: Leer entry1 (0xB000, 32B)
    Factory->>Flash: Leer entry2 (0xB000+32, 32B)
    Factory->>Flash: Borrar el sector otadata 0 (0x10000, 4KB)
    Factory->>Flash: Borrar el sector otadata 1 (0x11000, 4KB)
    Factory->>Flash: Escribir entry1 → 0x10000
    Factory->>Flash: Escribir entry2 → 0x11000
    Factory->>Flash: Borrar el sector de copia de seguridad (0xB000, 4KB)
    Note over Factory: otadata totalmente restaurado - seguro ante un corte de alimentación
```

**Lista de verificación de la restricción de `OTADATA_BACKUP_OFFSET` (`0xB000`)**:
- Después del final del bootloader ✓
- Antes de la tabla de particiones (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`) ✓
- Sin solapamiento de particiones (primera partición = NVS en 0xD000) ✓
- Alineado a 4 KB ✓

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** debe estar definido en el `sdkconfig` de fábrica. `esp_flash_erase_region(NULL, 0xB000, ...)` apunta a una dirección situada por debajo de la primera partición: ESP-IDF lo aborta de forma predeterminada.

> **Nota de portabilidad:** Al adaptar esta aplicación de fábrica a una placa nueva, `OTADATA_BACKUP_OFFSET` debe recalcularse según el diseño de memoria flash de esa placa, y **el mismo valor** debe aparecer tanto en este archivo como en el `esp444.cpp` del firmware principal.

---

## Diferencias con la variante capacitiva (`esp32_3248s035c`)

| Aspecto | `esp32_3248s035r` (este módulo) | `esp32_3248s035c` |
|---|---|---|
| Controlador táctil | XPT2046 (resistivo, SPI) | Capacitivo (I²C o SPI dedicado) |
| Bus SPI táctil | **Compartido** con la pantalla (TFT_HOST, segundo pin CS) | Interfaz separada |
| Calibración táctil | Reescalado lineal de `calibrate()` a partir de las constantes ADC de `hw_config.h` | No requerida |
| Detección de presión | `z = Z1 + 4095 − Z2`, umbral 300 | No aplicable |
| `touch_init()` | `spi_bus_add_device()` en TFT_HOST | Inicialización diferente |
| Controlador de pantalla (`st7796.c`) | MADCTL `0x88`, espejo-Y mediante `rotation_map[]` | Misma lógica de orientación |
| Bootloader personalizado | Ninguno | Ninguno |
| `main.c`, `gfx.c`, `buttons.c`, `encoder.c`, `buzzer.c`, `sdcard.c` | Idéntico a `esp32_3248s035c` | Idéntico a `esp32_3248s035r` |

> **Véase también:** [`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)

## Integración con el sistema de compilación

> **Véase también:** [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) para conocer el sistema de compilación completo de la variante.

La aplicación de fábrica se compila desde `boards/esp32_3248s035r/Factory/` como un proyecto ESP-IDF independiente mediante `build_scripts/build_one.py`. Opciones de CMake principales:

| Opción de CMake | Predeterminado | Efecto |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON: establece `FACTORY_LOG_LEVEL=1`, activa `FACTORY_LOGD` y eleva el límite superior de registro de sdkconfig |
| `ENABLE_SNAPSHOT` | OFF | ON: activa el disparo de instantánea por GPIO0 y todas las funciones `gfx_snapshot_*`; requiere tarjeta SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Debe permanecer en OFF: esta placa no tiene ningún botón físico que se mantenga pulsado al arrancar |

`build_variant()` en `common.py` ejecuta CMake, genera los recursos de la interfaz, copia los artefactos de fábrica al directorio del instalador, empaqueta `ui_resources_kit` y registra los tamaños de los binarios.

---

## Relación con otros módulos

```mermaid
graph TD
    FACTORY["esp32_3248s035r_factory\n(this module)"]

    BSP["esp32_3248s035r_bsp\nMain firmware BSP:\nboard_init, LVGL, control events"]
    BUILD["esp32_3248s035r_build_scripts\nVariant builder"]
    SIBLING_C["esp32_3248s035c_factory\nCapacitive touch variant\n(same menu/gfx logic)"]
    PIBOT["pibot_pendant_v1_0_factory_app\nReference implementation\n(physical buttons/encoder/buzzer)"]
    DISP_DRV["display_spi_drivers\nShared disp_st7796 vendor driver\n(main firmware only)"]
    TOUCH_DRV["touch_drivers\ntouch_xpt2046 vendor driver\n(main firmware only)"]
    DOCS_FACTORY["docs/Factory/\nFactory app and bootloader docs"]

    FACTORY -->|"refleja la configuración de pines/calibración"| BSP
    FACTORY -->|"generado por"| BUILD
    FACTORY -->|"identical menu/gfx,\ndifferent touch driver"| SIBLING_C
    FACTORY -->|"derived from\n(adds touch-only nav)"| PIBOT
    FACTORY -.->|"reimplementación independiente de"| DISP_DRV
    FACTORY -.->|"reimplementación independiente de"| TOUCH_DRV
    FACTORY -->|"referencia"| DOCS_FACTORY
```

- **[`esp32_3248s035r_bsp.md`](esp32_3248s035r_bsp.md)**: BSP del firmware principal para el mismo hardware — incluye LVGL, `board_init()`, `touch_calibrate()` y `control_events_init()`. La aplicación de fábrica evita deliberadamente esta dependencia.
- **[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)**: La aplicación de fábrica de la placa hermana con pantalla táctil capacitiva. Solo difieren `touch.c` (y algunos detalles menores de orientación).
- **[`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md)**: La implementación de referencia que estableció el patrón de recuperación compartido. Los botones físicos, el codificador y el zumbador están presentes en esa placa; la versión 3248S035R conserva esas rutas de código como operaciones nulas silenciosas mediante las protecciones `GPIO_IS_VALID_GPIO()`.
- **[`display_spi_drivers.md`](display_spi_drivers.md)**: El controlador de proveedor ESP-LCD compartido `disp_st7796` que utiliza el firmware principal. El `st7796.c` de fábrica reimplementa la misma secuencia de inicialización sin ese marco de trabajo.
- **[`touch_drivers.md`](touch_drivers.md)**: El controlador de proveedor `touch_xpt2046` que utiliza el BSP principal. El `touch.c` de fábrica es una reimplementación más sencilla que usa `spi_master` sin más.
