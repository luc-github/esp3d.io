---
title: "Controller touch"
---

# Controller touch

Il modulo `touch_controllers` fornisce un insieme unificato di driver hardware di basso livello per tutti i controller touchscreen utilizzati nelle SKU di scheda supportate. Ogni driver è autonomo, allocato staticamente ed espone un'API C coerente, così che il BSP a livello di scheda possa chiamarlo nello stesso modo indipendentemente dal chip sottostante.

Sono supportati cinque controller:

| Driver | Tecnologia | Bus | Schede |
|---|---|---|---|
| **AXS5106L** (a14) | Capacitivo (I²C) | I²C, nuova API `driver/i2c_master.h` | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **FT5x06** | Capacitivo (I²C) | I²C | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | Capacitivo (I²C) | I²C | `pibot_pendant_v1_0` |
| **GT911** | Capacitivo (I²C) | I²C | `esp32_3248s035c`, `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_8048_touch_lcd_7` |
| **XPT2046** | Resistivo (SPI) | SPI (HW o SW) | `esp32_2432s028r`, `esp32_3248s035r` |

---

## Architettura

```mermaid
graph TD
    subgraph BSP["Pacchetto di supporto alla scheda (per scheda)"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - callback indev LVGL"]
    end

    subgraph BUS["Driver del bus"]
        I2C["bus_i2c\n(I²C condivisa)"]
        SWSPI["bus_sw_spi\n(SPI bit-bang)"]
        HWSPI["ESP-IDF SPI\n(SPI hardware)"]
    end

    subgraph DRIVERS["Driver del controller touch (questo modulo)"]
        FT5["touch_ft5x06\nI²C capacitiva"]
        FT6["touch_ft6336u\nI²C capacitiva"]
        GT9["touch_gt911\nI²C capacitiva"]
        XPT["touch_xpt2046\nSPI resistiva"]
    end

    subgraph LVGL["LVGL (Core 1)"]
        INDEV["lv_indev_t\n(pointer device)"]
    end

    ACT["activity_manager\n(wake-up / screen timeout)"]

    BSP_INIT -->|"init del bus, poi configure()"| I2C
    BSP_INIT -->|"init del bus, poi configure()"| SWSPI
    BSP_INIT -->|"init del bus, poi configure()"| HWSPI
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

I driver si collocano tra il livello del bus grezzo e LVGL. Il BSP gestisce il bus (I²C o SPI) e la registrazione del dispositivo di input in LVGL; il driver gestisce il protocollo a livello di chip, il cablaggio delle interruzioni GPIO e le trasformazioni delle coordinate.

---

## Struttura dei sorgenti

```
hardware/common/drivers/
├── touch_axs5106/               # a14, new I2C master API (see "AXS5106L" below)
│   ├── touch_axs5106.c
│   ├── touch_axs5106.h
│   └── touch_axs5106_config.h  # touch_axs5106_config_t / touch_axs5106_data_t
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

Tutti i driver implementano la stessa API concettuale. I tipi hanno il prefisso del driver ma sono strutturalmente identici (AXS5106L: la configurazione contiene un `i2c_master_bus_handle_t` creato dal BSP invece di un numero di porta, vedi sotto).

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

Tutti restituiscono la stessa struttura logica:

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

Rimuove il gestore ISR del GPIO (ove applicabile) e azzera lo stato di inizializzazione. Il bus non viene invece disattivato: questo resta responsabilità del BSP.

### Funzioni di accesso

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

Restituiscono i limiti effettivi della risoluzione touch **dopo** l'eventuale trasformazione `swap_xy`. Vengono usate dal BSP per scalare le coordinate touch in coordinate di pixel dello schermo.

---

## Strutture di configurazione

### Campi comuni (tutti i driver I²C)

| Campo | Tipo | Descrizione |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Numero della porta I²C ESP-IDF |
| `i2c_clk_speed` | `int` | Frequenza del clock I²C in Hz |
| `rst_pin` | `int8_t` | GPIO per il reset hardware, `-1` se non collegato |
| `int_pin` | `int8_t` | GPIO per l'interruzione, `-1` se non collegato |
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
    FT5x06->>GPIO: Pin INT → OUTPUT, porta a LOW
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

**Strategia di interrupt:** l'ISR imposta `_touch_active = true` (safe per IRAM, volatile). `read()` salta la transazione I²C quando il flag è vuoto e un pin INT è cablato. Il flag viene azzerato all'inizio di ogni ciclo di lettura.

**Rilevamento degli indirizzi:** vengono provati in ordine fino a tre indirizzi candidati. Il driver scrive i registri di soglia del fornitore FT5x06 durante il rilevamento; il primo indirizzo che conferma tutte le scritture viene adottato.

**Rilevamento automatico dei limiti:** se `x_max` o `y_max` è `0` nella configurazione, il driver porta il chip in `TEST_STATE` (registro `0x00 = 0x40`), legge i limiti hardware dai registri `0x0C–0x0F`, poi torna a `OP_STATE`.

---

### FT6336U (capacitivo, I²C, indirizzi dei registri a 8 bit)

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

**Strategia ibrida a interrupt + polling:** il FT6336U non genera in modo affidabile un interrupt di rilascio. Un flag `_was_pressed` assicura che i registri vengano riletto a ogni ciclo finché non viene confermato `touch_points == 0`, fornendo una transizione di rilascio affidabile. Quando il pin INT non è collegato, il chip viene configurato in modalità di polling (`INTERRUPT_MODE = 0`) e tutte le letture sono incondizionate.

---

### GT911 (Capacitivo, I²C, indirizzi a registro a 16 bit)

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: Pin INT → OUTPUT, porta a LOW (ponticello di indirizzo)
    GT911->>GPIO: Ciclo sul pin RST (10 ms)
    GT911->>GPIO: Pin INT → INPUT, ISR sul fronte di discesa
    GT911->>I2C_Bus: Individuare gli indirizzi candidati (lettura di PRODUCT_ID @ 0x8140)
    GT911->>I2C_Bus: Leggere XY_MAX @ 0x8048 (se x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false (pin INT collegato)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: Leggere il byte di stato @ 0x814E
            alt status & 0x80 == 0 OPPURE touch_points == 0
                GT911->>I2C_Bus: Scrivere 0 in 0x814E (azzeramento dello stato)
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

**Strapping dell'indirizzo:** il GT911 legge il livello del pin INT durante la sua sequenza di reset per scegliere tra gli indirizzi I²C `0x5D` e `0x14`. Portare INT a LOW prima di rilasciare RST configura il dispositivo su `0x5D`. Dopo il reset, il pin viene riconfigurato come ingresso di interrupt fluttuante. Il driver interroga quindi entrambi i candidati per confermare quale indirizzo è stato selezionato.

**Handshake del registro di stato:** dopo ogni lettura, il registro `0x814E` deve essere scritto con `0x00` per confermare la ricezione dei dati e riarmare l'interrupt. Ometterlo fa bloccare il controller sulle ultime coordinate riportate.

---

### XPT2046 (resistivo, SPI)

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

**Proprietà del bus SPI:** il XPT2046 condivide il bus SPI del display su tutte le schede note. Il driver non può possedere il bus perché l'host SPI deve essere condiviso tramite multiplexing temporale. Anziché questo, la scheda definisce una funzione inline `touch_xpt2046_spi_read_reg12` in `touch_xpt2046_def.h` e la passa come `read_reg12_fn` nella configurazione.

**Due strategie SPI tra le schede:**
- `esp32_2432s028r`: il XPT2046 si trova su un bus SPI software (bit-banging) proprio — la callback si appoggia a `bus_sw_spi_read_reg16`.
- `esp32_3248s035r`: il XPT2046 condivide un bus SPI hardware con il display — la callback esegue una `spi_device_transmit` diretta.

**Coordinate ADC grezze:** a differenza dei driver I²C, XPT2046 restituisce valori ADC grezzi a 12 bit (0–4095). La `touch_read_cb` del BSP applica una mappatura di calibrazione lineare (`TOUCH_CALIBRATION_X_MIN/MAX`) per convertirle in coordinate in pixel del display.

---

### AXS5106L (capacitivo, I²C, nuova API master I²C) — a14

Usato da [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md). L'uso dei registri deriva dalla demo Waveshare 1.47" (`esp_lcd_touch_axs5106`): nessuna sequenza di inizializzazione e nessun upload del firmware, solo un impulso di reset, poi letture a blocchi.

**Diverso dagli altri driver I²C:**

- Usa la **nuova** API `driver/i2c_master.h` (il componente richiede `esp_driver_i2c`), non l'API precedente tramite `bus_i2c`. Il BSP crea il bus con `i2c_new_master_bus()` e passa l'handle in `touch_axs5106_config_t.i2c_bus`; il driver aggiunge solo il proprio dispositivo (`i2c_master_bus_add_device()`, indirizzo a 7 bit, `i2c_clk_speed`). Le API precedente e nuova non possono essere collegate nello stesso firmware (IDF interrompe l'esecuzione all'avvio), vedi [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md).
- **Nessun repeated start**: una lettura di registro consiste in una scrittura dell'indirizzo del registro, uno STOP, poi una lettura separata (`i2c_master_transmit()` + `i2c_master_receive()`). `i2c_master_transmit_receive()` non ha funzionato sull'hardware, come nel riferimento Waveshare.
- **Nessun interrupt**: il pin INT non viene usato; ogni `touch_axs5106_read()` legge il controller (timeout I²C di 50 ms per mantenere breve il polling di LVGL).

`touch_axs5106_configure()`:

1. Già inizializzato → `ESP_OK`. `config == NULL` o assenza di `i2c_bus` → `ESP_ERR_INVALID_ARG`.
2. Reset **prima di qualsiasi accesso I²C** (il dispositivo risponde solo dopo essere uscito dal reset): RST basso per 10 ms, alto, poi 50 ms (il riferimento attende 10 ms; 50 ms sono un margine prima della probe).
3. `i2c_master_probe()` all'indirizzo configurato (predefinito `TOUCH_AXS5106_I2C_ADDR_DEFAULT` = `0x63`), 100 ms.
4. Aggiunta del dispositivo sul bus.

`touch_axs5106_read()` legge 14 byte dal registro `0x01` (lunghezza mantenuta dal riferimento, 2 punti; viene usato solo il punto 1):

| Byte | Contenuto |
|---|---|
| nibble basso di `buf[1]` | numero di punti touch (1–2 = premuto) |
| nibble basso di `buf[2]`, `buf[3]` | X del punto 1 (12 bit) |
| nibble basso di `buf[4]`, `buf[5]` | Y del punto 1 (12 bit) |

Poi la catena di trasformazione comune (swap, `x = x_max - x`, `y = y_max - y`). Un errore di lettura restituisce `{is_pressed = false, x = -1, y = -1}`. `touch_axs5106_deinit()` rimuove il dispositivo dal bus (il bus appartiene al BSP).

---

## Pipeline di trasformazione delle coordinate

Tutti i driver applicano internamente la stessa catena di trasformazione opzionale, in questo ordine:

```mermaid
flowchart LR
    RAW["Raw (x, y)\ndall'hardware"] --> SWAP
    SWAP{"swap_xy?"} -->|Sì| SWAP_DO["x ↔ y"]
    SWAP -->|No| INV_X
    SWAP_DO --> INV_X
    INV_X{"invert_x?"} -->|Sì| INV_X_DO["x = x_max − x"]
    INV_X -->|No| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"invert_y?"} -->|Sì| INV_Y_DO["y = y_max − y"]
    INV_Y -->|No| DONE["Trasformato (x, y)\nrestituito al BSP"]
    INV_Y_DO --> DONE
```

Queste trasformazioni gestiscono l'orientamento fisico di montaggio del pannello. Il BSP può quindi applicare un secondo passaggio di scalatura lineare quando la risoluzione nativa del controller touch differisce dalla risoluzione in pixel del display (ad esempio `esp32s3_4827s043c` scala le coordinate touch native GT911 in coordinate in pixel del display usando `get_x_max()` / `get_y_max()`).

---

## Pattern di integrazione BSP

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

> **Nota:** `esp32s3_hmi43v3` è un'eccezione — il suo FT5x06 condivide un bus I²C che viene inizializzato altrove in board_init, quindi `init_touch_controller()` chiama direttamente `touch_ft5x06_configure()` senza chiamare `bus_i2c_init`.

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

**Consumo per il risveglio:** la prima pressione touch dopo lo scadere del timeout dello schermo viene intercettata da `activity_process_event()`, che sveglia il display e restituisce `false`. Il BSP maschera quella pressione da LVGL, così un tocco che serve solo a svegliare lo schermo non attiva anche un elemento dell'interfaccia situato sotto il dito.

Questa callback viene eseguita nel **task di LVGL (Core 1)**. Le funzioni `read()` del driver sono quindi sempre chiamate dal Core 1 e non devono bloccarsi per più del timeout I²C (massimo 50 ms). Tutti gli handler ISR sono collocati in IRAM (`IRAM_ATTR`) e impostano solo un flag volatile: non toccano mai direttamente I²C o SPI.

---

## Riepilogo della gestione delle interruzioni

```mermaid
flowchart TB
    subgraph ISR["Contesto ISR (IRAM, qualsiasi core)"]
        FLAG["_touch_active = true\n(bool volatile)"]
    end
    subgraph LVGL_TASK["Task LVGL - Core 1"]
        READ["touch_*_read()"]
        CHECK{"Pin INT collegato?\n+ flag impostato?\no _was_pressed?\n(solo FT6336U)"}
        I2C_READ["Lettura del bus I²C / SPI"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["Fronte di discesa GPIO (pin INT/IRQ)"] --> FLAG
    READ --> CHECK
    CHECK -->|"skip"| RETURN_EMPTY
    CHECK -->|"read"| I2C_READ
    I2C_READ --> RETURN_DATA
```

Il **XPT2046** non ha ISR: il pin IRQ viene interrogato in modo sincrono con `gpio_get_level()` dentro `read()` perché i controller resistivi non conservano lo stato in un registro: l'ADC grezzo deve sempre essere letto finché il dito preme.

Anche il **AXS5106L** non ha ISR: il suo pin INT non è cablato nel driver e ogni `read()` esegue la lettura a blocchi I²C.

---

## Impiego di memoria

Lo stato di tutti i driver è **allocato staticamente**: in questo modulo non viene usato `malloc` né `new` in alcun punto. Ogni driver contiene:

- Una copia della sua struct `config_t`
- Un piccolo numero di variabili di stato scalari (`_is_initialized`, `_i2c_addr`, `_x_max`, `_y_max`, `_touch_active` e, per FT6336U, `_was_pressed`)

In una determinata immagine del firmware è compilato un solo driver (il BSP di ogni scheda include esattamente un componente driver touch), quindi il consumo di RAM è quello di un singolo driver: tipicamente meno di 64 byte di `.bss`.

---

## Matrice scheda-driver

| Scheda | Driver | Bus | Indirizzo/i I²C |
|---|---|---|---|
| `ESP32_S3_TOUCH_LCD_1_47` | AXS5106L | I²C (nuova API master) | `0x63` (fisso, rilevato) |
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

- **Inizializzazione della scheda BSP** (init del bus, registrazione LVGL, flush del display): [bsp_board_initialization.md](bsp_board_initialization.md)
- **Driver del bus** (I²C, SPI software): [bus_drivers.md](bus_drivers.md)
- **Driver del display** (driver di pannelli SPI che condividono il bus con XPT2046): [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **Architettura dei driver del display** (tipi di pannelli, RGB/I80, rotazione): [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Sistema UI LVGL e architettura delle schermate**: [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Sistema di input** (activity manager, timeout della schermata, wake-up): [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
