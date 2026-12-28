---
title: "Controladores LCD de fábrica"
---

# Controladores LCD de fábrica

## Descripción general

El módulo `factory_lcd_drivers` proporciona controladores de pantalla específicos de cada placa, utilizados exclusivamente por la **Factory Application**: la aplicación mínima de ESP-IDF que se graba en el momento de la fabricación. Cada controlador es un archivo C ligero y autónomo que inicializa el controlador de un panel, gestiona la retroiluminación y copia regiones rectangulares de píxeles procedentes del rasterizador [`factory_graphics`](factory_graphics.md) de la Factory App (`gfx.c`).

Estos controladores están **aislados de forma intencionada** de la pila principal de firmware: no tienen dependencia de LVGL, no realizan llamadas a `esp3d_log` y no incluyen la capa de controlador del proveedor `esp_lcd` cuando basta un maestro SPI sin más. Así, el binario de fábrica se mantiene pequeño y completamente arrancable desde una memoria flash nueva y sin inicializar.

En todas las placas compatibles se cubren tres familias distintas de interfaces de hardware:

| Interfaz | Controlador | Placas |
|---|---|---|
| SPI | ILI9341 | `pibot_pendant_v1_0` |
| SPI | ST7796 | `esp32_3248s035c` · `esp32_3248s035r` · `esp32s3_bzm_tft35_gt911` |
| Intel 8080 (I80) | RM68120 | `esp32s3_hmi43v3` |
| Intel 8080 (I80) | ST7796 I80 | `esp32s3_zx3d50ce02s_usrc_4832` |
| Paralelo RGB | ST7262 | `esp32s3_8048s043c` · `esp32s3_8048s050c` |

> **Nota sobre el alcance:** El nodo `factory_lcd_drivers` del árbol de módulos enumera explícitamente los archivos ST7796-SPI y ST7262. Los controladores RM68120, ST7796-I80 e ILI9341 son hermanos dentro de [`factory_hardware_drivers`](factory_app.md), pero cumplen la misma función arquitectónica y se documentan aquí junto a ellos para ofrecer una visión completa.

---

## Arquitectura

```mermaid
graph TD
    subgraph Factory_App["Aplicación de fábrica"]
        GFX["gfx.c\n(rasterizador de píxeles)"]
        MAIN["main.c\n(app_main)"]
    end

    subgraph LCD_Drivers["Controladores LCD de fábrica"]
        ILI["ili9341.c\nSPI · pibot_pendant_v1_0"]
        ST7796_SPI["st7796.c\nSPI · 3248s035c/r · bzm_tft35"]
        RM["rm68120.c\nI80 · hmi43v3"]
        ST7796_I80["st7796_i80.c\nI80 · zx3d50ce02s"]
        ST7262["st7262.c\nRGB · 8048s043c/050c"]
    end

    subgraph HW_Components["Componentes de hardware compartidos"]
        DISP_ST7262["disp_st7262\nhardware/drivers_video_rgb"]
        BSP_RM68120["disp_rm68120\nhardware/drivers_video_i80"]
        BSP_ST7796_I80["disp_st7796_i80\nhardware/drivers_video_i80"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        SPI_MASTER["controlador spi_master"]
        ESP_LCD["esp_lcd_rgb_panel"]
        GPIO["controlador gpio"]
    end

    GFX -->|"flush(x0,y0,x1,y1,data,len)"| ILI
    GFX -->|"flush(...)"| ST7796_SPI
    GFX -->|"flush(...)"| RM
    GFX -->|"flush(...)"| ST7796_I80
    GFX -->|"flush(...)"| ST7262

    MAIN -->|"*_init() / *_backlight()"| ILI
    MAIN -->|"*_init() / *_backlight()"| ST7796_SPI
    MAIN -->|"*_init() / *_backlight()"| RM
    MAIN -->|"*_init() / *_backlight()"| ST7796_I80
    MAIN -->|"*_init() / *_backlight()"| ST7262

    ILI --> SPI_MASTER
    ST7796_SPI --> SPI_MASTER
    SPI_MASTER --> GPIO

    ST7262 --> DISP_ST7262
    DISP_ST7262 --> ESP_LCD
    ESP_LCD --> GPIO

    RM --> BSP_RM68120
    ST7796_I80 --> BSP_ST7796_I80
```

---

## Familias de controladores

### 1 · Familia SPI (ILI9341 / ST7796)

Todos los paneles conectados por SPI comparten el mismo patrón de bajo nivel: un `spi_device_handle_t` estático, un GPIO DC (datos/comando) y tres primitivas construidas sobre `spi_device_polling_transmit`.

```mermaid
classDiagram
    class SPIDriver {
        <<Familia de paneles SPI>>
        -spi_device_handle_t spi_dev
        -lcd_cmd(uint8_t cmd)
        -lcd_data(const uint8_t* data, int len)
        -lcd_data_byte(uint8_t val)
        +init() esp_err_t
        +backlight(bool on)
        +flush(x0,y0,x1,y1,data*,len)
    }

    class ILI9341Driver {
        placa: pibot_pendant_v1_0
        reinicio: software (cmd 0x01)
        inversión: ON (cmd 0x21)
        gamma: mínima (ninguna)
    }

    class ST7796Driver_3248s035c {
        placa: esp32_3248s035c
        reinicio: HW o SW (RST puede estar NC)
        protección de pin_bit() para el pin NC
        gamma: conjunto de cmd extendido
    }

    class ST7796Driver_3248s035r {
        placa: esp32_3248s035r
        reinicio: solo hardware (RST cableado)
        gamma: conjunto de cmd extendido
    }

    class ST7796Driver_bzm {
        placa: esp32s3_bzm_tft35_gt911
        reinicio: solo hardware (RST cableado)
        gamma: conjunto de cmd extendido
    }

    SPIDriver <|-- ILI9341Driver
    SPIDriver <|-- ST7796Driver_3248s035c
    SPIDriver <|-- ST7796Driver_3248s035r
    SPIDriver <|-- ST7796Driver_bzm
```

#### Primitivas internas

| Función | Estado del pin DC | Propósito |
|---|---|---|
| `lcd_cmd(cmd)` | LOW (0) | Enviar una dirección de registro de comando de un byte |
| `lcd_data(data, len)` | HIGH (1) | Enviar una carga de datos de varios bytes |
| `lcd_data_byte(val)` | HIGH (1) | Wrapper de conveniencia — llama a `lcd_data(&val, 1)` |

Estas tres funciones auxiliares son `static` dentro de cada archivo de controlador y nunca se exponen fuera de él.

#### Guarda `pin_bit()` — solo esp32_3248s035c

La variante de panel `esp32_3248s035c` no tiene línea RST (`TFT_RST = GPIO_NUM_NC`). Usar directamente una constante en tiempo de compilación `GPIO_NUM_NC` (que es `-1`) en una expresión de desplazamiento `1ULL << PIN` provoca `-Wshift-count-negative` incluso dentro de una guarda en tiempo de ejecución `GPIO_IS_VALID_GPIO()`. La función auxiliar `pin_bit()` resuelve esto:

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Cuando RST es `GPIO_NUM_NC`, el controlador recurre a un comando de reinicio por software (`0x01`) seguido de un retardo de 150 ms, en lugar de alternar el pin. Las variantes `esp32_3248s035r` y `esp32s3_bzm_tft35_gt911` tienen RST cableado y no necesitan esta protección.

#### Diferencias de inicialización entre ILI9341 y ST7796

| Paso | ILI9341 | ST7796 |
|---|---|---|
| Reinicio | Reinicio SW (0x01) + 150 ms | Pin RST HW (10 ms bajo / 120 ms alto) |
| Inversión de pantalla | Activada (cmd 0x21) | No necesaria |
| Control gamma | Ninguno | Cmd extendido 0xF0 + tablas 0xE0 / 0xE1 |
| Formato de píxel | RGB565 (0x55) | RGB565 (0x55) |
| Rotación MADCTL | Tabla de búsqueda de 4 entradas | La misma tabla de búsqueda de 4 entradas |

---

### 2 · Familia Intel 8080 (I80) (RM68120 / ST7796-I80)

Las placas `esp32s3_hmi43v3` y `esp32s3_zx3d50ce02s_usrc_4832` utilizan controladores de bus paralelo I80. El controlador de fábrica para estas placas **no** reimplementa el protocolo del panel; en su lugar, delega en los componentes BSP compartidos de `hardware/drivers_video_i80` (consulte [`bsp_display_drivers_i80`](bsp_display_drivers_i80.md)) y aporta un único archivo: un callback de finalización de volcado seguro para ISR.

```mermaid
sequenceDiagram
    participant GFX as gfx.c
    participant Driver as Controlador I80 de fábrica
    participant BSP as disp_rm68120 / disp_st7796_i80
    participant ISR as IRAM_ATTR callback

    GFX->>Driver: flush(x0, y0, x1, y1, data, len)
    Driver->>BSP: esp_lcd_panel_draw_bitmap()
    Note over BSP: Comienza la transferencia DMA de I80
    BSP-->>ISR: Se activa la interrupción de transferencia completada
    ISR->>Driver: xSemaphoreGiveFromISR()
    Driver-->>GFX: Se adquiere el semáforo, flush devuelve
```

Ambos callbacks I80 siguen un patrón idéntico seguro para ISR:

```c
static void IRAM_ATTR rm68120_flush_ready_cb(void) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

> **`IRAM_ATTR` es obligatorio** — estos callbacks se ejecutan en un contexto de interrupción. Colocarlos en flash (el valor predeterminado) provocaría un error de la caché de instrucciones si se produce un fallo de caché durante el ISR.

---

### 3 · Familia RGB en paralelo (ST7262)

Las placas `esp32s3_8048s043c` y `esp32s3_8048s050c` utilizan una interfaz RGB en paralelo de 16 bits controlada por `esp_lcd_rgb_panel`. El controlador de fábrica es un **envoltorio ligero** sobre el componente compartido `disp_st7262` de `hardware/drivers_video_rgb` (consulte [`bsp_display_drivers_rgb`](bsp_display_drivers_rgb.md)) — el mismo componente que utiliza el firmware principal para estas placas.

Diferencias clave con la familia SPI:

| Propiedad | SPI / I80 | RGB en paralelo |
|---|---|---|
| Framebuffer | Ninguno (los datos de píxeles se transmiten por comando) | Persistente en PSRAM |
| Mecanismo de transferencia | Secuencia de comando + datos por región | `esp_lcd_panel_draw_bitmap()` copia en PSRAM |
| Pin DC | Obligatorio | No aplicable |
| Orden de bytes esperado por el panel | Big-endian (convención SPI) | Little-endian nativo |
| Dependencia del panel | Independiente (sin componente compartido) | Reutiliza el componente `disp_st7262` |

#### Requisito de intercambio de bytes

`gfx.c` siempre produce píxeles RGB565 big-endian, la convención compartida por todos los paneles SPI. El cableado RGB del ST7262 espera el orden little-endian nativo. El controlador lo corrige dentro de `st7262_flush()` mediante un **búfer de trabajo estático**:

```c
/* Swap into scratch — NOT in place.
 * gfx_hline()/gfx_fill_rect() fill their line buffer once and call
 * flush() once per row with the SAME buffer pointer. Swapping in place
 * would flip the bytes back and forth on every call, producing
 * alternating wrong-colour rows. */
static uint16_t scratch[SCREEN_WIDTH];
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

> El `len` que se pasa a `flush()` es un **número de píxeles**, no un número de bytes. Esto es coherente en la implementación de `gfx.c` de todas las placas.

#### Orientación

Tanto `esp32s3_8048s043c` como `esp32s3_8048s050c` están montados en orientación apaisada nativa. `DISP_ST7262_ORIENTATION_LANDSCAPE` es un puro passthrough — no se aplica ninguna transformación `swap_xy` ni `mirror`, y las resoluciones física y lógica son idénticas. Esto contrasta con `esp32s3_4827s043c` (documentado en el BSP del firmware principal), que está rotado 90° y tiene dimensiones físicas/lógicas diferentes. Consulte [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para ver el cálculo completo de la orientación y la rotación.

---

## Correspondencia entre placa y controlador

```mermaid
graph LR
    subgraph SPI_Boards["Interfaz SPI"]
        B1["pibot_pendant_v1_0\n320x240 ILI9341"]
        B2["esp32_3248s035c\n480x320 ST7796\nRST = NC"]
        B3["esp32_3248s035r\n480x320 ST7796\nRST cableado"]
        B4["esp32s3_bzm_tft35_gt911\n480x320 ST7796\nRST cableado"]
    end

    subgraph I80_Boards["Interfaz Intel 8080"]
        B5["esp32s3_hmi43v3\n800x480 RM68120"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\n480x320 ST7796-I80"]
    end

    subgraph RGB_Boards["Paralelo RGB"]
        B7["esp32s3_8048s043c\n800x480 ST7262"]
        B8["esp32s3_8048s050c\n800x480 ST7262"]
    end

    B1 --> DRV_ILI["ili9341.c"]
    B2 --> DRV_ST7796["st7796.c"]
    B3 --> DRV_ST7796
    B4 --> DRV_ST7796
    B5 --> DRV_RM["rm68120.c"]
    B6 --> DRV_ST7796_I80["st7796_i80.c"]
    B7 --> DRV_ST7262["st7262.c"]
    B8 --> DRV_ST7262
```

---

## Flujo de inicialización

Todos los controladores SPI y RGB comparten el mismo ciclo de vida, controlado por `app_main`:

```mermaid
flowchart TD
    START([app_main]) --> INIT["driver_init()"]
    INIT --> GPIO_CFG["Configurar GPIO\nDC · LED · RST"]
    GPIO_CFG --> BL_OFF["Retroiluminación desactivada\ngpio_set_level(TFT_LED, 0)"]
    BL_OFF --> BUS_FREE["spi_bus_free()\nlimpia el estado SPI obsoleto del\nSW_RESET del firmware anterior"]
    BUS_FREE --> BUS_INIT["spi_bus_initialize()"]
    BUS_INIT --> DEV_ADD["spi_bus_add_device()"]
    DEV_ADD --> RESET{"¿RST cableado?"}
    RESET -->|Sí| HW_RST["Reinicio HW\nRST LOW 10ms y HIGH 120ms"]
    RESET -->|No| SW_RST["Reinicio SW\nlcd_cmd(0x01) + 150ms"]
    HW_RST --> SLEEP_OUT["lcd_cmd(0x11) Sleep Out\n+ 120ms de retardo"]
    SW_RST --> SLEEP_OUT
    SLEEP_OUT --> MADCTL["MADCTL (0x36)\nrotación según hw_config.h"]
    MADCTL --> COLMOD["COLMOD (0x3A) = 0x55\n16-bit RGB565"]
    COLMOD --> GAMMA["Tablas gamma\nSolo ST7796: 0xF0 / 0xE0 / 0xE1"]
    GAMMA --> DISP_ON["lcd_cmd(0x29) Display ON\n+ 50ms"]
    DISP_ON --> RETURN["Devolver esp_err_t a app_main"]
    RETURN --> BL_ON["driver_backlight(true)\ngfx_init() continúa"]

    style BUS_FREE fill:#fff3cd,stroke:#856404
    style RESET fill:#cfe2ff,stroke:#084298
```

> **Liberación previa del bus SPI:** Tras un reinicio por software de ESP-IDF, el periférico SPI2 puede conservar su configuración anterior. Llamar a `spi_bus_free()` antes de `spi_bus_initialize()` es una acción defensiva sin efecto cuando el bus nunca se ha inicializado en este arranque, y una limpieza necesaria cuando sí se ha inicializado.

---

## Flujo de flush (transferencia de píxeles)

### Flush SPI (ILI9341 / ST7796)

```mermaid
flowchart TD
    GFX["gfx.c llama a flush(x0, y0, x1, y1, data, len)"]
    GFX --> COL_CMD["lcd_cmd(0x2A)\nEstablecer dirección de columna"]
    COL_CMD --> COL_DATA["lcd_data(col_bytes, 4)"]
    COL_DATA --> ROW_CMD["lcd_cmd(0x2B)\nEstablecer dirección de fila"]
    ROW_CMD --> ROW_DATA["lcd_data(row_bytes, 4)"]
    ROW_DATA --> MEM_CMD["lcd_cmd(0x2C)\nEscritura de memoria"]
    MEM_CMD --> DC_HIGH["gpio_set_level(DC, 1)"]
    DC_HIGH --> LOOP{"¿quedan bytes > 0?"}
    LOOP -->|Sí| CHUNK["spi_device_polling_transmit\nbloque de hasta 4096 bytes"]
    CHUNK --> LOOP
    LOOP -->|No| DONE([Retornar])
```

El límite de fragmentos de 4096 bytes lo imponen las restricciones de tamaño del DMA SPI de ESP-IDF. Un fotograma completo RGB565 de 480×320 ocupa 307 200 bytes, por lo que se necesitan al menos 75 fragmentos.

### Flush paralelo RGB (ST7262)

```mermaid
flowchart TD
    GFX["gfx.c llama a flush(x0, y0, x1, y1, data, len)"]
    GFX --> GUARD{"¿s_panel != NULL?"}
    GUARD -->|No| BAIL([Retornar antes - el panel no está listo])
    GUARD -->|Sí| SWAP["Intercambiar los bytes de los píxeles en scratch[SCREEN_WIDTH]\nde big-endian a little-endian nativo"]
    SWAP --> DRAW["esp_lcd_panel_draw_bitmap\n(panel, x0, y0, x1+1, y1+1, scratch)"]
    DRAW --> PSRAM["El DMA del panel RGB copia scratch\nen el framebuffer de PSRAM"]
    PSRAM --> DONE([Retornar])
```

---

## Compatibilidad con la rotación

Todos los controladores SPI e I80 admiten cuatro orientaciones mediante el registro MADCTL (`0x36`). Los controladores de fábrica usan los mismos valores de bits de MADCTL que el firmware principal:

| `SCREEN_ROTATION` | Valor MADCTL | Descripción |
|---|---|---|
| `0` | `0x28` | Apaisado (predeterminado) |
| `1` | `0x48` | Vertical |
| `2` | `0xE8` | Apaisado invertido |
| `3` | `0x88` | Vertical invertido |

`SCREEN_ROTATION` se define por placa en `hw_config.h`. La máscara `& 0x03` aplicada en el momento de la búsqueda evita el acceso fuera de los límites ante cualquier valor inesperado.

---

## Relación con los controladores del firmware principal

Los controladores de fábrica replican de forma deliberada — pero están desacoplados de — la pila de visualización del firmware principal:

```mermaid
graph TD
    subgraph Main_FW["Firmware principal (ruta BSP / LVGL)"]
        DISP_ST7796_MAIN["disp_st7796/st7796.c\ncontrolador vendor esp_lcd"]
        DISP_ST7262_MAIN["componente disp_st7262\npanel RGB"]
        DISP_ILI_MAIN["disp_ili9341/disp_ili9341_spi.c\ncontrolador vendor esp_lcd"]
    end

    subgraph Factory_FW["Aplicación de fábrica"]
        FACTORY_ST7796["Fábrica st7796.c\nspi_master simple, sin esp_lcd"]
        FACTORY_ST7262["Fábrica st7262.c\nwrapper, reutiliza disp_st7262"]
        FACTORY_ILI["Fábrica ili9341.c\nspi_master simple, sin esp_lcd"]
    end

    DISP_ST7796_MAIN -.->|"secuencia de inicialización espejada"| FACTORY_ST7796
    DISP_ILI_MAIN -.->|"secuencia de inicialización espejada"| FACTORY_ILI
    DISP_ST7262_MAIN -->|"reutilizado tal cual"| FACTORY_ST7262

    style FACTORY_ST7262 fill:#d1e7dd,stroke:#0f5132
    style DISP_ST7262_MAIN fill:#d1e7dd,stroke:#0f5132
```

- **Paneles SPI (ILI9341, ST7796):** La aplicación de fábrica reimplementa la secuencia de inicialización directamente sobre el controlador `spi_master` de nivel bajo. No se incluye ninguna abstracción de proveedor de `esp_lcd` ni `esp3d_log`. La secuencia de inicialización y los valores de MADCTL/gamma se igualan a los del controlador del firmware principal para producir una salida visual idéntica desde ambas aplicaciones.

- **RGB paralelo (ST7262):** La aplicación de fábrica **reutiliza** `hardware/drivers_video_rgb/disp_st7262` sin cambios. Este componente no tiene dependencia de LVGL, lo que hace segura la reutilización directa.

- **Paneles I80 (RM68120, ST7796-I80):** La aplicación de fábrica reutiliza los componentes I80 compartidos de `hardware/drivers_video_i80` y aporta únicamente el callback ISR de flush-ready.

---

## Integración con gfx.c

Los controladores de fábrica se consumen exclusivamente a través de la interfaz de tres funciones que espera [`gfx.c`](factory_graphics.md):

```c
/* Called once at startup by app_main */
esp_err_t <controller>_init(void);

/* Called after gfx_init() succeeds — turns on the backlight */
void <controller>_backlight(bool on);

/* Called by gfx_flush() — one call per scan line or filled rectangle */
void <controller>_flush(uint16_t x0, uint16_t y0,
                        uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`gfx.c` es el **único** llamador de `flush()`. Siempre pasa `len` como un número de píxeles (no bytes), de forma coherente en todas las placas. El puntero `data` puede referirse a un búfer que se reutiliza en la siguiente llamada — los controladores no deben modificarlo en el sitio. (El búfer de trabajo estático de ST7262 existe precisamente por esto.)

---

## Restricciones de diseño

| Restricción | Justificación |
|---|---|
| Sin dependencia de LVGL | La aplicación de fábrica no tiene pila LVGL; los controladores deben ser autónomos |
| Sin `esp3d_log` | Mantiene el binario de fábrica independiente del subsistema de registro del firmware principal |
| Sin asignación dinámica | Todo el estado del controlador es `static`; no se usa el montón en la capa de controladores |
| Trozos SPI de 4096 bytes | Límite de tamaño por transferencia del SPI DMA de ESP-IDF; el troceado es obligatorio para los blits de fotograma completo |
| `IRAM_ATTR` en los callbacks de I80 | Se llaman desde el contexto de la ISR; la ubicación en flash provoca fallos de la caché de instrucciones |
| Búfer de trabajo estático en el flush de ST7262 | Evita que el intercambio de bytes corrompa los búferes de línea compartidos de `gfx.c` entre llamadas repetidas |
| `spi_bus_free()` antes de la inicialización | Limpia el estado de los registros del periférico SPI dejado por el firmware anterior tras SW_RESET |
| `& 0x03` en el índice de rotación | Protege contra accesos fuera de los límites ante valores inesperados de `SCREEN_ROTATION` |

---

## Documentación relacionada

- [`factory_app.md`](factory_app.md) — Punto de entrada de la aplicación de fábrica y su estructura general
- [`factory_core.md`](factory_core.md) — Lógica central de la aplicación de fábrica (menú, acciones de actualización, respuesta visual)
- [`factory_graphics.md`](factory_graphics.md) — Rasterizador de píxeles de `gfx.c` que llama a estos controladores
- [`factory_touch.md`](factory_touch.md) — Controladores complementarios del controlador táctil
- [`factory_hardware_drivers.md`](factory_app.md) — Conjunto completo de controladores de hardware de la fábrica, incluidos ILI9341, RM68120, ST7796-I80, botones, zumbador y codificador
- [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — Arquitectura de pantalla del firmware principal: SPI frente a RGB paralelo, resolución física/lógica, y cálculo de orientación y rotación
- [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) — Controladores de panel SPI del firmware principal (ILI9341, ST7796)
- [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) — Controladores RGB paralelo del firmware principal (ST7262, EK9716, ILI9485)
- [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) — Controladores de panel I80 del firmware principal (RM68120, ST7796-I80)
