---
title: "Controller touch BSP"
---

# Controller touch BSP

## Introduzione

Il modulo `bsp_touch_controllers` fornisce un insieme unificato di driver hardware per l'input
touchscreen su tutte le varianti di scheda supportate. È il livello touch di più basso livello
nello stack BSP, collocato tra il silicio del controller touch e il livello
[BSP Board Initialization](bsp_bsp_board_initialization.md), che collega i dati touch al
framework dei dispositivi di input LVGL.

Quattro driver indipendenti coprono l'intera gamma di controller touch adottati sulle
schede supportate:

| Driver | Tecnologia | Bus | Schede tipiche |
|--------|-----------|-----|----------------|
| `touch_ft5x06` | Capacitiva — famiglia FocalTech FT5x06 | I2C | `esp32_3248s035c`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| `touch_ft6336u` | Capacitiva — FocalTech FT6336U | I2C | `esp32s3_4827s043c` |
| `touch_gt911` | Capacitiva — Goodix GT911 | I2C | `esp32s3_bzm_tft35_gt911`, serie `esp32s3_8048*` |
| `touch_xpt2046` | Resistiva — XPT2046 | SPI (condivisa con il display) | `esp32_2432s028r`, `esp32_3248s035r`, `pibot_pendant_v1_0` |

Tutti e quattro i driver espongono una **forma di API pubblica identica** (`configure` / `read` / `get_x_max` /
`get_y_max` / `deinit`), così che il codice a livello di scheda possa sostituire i controller senza
toccare il livello di integrazione LVGL.

---

## Architettura

### Posizione del modulo nello stack BSP

Il modulo `bsp_touch_controllers` dipende solo dai driver periferici di ESP-IDF (I2C, SPI, GPIO)
e da `esp3d_log`. È utilizzato esclusivamente dai file `board_init.c` specifici della scheda, che
collegano i dati touch al dispositivo puntatore `lv_indev_t` di LVGL.

```mermaid
graph TD
    subgraph bsp_touch_controllers ["Controller touch BSP (questo modulo)"]
        FT5["touch_ft5x06\nFocalTech FT5x06\nI2C Capacitivo"]
        FT6["touch_ft6336u\nFocalTech FT6336U\nI2C Capacitivo"]
        GT9["touch_gt911\nGoodix GT911\nI2C Capacitivo"]
        XPT["touch_xpt2046\nXPT2046\nSPI Resistivo"]
    end

    subgraph idf ["Driver periferici ESP-IDF"]
        I2C["driver/i2c"]
        SPI["driver/spi_master"]
        GPIO["driver/gpio"]
    end

    subgraph bsp_board ["Inizializzazione della scheda BSP"]
        BSP["board_init.c (per scheda)\ninit_touch_controller()\ntouch_read_cb()"]
    end

    subgraph lvgl_input ["Dispositivo di input LVGL (Core 1)"]
        INDEV["lv_indev_t\nLV_INDEV_TYPE_POINTER\n10 ms read timer"]
    end

    ACT["activity_manager\nwake-up arbitration"]

    FT5 --> I2C & GPIO
    FT6 --> I2C & GPIO
    GT9 --> I2C & GPIO
    XPT --> SPI & GPIO

    BSP --> FT5 & FT6 & GT9 & XPT
    BSP --> INDEV
    BSP --> ACT
```

### Posizione nell'albero dei moduli BSP

```mermaid
graph LR
    HAL["Livello di astrazione hardware"]
    BSP["bsp"]
    BBI["bsp_bsp_board_initialization"]
    BTC["bsp_touch_controllers\n(modulo corrente)"]
    BSD_SPI["bsp_display_drivers_spi"]
    BSD_I80["bsp_display_drivers_i80"]
    BSD_RGB["bsp_display_drivers_rgb"]
    BUS["bsp_bus_drivers"]
    IOX["bsp_io_expanders"]
    PHY["bsp_physical_inputs"]

    HAL --> BSP
    BSP --> BBI
    BSP --> BTC
    BSP --> BSD_SPI
    BSP --> BSD_I80
    BSP --> BSD_RGB
    BSP --> BUS
    BSP --> IOX
    BSP --> PHY

    BBI --> BTC
    BBI --> BUS
```

---

## Descrizioni dei driver

### touch_ft5x06 — famiglia FocalTech FT5x06 (capacitivo I2C)

**Sorgente:** `hardware/common/drivers/touch_ft5x06/`

Il driver FT5x06 è destinato ai FocalTech FT5206/FT5306/FT5406 e ai circuiti integrati compatibili. Tutti gli indirizzi dei registri sono a 8 bit.

**Caratteristiche principali:**
- All'inizializzazione esegue il probe di una lista terminata da 0 di fino a due indirizzi I2C candidati: le schede
  possono essere fornite con uno o l'altro indirizzo a seconda delle resistenze di pull.
- Scrive le soglie di calibrazione consigliate dal produttore (`THGROUP`, `THPEAK`, `THCAL`, `THWATER`,
  `THTEMP`, `THDIFF`, `PERIODACTIVE`, `PERIODMONITOR`) su ciascun indirizzo candidato durante il ciclo di
  probe; viene mantenuto il primo indirizzo che risponde con ACK.
- Può rilevare automaticamente la risoluzione dello schermo dal dispositivo stesso: entra nella modalità di test
  (`FT5X06_TEST_STATE`) e legge i registri `0x0C–0x0F` quando `x_max`/`y_max` sono 0 nella configurazione.
- Il pin di interrupt è usato solo come **indizio**: l'ISR imposta `volatile bool _touch_active`; il registro
  I2C è la fonte attendibile.
- Timeout I2C di 50 ms su tutte le transazioni per evitare di bloccare il task LVGL.

**Sequenza di inizializzazione:**
1. Porta il pin INT a livello basso (uscita) come strap dell'indirizzo prima del reset.
2. Commuta il pin RST: LOW (10 ms) → HIGH (10 ms).
3. Configura di nuovo il pin INT come ingresso fluttuante con ISR a fronte di discesa.
4. Scorre `i2c_addr[]`: scrive i registri di calibrazione, legge gli ID Vendor/Firmware. Il primo successo vince.
5. Se `x_max`/`y_max` == 0: legge i registri della risoluzione in modalità di test, poi ripristina la modalità operativa.
6. Applica `swap_xy` ai limiti degli assi se configurato.

---

### touch_ft6336u — FocalTech FT6336U (capacitivo I2C)

**Sorgente:** `hardware/common/drivers/touch_ft6336u/`

Il FT6336U è un controller capacitivo con indirizzo fisso singolo per pannelli più piccoli.

**Caratteristiche principali:**
- Singolo indirizzo I2C (nessun ciclo di probe). Usa una **lettura reale del registro** del Chip ID (`0xA3`) come
  ping del dispositivo, perché le scritture I2C a lunghezza zero non sono affidabili con il driver I2C precedente
  di ESP-IDF e restituiscono `ESP_ERR_TIMEOUT` anche quando il dispositivo è presente.
- **Interrupt + monitoraggio dello stato ibrido:** il FT6336U non genera sempre un interrupt al rilascio del dito.
  Il driver mantiene un flag `_was_pressed` e continua a interrogare i registri finché non osserva
  `touch_points == 0`, garantendo che LVGL riceva sempre una transizione pulita
  `LV_INDEV_STATE_RELEASED`.
- Supporta la modalità interrupt (`FT6336U_INTERRUPT_MODE = 1`) quando un pin INT è cablato, oppure passa
  alla modalità di polling puro (`FT6336U_INTERRUPT_MODE = 0`) quando `int_pin == -1`.
- La sequenza di reset hardware è obbligatoria prima del ping: il dispositivo non risponde su I2C
  mentre è mantenuto in reset.

**Logica di rilevamento del rilascio:**

```
ISR fires  → _touch_active = true
           → read registers → is_pressed = true → _was_pressed = true
Next tick  → _touch_active = false  BUT _was_pressed = true → still read registers
           → touch_points = 0 → is_pressed = false → _was_pressed = false → stop polling
```

---

### touch_gt911 — Goodix GT911 (I2C Capacitive)

**Sorgente:** `hardware/common/drivers/touch_gt911/`

Il GT911 è un controller touch capacitivo a 5 punti ampiamente utilizzato sui pannelli ESP32-S3 più grandi.
Tutti gli indirizzi dei registri sono a 16 bit.

**Caratteristiche principali:**
- **Strapping dell'indirizzo tramite pin INT:** Il GT911 campiona il livello del pin INT durante il reset hardware
  per selezionare il proprio indirizzo I2C. Il driver mantiene INT basso durante il toggle di RST (selezionando 0x5D come
  predefinito), poi riconfigura INT come ingresso di interrupt.
- Esegue il probe di una lista di indirizzi candidati terminata da 0 leggendo il registro Product ID (`0x8140`).
- Rileva automaticamente la risoluzione da `GT911_XY_MAX_REG` (`0x8048`) quando i valori di configurazione sono 0.
  Il registro di 4 byte contiene X-max (little-endian) nei byte 0–1 e Y-max nei byte 2–3.
- Registro di stato `0x814E`: bit 7 = buffer pronto, bit 3:0 = numero di punti touch attivi.
  Il driver **deve scrivere 0 in `0x814E`** dopo ogni lettura per confermare il buffer; se non lo fa, blocca la linea di interrupt.
- Tutte le transazioni I2C usano un prefisso di indirizzo a 16 bit (due byte di indirizzo del registro).

**Riepilogo dello strapping dell'indirizzo I2C:**

| Livello INT durante RST | Indirizzo I2C |
|----------------------|------------|
| LOW (predefinito del driver) | 0x5D |
| HIGH | 0x14 |

---

### touch_xpt2046 — XPT2046 (SPI Resistive)

**Sorgente:** `hardware/common/drivers/touch_xpt2046/`

Il XPT2046 è un controller touch resistivo con ADC. Si differenzia fondamentalmente dai driver
capacitivi I2C: non ha un buffer di eventi interno, richiede la convalida della pressione e condivide
il bus SPI del display.

**Caratteristiche principali:**
- **Bus SPI gestito dal codice a livello di scheda.** Il driver riceve un puntatore a funzione
  `touch_xpt2046_read_reg12_fn_t` al momento della configurazione. Il file `touch_xpt2046_def.h`
  della scheda fornisce un'implementazione statica inline che usa `spi_device_transmit()`. Il XPT2046 viene aggiunto
  come secondo dispositivo sul bus SPI del display tramite `spi_bus_add_device()`.
- **Nessuna ISR.** Il pin IRQ viene campionato in modo sincrono con `gpio_get_level()` a ogni ciclo di lettura.
- **Convalida della pressione:** legge `CMD_Z1_READ` e `CMD_Z2_READ`; calcola
  `z = z1 + 4095 − z2`. Se `z < touch_threshold`, la lettura viene rifiutata.
- I valori ADC grezzi sono a 12 bit (0–4095). `invert_x`/`invert_y` specchiano da 4095 (l'intervallo dell'ADC),
  non da `x_max` (la risoluzione del pannello).
- Nessuna individuazione automatica delle coordinate — `x_max`/`y_max` devono sempre essere impostati nella configurazione.

**Formato della transazione SPI (half-duplex):**
```
┌──────────────┬─────────────────────────────┐
│  CMD (8-bit) │  RX 16-bit → right-shift 3  │
└──────────────┴─────────────────────────────┘
```

---

## API pubblica

Tutti e quattro i driver espongono la stessa interfaccia a cinque funzioni:

```c
/* Initialize the controller.
 * Must be called after the underlying bus (I2C or SPI) is ready.
 * Safe to call only once — subsequent calls return ESP_OK immediately. */
esp_err_t touch_xxx_configure(const touch_xxx_config_t *config);

/* Read current touch state. Non-blocking.
 * Called from touch_read_cb() at ~10 ms intervals on Core 1.
 * Returns { is_pressed=false, x=-1, y=-1 } when idle. */
touch_xxx_data_t touch_xxx_read(void);

/* Return the configured or auto-discovered horizontal resolution. */
uint16_t touch_xxx_get_x_max(void);

/* Return the configured or auto-discovered vertical resolution. */
uint16_t touch_xxx_get_y_max(void);

/* Release GPIO ISR handler and reset internal driver state.
 * Subsequent calls to touch_xxx_read() return not-pressed. */
void touch_xxx_deinit(void);
```

### Struttura dei dati restituiti (identica per tutti e quattro i driver)

```c
typedef struct {
    bool    is_pressed;   /* true while the panel is being touched */
    int16_t x;            /* logical X coordinate; -1 when not pressed */
    int16_t y;            /* logical Y coordinate; -1 when not pressed */
} touch_xxx_data_t;
```

---

## Strutture di configurazione

### FT5x06 e GT911 — I2C, probe multi-indirizzo

```c
typedef struct {
    uint8_t     i2c_addr[3];   /* 0-terminated list of candidate I2C addresses  */
    i2c_port_t  i2c_port;      /* ESP-IDF I2C port number                        */
    int         i2c_clk_speed; /* I2C bus clock in Hz                            */
    int8_t      rst_pin;       /* RST GPIO; -1 = not wired                       */
    int8_t      int_pin;       /* INT GPIO; -1 = pure polling mode               */
    bool        swap_xy;       /* swap logical X and Y axes                      */
    bool        invert_x;      /* mirror on X axis                               */
    bool        invert_y;      /* mirror on Y axis                               */
    uint16_t    x_max;         /* horizontal resolution; 0 = auto-discover       */
    uint16_t    y_max;         /* vertical resolution;   0 = auto-discover       */
} touch_ft5x06_config_t;
/* touch_gt911_config_t has the same field layout */
```

### FT6336U — I2C, indirizzo singolo

```c
typedef struct {
    uint8_t     i2c_addr;      /* fixed I2C address (not a probe list)  */
    i2c_port_t  i2c_port;
    int         i2c_clk_speed;
    int8_t      rst_pin;
    int8_t      int_pin;
    bool        swap_xy;
    bool        invert_x;
    bool        invert_y;
    uint16_t    x_max;
    uint16_t    y_max;
} touch_ft6336u_config_t;
```

### XPT2046 — SPI resistivo

```c
/* Board-supplied SPI read callback: sends one 8-bit command, returns 12-bit result */
typedef uint16_t (*touch_xpt2046_read_reg12_fn_t)(uint8_t reg);

typedef struct {
    int8_t                          irq_pin;          /* IRQ GPIO; -1 = not wired           */
    touch_xpt2046_read_reg12_fn_t   read_reg12_fn;    /* board-supplied SPI read callback    */
    uint16_t                        touch_threshold;  /* minimum pressure z to qualify touch */
    bool                            swap_xy;
    bool                            invert_x;
    bool                            invert_y;
    uint16_t                        x_max;            /* panel resolution (not ADC range)    */
    uint16_t                        y_max;
} touch_xpt2046_config_t;
```

## Corrispondenza scheda-driver

| Scheda | Driver touch | Bus | Note |
|-------|-------------|-----|-------|
| `esp32_2432s028r` | XPT2046 | SPI condivisa con ILI9341 | Resistiva |
| `esp32_3248s035c` | FT5x06 | I2C | Capacitiva |
| `esp32_3248s035r` | XPT2046 | SPI condivisa con ST7796 | Resistiva; la scheda ha `touch_calibrate()` |
| `esp32s3_4827s043c` | FT6336U | I2C | Capacitiva |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Capacitiva; 5 punti |
| `esp32s3_8048s043c` | GT911 | I2C | Capacitiva; 5 punti |
| `esp32s3_8048s050c` | GT911 | I2C | Capacitiva; 5 punti |
| `esp32s3_8048s070c` | GT911 | I2C | Capacitiva; 5 punti |
| `esp32s3_bzm_tft35_gt911` | GT911 | I2C | Capacitiva; il nome della scheda codifica il modello del chip |
| `esp32s3_hmi43v3` | FT5x06 | I2C | Capacitiva |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I2C | Capacitiva |
| `pibot_pendant_v1_0` | XPT2046 | SPI condivisa con ILI9341 | Resistiva; ha anche encoder / pulsanti / potenziometro |
| `dlc32_max_lcd` | *(nessuno)* | — | Solo display; `init_touch_controller` non presente |
| `fysetc_wifi_pro` | *(nessuno)* | — | Nessun display o touch |

---

## Sequenza di inizializzazione

La sequenza seguente si applica a ogni scheda compilata con `ESP3D_TOUCH_FEATURE=1`.
Viene eseguita una volta da `board_init()` prima che LVGL venga avviato.

```mermaid
sequenceDiagram
    participant B as board_init
    participant BUS as Driver del bus
    participant DRV as touch_xxx_configure
    participant LVGL as LVGL

    B->>BUS: bus_i2c_init o spi_bus_add_device
    BUS-->>B: ESP_OK

    B->>DRV: touch_xxx_configure con struct di configurazione
    DRV->>DRV: Convalida della configurazione e dei pin
    DRV->>DRV: Configurazione dei pin GPIO RST e INT
    note over DRV: Solo driver I2C
    DRV->>DRV: Reset hardware RST LOW 10ms poi HIGH 10ms
    DRV->>DRV: Installazione del servizio ISR e del gestore del pin INT
    DRV->>BUS: Rilevare gli indirizzi I2C, scrivere i registri di calibrazione, leggere il Chip ID
    DRV->>DRV: Individuare automaticamente x_max e y_max se i valori di configurazione sono 0
    DRV->>DRV: Applicare swap_xy ai limiti degli assi memorizzati
    DRV-->>B: ESP_OK

    B->>LVGL: lv_indev_create
    B->>LVGL: lv_indev_set_type POINTER
    B->>LVGL: lv_indev_set_read_cb touch_read_cb
    B->>LVGL: lv_timer_set_period 10ms
```

---

## Flusso di lettura dei dati touch

LVGL chiama `touch_read_cb()` ogni 10 ms sul Core 1. La callback interroga il driver e
traduce il risultato nello stato del dispositivo di input LVGL, con un passaggio di
arbitraggio del risveglio:

```mermaid
flowchart TD
    T["LVGL read timer\n10 ms - Core 1"] --> CB["touch_read_cb(indev, data)"]
    CB --> DRV["touch_xxx_read()"]

    DRV --> GATE{INT / IRQ pin\nwired?}
    GATE -- Nessun pin --> RDBUS["Leggere i registri del bus (sempre)"]
    GATE -- "flag clear AND\nnot _was_pressed" --> IDLE["Return not-pressed\nNo bus transaction"]
    GATE -- "flag set OR\n_was_pressed" --> RDBUS

    RDBUS --> PARSE["Parse raw coordinates\nApply swap_xy, invert_x, invert_y"]
    PARSE --> DATA["touch_xxx_data_t\n{ is_pressed, x, y }"]

    DATA -- non premuto --> REL["data.state = RELEASED\nOn leading-edge release:\nactivity_process_event()"]

    DATA -- is_pressed --> FIRST{"First press?\nlast_pressed was false"}
    FIRST -- Sì --> ACT["activity_process_event()"]
    ACT -- lo schermo era in sospensione --> CONSUMED["data.state = RELEASED\ntouch_consumed_for_wakeup = true"]
    ACT -- lo schermo era attivo --> LVGLP["data.state = PRESSED\ndata.point = x, y"]

    FIRST -- "No: pressione continuata" --> CHK{touch_consumed\n_for_wakeup?}
    CHK -- Sì --> SUPPRESS["data.state = RELEASED"]
    CHK -- No --> LVGLP
```

---

## Strategie di interrupt per driver

Ogni driver ottimizza in modo diverso l'uso del bus in base alle garanzie hardware:

```mermaid
graph TD
    subgraph S1["FT5x06 / GT911 - Interruzione come suggerimento vincolante"]
        A1["ISR: _touch_active = true"] --> B1{"_touch_active?"}
        B1 -- No --> C1["Salta lettura bus (inattivo)"]
        B1 -- Sì --> D1["Azzera flag\nLegge registri\nSorgente di verità"]
    end

    subgraph S2["FT6336U - Suggerimento ibrido + tracciamento del rilascio"]
        A2["ISR: _touch_active = true"] --> B2{"_touch_active\nOPPURE _was_pressed?"}
        B2 -- No --> C2["Salta lettura bus"]
        B2 -- Sì --> D2["Azzera il flag\nLegge i registri\nAggiorna _was_pressed"]
        D2 --> E2{"_was_pressed?"}
        E2 -- Sì --> B2
        E2 -- No --> C2
    end

    subgraph S3["XPT2046 - IRQ sincrono + gate di pressione"]
        A3["gpio_get_level(irq_pin)"] --> B3{"Level == 0?"}
        B3 -- No --> C3["Salta la lettura SPI"]
        B3 -- Sì --> D3["Legge Z1, Z2\nz = Z1 + 4095 - Z2"]
        D3 --> E3{"z >= soglia?"}
        E3 -- No --> C3
        E3 -- Sì --> F3["Read X, Y ADC\n12-bit, 0-4095"]
    end
```

---

## Pipeline di trasformazione delle coordinate

Tutti i driver applicano le trasformazioni nello stesso ordine fisso per garantire una
semantica coerente degli assi logici indipendentemente dall'orientamento fisico del display:

```mermaid
flowchart LR
    RAW["Raw x, y\nfrom hardware"] --> SWAP{"swap_xy?"}
    SWAP -- Sì --> SWAPD["x, y = y, x"]
    SWAP -- No --> INVX
    SWAPD --> INVX{"invert_x?"}
    INVX -- "Sì (I2C)" --> INVXD_I2C["x = x_max - x"]
    INVX -- "Sì (SPI)" --> INVXD_SPI["x = 4095 - x"]
    INVX -- No --> INVY
    INVXD_I2C --> INVY{"invert_y?"}
    INVXD_SPI --> INVY
    INVY -- Sì --> INVYD["y = y_max - y\nor 4095 - y for XPT2046"]
    INVY -- No --> LOGICAL
    INVYD --> LOGICAL["Logico x, y\nsegnalato a LVGL"]
```

> **L'ordine è critico:** `swap_xy` deve precedere `invert_x`/`invert_y` affinché l'inversione
> operi sempre sull'asse logico dopo qualsiasi rotazione, non su quello fisico.

---

## Scelte di progettazione e vincoli

### Timeout I2C breve (50 ms)

Tutti i driver I2C usano `pdMS_TO_TICKS(50)` per ogni transazione. La callback di lettura del
touch viene eseguita all'interno del task LVGL (Core 1). Una transazione I2C bloccata
fermerebbe l'intero renderer dell'interfaccia. Il limite di 50 ms garantisce che LVGL degradi
gradualmente in presenza di errori sul bus invece di bloccare il display.

### L'interrupt come suggerimento, i registri come verità

I controller capacitivi portano INT a livello basso a ogni nuovo evento touch. Tuttavia il
FT6336U non genera in modo affidabile un interrupt al rilascio del dito. Usare l'interrupt
solo come suggerimento di risveglio — con il contenuto dei registri come stato definitivo —
evita di perdere gli eventi di rilascio. Quando il pin INT non è cablato si usa il polling
puro, senza alcuna differenza funzionale per il layer BSP superiore.

### Bus SPI condiviso per XPT2046

Lo XPT2046 non ha un bus SPI dedicato su nessuna scheda supportata: condivide sempre il bus
del controller del display (aggiunto tramite `spi_bus_add_device()`) con il proprio pin CS.
Iniettando la callback `read_reg12_fn` la logica di gestione del bus resta nel codice a livello
di scheda (dove si trova l'handle del dispositivo SPI) e il driver rimane completamente
indipendente dal bus fisico.

### Consumo del touch per il risveglio

`touch_read_cb()` chiama `activity_process_event()` sul fronte di salita di ogni pressione.
Quando il gestore di attività segnala che il display era in sleep, il touch viene
contrassegnato come `touch_consumed_for_wakeup = true` e soppresso dalla coda di eventi di
LVGL per l'intero ciclo di pressione. Questo evita un'azione accidentale dell'interfaccia
quando l'utente tocca lo schermo solo per risvegliarlo dallo stato di timeout dello schermo.

### Build guard `ESP3D_TOUCH_FEATURE`

Tutto il codice relativo al touch in `board_init.c` è racchiuso in `#if (ESP3D_TOUCH_FEATURE)`.
Le schede senza touchscreen (`dlc32_max_lcd`, `fysetc_wifi_pro`) vengono compilate
correttamente senza includere header dei driver touch né registrazioni di ISR GPIO.

---

## Dipendenze

| Dipendenza | Ruolo |
|-----------|------|
| `driver/i2c` (ESP-IDF) | Transazioni I2C per FT5x06, FT6336U, GT911 |
| `driver/spi_master` (ESP-IDF) | Gestione del dispositivo sul bus SPI per XPT2046 (livello scheda) |
| `driver/gpio` (ESP-IDF) | Configurazione dei pin RST, INT, IRQ e installazione degli ISR |
| `freertos/task.h` | `vTaskDelay()` per il timing del reset nei driver I2C |
| `esp3d_log` | Macro di diagnostica `esp3d_log()` / `esp3d_log_e()` |
| [bsp_bus_drivers](bsp_bus_drivers.md) | `bus_i2c_init()` inizializza il bus I2C condiviso prima di configurare qualsiasi driver touch I2C |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Utilizza i driver tramite `init_touch_controller()` e `touch_read_cb()` |

---

## Documentazione correlata

- [Inizializzazione della scheda BSP](bsp_bsp_board_initialization.md) — come `board_init()` chiama
  `init_touch_controller()` e collega `touch_read_cb()` a LVGL
- [Driver del bus BSP](bsp_bus_drivers.md) — `bus_i2c_init()` deve essere chiamato prima di
  qualsiasi driver touch I2C
- [Driver SPI per display BSP](bsp_display_drivers_spi.md) — XPT2046 condivide il bus SPI
  inizializzato dal driver del display; `spi_bus_add_device()` lo collega come secondo dispositivo
- [Eventi di controllo BSP](bsp_bsp_control_events.md) — tipi di eventi di controllo per scheda,
  registrati in `board_init()` insieme alla configurazione del touch
- [Architettura dei driver del display](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — risoluzione
  fisica vs. logica, matematica della rotazione e architettura dei pannelli SPI/RGB
