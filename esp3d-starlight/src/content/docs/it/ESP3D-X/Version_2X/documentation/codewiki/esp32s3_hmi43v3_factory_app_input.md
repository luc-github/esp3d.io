---
title: "esp32s3_hmi43v3_factory_app_input"
---

# esp32s3_hmi43v3_factory_app_input

## Introduzione

Il modulo `esp32s3_hmi43v3_factory_app_input` fornisce il livello completo di input utente per l'applicazione factory **ESP32-S3 HMI 4.3" V3**. Raggruppa quattro driver di input hardware indipendenti — pulsanti fisici, un encoder rotativo a quadratura, un touchscreen capacitivo e un buzzer di feedback — in un sottosistema coeso basato su polling, utilizzato dal loop principale dell'applicazione factory.

Questo modulo è un sotto-modulo di [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md), il firmware autonomo di diagnostica e provisioning flashato insieme al firmware principale della pulsantiera. Dal punto di vista architetturale è identico ai moduli `_factory_app_input` presenti nelle schede sorelle (ad esempio [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md), [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)): ogni scheda ne porta una propria copia, collegata alle costanti `hw_config.h` specifiche della scheda.

---

## Posizione del modulo nella Factory App

```mermaid
graph TD
    FA["esp32s3_hmi43v3_factory_app"]
    MAIN["esp32s3_hmi43v3_factory_app_main\n(main.c - menu, OTA, SD, istantanee)"]
    DISP["esp32s3_hmi43v3_factory_app_display\n(gfx.c, rm68120.c)"]
    INPUT["esp32s3_hmi43v3_factory_app_input\n▶ buttons.c  encoder.c  touch.c  buzzer.c ◀"]
    STORE["esp32s3_hmi43v3_factory_app_storage\n(sdcard.c)"]
    TOOLS["esp32s3_hmi43v3_factory_app_tools\n(flash_all.py, generate_font.py …)"]

    FA --> MAIN
    FA --> DISP
    FA --> INPUT
    FA --> STORE
    FA --> TOOLS

    MAIN -->|"legge pulsanti / encoder / touch\nattiva buzzer_beep_short()"| INPUT

    style INPUT fill:#d0e8ff,stroke:#3070b0,stroke-width:2px
```

Il modulo non ha **nessuna dipendenza interna da altri sotto-modelli dell'app factory**. È utilizzato in modo unidirezionale da `main.c` nel sotto-modello [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md).

---

## File sorgente

| File | Ruolo |
|---|---|
| `boards/esp32s3_hmi43v3/Factory/main/buttons.c` | Driver dei pulsanti fisici (fino a 3 pulsanti, GPIO, debounce) |
| `boards/esp32s3_hmi43v3/Factory/main/encoder.c` | Driver dell'encoder rotativo quadraturale (ESP-IDF PCNT) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.c` | Driver touch capacitivo (FT5x06, I2C, scalatura delle coordinate) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.h` | API pubblica e tipo `touch_point_t` |
| `boards/esp32s3_hmi43v3/Factory/main/buzzer.c` | Buzzer a onda quadra bit-banged (solo feedback tattile) |

---

## Architettura

### Architettura dei componenti

```mermaid
graph TB
    subgraph INPUT_MODULE["esp32s3_hmi43v3_factory_app_input"]
        BUTTONS["buttons.c\nPolling GPIO + debounce\nBTN_1 / BTN_2 / BTN_3"]
        ENCODER["encoder.c\nDecodificatore a quadratura PCNT\nscatti dall'ultima lettura"]
        TOUCH["touch.c / touch.h\nFT5x06 via I2C\ncoordinate in pixel dello schermo"]
        BUZZER["buzzer.c\nOnda quadra in bit-bang\nbeep 2700 Hz / 40 ms"]
    end

    subgraph ESPIDF["Driver ESP-IDF"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c (componente condiviso)"]
    end

    subgraph SHARED_HW["Driver hardware condivisi"]
        FT5["touch_ft5x06\n(hardware/common/drivers)"]
    end

    subgraph CONFIG["Configurazione della scheda"]
        HWCFG["hw_config.h\nBUTTON_n_PIN, ENCODER_A/B_PIN\nBUZZER_PIN, TOUCH_* costanti"]
    end

    BUTTONS -->|"gpio_config / gpio_get_level"| GPIO
    ENCODER -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    BUZZER  -->|"gpio_set_level / esp_rom_delay_us"| GPIO
    TOUCH   -->|"bus_i2c_init"| I2C
    TOUCH   -->|"touch_ft5x06_configure / read"| FT5

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER
```

### Mappatura hardware-driver

```mermaid
graph LR
    HW1["Pulsanti fisici da 1 a 3\n(GPIO attivo-basso)"]
    HW2["Encoder rotativo\n(quadratura A+B)"]
    HW3["IC touch FT5x06\n(I2C)"]
    HW4["Buzzer piezo\n(GPIO)"]

    DRV1["buttons.c"]
    DRV2["encoder.c"]
    DRV3["touch.c"]
    DRV4["buzzer.c"]

    HW1 -->|"BUTTON_n_PIN"| DRV1
    HW2 -->|"ENCODER_A/B_PIN"| DRV2
    HW3 -->|"TOUCH_I2C_* / TOUCH_RST_PIN"| DRV3
    HW4 -->|"BUZZER_PIN"| DRV4

    DRV1 --> MAIN["main.c\n(loop app di serie)"]
    DRV2 --> MAIN
    DRV3 --> MAIN
    DRV4 --> MAIN
```

---

## Dettagli dei componenti

### buttons.c — driver del pulsante fisico

Fornisce un polling con debounce fino a tre pulsanti fisici (BTN_1, BTN_2, BTN_3). Tutti i pulsanti sono configurati come ingressi GPIO **attivi a livello basso** con pull-up interni.

#### Scelte di design principali

| Scelta | Dettaglio |
|---|---|
| **Polling, non basato su interrupt** | Semplifica l'app di fabbrica: nessuna coda, nessuna ISR |
| **Protezione `GPIO_NUM_NC` tramite `pin_bit()`** | Le schede che non hanno un dato pulsante definiscono il suo pin come `GPIO_NUM_NC`; la bitmask calcolata scende a zero e `gpio_config()` viene saltata completamente |
| **Debounce di 50 ms** | La pressione è confermata dopo un nuovo controllo di 50 ms; anche il rilascio attende 50 ms prima di tornare |
| **`button_wait_press()` blocca** | Intenzionale — il menu di fabbrica è sequenziale, non concorrente |

#### Funzioni

| Funzione | Firma | Descrizione |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configura i GPIO per tutti i pin validi dei pulsanti come ingressi con pull-up. Nessuna operazione se tutti i pin sono `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Restituisce `true` se il GPIO del pulsante legge LOW. Protegge da ID `btn` non validi e pin `GPIO_NUM_NC`. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Blocca finché un pulsante non viene premuto e rilasciato, oppure fino alla scadenza del timeout. Passa `0` per un'attesa infinita. Restituisce `BTN_NONE` in caso di timeout. |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | Restituisce `(1ULL << pin)` per numeri GPIO validi, `0ULL` per `GPIO_NUM_NC`, evitando avvisi di shift negativo a tempo di compilazione. |

#### Flusso di attesa della pressione del pulsante

```mermaid
flowchart TD
    A([button_wait_press chiamata]) --> B{timeout_ms == 0\noppure elapsed < timeout?}
    B -- No --> Z([return BTN_NONE])
    B -- Sì --> C{Un tasto è LOW?}
    C -- No --> D[attendi 20 ms\nelapsed += 20]
    D --> B
    C -- Sì --> E[attendi 50 ms di debounce]
    E --> F{È ancora LOW?}
    F -- No --> D
    F -- Sì --> G[attendi il rilascio del pulsante\n20 ms di polling]
    G --> H[attendi 50 ms per il debounce del rilascio]
    H --> I([return button_id_t])
```

---

### encoder.c — Driver encoder rotativo

Implementa un **decodificatore di quadratura hardware** utilizzando la periferica PCNT (Pulse Counter) dell'ESP32-S3. Il contatore accumula i conteggi grezzi dei fronti; `encoder_read()` li converte in **scatti con segno** e azzera il contatore.

#### Scelte di progettazione principali

| Scelta | Dettaglio |
|---|---|
| **PCNT, non GPIO-IRQ** | Conta i fronti di quadratura in hardware; carico CPU nullo durante la rotazione |
| **4 impulsi per scatto** | Tipico per encoder a 100 scatti; regola `PULSES_PER_DETENT` se i passi sembrano errati |
| **Limiti di conteggio ±1000** | Impedisce l'overflow del contatore tra un intervallo di polling e l'altro |
| **Filtro glitch da 1000 ns** | Corrisponde all'impostazione BSP del firmware principale; sopprime il rimbalzo dei contatti |
| **Pull-up interni** | Nessuna resistenza di pull-up esterna su questa scheda |
| **Polling, nessuna callback** | `encoder_read()` chiamata dal loop principale; gli impulsi residui sotto lo scatto vengono scartati |
| **Protezione `GPIO_NUM_NC`** | Se uno dei pin dell'encoder non è valido, `s_initialized` resta `false` e `encoder_read()` restituisce sempre 0 |

#### Funzioni

| Funzione | Firma | Descrizione |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Crea l'unità PCNT con due canali di quadratura (A-edge-on-B, B-edge-on-A). Restituisce `ESP_OK` senza configurare PCNT se i pin dell'encoder sono `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Restituisce il numero di scatti con segno dalla chiamata precedente (positivo = in senso orario, negativo = in senso antiorario). Azzera il contatore a ogni lettura diversa da zero. Restituisce 0 se non inizializzato. |

#### Matrice di decodifica della quadratura PCNT

```mermaid
graph LR
    subgraph "Channel A (spigolo=A, livello=B)"
        A_UP["Spigolo di salita su A"] -->|"B=LOW: AUMENTA\nB=HIGH: DIMINUISCE"| CA["Conteggio PCNT"]
        A_DN["Spigolo di discesa su A"] -->|"B=LOW: DIMINUISCE\nB=HIGH: AUMENTA"| CA
    end
    subgraph "Channel B (spigolo=B, livello=A)"
        B_UP["Spigolo di salita su B"] -->|"A=LOW: AUMENTA\nA=HIGH: DIMINUISCE"| CB["Conteggio PCNT"]
        B_DN["Spigolo di discesa su B"] -->|"A=LOW: DIMINUISCE\nA=HIGH: AUMENTA"| CB
    end
    CA & CB --> TOT["Conteggio accumulato\n(azzerato alla lettura)"]
    TOT -->|"dividi per PULSES_PER_DETENT (4)"| CLICKS["scatti con segno"]
```

---

### touch.c / touch.h — Driver touch capacitivo

Un wrapper leggero sul componente driver hardware condiviso [`touch_ft5x06`](touch_drivers.md). Gestisce l'inizializzazione del bus I2C (idempotente: sicura anche se `main.c` ha già avviato il bus per l'espansore I/O TCA9554), configura il controller touch FT5x06 con la geometria specifica della scheda e riscala le coordinate touch grezze nello spazio dei pixel dello schermo.

#### Scelte di progettazione principali

| Decisione | Dettaglio |
|---|---|
| **`x_max` / `y_max` fissi** | Il rilevamento automatico del FT5x06 restituisce valori errati su questa scheda; si usano invece `TOUCH_X_MAX` / `TOUCH_Y_MAX` di `hw_config.h` |
| **Ridimensionamento delle coordinate** | `raw_x * SCREEN_WIDTH / x_max`: stessa formula usata dai wrapper touch di tutte le altre schede |
| **`bus_i2c_init` idempotente** | Restituisce `ESP_OK` se la porta I2C è già installata; nessun crash da doppia inizializzazione |
| **Solo polling** | Nessuna gestione del pin di interrupt; `touch_read()` viene chiamato dal loop principale |
| **TAG `[[maybe_unused]]`** | Tag del log soppresso nelle build di release, in cui `FACTORY_LOGD` non produce alcun codice |

#### Tipi di dati

```c
typedef struct {
    bool    pressed;   // true if the screen is currently being touched
    int16_t x;         // screen X coordinate in pixels, -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, -1 if not pressed
} touch_point_t;
```

#### Funzioni

| Funzione | Firma | Descrizione |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Inizializza il bus I2C (idempotente) e configura il FT5x06 con la geometria specifica della scheda. Imposta il flag interno `s_initialized` in caso di successo. |
| `touch_read` | `touch_point_t touch_read(void)` | Interroga il FT5x06 e restituisce coordinate scalate in pixel dello schermo. Restituisce `{false, -1, -1}` quando non viene premuto o non è inizializzato. |

#### Pipeline delle coordinate touch

```mermaid
flowchart LR
    HW["FT5x06 IC\nX e Y grezzi\n(da 0 a TOUCH_X/Y_MAX)"] -->|Polling I2C| DRV["touch_ft5x06_read()"]
    DRV -->|data.x / data.y| SCALE["Ridimensionamento\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> PT["touch_point_t\n{ pressed, x, y }"]
    PT --> MAIN["main.c\ntouch_hint_hit_test()"]
```

---

### buzzer.c — Driver del buzzer di feedback

Un generatore minimale di **onda quadra in bit-bang** che produce un breve bip di feedback tattile. Non vengono usati hardware PWM né timer LEDC — il GPIO viene commutato in un ciclo stretto usando `esp_rom_delay_us()`.

#### Scelte di progettazione principali

| Scelta | Dettaglio |
|---|---|
| **Bit-bang, non LEDC** | L'app factory non è sensibile alle prestazioni; evita conflitti dei timer LEDC con il firmware principale |
| **2700 Hz / 40 ms** | Udibile, breve e distinto — stessa frequenza/durata del `beep_short()` del bootloader in `hooks.c` |
| **Protezione `GPIO_NUM_NC`** | Le schede senza buzzer definiscono `BUZZER_PIN` come `GPIO_NUM_NC`; sia la funzione di init sia quella del beep restituiscono immediatamente |
| **Helper `pin_bit()`** | Stesso pattern di `buttons.c` — evita avvisi di shift negativo a tempo di compilazione su valori di pin non validi |

#### Funzioni

| Funzione | Firma | Descrizione |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configura `BUZZER_PIN` come output GPIO, inizializzato a LOW. Nessuna operazione se il pin è `GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Genera un'onda quadra a 2700 Hz per 40 ms (108 cicli). Blocca il chiamante per circa 40 ms. Nessuna operazione se il pin è `GPIO_NUM_NC`. |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | Helper sicuro per la bitmask GPIO — identico a quello in `buttons.c`. |

#### Dettaglio dei tempi del beep

```
BEEP_FREQ_HZ    = 2700
BEEP_DURATION   = 40 ms
cycles          = 2700 x 40 / 1000  = 108 square-wave cycles
half_period_us  = 1 000 000 / (2 x 2700)  = 185 us (approx)

Per cycle:   GPIO HIGH  ->  delay 185 us  ->  GPIO LOW  ->  delay 185 us
Total time:  108 x 370 us  =  40 ms  (blocks the calling task)
```

---

## Grafico delle dipendenze

```mermaid
graph TD
    subgraph input ["esp32s3_hmi43v3_factory_app_input"]
        B[buttons.c]
        E[encoder.c]
        T[touch.c]
        BZ[buzzer.c]
    end

    subgraph board ["Specifico della scheda"]
        HW["hw_config.h\nAssegnazioni dei pin e geometria del display"]
        FLH["factory_log.h\nMacro FACTORY_LOGD"]
    end

    subgraph idf ["ESP-IDF"]
        GPIO["driver/gpio.h"]
        PCNT["driver/pulse_cnt.h"]
        ROM["esp_rom_sys.h\nesp_rom_delay_us"]
        RTOS["freertos/task.h\nvTaskDelay"]
    end

    subgraph shared ["Componenti condivisi"]
        FT5["touch_ft5x06\nhardware/common/drivers/touch_ft5x06"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
    end

    B -->|"gpio_config / gpio_get_level"| GPIO
    B -->|"vTaskDelay (debounce)"| RTOS
    B -->|"BUTTON_n_PIN"| HW

    E -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    E -->|"ENCODER_A/B_PIN"| HW
    E -->|"FACTORY_LOGD"| FLH

    T -->|"bus_i2c_init"| I2C
    T -->|"touch_ft5x06_configure / read"| FT5
    T -->|"costanti TOUCH_*"| HW
    T -->|"FACTORY_LOGD"| FLH

    BZ -->|"gpio_config / gpio_set_level"| GPIO
    BZ -->|"esp_rom_delay_us"| ROM
    BZ -->|"BUZZER_PIN"| HW
```

---

## Sequenza di inizializzazione

Tutti e quattro i driver sono inizializzati una sola volta da `app_main()` in [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) prima che abbia inizio il ciclo del menu:

```mermaid
sequenceDiagram
    participant MAIN as main.c (app_main)
    participant BZ as buzzer.c
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant ESP as ESP-IDF / HW

    MAIN->>BZ: buzzer_init()
    BZ->>ESP: gpio_config(BUZZER_PIN, OUTPUT)

    MAIN->>B: buttons_init()
    B->>B: pin_bit() x3 -> pin_mask
    alt pin_mask != 0
        B->>ESP: gpio_config(pin_mask, INPUT, PULLUP)
    end

    MAIN->>E: encoder_init()
    alt ENCODER_A/B_PIN valido
        E->>ESP: pcnt_new_unit() + canali A+B
        E->>ESP: pcnt_unit_enable / clear / start
    end

    MAIN->>T: touch_init()
    T->>ESP: bus_i2c_init(TOUCH_I2C_PORT_IDX, ...)
    T->>ESP: touch_ft5x06_configure(&config)

    MAIN->>BZ: buzzer_beep_short()
    Note over MAIN,BZ: Bip di conferma all'avvio
```

---

## Ciclo di polling a runtime

All'interno del ciclo del menu dell'app factory, `main.c` esegue il polling di tutti i driver di input e distribuisce le azioni:

```mermaid
sequenceDiagram
    participant MAIN as main.c (ciclo del menu)
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant BZ as buzzer.c

    loop Ogni ~20 ms (determinato dall'intervallo di polling di button_wait_press)
        MAIN->>B: button_wait_press(timeout_ms)
        alt pulsante premuto e con debounce applicato
            B-->>MAIN: button_id_t (BTN_1/2/3)
            MAIN->>BZ: buzzer_beep_short()
            MAIN->>MAIN: dispatch_button(btn)
        else timeout
            B-->>MAIN: BTN_NONE
        end

        MAIN->>E: encoder_read()
        E-->>MAIN: int clicks (positivo CW / negativo CCW / 0)
        alt clicks != 0
            MAIN->>MAIN: menu_move(clicks)
        end

        MAIN->>T: touch_read()
        T-->>MAIN: touch_point_t
        alt pressed
            MAIN->>MAIN: touch_hint_hit_test(pt)
            MAIN->>BZ: buzzer_beep_short()
        end
    end
```

---

## Pattern di protezione `GPIO_NUM_NC`

Tutti e quattro i driver condividono un **pattern di inizializzazione difensivo** che rende il modulo sicuro su schede che non dispongono di determinate periferiche. Si tratta di una convenzione cross-board adottata in tutta la base di codice dell'app factory:

```mermaid
flowchart LR
    subgraph "Tempo di build (hw_config.h)"
        HW["Pin definito come GPIO_NUM_NC\nquando la periferica è assente"]
    end
    subgraph Runtime - inizializzazione driver
        CHECK{"GPIO_IS_VALID_GPIO?\no pin_mask == 0?"}
        SKIP["Ritorno immediato\nnessuna chiamata ESP-IDF"]
        INIT["Configurazione GPIO / PCNT / I2C\nnormalmente"]
    end
    HW --> CHECK
    CHECK -- non valido --> SKIP
    CHECK -- valido --> INIT
```

Ciò garantisce che lo stesso binario factory possa essere compilato per qualsiasi variante di scheda modificando solo `hw_config.h`, senza disperdere protezioni `#ifdef` nel codice dei driver.

---

## Costanti di configurazione (hw_config.h)

Le seguenti costanti di `hw_config.h` governano tutto il comportamento a runtime di questo modulo. **Non sono definite nel modulo di input stesso**:

| Costante | Usata da | Scopo |
|---|---|---|
| `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | buttons.c | Numeri GPIO dei pulsanti fisici |
| `ENCODER_A_PIN`, `ENCODER_B_PIN` | encoder.c | Numeri GPIO dei canali dell'encoder a quadratura |
| `BUZZER_PIN` | buzzer.c | Numero GPIO dell'uscita del buzzer |
| `TOUCH_I2C_ADDR_LIST` | touch.c | Indirizzo/I indirizzi del dispositivo I2C FT5x06 |
| `TOUCH_I2C_PORT_IDX` | touch.c | Numero della porta I2C ESP-IDF |
| `TOUCH_I2C_SDA_PIN`, `TOUCH_I2C_SCL_PIN` | touch.c | Pin GPIO del bus I2C |
| `TOUCH_I2C_FREQ_HZ` | touch.c | Frequenza del clock I2C |
| `TOUCH_RST_PIN`, `TOUCH_IRQ_PIN` | touch.c | Pin di reset e di interrupt del FT5x06 |
| `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG`, `TOUCH_MIRROR_Y_FLAG` | touch.c | Flag di correzione dell'orientamento |
| `TOUCH_X_MAX`, `TOUCH_Y_MAX` | touch.c | Risoluzione touch fissa (sovrascrive il rilevamento automatico del FT5x06) |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT` | touch.c | Risoluzione del display per il ridimensionamento delle coordinate |

---

## Relazione con gli altri moduli di input delle schede

Ogni scheda del BSP che dispone di un'app factory ha il proprio modulo `_factory_app_input`. Condividono la stessa superficie API (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `buzzer_init`, `buzzer_beep_short`) e differiscono solo per il touch IC selezionato e per le assegnazioni dei pin in `hw_config.h`.

| Modulo di input della scheda | Touch IC | Interfaccia del display | Note |
|---|---|---|---|
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Resistivo (personalizzato) | SPI (ILI9341) | Wrapper touch diverso |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | GT911 (I2C) | RGB parallelo | Pannello da 7" |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Pannello da 3,5" |
| **esp32s3_hmi43v3_factory_app_input** *(questo modulo)* | **FT5x06 (I2C)** | **I80 (RM68120)** | **x/y massimi fissi; bus I2C condiviso** |

Per i dettagli sui driver hardware condivisi consulta [`touch_drivers`](touch_drivers.md), [`physical_input`](physical_input.md) e [`buzzer`](buzzer.md) nella documentazione sui driver delle periferiche hardware.
