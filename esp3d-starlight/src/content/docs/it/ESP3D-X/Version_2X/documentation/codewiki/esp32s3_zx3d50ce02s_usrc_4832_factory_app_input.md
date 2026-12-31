---
title: "esp32s3_zx3d50ce02s_usrc_4832 Factory App — Sottosistema di input"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832 Factory App — Sottosistema di input

Il **sottosistema di input** dell'applicazione factory `esp32s3_zx3d50ce02s_usrc_4832` raccoglie tutti i driver dei dispositivi dell'interfaccia con l'utente usati durante il collaudo in produzione e il recupero in campo: tre pulsanti GPIO fisici, un encoder rotativo a quadratura, un controller touch capacitivo FT5x06 e un buzzer bit-banged per il feedback uditivo. Ogni driver è volutamente minimale: nessuna coda RTOS, nessuna interruzione, nessuna allocazione dinamica, così che l'app factory resti deterministica e facile da analizzare.

---

## Indice

1. [Contesto del modulo](#1-contesto-del-modulo)
2. [Panoramica dell'architettura](#2-panoramica-dellarchitettura)
3. [Riferimento dei componenti](#3-riferimento-dei-componenti)
   - 3.1 [Pulsanti (`buttons.c`)](#31-pulsanti-buttonsc)
   - 3.2 [Encoder rotativo (`encoder.c`)](#32-encoder-rotativo-encoderc)
   - 3.3 [Touchscreen (`touch.c` / `touch.h`)](#33-touchscreen-touchc--touchh)
   - 3.4 [Buzzer (`buzzer.c`)](#34-buzzer-buzzerc)
4. [Configurazione hardware](#4-configurazione-hardware)
5. [Diagrammi di flusso dei dati e di interazione](#5-flusso-dei-dati-e-diagrammi-di-interazione)
6. [Flussi di processo](#6-flussi-del-processo)
7. [Vincoli di progettazione e invarianti](#7-vincoli-di-progettazione-e-invarianti)
8. [Pattern tra schede](#8-pattern-trasversale-tra-le-schede)
9. [Moduli correlati](#9-moduli-correlati)

---

## 1. Contesto del modulo

Questo modulo è un componente di [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md), l'applicazione autonoma di produzione/recupero flashata sulla scheda ESP32-S3 ZX3D50CE02S-USRC-4832 prima del firmware della pulsantiera principale.

```
esp32s3_zx3d50ce02s_usrc_4832_factory_app
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_main     ← orchestration
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_display  ← gfx + ST7796 I80
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_input    ◄ THIS MODULE
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage  ← SD card
└── esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools    ← flash helpers
```

Il loop principale dell'applicazione (vedi [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)) esegue il polling di ogni sorgente di input; questo modulo fornisce le quattro API di polling che chiama.

---

## 2. Panoramica dell'architettura

```mermaid
graph TD
    subgraph Factory_App_Input["Factory App - Sottosistema di input"]
        direction TB
        BTN["buttons.c\nPolling GPIO + debounce"]
        ENC["encoder.c\nQuadratura PCNT"]
        TCH["touch.c\nFT5x06 su I2C"]
        BUZ["buzzer.c\nOnda quadra bit-bang"]
    end

    subgraph ESP_IDF["Driver ESP-IDF"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c\n(componente condiviso)"]
        FT5["touch_ft5x06\n(componente condiviso)"]
        ROM["esp_rom_sys\n(delay)"]
    end

    subgraph Hardware["Hardware fisico"]
        HW_BTN["3x Push Buttons\n(active-LOW)"]
        HW_ENC["Rotary Encoder\n(quadrature A/B)"]
        HW_TCH["FT5x06 Touch IC\n(I2C)"]
        HW_BUZ["Buzzer\n(passive)"]
    end

    subgraph Config["hw_config.h"]
        PINS["Pin assignments\nBUTTON_n_PIN\nENCODER_A/B_PIN\nTOUCH_*\nBUZZER_PIN"]
    end

    MAIN["main.c\n(factory app loop)"]

    Config --> BTN & ENC & TCH & BUZ

    BTN  --> GPIO --> HW_BTN
    ENC  --> PCNT --> HW_ENC
    TCH  --> I2C  --> FT5 --> HW_TCH
    BUZ  --> GPIO & ROM --> HW_BUZ

    MAIN -->|"buttons_init / button_is_pressed\nbutton_wait_press"| BTN
    MAIN -->|"encoder_init / encoder_read"| ENC
    MAIN -->|"touch_init / touch_read"| TCH
    MAIN -->|"buzzer_init / buzzer_beep_short"| BUZ
```

Tutti i driver condividono lo stesso ciclo di vita in due fasi: **init** una volta all'avvio, poi **poll** dal loop principale. Nessuna callback, nessuna ISR, nessuna coda.

---

## 3. Riferimento dei componenti

### 3.1 Pulsanti (`buttons.c`)

**Scopo:** fornisce l'accesso bloccante e non bloccante a tre pulsanti fisici con debounce software integrato di 50 ms.

#### Tipi

| Identificatore | Descrizione |
|---|---|
| `button_id_t` | Enum: `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` (definito in `buttons.h`) |

#### Funzioni

---

##### `pin_bit` *(helper locale)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Helper interno. Restituisce `1ULL << pin` quando `pin` è un GPIO valido, altrimenti `0`. Evita un avviso di shift negativo a tempo di compilazione che si presenterebbe se `GPIO_NUM_NC` (valore negativo) venisse shiftato direttamente in un'espressione di maschera di bit.

---

##### `buttons_init`

```c
void buttons_init(void)
```

Configura tutti e tre i GPIO dei pulsanti come ingressi con i pull-up interni abilitati. I pin dei pulsanti sono presi da `hw_config.h` (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`).

**Guard:** se tutti e tre i pin risolvono in `GPIO_NUM_NC` (nessun pulsante fisico in questa variante della scheda), la funzione costruisce una maschera a zero e restituisce immediatamente senza toccare il driver GPIO.

**Configurazione GPIO applicata:**

| Campo | Valore |
|---|---|
| Modalità | `GPIO_MODE_INPUT` |
| Pull-up | `GPIO_PULLUP_ENABLE` |
| Pull-down | `GPIO_PULLDOWN_DISABLE` |
| Interruzione | `GPIO_INTR_DISABLE` |

---

##### `button_is_pressed`

```c
bool button_is_pressed(button_id_t btn)
```

Restituisce `true` se il pulsante specificato è attualmente premuto (logica active-LOW — un livello `0` significa premuto). Restituisce immediatamente `false` se l'ID del pulsante è fuori intervallo o il pin non è valido (`GPIO_NUM_NC`).

---

##### `button_wait_press`

```c
button_id_t button_wait_press(uint32_t timeout_ms)
```

Polling bloccante. Scansiona tutti i pulsanti in un ciclo di 20 ms finché non viene rilevata una pressione o non sono trascorsi `timeout_ms` millisecondi. Passare `0` come `timeout_ms` attende all'infinito.

**Sequenza di debounce:**
1. Rileva il fronte di discesa (livello GPIO → 0).
2. Attende 50 ms (`DEBOUNCE_MS`).
3. Conferma che il pulsante sia ancora premuto.
4. Attende il rilascio (livello → 1).
5. Attende altri 50 ms di debounce dopo il rilascio.
6. Restituisce il `button_id_t`.

Restituisce `BTN_NONE` in caso di timeout.

---

#### Macchina a stati dei pulsanti

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Detected : Livello GPIO = 0
    Detected --> Debounce_Wait : attendi 50 ms
    Debounce_Wait --> Confirmed : sempre premuto
    Debounce_Wait --> Idle : rilasciato (glitch)
    Confirmed --> Wait_Release : registra pulsante
    Wait_Release --> Release_Debounce : Livello GPIO = 1
    Release_Debounce --> Return_ID : attendi 50 ms
    Return_ID --> [*]
    Idle --> Timeout : tempo trascorso >= timeout_ms E timeout_ms != 0
    Timeout --> [*] : ritorna BTN_NONE
```

---

### 3.2 Encoder rotativo (`encoder.c`)

**Scopo:** decodifica un encoder rotativo a quadratura utilizzando la periferica hardware Pulse Counter (PCNT) dell'ESP32-S3. Restituisce il numero di scatti di detente dall'ultima chiamata; non vengono utilizzate né code né interrupt.

#### Costanti

| Macro | Valore | Descrizione |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Bordi PCNT grezzi per ogni detente fisica. Regola se la rotazione risulta troppo sensibile o troppo lenta. |

#### Funzioni

---

##### `encoder_init`

```c
esp_err_t encoder_init(void)
```

Configura due canali PCNT per la decodifica completa a quadratura (`ENCODER_A_PIN`, `ENCODER_B_PIN` da `hw_config.h`).

**Protezione:** restituisce immediatamente `ESP_OK` se uno dei pin è `GPIO_NUM_NC`. In tal caso `encoder_read()` restituirà in sicurezza `0`.

**Configurazione applicata:**

| Impostazione | Valore |
|---|---|
| Limite superiore PCNT | `+1000` |
| Limite inferiore PCNT | `-1000` |
| Filtro glitch | `max_glitch_ns = 1000` (corrisponde al firmware principale) |
| Pull-up | Pull-up interni su entrambi i pin A e B |
| Bordo del canale A | ENCODER_A_PIN: `DECREASE` alla salita, `INCREASE` alla discesa |
| Livello del canale A | ENCODER_B_PIN: HIGH → KEEP, LOW → INVERSE |
| Bordo del canale B | ENCODER_B_PIN: `INCREASE` alla salita, `DECREASE` alla discesa |
| Livello del canale B | ENCODER_A_PIN: HIGH → KEEP, LOW → INVERSE |

---

##### `encoder_read`

```c
int encoder_read(void)
```

Legge il conteggio accumulato di PCNT, lo converte in scatti di detente (`count / PULSES_PER_DETENT`), azzera il contatore e restituisce il numero di scatti. Restituisce `0` se l'encoder non è inizializzato o se non è stato completato un detente intero dall'ultima chiamata.

**Nota:** il contatore viene azzerato dopo ogni lettura. Gli impulsi residui (meno di un detente intero) vengono scartati. Questo evita derive di accumulo a scapito di una precisione inferiore al detente, cosa accettabile per la navigazione del menu di fabbrica.

Valore restituito: positivo = in senso orario, negativo = in senso antiorario (il segno dipende dal cablaggio fisico; inverti `PCNT_CHANNEL_EDGE_ACTION_INCREASE` / `DECREASE` se il senso è invertito).

---

#### Cablaggio del canale PCNT

```mermaid
graph LR
    subgraph Channel_A["Canale A"]
        A_EDGE["Fronte: ENCODER_A_PIN\nSalita=DECREASE / Discesa=INCREASE"]
        B_LEVEL["Livello: ENCODER_B_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    subgraph Channel_B["Canale B"]
        B_EDGE["Fronte: ENCODER_B_PIN\nSalita=INCREASE / Discesa=DECREASE"]
        A_LEVEL["Livello: ENCODER_A_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    A_EDGE --> PCNT_UNIT["Contatore PCNT\nLimiti: -1000..+1000\nFiltro glitch: 1000 ns"]
    B_LEVEL --> PCNT_UNIT
    B_EDGE --> PCNT_UNIT
    A_LEVEL --> PCNT_UNIT
    PCNT_UNIT --> encoder_read["encoder_read()\ncount / 4 = scatti"]
```

---

### 3.3 Touchscreen (`touch.c` / `touch.h`)

**Scopo:** Wrapper leggero del componente driver hardware condiviso `touch_ft5x06`. Inizializza il circuito integrato touch capacitivo FT5x06 tramite I2C e restituisce le coordinate del touch già riscalate in pixel dello schermo.

#### Tipi

```c
/* touch.h */
typedef struct {
    bool    pressed;   /* true if a finger is detected */
    int16_t x;         /* screen X pixel [0 .. SCREEN_WIDTH-1], or -1 if not pressed */
    int16_t y;         /* screen Y pixel [0 .. SCREEN_HEIGHT-1], or -1 if not pressed */
} touch_point_t;
```

#### Funzioni

---

##### `touch_init`

```c
void touch_init(void)
```

Inizializza il bus I2C (`bus_i2c_init`) e configura il controller FT5x06 (`touch_ft5x06_configure`) usando le costanti di compilazione di `hw_config.h`.

**Scelte di progettazione chiave (documentate nell'intestazione del file):**

- **`x_max` / `y_max` fissi:** Il rilevamento automatico è disabilitato intenzionalmente. Su un'altra scheda (esp32s3_hmi43v3) il FT5x06 segnalava valori di rilevamento automatico non attendibili; si usano in modo preventivo i valori fissi di `hw_config.h` per evitare di ripetere quel bug.
- **Nessun reset indipendente del touch:** `TOUCH_RST_PIN` è `GPIO_NUM_NC`. Il circuito integrato touch condivide la linea di reset fisica del display (`TFT_RST_PIN`). Il driver del display (`st7796_i80_init()`, chiamato prima di `touch_init()` in `main.c`) genera già un impulso di reset, che porta il FT5x06 fuori dal reset come effetto collaterale. `touch_init()` deve quindi essere chiamato **dopo** l'inizializzazione del display.
- In caso di errore di inizializzazione, `s_initialized` resta `false` e le successive chiamate a `touch_read()` restituiscono un valore sicuro "non premuto" senza causare un crash.

**Campi di configurazione del FT5x06 applicati:**

| Campo | Origine in `hw_config.h` |
|---|---|
| `i2c_addr` | `TOUCH_I2C_ADDR_LIST` |
| `i2c_port` | `TOUCH_I2C_PORT_IDX` |
| `i2c_clk_speed` | `TOUCH_I2C_FREQ_HZ` |
| `rst_pin` | `TOUCH_RST_PIN` (`GPIO_NUM_NC`) |
| `int_pin` | `TOUCH_IRQ_PIN` |
| `swap_xy` | `TOUCH_SWAP_XY_FLAG` |
| `invert_x` | `TOUCH_MIRROR_X_FLAG` |
| `invert_y` | `TOUCH_MIRROR_Y_FLAG` |
| `x_max` | `TOUCH_X_MAX` (fisso, non rilevato automaticamente) |
| `y_max` | `TOUCH_Y_MAX` (fisso, non rilevato automaticamente) |

---

##### `touch_read`

```c
touch_point_t touch_read(void)
```

Chiama `touch_ft5x06_read()` e converte le coordinate grezze del controller in pixel dello schermo:

```
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

Restituisce `{ .pressed = false, .x = -1, .y = -1 }` se il driver non è inizializzato o non viene rilevato alcun dito.

---

#### Pipeline delle coordinate del touch

```mermaid
flowchart LR
    HW["IC FT5x06\n(dati I2C grezzi)"]
    DRV["touch_ft5x06_read()\ndriver hardware condiviso"]
    SCALE["Ridimensionamento delle coordinate\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    APP["touch_point_t\n{pressed, x, y}\nin pixel dello schermo"]

    HW -->|"I2C polling"| DRV --> SCALE --> APP
```

---

### 3.4 Buzzer (`buzzer.c`)

**Scopo:** Fornisce un breve bip di conferma uditiva (40 ms a ~2700 Hz) usando il bit-banging software su un GPIO. Non è richiesta alcuna periferica PWM o LEDC.

#### Costanti

| Macro | Valore | Descrizione |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700` | Frequenza di commutazione dell'onda quadra in Hz |
| `BEEP_DURATION_MS` | `40` | Durata totale del beep in millisecondi |

#### Funzioni

---

##### `pin_bit` *(helper locale)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Lo stesso helper di guardia presente in `buttons.c`. Restituisce una maschera di bit GPIO valida oppure `0` per `GPIO_NUM_NC`. Impedisce un avviso di shift negativo in fase di compilazione durante la costruzione di `gpio_config.pin_bit_mask`.

---

##### `buzzer_init`

```c
void buzzer_init(void)
```

Configura `BUZZER_PIN` come uscita push-pull e la porta a LOW. Se `BUZZER_PIN` è `GPIO_NUM_NC` (nessun buzzer in questa variante della scheda), esce immediatamente.

---

##### `buzzer_beep_short`

```c
void buzzer_beep_short(void)
```

Produce un singolo beep breve commutando il GPIO alla frequenza di destinazione tramite attese attive (`esp_rom_delay_us`).

**Calcolo dei tempi:**

```
half_period_us = 1 000 000 / (2 x 2700) = ~185 us
cycles         = (2700 x 40) / 1000     = 108 full square-wave cycles
```

La funzione blocca il task che la chiama per circa 40 ms. Questo è intenzionale nel contesto di fabbrica — il loop principale non è critico rispetto al tempo e il feedback uditivo deve essere sincrono con le azioni dell'utente (conferma del pulsante, selezione del menu). Questa funzione **non** deve essere chiamata dal contesto di una ISR.

---

## 4. Configurazione hardware

Tutte le assegnazioni dei pin e le costanti di taratura di questa scheda sono centralizzate in `hw_config.h` (specifico della scheda). La tabella seguente riassume le costanti logiche utilizzate da questo modulo.

| Costante | Driver | Descrizione |
|---|---|---|
| `BUTTON_1_PIN` | buttons.c | GPIO per il pulsante fisico 1 |
| `BUTTON_2_PIN` | buttons.c | GPIO per il pulsante fisico 2 |
| `BUTTON_3_PIN` | buttons.c | GPIO per il pulsante fisico 3 |
| `ENCODER_A_PIN` | encoder.c | GPIO del canale di quadratura PCNT A |
| `ENCODER_B_PIN` | encoder.c | GPIO del canale di quadratura PCNT B |
| `TOUCH_I2C_PORT_IDX` | touch.c | Numero della porta periferica I2C |
| `TOUCH_I2C_SDA_PIN` | touch.c | GPIO SDA I2C |
| `TOUCH_I2C_SCL_PIN` | touch.c | GPIO SCL I2C |
| `TOUCH_I2C_FREQ_HZ` | touch.c | Velocità del clock I2C |
| `TOUCH_I2C_ADDR_LIST` | touch.c | Indirizzo/i I2C FT5x06 |
| `TOUCH_IRQ_PIN` | touch.c | GPIO dell'interruzione touch (opzionale, polling non utilizzato) |
| `TOUCH_RST_PIN` | touch.c | `GPIO_NUM_NC` — condiviso con `TFT_RST_PIN` |
| `TOUCH_SWAP_XY_FLAG` | touch.c | Flag di scambio degli assi |
| `TOUCH_MIRROR_X_FLAG` | touch.c | Flag di specularizzazione dell'asse X |
| `TOUCH_MIRROR_Y_FLAG` | touch.c | Flag di specularizzazione dell'asse Y |
| `TOUCH_X_MAX` | touch.c | Scala completa X raw fissa (non rilevata automaticamente) |
| `TOUCH_Y_MAX` | touch.c | Scala completa Y raw fissa (non rilevata automaticamente) |
| `SCREEN_WIDTH` | touch.c | Larghezza in pixel del display di destinazione |
| `SCREEN_HEIGHT` | touch.c | Altezza in pixel del display di destinazione |
| `BUZZER_PIN` | buzzer.c | GPIO che pilota il buzzer passivo |

Qualsiasi pin definito come `GPIO_NUM_NC` fa sì che il driver corrispondente ometta silenziosamente l'inizializzazione. Questo rende gli stessi file sorgente compilabili e funzionanti su varianti della scheda che possono omettere determinate periferiche.

---

## 5. Flusso dei dati e diagrammi di interazione

### 5.1 Grafo delle dipendenze dei moduli

```mermaid
graph TD
    subgraph This_Module["Sottosistema di input (questo modulo)"]
        BTN["buttons.c"]
        ENC["encoder.c"]
        TCH["touch.c / touch.h"]
        BUZ["buzzer.c"]
    end

    subgraph Shared_HW["Driver hardware condivisi"]
        FT5X06["touch_ft5x06\nhardware/common/drivers/touch_ft5x06/"]
        BUS_I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
    end

    subgraph ESPIDF["ESP-IDF"]
        GPIO_DRV["driver/gpio"]
        PCNT_DRV["driver/pulse_cnt"]
        ROM_DRV["esp_rom_sys"]
    end

    HW_CONFIG["hw_config.h\n(board pin map)"]
    MAIN_APP["Factory App Main\n(factory_app_main)"]

    HW_CONFIG --> BTN & ENC & TCH & BUZ

    BTN --> GPIO_DRV
    ENC --> PCNT_DRV
    TCH --> BUS_I2C --> FT5X06
    BUZ --> GPIO_DRV
    BUZ --> ROM_DRV

    MAIN_APP --> BTN & ENC & TCH & BUZ
```

### 5.2 Sequenza di inizializzazione

Il driver del display deve essere eseguito prima di `touch_init()` perché il FT5x06 condivide la linea di reset del TFT.

```mermaid
sequenceDiagram
    participant main  as main.c (app_main)
    participant disp  as gfx / driver del display
    participant btn   as buttons.c
    participant enc   as encoder.c
    participant tch   as touch.c
    participant buz   as buzzer.c
    participant idf   as driver ESP-IDF

    Note over main: Accensione della scheda / app_main()

    main ->> disp: st7796_i80_init()
    Note over disp: L'impulso di reset del display fa uscire FT5x06 dal reset

    main ->> btn: buttons_init()
    btn  ->> idf: gpio_config(BTN_1..3, INPUT + PULLUP)

    main ->> enc: encoder_init()
    enc  ->> idf: pcnt_new_unit() + 2x pcnt_new_channel()
    enc  ->> idf: pcnt_unit_start()

    main ->> tch: touch_init()
    tch  ->> idf: bus_i2c_init(port, SDA, SCL)
    tch  ->> idf: touch_ft5x06_configure(config)

    main ->> buz: buzzer_init()
    buz  ->> idf: gpio_config(BUZZER_PIN, OUTPUT)

    Note over main: Tutti gli ingressi pronti, si entra nel ciclo del menu di fabbrica
```

### 5.3 Ciclo di polling in runtime

```mermaid
sequenceDiagram
    participant poll as Main Loop (~20 ms)
    participant btn  as button_is_pressed()
    participant enc  as encoder_read()
    participant tch  as touch_read()
    participant buz  as buzzer_beep_short()

    loop Ogni ~20 ms
        poll  ->> btn: Scansione di BTN_1, BTN_2, BTN_3
        btn  -->> poll: premuto / non premuto

        poll  ->> enc: Ottieni i clic dall'ultima lettura
        enc  -->> poll: int (positivo=CW, negativo=CCW, 0=nessuna modifica)

        poll  ->> tch: Lettura dello stato touch
        tch  -->> poll: touch_point_t {pressed, x, y}

        alt Azione dell'utente confermata (ad esempio selezione del menu)
            poll ->> buz: buzzer_beep_short()
            Note over buz: Blocca per ~40 ms (attesa attiva bit-bang)
        end
    end
```

---

## 6. Flussi del processo

### 6.1 Rilevamento dei pulsanti e debounce (`button_wait_press`)

```mermaid
flowchart TD
    START([Entra in button_wait_press]) --> POLL_LOOP

    POLL_LOOP["Scan BTN_1 to BTN_3\nevery 20 ms"]
    POLL_LOOP --> TIMEOUT_CHK{"elapsed >= timeout_ms\nAND timeout_ms != 0?"}
    TIMEOUT_CHK -->|Sì| RETURN_NONE([Ritorna BTN_NONE])
    TIMEOUT_CHK -->|No| LEVEL_CHK{"GPIO level = 0\n(button pressed)?"}
    LEVEL_CHK -->|No| DELAY["vTaskDelay(20 ms)\nelapsed += 20"]
    DELAY --> POLL_LOOP

    LEVEL_CHK -->|Sì| DEBOUNCE1["vTaskDelay(50 ms)"]
    DEBOUNCE1 --> CONFIRM{"Ancora premuto?"}
    CONFIRM -->|No - glitch| POLL_LOOP
    CONFIRM -->|Sì| WAIT_REL["Effettuare il polling finché GPIO = 1\n(pulsante rilasciato)"]
    WAIT_REL --> DEBOUNCE2["vTaskDelay(50 ms)"]
    DEBOUNCE2 --> RETURN_ID([Restituire button_id_t])
```

### 6.2 Lettura dell'encoder e conversione in click

```mermaid
flowchart TD
    START([encoder_read chiamato]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|No| RET0([Restituisci 0])
    INIT_CHK -->|Sì| GET_COUNT["pcnt_unit_get_count()\ncount = valore PCNT grezzo"]
    GET_COUNT --> DIVIDE["clicks = count / PULSES_PER_DETENT\n(divisione intera, resto scartato)"]
    DIVIDE --> ANY{"clicks != 0?"}
    ANY -->|No| RET0B([Restituisci 0])
    ANY -->|Sì| CLEAR["pcnt_unit_clear_count()\n(evita la deriva di accumulo)"]
    CLEAR --> RETCLICKS([Clic di ritorno])
```

### 6.3 Lettura del touch e ridimensionamento delle coordinate

```mermaid
flowchart TD
    START([Chiamata di touch_read]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|No| SAFE([Ritorna pressed=false, x=-1, y=-1])
    INIT_CHK -->|Sì| READ["touch_ft5x06_read()\nx, y grezzi, is_pressed"]
    READ --> PRESSED{"is_pressed?"}
    PRESSED -->|No| SAFE2([Ritorna pressed=false, x=-1, y=-1])
    PRESSED -->|Sì| SCALE["x = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> RETPT([Ritorna touch_point_t])
```

---

## 7. Vincoli di progettazione e invarianti

| Vincolo | Dettaglio |
|---|---|
| **Nessuna allocazione dinamica** | Tutto lo stato è contenuto in variabili `static` (`s_pcnt_unit`, `s_initialized`). Nessuna `malloc` in questo modulo. |
| **Nessuna ISR o coda** | I pulsanti e il touch vengono esclusivamente interrogati da chi chiama. L'encoder usa il conteggio PCNT hardware (l'hardware accumula il conteggio); il risultato viene letto con polling, non inviato tramite callback. |
| **Beep bloccante** | `buzzer_beep_short()` usa un busy-wait con `esp_rom_delay_us` e blocca chi chiama per ~40 ms. **Non** deve essere chiamata dal contesto di una ISR. Accettabile nel contesto del menu di fabbrica, dove il loop non è critico rispetto al tempo. |
| **Protezione GPIO_NUM_NC in ogni driver** | Ogni funzione di init verifica la validità del pin a runtime. I pin non validi producono una bit-mask a zero o un `return` anticipato. La build resta valida per le varianti della scheda che omettono qualsiasi periferica. |
| **Reset del touch condiviso con il display** | `TOUCH_RST_PIN = GPIO_NUM_NC`. Il FT5x06 deve essere inizializzato **dopo** che il driver del display ha emesso il suo impulso di reset. Violare questo ordine lascia l'IC del touch in reset e `touch_ft5x06_configure` fallirà. |
| **Scala del touch fissa** | L'auto-rilevamento di `x_max`/`y_max` è disabilitato. Se l'IC segnala un intervallo diverso da quello specificato in `hw_config.h`, la mappatura delle coordinate sarà errata. Aggiorna manualmente `hw_config.h` se l'IC cambia. |
| **Contatore PCNT azzerato a ogni polling** | Gli impulsi inferiori al detent vengono scartati a ogni chiamata di `encoder_read()`. Con intervalli di polling pari o inferiori a 100 ms e 4 impulsi per detent questo è indistinguibile per l'utente. |
| **Graffe su tutte le condizioni** | Secondo le regole del progetto: le macro `FACTORY_LOGD` possono compilare in istruzioni vuote; ogni `if`/`else`/`for`/`while` usa `{}` per restare corretto quando i corpi delle macro scompaiono. |

---

## 8. Pattern trasversale tra le schede

Questo sottosistema di input è un'istanza di un pattern ripetuto in ogni scheda che ha un'applicazione di fabbrica. Le implementazioni sorelle seguono la stessa API pubblica e la stessa struttura dei file, variando solo nei dettagli hardware:

| Scheda | IC touch | Bus del display | Differenza notevole rispetto a questa scheda |
|---|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832` (questa) | FT5x06 (I2C) | Intel 8080 (ST7796) | RST condiviso con il TFT; x/y max fissi |
| [`esp32s3_hmi43v3`](esp32s3_hmi43v3_factory_app_input.md) | FT5x06 (I2C) | Intel 8080 (RM68120) | Pin RST separato |
| [`esp32s3_bzm_tft35_gt911`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Driver touch diverso |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_input.md) | Nessuno | RGB parallelo | Nessun touch nell'app di fabbrica |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_input.md) | XPT2046 (SPI) | SPI (ILI9341) | Touch resistivo con calibrazione |

L'API pubblica (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `touch_point_t`, `buzzer_init`, `buzzer_beep_short`) è identica in tutte le schede, consentendo a `main.c` di compilare invariato per ogni destinazione.

---

## 9. Moduli correlati

| Modulo | Relazione |
|---|---|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Genitore: applicazione di fabbrica completa per questa scheda |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) | Chiamante diretto: esegue il polling di tutte e quattro le API di input dal loop del menu di fabbrica |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Modulo display sorello: deve essere inizializzato per primo — il suo impulso di reset sveglia l'IC touch FT5x06 |
| [`touch_drivers`](touch_drivers.md) | Componente driver `touch_ft5x06` condiviso, usato da `touch.c` |
| [`bus_drivers`](bus_drivers.md) | Componente `bus_i2c` condiviso, usato per inizializzare il bus I2C del FT5x06 |
| [`physical_input`](physical_input.md) | Componenti driver `phy_encoder` e `phy_buttons` condivisi, usati dal layer BSP del firmware principale |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP per il firmware principale su questa scheda; usa lo stesso driver `touch_ft5x06` e lo stesso pattern dell'encoder PCNT |
| [`buzzer`](buzzer.md) | Modulo audio del firmware principale (`esp3d_sound.h`); l'app di fabbrica usa invece questa implementazione standalone bit-bang più semplice |
