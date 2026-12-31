---
title: "Modulo Factory Touch"
---

# Modulo Factory Touch

Il modulo `factory_touch` fornisce **input touch minimale basato su polling** per la Factory Application. Espone un'unica API unificata (`touch_init` / `touch_read`) che restituisce coordinate calibrate in pixel dello schermo, nascondendo tutte le differenze hardware dietro un'implementazione `.c` specifica della scheda. Non ci sono task FreeRTOS, interrupt né dipendenze da LVGL — la factory app esegue il polling del touch direttamente dal proprio loop principale tramite [`factory_input_dispatch`](factory_input_dispatch.md).

Questo è volutamente separato dallo stack touch BSP del firmware principale della pulsantiera (vedi [`bsp_touch_controllers`](bsp_touch_controllers.md)): la factory app è un'applicazione ESP-IDF autonoma flashata nella propria partizione OTA e deve avviarsi anche se la partizione del firmware principale è corrotta o assente.

---

## Panoramica dell'architettura

```mermaid
graph TD
    FA["Factory Application\n(app_main)"]
    FID["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]
    FT["factory_touch\ntouch_init / touch_read"]

    subgraph "Implementazioni specifiche della scheda"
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

## Posizione del modulo nell'applicazione Factory

`factory_touch` è uno dei sottomoduli driver hardware assemblati da [`factory_app`](factory_app.md). È utilizzato esclusivamente da [`factory_input_dispatch`](factory_input_dispatch.md), che mappa le coordinate touch sulle aree di attivazione dei pulsanti a schermo e distribuisce gli eventi di menu a [`factory_core`](factory_core.md).

```mermaid
graph LR
    subgraph Applicazione di fabbrica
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

## API pubblica

Ogni variante di scheda espone un'interfaccia C identica tramite la sua coppia `touch.h` / `touch.c`.

### `touch_point_t`

```c
typedef struct {
    bool    pressed;   // true when a touch is actively detected
    int16_t x;         // screen X coordinate in pixels, or -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, or -1 if not pressed
} touch_point_t;
```

Tutte le coordinate sono già mappate nello spazio finale dei pixel dello schermo (origine in alto a sinistra, crescente verso destra e verso il basso). Non è richiesta alcuna ulteriore scalatura da parte del codice chiamante.

### `touch_init(void)`

Inizializza l'hardware del controller touch sulla scheda corrente. Deve essere chiamata una volta durante `app_main`, tipicamente dopo l'inizializzazione del driver LCD (obbligatoria sulle schede in cui il touch condivide il bus SPI del display).

- In caso di errore (ad esempio errore del bus I2C, errore di registrazione del dispositivo SPI) la funzione termina silenziosamente e imposta un flag interno `s_initialized = false`. Le successive chiamate a `touch_read()` restituiscono `{ .pressed = false, .x = -1, .y = -1 }`.
- Sulle schede GT911 la funzione inizializza anche il bus I2C tramite `bus_i2c_init()`.

### `touch_read(void) → touch_point_t`

Interroga il controller touch e restituisce lo stato touch corrente.

| Campo restituito | Non premuto | Premuto |
|---|---|---|
| `pressed` | `false` | `true` |
| `x` | `-1` | colonna di pixel [0, SCREEN_WIDTH − 1] |
| `y` | `-1` | riga di pixel [0, SCREEN_HEIGHT − 1] |

La funzione è **non bloccante** e **può essere chiamata in sicurezza dal loop principale a qualsiasi frequenza**. Esegue una transazione hardware sincrona a ogni chiamata (nessuna cache).

---

## Matrice scheda-implementazione

| Scheda | Controller | Bus | Strategia di coordinate |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | SPI bit-bang (dedicato) | Calibrazione gestita internamente in `touch.c` |
| `esp32_3248s035c` | GT911 | I2C | Interna al driver (max x/y rilevati automaticamente, nessuna riscalatura necessaria) |
| `esp32_3248s035r` | XPT2046 | SPI hardware condiviso (con ST7796) | Calibrazione lineare tramite `TOUCH_CALIBRATION_X/Y_MIN/MAX` + soglia di pressione |
| `esp32s3_4827s043c` | GT911 | I2C | Interna al driver (max x/y rilevati automaticamente, nessuna riscalatura necessaria) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Riscalata: `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s043c` | GT911 | I2C | Riscalata: `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s050c` | GT911 | I2C | Riscalata: `raw * SCREEN_H / touch_gt911_get_y_max()` |

> **Schede aggiuntive** (`esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0`) seguono lo stesso schema e sono raggruppate sotto [`factory_hardware_drivers`](factory_app.md) nell'albero dei moduli.

---

## Varianti di implementazione

### Variante A — GT911 / I2C, pass-through diretto

**Schede:** `esp32_3248s035c`, `esp32s3_4827s043c`

```mermaid
sequenceDiagram
    participant App as app_main
    participant TH as touch.c
    participant GT as touch_gt911 (condiviso)
    participant HW as Circuito integrato GT911 (I2C)

    App->>TH: touch_init()
    TH->>GT: bus_i2c_init(port, sda, scl, freq)
    TH->>GT: touch_gt911_configure(&config)
    GT->>HW: Probe I2C + scrittura dei registri di configurazione
    HW-->>GT: ACK
    GT-->>TH: ESP_OK

    loop Polling del main loop
        App->>TH: touch_read()
        TH->>GT: touch_gt911_read()
        GT->>HW: Lettura I2C dei registri di stato + punti
        HW-->>GT: x, y, premuto grezzi
        GT-->>TH: touch_gt911_data_t
        TH-->>App: touch_point_t (x, y già in pixel dello schermo)
    end
```

Il driver GT911 applica internamente i flag `swap_xy`, `invert_x` e `invert_y` (derivati da `hw_config.h`). Le coordinate riportate corrispondono alla risoluzione nativa del pannello, quindi non è necessario alcun post-elaborazione.

`touch_gt911_config_t` utilizzato al momento dell'inizializzazione:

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

### Variante B — GT911 / I2C, coordinate riscalate

**Schede:** `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`

Inizializzazione identica alla Variante A. La differenza sta in `touch_read()`:

```c
// GT911 config registers report ~468x253 for an 800x480 physical panel.
// Rescale to actual SCREEN_WIDTH / SCREEN_HEIGHT at read time.
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

```mermaid
flowchart TD
    A["touch_read() chiamata"] --> B{s_initialized?}
    B -- No --> C["return\n{pressed=false, x=-1, y=-1}"]
    B -- Sì --> D["touch_gt911_read()"]
    D --> E{is_pressed?}
    E -- No --> C
    E -- Sì --> F["pt.x = data.x * SCREEN_WIDTH / get_x_max()\npt.y = data.y * SCREEN_HEIGHT / get_y_max()"]
    F --> G["return {pressed=true, x, y}"]
```

> **Perché il riscalamento è necessario:** il GT911 memorizza la propria risoluzione massima in registri di configurazione interni al chip. Su questi pannelli il valore programmato (~468 / ~253) non corrisponde alla risoluzione fisica del pannello RGB (800 × 480). `touch_gt911_get_x_max()` / `get_y_max()` rileggono ciò che il circuito integrato riporta effettivamente, quindi il riscalamento è sempre accurato indipendentemente dal valore di configurazione.

---

### Variante C — XPT2046 / SPI hardware condiviso

**Scheda:** `esp32_3248s035r`

Il XPT2046 viene aggiunto come secondo dispositivo SPI sullo stesso bus `TFT_HOST` utilizzato dalla LCD ST7796. `touch_init()` deve quindi essere chiamato **dopo** che `st7796_init()` ha già configurato il bus.

```mermaid
sequenceDiagram
    participant App as app_main
    participant ST as st7796_init() [chiamata per prima]
    participant TH as touch.c
    participant SPI as ESP-IDF spi_master
    participant HW as IC XPT2046

    App->>ST: st7796_init() - configura il bus TFT_HOST
    App->>TH: touch_init()
    TH->>SPI: spi_bus_add_device(TFT_HOST, &dev_cfg, &s_spi_dev)
    SPI-->>TH: handle s_spi_dev

    loop polling del main loop
        App->>TH: touch_read()
        TH->>SPI: read_reg12(CMD_Z1_READ)
        TH->>SPI: read_reg12(CMD_Z2_READ)
        TH->>TH: z = z1 + 4095 - z2
        alt z < TOUCH_PRESSURE_THRESHOLD
            TH-->>App: {pressed=false, x=-1, y=-1}
        else toccato
            TH->>SPI: read_reg12(CMD_X_READ)
            TH->>SPI: read_reg12(CMD_Y_READ)
            TH->>TH: applica i flag swap_xy / mirror_x / mirror_y
            TH->>TH: calibrate(raw, cal_min, cal_max, screen_range)
            TH-->>App: {pressed=true, x, y}
        end
    end
```

#### Protocollo di lettura raw XPT2046 (`read_reg12`)

Ogni transazione SPI è uno scambio full-duplex di 3 byte. Il risultato ADC a 12 bit occupa i bit superiori della risposta a 16 bit:

```
TX: [ CMD ][ 0x00 ][ 0x00 ]
RX: [ --- ][ MSB  ][ LSB  ]
result = (MSB << 8 | LSB) >> 3   // 12-bit ADC value [0..4095]
```

Byte di comando XPT2046 utilizzati:

| Costante | Valore | Misurazione |
|---|---|---|
| `CMD_X_READ` | `0xD0` | Posizione X |
| `CMD_Y_READ` | `0x90` | Posizione Y |
| `CMD_Z1_READ` | `0xB0` | Pressione Z1 |
| `CMD_Z2_READ` | `0xC0` | Pressione Z2 |

#### Rilevamento della pressione

```c
int16_t z = z1 + 4095 - z2;
if (z < TOUCH_PRESSURE_THRESHOLD) { return; }  // TOUCH_PRESSURE_THRESHOLD = 300
```

Questa non è la formula di impedenza del datasheet dell'XPT2046, ma è affidabile in pratica per distinguere una pressione reale dal rumore del pannello.

#### Calibrazione lineare (`calibrate`)

```c
static int16_t calibrate(int16_t raw, int16_t cal_min, int16_t cal_max, int16_t range)
{
    int32_t clamped = (raw > cal_min) ? (raw - cal_min) : 0;
    return (int16_t)(clamped * range / (cal_max - cal_min));
}
```

`TOUCH_CALIBRATION_X_MIN`, `TOUCH_CALIBRATION_X_MAX`, `TOUCH_CALIBRATION_Y_MIN`, `TOUCH_CALIBRATION_Y_MAX` sono definiti in `hw_config.h` di ogni scheda.

#### Ordine della trasformazione degli assi

Applicata dopo le letture grezze, prima della calibrazione:

```
1. TOUCH_SWAP_XY_FLAG  → swap raw_x ↔ raw_y
2. TOUCH_MIRROR_X_FLAG → raw_x = 4095 - raw_x
3. TOUCH_MIRROR_Y_FLAG → raw_y = 4095 - raw_y
4. calibrate() to pixel coordinates
```

---

### Variante D — XPT2046 / SPI bit-banged

**Scheda:** `esp32_2432s028r`

Utilizza un bus SPI bit-banged GPIO dedicato (indipendente dal bus del display). Le assegnazioni dei pin e le costanti di calibrazione si trovano in `hw_config.h`. La struttura è equivalente alla Variante C, senza il passaggio `spi_bus_add_device`. Consulta il riferimento del driver condiviso in [`bsp_touch_controllers`](bsp_touch_controllers.md) → `touch_xpt2046`.

---

## Flusso dei dati: dal touch al menu Factory

```mermaid
flowchart LR
    HW["Touch IC\n(GT911 / XPT2046)"] -->|Polling I2C o SPI| TR["touch_read()\ntouch_point_t"]
    TR -->|premuto + x,y| THT["touch_hint_hit_test()\nfactory_input_dispatch"]
    THT -->|indice del pulsante rilevato| DB["dispatch_button()\nfactory_input_dispatch"]
    DB -->|MENU_UP / MENU_DOWN\n/ SELECT| MS["menu_move() / menu_select()\nfactory_menu_system"]
    MS --> EA["execute_selected_action()\nfactory_update_actions"]
```

`touch_hint_hit_test()` confronta la coordinata `(x, y)` con i rettangoli dei suggerimenti dei pulsanti a schermo disegnati da [`factory_graphics`](factory_graphics.md) (`draw_button_hint_at`). Quando viene trovato un hit, `dispatch_button()` attiva lo stesso percorso di codice di una pressione fisica di un pulsante di [`factory_buttons`](factory_buttons.md).

---

## Pattern di guardia di inizializzazione

Tutte le implementazioni usano lo stesso idioma di guardia per rendere `touch_read()` sicuro prima che `touch_init()` vada a buon fine:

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

Ciò significa che il menu di fabbrica continua a funzionare tramite i pulsanti fisici anche se il controller touch non riesce a inizializzarsi.

---

## Dipendenze

| Dipendenza | Tipo | Usata dalle varianti |
|---|---|---|
| `touch_gt911` (`hardware/common/drivers/touch_gt911`) | Driver BSP condiviso | A, B |
| `bus_i2c` (`hardware/common/drivers/bus_i2c`) | Driver BSP condiviso | A, B |
| `ESP-IDF spi_master` | Componente ESP-IDF | C, D |
| `hw_config.h` | Header locale della scheda (costanti pin/calibrazione) | Tutte |
| `factory_log.h` | Macro di log di fabbrica | Tutte |

Per l'API completa del driver condiviso, vedi [`bsp_touch_controllers`](bsp_touch_controllers.md) e [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Struttura dei file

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

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`factory_app`](factory_app.md) | Genitore — assembla tutti i sottomoduli hardware factory |
| [`factory_input_dispatch`](factory_input_dispatch.md) | Consumatore — chiama `touch_read()` e associa le coordinate agli eventi del menu |
| [`factory_buttons`](factory_buttons.md) | Sorgente di input sorella — pulsanti GPIO fisici, stesso percorso di dispatch |
| [`factory_encoder`](factory_encoder.md) | Sorgente di input sorella — encoder rotativo per la navigazione del menu |
| [`factory_lcd_drivers`](factory_lcd_drivers.md) | Deve essere inizializzato per primo sulle schede con SPI condivisa (`esp32_3248s035r`) |
| [`factory_graphics`](factory_graphics.md) | Renderizza le zone di suggerimento dei pulsanti le cui coordinate vengono verificate da `touch_hint_hit_test()` |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Fornisce i driver hardware condivisi `touch_gt911` e `touch_xpt2046` |
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Fornisce `bus_i2c_init()` usato dalle varianti GT911 |
