---
title: "Módulo Factory Touch"
---

# Módulo Factory Touch

El módulo `factory_touch` proporciona **entrada táctil mínima basada en sondeo** para la Aplicación de fábrica. Expone una única API unificada (`touch_init` / `touch_read`) que devuelve coordenadas calibradas en píxeles de la pantalla, ocultando todas las diferencias de hardware detrás de una implementación `.c` específica de cada placa. No hay tareas de FreeRTOS, ni interrupciones, ni dependencia de LVGL: la aplicación de fábrica consulta el táctil directamente desde su bucle principal mediante [`factory_input_dispatch`](factory_input_dispatch.md).

Esto está deliberadamente separado del stack de táctil del BSP del firmware principal del mando (consulte [`bsp_touch_controllers`](bsp_touch_controllers.md)): la aplicación de fábrica es una aplicación ESP-IDF independiente, grabada en su propia partición OTA, y debe arrancar incluso si la partición del firmware principal está dañada o ausente.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    FA["Factory Application\n(app_main)"]
    FID["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]
    FT["factory_touch\ntouch_init / touch_read"]

    subgraph "Implementaciones específicas de placa"
        GT_SIMPLE["GT911 - direct\nesp32_3248s035c\nesp32s3_4827s043c"]
        GT_RESCALE["GT911 - rescaled\nesp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c"]
        XPT_BB["XPT2046 - bit-bang SPI\nesp32_2432s028r"]
        XPT_HW["XPT2046 - shared HW SPI\nesp32_3248s035r"]
    end

    subgraph "Shared hardware drivers (BSP)"
        GT911["touch_gt911\nhardware/common/drivers/touch_gt911"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
        SPIDRV["ESP-IDF spi_master"]
    end

    FA --> FID
    FID --> FT
    FT --> GT_SIMPLE
    FT --> GT_RESCALE
    FT --> XPT_BB
    FT --> XPT_HW

    GT_SIMPLE --> GT911
    GT_RESCALE --> GT911
    GT911 --> I2C
    XPT_HW --> SPIDRV
```

---

## Posición del módulo en la aplicación de fábrica

`factory_touch` es uno de varios submódulos de controladores de hardware ensamblados por [`factory_app`](factory_app.md). Es consumido exclusivamente por [`factory_input_dispatch`](factory_input_dispatch.md), que mapea las coordenadas táctiles a las zonas de impacto de los botones en pantalla y envía los eventos de menú a [`factory_core`](factory_core.md).

```mermaid
graph LR
    subgraph Aplicación de fábrica
        FC["factory_core\n(menu, update actions,\nvisual feedback, snapshot)"]
        FID["factory_input_dispatch"]
        FT["factory_touch"]
        FB["factory_buttons"]
        FENC["factory_encoder"]
        FBUZ["factory_buzzer"]
        FLCD["factory_lcd_drivers"]
        FGFX["factory_graphics"]
        FSDCARD["factory_sdcard"]
    end

    FID --> FT
    FID --> FB
    FC --> FID
    FC --> FGFX
    FC --> FLCD
    FC --> FSDCARD
    FC --> FBUZ
```

---

## API pública

Cada variante de placa expone una interfaz C idéntica mediante su par `touch.h` / `touch.c`.

### `touch_point_t`

```c
typedef struct {
    bool    pressed;   // true when a touch is actively detected
    int16_t x;         // screen X coordinate in pixels, or -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, or -1 if not pressed
} touch_point_t;
```

Todas las coordenadas ya están mapeadas al espacio final de píxeles de la pantalla (origen en la esquina superior izquierda, aumentando hacia la derecha y hacia abajo). Quien llama no necesita ningún escalado adicional.

### `touch_init(void)`

Inicializa el hardware del controlador táctil en la placa actual. Debe llamarse una vez durante `app_main`, normalmente después de inicializar el controlador LCD (obligatorio en las placas donde el táctil comparte el bus SPI de la pantalla).

- Si se produce un error (p. ej. un error del bus I2C, un error de registro del dispositivo SPI), la función retorna de forma silenciosa y establece una bandera interna `s_initialized = false`. Las llamadas posteriores a `touch_read()` devuelven `{ .pressed = false, .x = -1, .y = -1 }`.
- En las placas GT911, la función también inicializa el bus I2C mediante `bus_i2c_init()`.

### `touch_read(void) → touch_point_t`

Sondea el controlador táctil y devuelve el estado táctil actual.

| Campo devuelto | Sin pulsación | Pulsado |
|---|---|---|
| `pressed` | `false` | `true` |
| `x` | `-1` | columna de píxeles [0, SCREEN_WIDTH − 1] |
| `y` | `-1` | fila de píxeles [0, SCREEN_HEIGHT − 1] |

La función es **no bloqueante** y **segura de llamar desde el bucle principal a cualquier frecuencia**. Realiza una transacción de hardware sincrónica en cada llamada (sin caché).

---

## Matriz placa-implementación

| Placa | Controlador | Bus | Estrategia de coordenadas |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | SPI bit-bang (dedicado) | Calibración gestionada dentro de `touch.c` |
| `esp32_3248s035c` | GT911 | I2C | Interna del controlador (máximos x/y autodetectados, sin necesidad de reescalado) |
| `esp32_3248s035r` | XPT2046 | SPI hardware compartido (con ST7796) | Calibración lineal mediante `TOUCH_CALIBRATION_X/Y_MIN/MAX` + umbral de presión |
| `esp32s3_4827s043c` | GT911 | I2C | Interna del controlador (máximos x/y autodetectados, sin necesidad de reescalado) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Reescalado: `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s043c` | GT911 | I2C | Reescalado: `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s050c` | GT911 | I2C | Reescalado: `raw * SCREEN_H / touch_gt911_get_y_max()` |

> **Placas adicionales** (`esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0`) siguen el mismo patrón y se agrupan bajo [`factory_hardware_drivers`](factory_app.md) en el árbol de módulos.

---

## Variantes de implementación

### Variante A — GT911 / I2C, paso directo

**Placas:** `esp32_3248s035c`, `esp32s3_4827s043c`

```mermaid
sequenceDiagram
    participant App as app_main
    participant TH as touch.c
    participant GT as touch_gt911 (compartido)
    participant HW as CI GT911 (I2C)

    App->>TH: touch_init()
    TH->>GT: bus_i2c_init(port, sda, scl, freq)
    TH->>GT: touch_gt911_configure(&config)
    GT->>HW: Sondeo I2C + escritura de los registros de configuración
    HW-->>GT: ACK
    GT-->>TH: ESP_OK

    loop Sondeo del bucle principal
        App->>TH: touch_read()
        TH->>GT: touch_gt911_read()
        GT->>HW: Lectura I2C de los registros de estado y de punto
        HW-->>GT: x, y sin procesar, pulsado
        GT-->>TH: touch_gt911_data_t
        TH-->>App: touch_point_t (x, y ya en píxeles de pantalla)
    end
```

El controlador GT911 aplica internamente las banderas `swap_xy`, `invert_x` e `invert_y` (obtenidas de `hw_config.h`). Las coordenadas informadas coinciden con la resolución nativa del panel, por lo que no se necesita ningún posprocesamiento.

El `touch_gt911_config_t` utilizado en la inicialización:

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,  // auto-detected from device registers
    .y_max         = 0,  // auto-detected from device registers
};
```

---

### Variante B — GT911 / I2C, coordenadas reescaladas

**Placas:** `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`

Inicialización idéntica a la Variante A. La diferencia está en `touch_read()`:

```c
// GT911 config registers report ~468x253 for an 800x480 physical panel.
// Rescale to actual SCREEN_WIDTH / SCREEN_HEIGHT at read time.
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

```mermaid
flowchart TD
    A["Se llamó a touch_read()"] --> B{s_initialized?}
    B -- No --> C["return\n{pressed=false, x=-1, y=-1}"]
    B -- Sí --> D["touch_gt911_read()"]
    D --> E{is_pressed?}
    E -- No --> C
    E -- Sí --> F["pt.x = data.x * SCREEN_WIDTH / get_x_max()\npt.y = data.y * SCREEN_HEIGHT / get_y_max()"]
    F --> G["return {pressed=true, x, y}"]
```

> **Por qué es necesario el reescalado:** El GT911 almacena su propia resolución máxima en registros de configuración internos del chip. En estos paneles, el valor programado (~468 / ~253) no coincide con la resolución física del panel RGB (800 × 480). `touch_gt911_get_x_max()` / `get_y_max()` leen lo que el CI informa realmente, por lo que el reescalado es siempre preciso, independientemente del valor de configuración.

---

### Variante C — XPT2046 / SPI de hardware compartido

**Placa:** `esp32_3248s035r`

El XPT2046 se añade como un segundo dispositivo SPI en el mismo bus `TFT_HOST` que utiliza la LCD ST7796. Por lo tanto, `touch_init()` debe llamarse **después** de que `st7796_init()` haya configurado ya el bus.

```mermaid
sequenceDiagram
    participant App as app_main
    participant ST as st7796_init() [se llama primero]
    participant TH as touch.c
    participant SPI as ESP-IDF spi_master
    participant HW as CIRCUITO INTEGRADO XPT2046

    App->>ST: st7796_init() - configura el bus TFT_HOST
    App->>TH: touch_init()
    TH->>SPI: spi_bus_add_device(TFT_HOST, &dev_cfg, &s_spi_dev)
    SPI-->>TH: manejador s_spi_dev

    loop sondeo del bucle principal
        App->>TH: touch_read()
        TH->>SPI: read_reg12(CMD_Z1_READ)
        TH->>SPI: read_reg12(CMD_Z2_READ)
        TH->>TH: z = z1 + 4095 - z2
        alt z < TOUCH_PRESSURE_THRESHOLD
            TH-->>App: {pressed=false, x=-1, y=-1}
        else tocado
            TH->>SPI: read_reg12(CMD_X_READ)
            TH->>SPI: read_reg12(CMD_Y_READ)
            TH->>TH: aplicar los indicadores swap_xy / mirror_x / mirror_y
            TH->>TH: calibrate(raw, cal_min, cal_max, screen_range)
            TH-->>App: {pressed=true, x, y}
        end
    end
```

#### Protocolo de lectura en bruto de XPT2046 (`read_reg12`)

Cada transacción SPI es un intercambio full-dúplex de 3 bytes. El resultado ADC de 12 bits ocupa los bits superiores de la respuesta de 16 bits:

```
TX: [ CMD ][ 0x00 ][ 0x00 ]
RX: [ --- ][ MSB  ][ LSB  ]
result = (MSB << 8 | LSB) >> 3   // 12-bit ADC value [0..4095]
```

Bytes de comando de XPT2046 utilizados:

| Constante | Valor | Mide |
|---|---|---|
| `CMD_X_READ` | `0xD0` | Posición X |
| `CMD_Y_READ` | `0x90` | Posición Y |
| `CMD_Z1_READ` | `0xB0` | Presión Z1 |
| `CMD_Z2_READ` | `0xC0` | Presión Z2 |

#### Detección de presión

```c
int16_t z = z1 + 4095 - z2;
if (z < TOUCH_PRESSURE_THRESHOLD) { return; }  // TOUCH_PRESSURE_THRESHOLD = 300
```

Esta no es la fórmula de impedancia del datasheet del XPT2046, pero es fiable en la práctica para distinguir una pulsación real del ruido del panel.

#### Calibración lineal (`calibrate`)

```c
static int16_t calibrate(int16_t raw, int16_t cal_min, int16_t cal_max, int16_t range)
{
    int32_t clamped = (raw > cal_min) ? (raw - cal_min) : 0;
    return (int16_t)(clamped * range / (cal_max - cal_min));
}
```

`TOUCH_CALIBRATION_X_MIN`, `TOUCH_CALIBRATION_X_MAX`, `TOUCH_CALIBRATION_Y_MIN`, `TOUCH_CALIBRATION_Y_MAX` están definidos en el `hw_config.h` de cada placa.

#### Orden de transformación de ejes

Se aplica después de las lecturas en bruto y antes de la calibración:

```
1. TOUCH_SWAP_XY_FLAG  → swap raw_x ↔ raw_y
2. TOUCH_MIRROR_X_FLAG → raw_x = 4095 - raw_x
3. TOUCH_MIRROR_Y_FLAG → raw_y = 4095 - raw_y
4. calibrate() to pixel coordinates
```

---

### Variante D — XPT2046 / SPI bit-bang

**Placa:** `esp32_2432s028r`

Utiliza un bus SPI bit-bang GPIO dedicado (independiente del bus de la pantalla). Las asignaciones de pines y las constantes de calibración están en `hw_config.h`. La estructura es equivalente a la Variante C, pero sin el paso `spi_bus_add_device`. Consulte la referencia del controlador compartido en [`bsp_touch_controllers`](bsp_touch_controllers.md) → `touch_xpt2046`.

---

## Flujo de datos: del táctil al menú de fábrica

```mermaid
flowchart LR
    HW["CI táctil\n(GT911 / XPT2046)"] -->|Sondeo I2C o SPI| TR["touch_read()\ntouch_point_t"]
    TR -->|pulsado + x,y| THT["touch_hint_hit_test()\nfactory_input_dispatch"]
    THT -->|índice del botón detectado| DB["dispatch_button()\nfactory_input_dispatch"]
    DB -->|MENU_UP / MENU_DOWN\n/ SELECT| MS["menu_move() / menu_select()\nfactory_menu_system"]
    MS --> EA["execute_selected_action()\nfactory_update_actions"]
```

`touch_hint_hit_test()` compara la coordenada `(x, y)` con los rectángulos de pista de botón en pantalla dibujados por [`factory_graphics`](factory_graphics.md) (`draw_button_hint_at`). Cuando se encuentra una coincidencia, `dispatch_button()` activa la misma ruta de código que una pulsación física de botón de [`factory_buttons`](factory_buttons.md).

---

## Patrón de guarda de inicialización

Todas las implementaciones utilizan la misma técnica de guarda para que `touch_read()` sea seguro antes de que `touch_init()` se complete correctamente:

```c
static bool s_initialized = false;

void touch_init(void) {
    // ... hardware setup ...
    if (error) { return; }   // s_initialized stays false
    s_initialized = true;
}

touch_point_t touch_read(void) {
    touch_point_t pt = { .pressed = false, .x = -1, .y = -1 };
    if (!s_initialized) {
        return pt;
    }
    // ... hardware poll ...
}
```

Esto significa que el menú de fábrica continúa funcionando mediante los botones físicos incluso si el controlador táctil no se inicializa correctamente.

---

## Dependencias

| Dependencia | Tipo | Utilizada por las variantes |
|---|---|---|
| `touch_gt911` (`hardware/common/drivers/touch_gt911`) | Controlador BSP compartido | A, B |
| `bus_i2c` (`hardware/common/drivers/bus_i2c`) | Controlador BSP compartido | A, B |
| `ESP-IDF spi_master` | Componente de ESP-IDF | C, D |
| `hw_config.h` | Cabecera local de la placa (constantes de pines/calibración) | Todas |
| `factory_log.h` | Macro de registro de fábrica | Todas |

Para conocer la API completa del controlador compartido, consulte [`bsp_touch_controllers`](bsp_touch_controllers.md) y [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Estructura de archivos

```
boards/
├── esp32_2432s028r/Factory/main/
│   └── touch.h                     # touch_point_t; XPT2046 bit-banged SPI
├── esp32_3248s035c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32_3248s035r/Factory/main/
│   ├── touch.h                     # touch_point_t; XPT2046 shared HW SPI
│   └── touch.c                     # Variant C — XPT2046 shared SPI + calibration
├── esp32s3_4827s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32s3_8048_touch_lcd_7/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
├── esp32s3_8048s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
└── esp32s3_8048s050c/Factory/main/
    ├── touch.h                     # touch_point_t; GT911 I2C
    └── touch.c                     # Variant B — GT911 rescaled
```

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`factory_app`](factory_app.md) | Padre — ensambla todos los submódulos de hardware de factory |
| [`factory_input_dispatch`](factory_input_dispatch.md) | Consumidor — llama a `touch_read()` y asigna las coordenadas a eventos del menú |
| [`factory_buttons`](factory_buttons.md) | Fuente de entrada hermana — botones GPIO físicos, misma ruta de despacho |
| [`factory_encoder`](factory_encoder.md) | Fuente de entrada hermana — codificador rotatorio para navegar por el menú |
| [`factory_lcd_drivers`](factory_lcd_drivers.md) | Debe inicializarse primero en placas con SPI compartido (`esp32_3248s035r`) |
| [`factory_graphics`](factory_graphics.md) | Renderiza las zonas indicadoras de botones cuyas coordenadas comprueba `touch_hint_hit_test()` |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Proporciona los controladores de hardware compartidos `touch_gt911` y `touch_xpt2046` |
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Proporciona `bus_i2c_init()` que utilizan las variantes de GT911 |
