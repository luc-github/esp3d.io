---
title: "Controller touch"
---

# Controller touch

Il modulo `touch_controllers` fornisce un insieme unificato di driver hardware di basso livello per tutti i controller touchscreen usati negli SKU di schede supportate. Ogni driver è autonomo, allocato staticamente ed espone un'API C coerente, così che il BSP a livello di scheda possa chiamarlo nello stesso modo indipendentemente dal chip sottostante.

Sono supportati quattro controller:

| Driver | Tecnologia | Bus | Schede |
|---|---|---|---|
| **FT5x06** | Capacitivo (I²C) | I²C | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | Capacitivo (I²C) | I²C | `pibot_pendant_v1_0` |
| **GT911** | Capacitivo (I²C) | I²C | `esp32_3248s035c`, `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_8048_touch_lcd_7` |
| **XPT2046** | Resistivo (SPI) | SPI (HW o SW) | `esp32_2432s028r`, `esp32_3248s035r` |

---

## Architettura

```mermaid
graph TD
    subgraph BSP["Board Support Package (per scheda)"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - callback indev LVGL"]
    end

    subgraph BUS["Driver del bus"]
        I2C["bus_i2c\n(shared I²C)"]
        SWSPI["bus_sw_spi\n(bit-bang SPI)"]
        HWSPI["ESP-IDF SPI\n(hardware SPI)"]
    end

    subgraph DRIVERS["Driver del controller touch (questo modulo)"]
        FT5["touch_ft5x06\nCapacitive I²C"]
        FT6["touch_ft6336u\nCapacitive I²C"]
        GT9["touch_gt911\nCapacitive I²C"]
        XPT["touch_xpt2046\nResistive SPI"]
    end

    subgraph LVGL["LVGL (Core 1)"]
        INDEV["lv_indev_t\n(dispositivo di puntamento)"]
    end

    ACT["activity_manager\n(risveglio / timeout dello schermo)"]

    BSP_INIT -->|"inizializzazione del bus, poi configure()"| I2C
    BSP_INIT -->|"inizializzazione del bus, poi configure()"| SWSPI
    BSP_INIT -->|"inizializzazione del bus, poi configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"callback read_reg12_fn"| XPT

    BSP_CB -->|"chiama *_read()"| FT5
    BSP_CB -->|"chiama *_read()"| FT6
    BSP_CB -->|"chiama *_read()"| GT9
    BSP_CB -->|"chiama *_read()"| XPT
    BSP_CB -->|"corrisponde a lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

I driver si collocano tra il livello del bus grezzo e LVGL. Il BSP gestisce il bus (I²C o SPI) e la registrazione del dispositivo di input in LVGL; il driver gestisce il protocollo a livello di chip, il cablaggio delle interruzioni GPIO e le trasformazioni di coordinate.

---

## Struttura sorgente

```
hardware/common/drivers/
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## API unificata

Tutti e quattro i driver implementano la stessa API concettuale. I tipi hanno il prefisso del driver ma sono strutturalmente identici.

### Configurazione

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### Lettura (chiamata a ogni tick di LVGL da `touch_read_cb`)

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

Restituiscono tutti la stessa struttura logica:

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### Disinizializzazione

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

Rimuove il gestore ISR GPIO (ove applicabile) e azzera lo stato di inizializzazione. Il bus stesso non viene eliminato — questo resta responsabilità del BSP.

### Metodi di accesso

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

Restituisce i limiti effettivi della risoluzione touch **dopo** qualsiasi trasformazione `swap_xy`. Usato dal BSP quando converte le coordinate touch in coordinate in pixel del display.

---

## Strutture di configurazione

### Campi comuni (tutti i driver I²C)

| Campo | Tipo | Descrizione |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Numero della porta I²C ESP-IDF |
| `i2c_clk_speed` | `int` | Frequenza del clock I²C in Hz |
| `rst_pin` | `int8_t` | GPIO per il reset hardware, `-1` se non collegato |
| `int_pin` | `int8_t` | GPIO per l'interrupt, `-1` se non collegato |
| `swap_xy` | `bool` | Scambia X ↔ Y prima di restituire i dati |
| `invert_x` | `bool` | Inverte l'asse X (`x_max − x`) |
| `invert_y` | `bool` | Inverte l'asse Y (`y_max − y`) |
| `x_max` | `uint16_t` | Larghezza della risoluzione touch; `0` = letta dal dispositivo |
| `y_max` | `uint16_t` | Altezza della risoluzione touch; `0` = letta dal dispositivo |

### Campi specifici del driver

#### `touch_ft5x06_config_t` e `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

Entrambi i controller possono essere configurati in fabbrica su indirizzi I²C diversi. Il driver verifica ogni candidato in ordine e usa il primo che risponde.

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`
Il XPT2046 è resistivo e si basa su SPI, quindi la sua configurazione è notevolmente diversa:

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

La callback `read_reg12_fn` disaccoppia il driver dalla proprietà del bus SPI: sulla maggior parte delle schede il XPT2046 condivide il bus SPI del display, quindi la transazione deve essere eseguita dal codice di livello scheda. La callback esegue un trasferimento SPI a 16 bit e restituisce il risultato ADC a 12 bit.

---

## Dettagli per driver

### FT5x06 (Capacitivo, I²C, indirizzi dei registri a 8 bit)

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: Pin INT → OUTPUT, porta su LOW
    FT5x06->>GPIO: Ciclo sul pin RST (10 ms)
    FT5x06->>GPIO: Pin INT → INPUT, ISR sul fronte di discesa
    FT5x06->>I2C_Bus: Individua gli indirizzi candidati (scrive i registri di calibrazione, legge gli ID)
    FT5x06->>I2C_Bus: Legge il max x/y in modalità TEST_STATE (se non presente nella configurazione)
    FT5x06-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false (pin INT collegato)
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: Legge il registro TOUCH_POINTS (0x02)
            FT5x06->>I2C_Bus: Legge TOUCH1_XH..YL (4 byte a 0x03)
            FT5x06->>FT5x06: Applica swap_xy / invert_x / invert_y
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**Strategia di interrupt:** l'ISR imposta `_touch_active = true` (sicuro per IRAM, volatile). `read()` salta la transazione I²C quando il flag è azzerato e un pin INT è cablato. Il flag viene azzerato all'inizio di ogni ciclo di lettura.

**Sondaggio degli indirizzi:** si provano in ordine fino a tre indirizzi candidati. Durante il sondaggio il driver scrive i registri di soglia del produttore FT5x06; il primo indirizzo che riconosce tutte le scritture viene adottato.

**Auto-rilevamento dei limiti:** se `x_max` o `y_max` vale `0` nella configurazione, il driver porta il chip in `TEST_STATE` (registro `0x00 = 0x40`), legge i limiti hardware dai registri `0x0C–0x0F`, poi torna a `OP_STATE`.

---

### FT6336U (Capacitivo, I²C, indirizzi dei registri a 8 bit)

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: Ciclo sul pin RST (20 ms basso, 300 ms di stabilizzazione)
    FT6336U->>I2C_Bus: Ping (lettura del registro CHIP_ID)
    FT6336U->>I2C_Bus: Scrittura di DEVICE_MODE, THRESHHOLD, TOUCHRATE_ACTIVE
    FT6336U->>GPIO: Pin INT → INPUT, ISR a fronte di discesa (se cablato)
    FT6336U->>I2C_Bus: Scrittura di INTERRUPT_MODE (trigger vs. polling)
    FT6336U->>I2C_Bus: Lettura di VENDOR_ID, CHIP_ID (solo log)
    FT6336U-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>FT6336U: touch_ft6336u_read()
        alt Nessun interrupt E non premuto in precedenza
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: Lettura burst di 5 registri: TOUCH_POINTS, XH, XL, YH, YL (0x02-0x06)
            FT6336U->>FT6336U: Applica swap_xy / invert_x / invert_y
            FT6336U->>FT6336U: Aggiorna lo stato _was_pressed
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**Strategia ibrida a interrupt + polling:** il FT6336U non genera in modo affidabile un interrupt di rilascio. Un flag `_was_pressed` assicura che i registri vengano riletto a ogni ciclo finché non viene confermato `touch_points == 0`, garantendo una transizione di rilascio affidabile. Quando il pin INT non è cablato, il chip viene configurato in modalità polling (`INTERRUPT_MODE = 0`) e tutte le letture sono incondizionate.

---

### GT911 (Capacitivo, I²C, indirizzi dei registri a 16 bit)

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: Pin INT → OUTPUT, porta a LOW (strap dell'indirizzo)
    GT911->>GPIO: Ciclo sul pin RST (10 ms)
    GT911->>GPIO: Pin INT → INPUT, ISR sul fronte di discesa
    GT911->>I2C_Bus: Rileva gli indirizzi candidati (lettura di PRODUCT_ID @ 0x8140)
    GT911->>I2C_Bus: Legge XY_MAX @ 0x8048 (se x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false (pin INT collegato)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: Legge il byte di stato @ 0x814E
            alt status & 0x80 == 0 OPPURE touch_points == 0
                GT911->>I2C_Bus: Scrive 0 in 0x814E (azzera lo stato)
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: Leggi 4 byte di coordinate @ 0x8150
                GT911->>I2C_Bus: Scrivi 0 in 0x814E (azzera lo stato)
                GT911->>GT911: Applica swap_xy / invert_x / invert_y
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**Strapping degli indirizzi:** il GT911 legge il livello del pin INT durante la sua sequenza di reset per scegliere tra gli indirizzi I²C `0x5D` e `0x14`. Portare INT a LOW prima di rilasciare RST configura il dispositivo su `0x5D`. Dopo il reset, il pin viene riconfigurato come ingresso di interrupt fluttuante. Il driver prova quindi entrambi i candidati per confermare quale indirizzo è stato selezionato.

**Handshake del registro di stato:** dopo ogni lettura, il registro `0x814E` deve essere scritto con `0x00` per confermare i dati e riarmare l'interrupt. Saltare questo passaggio fa bloccare il controller sulle ultime coordinate riportate.

---

### XPT2046 (Resistivo, SPI)

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: Configura il pin IRQ come input (polling a livello, nessuna ISR)
    XPT2046-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>XPT2046: touch_xpt2046_read()
        alt Pin IRQ HIGH (non toccato)
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: Applica swap_xy / invert_x / invert_y
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**Proprietà della SPI:** su tutte le schede note lo XPT2046 condivide il bus SPI del display. Il driver non può possedere il bus perché l'host SPI deve essere time-multiplexed. Tuttavia, la scheda definisce una funzione inline `touch_xpt2046_spi_read_reg12` in `touch_xpt2046_def.h` e la passa come `read_reg12_fn` nella configurazione.

**Due strategie SPI tra le schede:**
- `esp32_2432s028r`: lo XPT2046 si trova su un bus SPI bit-banged (software) proprio — la callback si delega a `bus_sw_spi_read_reg16`.
- `esp32_3248s035r`: lo XPT2046 condivide un bus SPI hardware con il display — la callback esegue una `spi_device_transmit` diretta.

**Coordinate ADC grezze:** a differenza dei driver I²C, lo XPT2046 restituisce valori ADC grezzi a 12 bit (0–4095). Il `touch_read_cb` del BSP applica una mappatura di calibrazione lineare (`TOUCH_CALIBRATION_X_MIN/MAX`) per convertirli in coordinate in pixel del display.

---

## Pipeline di trasformazione delle coordinate

Tutti e quattro i driver applicano internamente la stessa catena di trasformazione opzionale, in questo ordine:

```mermaid
flowchart LR
    RAW["Raw (x, y)\nfrom hardware"] --> SWAP
    SWAP{"swap_xy?"} -->|Sì| SWAP_DO["x ↔ y"]
    SWAP -->|No| INV_X
    SWAP_DO --> INV_X
    INV_X{"invert_x?"} -->|Sì| INV_X_DO["x = x_max − x"]
    INV_X -->|No| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"invert_y?"} -->|Sì| INV_Y_DO["y = y_max − y"]
    INV_Y -->|No| DONE["Transformed (x, y)\nreturned to BSP"]
    INV_Y_DO --> DONE
```

Queste trasformazioni gestiscono l'orientamento fisico di montaggio del pannello. Il BSP può quindi applicare un secondo passaggio di scalatura lineare quando la risoluzione nativa del controller touch differisce dalla risoluzione in pixel del display (ad es. `esp32s3_4827s043c` scala le coordinate touch native GT911 in coordinate pixel del display usando `get_x_max()` / `get_y_max()`).

---

## Pattern di integrazione del BSP

Ogni scheda segue lo stesso pattern a due funzioni, indipendentemente dal driver selezionato.

### `init_touch_controller()` — chiamata una volta da `board_init()`

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **Nota:** `esp32s3_hmi43v3` è un'eccezione: il suo FT5x06 condivide un bus I²C che viene inizializzato altrove in board_init, quindi `init_touch_controller()` chiama direttamente `touch_ft5x06_configure()` senza chiamare `bus_i2c_init`.

### `touch_read_cb()` — registrata come callback del dispositivo di input puntatore LVGL

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**Consumo al risveglio:** la prima pressione touch dopo lo scadere del timeout dello schermo viene intercettata da `activity_process_event()`, che sveglia il display e restituisce `false`. Il BSP maschera quella pressione da LVGL, così una pressione che serve solo a svegliare lo schermo non attiva anche un elemento dell'interfaccia web situato sotto il dito.

Questa callback viene eseguita nel **task di LVGL (Core 1)**. Le funzioni `read()` del driver sono quindi sempre chiamate dal Core 1 e non devono bloccarsi per più del timeout I²C (50 ms al massimo). Tutti gli handler ISR sono collocati in IRAM (`IRAM_ATTR`) e impostano solo un flag volatile: non toccano mai direttamente I²C o SPI.

---

## Riepilogo della gestione delle interruzioni

```mermaid
flowchart TB
    subgraph ISR["Contesto ISR (IRAM, qualsiasi core)"]
        FLAG["_touch_active = true\n(volatile bool)"]
    end
    subgraph LVGL_TASK["Task LVGL - Core 1"]
        READ["touch_*_read()"]
        CHECK{"Pin INT collegato?\n+ flag impostato?\no _was_pressed?\n(solo FT6336U)"}
        I2C_READ["Lettura bus I²C / SPI"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["Fronte di discesa GPIO (pin INT/IRQ)"] --> FLAG
    READ --> CHECK
    CHECK -->|"skip"| RETURN_EMPTY
    CHECK -->|"read"| I2C_READ
    I2C_READ --> RETURN_DATA
```

Il **XPT2046** non ha ISR: il pin IRQ viene interrogato in modo sincrono con `gpio_get_level()` dentro `read()` perché i controller resistivi non conservano un registro di stato — l'ADC grezzo deve essere letto sempre mentre il dito preme ancora.

---

## Impronta in memoria

Lo stato di tutti i driver è **allocato staticamente**: in questo modulo non viene usato `malloc` né `new` in nessun punto. Ciascun driver contiene:

- Una copia della sua struct `config_t`
- Un manipolo di variabili di stato scalari (`_is_initialized`, `_i2c_addr`, `_x_max`, `_y_max`, `_touch_active` e, per FT6336U, `_was_pressed`)

In una determinata immagine del firmware è compilato un solo driver (il BSP di ogni scheda include esattamente un solo componente driver touch), quindi il consumo di RAM è quello di un singolo driver: tipicamente meno di 64 byte di `.bss`.

---

## Matrice scheda-driver

| Scheda | Driver | Bus | Indirizzo(i) I²C |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | SPI software | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32_3248s035r` | XPT2046 | SPI hardware | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`, `0x14` (rilevato) |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`, `0x3B` (rilevato) |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`, `0x3B` (rilevato) |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38` (fisso) |

---

## Documentazione correlata

- **Inizializzazione della scheda nel BSP** (init del bus, registrazione LVGL, flush del display): [bsp_board_initialization.md](bsp_board_initialization.md)
- **Driver del bus** (I²C, SPI software): [bus_drivers.md](bus_drivers.md)
- **Driver del display** (driver di pannelli SPI che condividono il bus con XPT2046): [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **Architettura dei driver del display** (tipi di pannello, RGB/I80, rotazione): [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Sistema UI LVGL e architettura delle schermate**: [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Sistema di input** (activity manager, timeout della schermata, risveglio): [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
