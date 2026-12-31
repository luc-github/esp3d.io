---
title: "ESP32S3-8048S070C Factory App — Modulo di input"
---

# ESP32S3-8048S070C Factory App — Modulo di input

Il modulo `esp32s3_8048s070c_factory_app_input` gestisce tutti gli input dell'interfaccia umana dell'applicazione factory/recovery della scheda ESP32-S3 8048S070C. Consolida quattro canali di input indipendenti — pulsanti fisici, encoder rotativo, touch capacitivo e feedback del buzzer — in un'unica interfaccia a polling, non bloccante, consumata dal loop principale di recovery.

> **Contesto della scheda:** l'ESP32-S3 8048S070C è una scheda con pannello RGB da 7 pollici 800×480 e touchscreen capacitivo GT911. Su questa specifica variante hardware, `BUTTON_n_PIN`, `ENCODER_A/B_PIN` e `BUZZER_PIN` sono tutti definiti come `GPIO_NUM_NC`: pulsanti, encoder e buzzer sono **electricamente assenti**. Il touch è l'unico input attivo. Tutti i driver includono protezioni `GPIO_NUM_NC`, quindi degradano con eleganza in operazioni nulle (no-op) invece di generare errori, e il codice resta portabile tra le varianti della scheda che integrano effettivamente queste periferiche.

---

## Indice

1. [Struttura del modulo](#1-struttura-del-modulo)
2. [Panoramica dell'architettura](#2-panoramica-dellarchitettura)
3. [Riferimento dei componenti](#3-riferimento-dei-componenti)
   - 3.1 [Pulsanti (`buttons.c`)](#31-pulsanti-buttonsc)
   - 3.2 [Encoder rotativo (`encoder.c`)](#32-encoder-rotativo-encoderc)
   - 3.3 [Touch capacitivo (`touch.c` / `touch.h`)](#33-touch-capacitivo-touchc--touchh)
   - 3.4 [Buzzer (`buzzer.c`)](#34-buzzer-buzzerc)
4. [Flusso dei dati](#4-flusso-dei-dati)
5. [Flussi dei processi](#5-flussi-di-processo)
   - 5.1 [Flusso di debounce e rilascio dei pulsanti](#51-flusso-di-debounce-e-rilascio-del-pulsante)
   - 5.2 [Mappatura touch-pulsante virtuale](#52-mappatura-dal-touch-ai-pulsanti-virtuali)
   - 5.3 [Flusso di lettura dell'encoder](#53-flusso-di-lettura-dellencoder)
6. [Compatibilità tra schede (protezioni GPIO_NUM_NC)](#6-compatibilità-tra-schede-protezioni-gpio_num_nc)
7. [Integrazione con la Factory App](#7-integrazione-con-la-factory-app)
8. [Riferimento della configurazione hardware](#8-riferimento-della-configurazione-hardware)

---

## 1. Struttura del modulo

```
boards/esp32s3_8048s070c/Factory/main/
├── buttons.c        # GPIO-based 3-button driver with debounce
├── encoder.c        # Hardware PCNT rotary encoder (quadrature)
├── touch.c          # GT911 I2C capacitive touch (polling, rescaled)
├── touch.h          # touch_point_t type + public API
└── buzzer.c         # Bit-bang square-wave buzzer feedback
```

Questo modulo è un figlio di [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Il suo output alimenta esclusivamente il ciclo principale del menu di recupero documentato in [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md). Il modulo analogico sulla scheda pulsantiera PiBot è [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) — il codice del driver è architettonicamente identico; differiscono solo le assegnazioni dei pin in `hw_config.h`.

---

## 2. Panoramica dell'architettura

```mermaid
graph TD
    subgraph INPUT["esp32s3_8048s070c_factory_app_input"]
        BTN["buttons.c<br/>GPIO polling + debounce<br/>(BTN_1 / BTN_2 / BTN_3)"]
        ENC["encoder.c<br/>Decodificatore di quadratura PCNT<br/>(scatti CW / CCW)"]
        TCH["touch.c<br/>Polling GT911 I2C<br/>+ riscalatura delle coordinate"]
        BUZ["buzzer.c<br/>Beep bit-bang<br/>2700 Hz / 40 ms"]
    end

    subgraph HW_DRIVERS["Driver delle periferiche hardware"]
        GT911["componente touch_gt911<br/>hardware/common/drivers/touch_gt911"]
        I2C["componente bus_i2c<br/>hardware/common/drivers/bus_i2c"]
        PCNT["Driver PCNT di ESP-IDF<br/>driver/pulse_cnt.h"]
        GPIO["Driver GPIO di ESP-IDF<br/>driver/gpio.h"]
    end

    subgraph MAIN["esp32s3_8048s070c_factory_app_main"]
        LOOP["Loop di app_main()<br/>ciclo di polling di 100 ms"]
        DISPATCH["dispatch_button()<br/>menu_move() / execute()"]
        HITTEST["touch_hint_hit_test()<br/>zona in button_id_t"]
    end

    subgraph DISPLAY["esp32s3_8048s070c_factory_app_display"]
        HINTS["draw_button_hints()<br/>draw_button_hint_pressed()"]
    end

    TCH --> GT911
    TCH --> I2C
    ENC --> PCNT
    BTN --> GPIO
    BUZ --> GPIO

    BTN -->|"button_id_t"| LOOP
    ENC -->|"int clicks"| LOOP
    TCH -->|"touch_point_t"| LOOP
    LOOP --> HITTEST
    HITTEST -->|"button_id_t"| DISPATCH
    DISPATCH -->|"feedback visivo"| HINTS
    DISPATCH -->|"feedback acustico"| BUZ
```

---

## 3. Riferimento dei componenti

### 3.1 Pulsanti (`buttons.c`)

Un driver di input GPIO leggero per fino a tre pulsanti fisici. Tutti i pulsanti sono attivi-LOW con pull-up interni abilitati.

#### API

| Funzione | Firma | Descrizione |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configura i pin GPIO come ingressi con pull-up. Nessuna operazione se tutti i pin sono `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Controllo istantaneo del livello, non bloccante. Restituisce `true` quando il GPIO legge LOW. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Polling bloccante: attende un ciclo di pressione+rilascio con debounce. Restituisce `BTN_NONE` in caso di timeout. Passa `0` per un'attesa infinita. |
| `pin_bit` *(interno)* | `static uint64_t pin_bit(gpio_num_t pin)` | Helper sicuro per la bitmask — restituisce `0` per `GPIO_NUM_NC`, evitando un comportamento di shift non definito con numeri di pin negativi. |

#### ID dei pulsanti

```c
typedef enum { BTN_NONE = -1, BTN_1 = 0, BTN_2 = 1, BTN_3 = 2 } button_id_t;
```

| Pulsante | Azione nel menu di recupero |
|---|---|
| `BTN_1` | Naviga **su** (`menu_move(-1)`) |
| `BTN_2` | Naviga **giù** (`menu_move(+1)`) |
| `BTN_3` | **Esegue** la voce selezionata |

#### Costanti di temporizzazione

| Costante | Valore | Scopo |
|---|---|---|
| `DEBOUNCE_MS` | 50 ms | Applicata due volte: durante il rilevamento della pressione e dopo il rilascio |
| `poll_ms` | 20 ms | Intervallo di scansione dentro `button_wait_press` |

#### Configurazione GPIO

```c
gpio_config_t io_conf = {
    .pin_bit_mask = /* union of valid pin bits */,
    .mode         = GPIO_MODE_INPUT,
    .pull_up_en   = GPIO_PULLUP_ENABLE,
    .pull_down_en = GPIO_PULLDOWN_DISABLE,
    .intr_type    = GPIO_INTR_DISABLE,   // polling, no ISR
};
```

---

### 3.2 Encoder rotativo (`encoder.c`)

Usa la periferica hardware **PCNT** (Pulse Counter) dell'ESP32-S3 per una decodifica in quadratura immune dal rumore. Non vengono usate né code FreeRTOS né callback ISR: il contatore viene interrogato dal loop principale.

#### API

| Funzione | Firma | Descrizione |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Configura l'unità PCNT, due canali in quadratura, il filtro glitch e i pull-up. Nessuna operazione se i pin sono `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Restituisce gli scatti accumulati dall'ultima chiamata. Positivo = in senso orario, negativo = in senso antiorario, 0 = nessun movimento. Azzera il contatore dopo la lettura. |

#### Configurazione PCNT

| Parametro | Valore | Note |
|---|---|---|
| Limite superiore | +1000 | Impedisce il riavvolgimento tra letture ogni 100 ms |
| Limite inferiore | −1000 | Simmetrico |
| Filtro glitch | 1000 ns | Corrisponde all'impostazione in `board_init.c` del firmware principale |
| Impulsi per scatto | 4 | Encoder in quadratura standard (4 fronti per scatto fisico) |

#### Collegamento dei canali in quadratura

```
Channel A: edge_gpio = ENCODER_A_PIN,  level_gpio = ENCODER_B_PIN
Channel B: edge_gpio = ENCODER_B_PIN,  level_gpio = ENCODER_A_PIN

Edge actions   (Channel A): DECREASE on rising, INCREASE on falling
Level actions  (Channel A): KEEP on HIGH level, INVERSE on LOW level
Edge actions   (Channel B): INCREASE on rising, DECREASE on falling
Level actions  (Channel B): KEEP on HIGH level, INVERSE on LOW level
```

Questa configurazione produce 4 impulsi PCNT per ogni scatto fisico, il che rende `clicks = raw_count / 4`.

#### Utilizzo del loop principale

```c
int enc = encoder_read();
if      (enc > 0) menu_move(-1);  // CW  → up
else if (enc < 0) menu_move(+1);  // CCW → down
```

---

### 3.3 Touch capacitivo (`touch.c` / `touch.h`)

Un wrapper di polling leggero sul componente hardware condiviso `touch_gt911` — lo stesso driver che il firmware principale utilizza per questa scheda tramite `board_init.c`. Non è implementato alcun accesso personalizzato ai registri GT911; il componente viene riutilizzato così com'è.

#### Tipo pubblico

```c
typedef struct {
    bool    pressed;  // true when screen is touched
    int16_t x;        // pixel X, scaled to [0, SCREEN_WIDTH)
    int16_t y;        // pixel Y, scaled to [0, SCREEN_HEIGHT)
} touch_point_t;
```

Quando `pressed == false`, `x` e `y` valgono `-1`.

#### API

| Funzione | Firma | Descrizione |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Inizializza il bus I2C e configura il controller GT911. |
| `touch_read` | `touch_point_t touch_read(void)` | Non bloccante: legge lo stato del GT911 e restituisce una coordinata riscalata. Restituisce `{false, -1, -1}` se non inizializzato. |

#### Riscalatura delle coordinate

Il GT911 di questo pannello riporta coordinate interne grezze che **non** corrispondono alla risoluzione fisica 800×480 (misurate ~468×253 sull'hardware reale). Il driver legge i valori massimi effettivi del chip e applica la riscalatura:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Questo è identico a ciò che fa il `board_init.c` del firmware principale.

#### Parametri di inizializzazione GT911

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
    .x_max         = 0,   // auto-detected from GT911 config registers
    .y_max         = 0,   // auto-detected from GT911 config registers
};
```

Tutte le macro `TOUCH_*` sono definite in `hw_config.h`. Per l'interfaccia del componente GT911 condiviso, vedi [`touch_drivers`](touch_drivers.md).

---

### 3.4 Buzzer (`buzzer.c`)

Un driver bit-bang minimale che genera un breve bip a onda quadra come conferma udibile della pressione dei pulsanti touch. Usa la stessa tecnica del `hooks.c` del bootloader personalizzato — nessuna periferica PWM/LEDC necessaria.

#### API

| Funzione | Firma | Descrizione |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configura `BUZZER_PIN` come uscita GPIO pilotata a LOW. Nessuna operazione se il pin è `GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Emette un singolo bip di 40 ms a 2700 Hz alternando il GPIO. Blocca per l'intera durata. |
| `pin_bit` *(interna)* | `static uint64_t pin_bit(gpio_num_t pin)` | Helper sicuro con bitmask identico a quello in `buttons.c`. |

#### Temporizzazione

| Costante | Valore | Formula |
|---|---|---|
| `BEEP_FREQ_HZ` | 2700 Hz | Fissa |
| `BEEP_DURATION_MS` | 40 ms | Fissa |
| `half_period_us` | ~185 µs | `1 000 000 / (2 × 2700)` |
| `cycles` | 108 | `2700 × 40 / 1000` |

> **⚠ Chiamata bloccante:** `buzzer_beep_short()` chiama `esp_rom_delay_us()` in un ciclo stretto e blocca per ~40 ms. Viene chiamata solo dal task principale dopo che un evento touch è stato elaborato. LVGL non è attivo nell'app di fabbrica, quindi questo non crea alcun problema di reattività dell'interfaccia.

---

## 4. Flusso dei dati

```mermaid
flowchart LR
    subgraph HARDWARE["Hardware fisico"]
        PB["Physical buttons\n(GPIO_NUM_NC on this board)"]
        RE["Rotary encoder\n(GPIO_NUM_NC on this board)"]
        TS["GT911 touchscreen\n(active on this board)"]
        BZ["Buzzer\n(GPIO_NUM_NC on this board)"]
    end

    subgraph DRIVERS["Driver di input - questo modulo"]
        BTN_DRV["button_wait_press(100)\nreturns button_id_t"]
        ENC_DRV["encoder_read()\nreturns int clicks"]
        TCH_DRV["touch_read()\nreturns touch_point_t"]
        BUZ_DRV["buzzer_beep_short()"]
    end

    subgraph MAIN_LOOP["Ciclo di recupero principale (app_main)"]
        ENC_CHECK{"enc diverso da 0?"}
        BTN_CHECK{"btn diverso da BTN_NONE?"}
        TCH_CHECK{"touch.pressed\nand not was_pressed?"}
        HITTEST["touch_hint_hit_test(x, y)"]
        DISPATCH["dispatch_button(btn)"]
        MENU["menu_move() or\nexecute_selected_action()"]
        FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short()"]
    end

    PB --> BTN_DRV
    RE --> ENC_DRV
    TS --> TCH_DRV
    BUZ_DRV --> BZ

    BTN_DRV --> BTN_CHECK
    ENC_DRV --> ENC_CHECK
    TCH_DRV --> TCH_CHECK

    ENC_CHECK -->|"sì"| MENU
    BTN_CHECK -->|"sì"| DISPATCH
    TCH_CHECK -->|"sì"| HITTEST
    HITTEST -->|"button_id_t"| FEEDBACK
    FEEDBACK --> BUZ_DRV
    FEEDBACK --> DISPATCH
    DISPATCH --> MENU
```

---

## 5. Flussi di processo

### 5.1 Flusso di debounce e rilascio del pulsante

```mermaid
flowchart TD
    A["button_wait_press(timeout_ms) chiamata"] --> B["Interroga tutti e 3 i pulsanti ogni 20 ms"]
    B --> C{"Qualche pulsante è LOW?"}
    C -->|No| D{"Timeout scaduto?"}
    D -->|No| B
    D -->|Sì| E["return BTN_NONE"]
    C -->|"Sì - BTN_n"| F["vTaskDelay 50 ms di debounce"]
    F --> G{"BTN_n ancora LOW?"}
    G -->|"No - glitch"| B
    G -->|"Sì - confermato"| H["Attendere che BTN_n passi a HIGH (rilascio)"]
    H --> I["vTaskDelay 50 ms, debounce post-rilascio"]
    I --> J["return BTN_n"]
```

Il doppio debounce (pressione + rilascio) garantisce:
- I picchi di rimbalzo dei contatti durante la corsa della pressione vengono rifiutati.
- L'ID del pulsante restituito è disponibile solo quando l'utente ha completamente rilasciato il tasto, impedendo attivazioni ripetute con una singola pressione.

---

### 5.2 Mappatura dal touch ai pulsanti virtuali

Il modulo del display visualizza tre icone di pulsanti virtuali (`UP`, `DOWN`, `OK`) nella parte inferiore dello schermo 800×480, in corrispondenza di centri orizzontali fissi `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`. La funzione di hit-test associa una coordinata grezza del touch all'icona più vicina usando i punti medi come confini anziché tre parti uguali, perché le icone sono raggruppate attorno al centro dello schermo invece di essere distribuite su tutta la larghezza.

```mermaid
flowchart TD
    A["touch_read() restituisce touch_point_t"] --> B{"touch.pressed\ne not touch_was_pressed?"}
    B -->|No| C["Aggiorna touch_was_pressed - continua il ciclo"]
    B -->|Sì| D["touch_hint_hit_test(touch.x, touch.y)"]
    D --> E{"y minore di BTN_HINT_BASE_Y?"}
    E -->|"Sì - sopra il footer"| F["return BTN_NONE"]
    E -->|"No - nella zona del footer"| G{"x minore di (CX1+CX2)/2?"}
    G -->|Sì| H["return BTN_1 (Su)"]
    G -->|No| I{"x minore di (CX2+CX3)/2?"}
    I -->|Sì| J["return BTN_2 (Giù)"]
    I -->|No| K["return BTN_3 (OK / Esegui)"]
    H --> L["draw_button_hint_pressed(vbtn)"]
    J --> L
    K --> L
    L --> M["buzzer_beep_short()"]
    M --> N["vTaskDelay 80 ms - mantenimento visivo"]
    N --> O["draw_button_hints() - ripristina lo stato normale"]
    O --> P["dispatch_button(vbtn)"]
```

Il rilevamento del fronte di salita (`touch.pressed && !touch_was_pressed`) garantisce che solo il fotogramma di touch iniziale inneschi un'azione, impedendo la ripetizione continua mentre un dito resta appoggiato sullo schermo.

---

### 5.3 Flusso di lettura dell'encoder

```mermaid
flowchart TD
    A["encoder_read() chiamata"] --> B{"s_initialized?"}
    B -->|No| C["return 0"]
    B -->|Sì| D["pcnt_unit_get_count() restituisce il conteggio grezzo"]
    D --> E["clicks = raw_count / PULSES_PER_DETENT"]
    E --> F{"clicks non è 0?"}
    F -->|No| G["return 0"]
    F -->|Sì| H["pcnt_unit_clear_count()"]
    H --> I["return clicks"]
    I --> J{"Ciclo principale: clic > 0?"}
    J -->|"Sì - CW"| K["menu_move(-1) - su"]
    J -->|"No - CCW (clic < 0)"| L["menu_move(+1) - giù"]
```

> **Perdita del resto:** Svuotando il contatore si scartano gli impulsi che non si sono ancora accumulati in un click completo dello scatto. Con un intervallo di polling di 100 ms questo è trascurabile alle normali velocità di interazione dell'utente.

---

## 6. Compatibilità tra schede (protezioni GPIO_NUM_NC)

Ogni driver di questo modulo contiene una protezione esplicita contro `GPIO_NUM_NC` (−1). Questo rende lo stesso codice sorgente utilizzabile su tutte le schede della famiglia BSP, indipendentemente dai periferici fisicamente presenti.

```mermaid
flowchart LR
    subgraph BOARDS["Varianti di scheda che utilizzano codice driver identico"]
        B1["pibot_pendant_v1_0\nButtons: yes  Encoder: yes\nBuzzer: yes  Touch: yes"]
        B2["esp32s3_8048s070c\nButtons: no  Encoder: no\nBuzzer: no  Touch: yes"]
        B3["Future variant\n(partial population)"]
    end

    subgraph GUARD["Schema di protezione GPIO_NUM_NC"]
        G1["pin_bit(pin)\nreturns 0 for invalid pin"]
        G2["buttons_init\npin_mask == 0 → early return"]
        G3["encoder_init\nGPIO_IS_VALID false → early return"]
        G4["buzzer_init\nGPIO_IS_VALID false → early return"]
        G5["buzzer_beep_short\nGPIO_IS_VALID false → early return"]
    end

    B1 -->|"tutti i pin validi"| G1
    B2 -->|"i pin NC restituiscono 0 o false"| G1
    B3 --> G1
    G1 --> G2
    G1 --> G3
    G1 --> G4
    G1 --> G5
```

**`pin_bit()` — helper condiviso e sicuro per la bitmask (duplicato in `buttons.c` e `buzzer.c`):**

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Questo evita un comportamento indefinito dovuto allo shift a sinistra di un numero negativo quando `pin` è `GPIO_NUM_NC` (−1).

---

## 7. Integrazione con la Factory App

Questo modulo si colloca tra l'hardware grezzo e la logica del menu di recupero. Non ha alcuna conoscenza dello stato del menu: riporta solo gli eventi di input.

```mermaid
graph TB
    subgraph FACTORY_APP["esp32s3_8048s070c_factory_app"]
        subgraph INPUT_MOD["esp32s3_8048s070c_factory_app_input - questo modulo"]
            BTN2["buttons.c"]
            ENC2["encoder.c"]
            TCH2["touch.c"]
            BUZ2["buzzer.c"]
        end

        subgraph MAIN_MOD["esp32s3_8048s070c_factory_app_main"]
            AM["app_main()"]
            DM["dispatch_button()"]
            MV["menu_move()"]
            EA["execute_selected_action()"]
        end

        subgraph DISP_MOD["esp32s3_8048s070c_factory_app_display"]
            DBH["draw_button_hints()"]
            DBHP["draw_button_hint_pressed()"]
        end

        subgraph STOR_MOD["esp32s3_8048s070c_factory_app_storage"]
            SD["sdcard_mount / sdcard_unmount"]
        end
    end

    AM -->|"sequenza di inizializzazione"| INPUT_MOD
    BTN2 -->|"button_id_t"| AM
    ENC2 -->|"int clicks"| AM
    TCH2 -->|"touch_point_t"| AM
    AM --> DM
    DM --> MV
    DM --> EA
    EA --> SD
    AM -->|"ripristino normale"| DBH
    AM -->|"feedback della pressione"| DBHP
    AM -->|"feedback acustico"| BUZ2
```

**Ordine di inizializzazione in `app_main()`:**

1. `restore_otadata_from_backup()` — gestione delle partizioni
2. Inizializzazione del display (`ek9716_init`, `gfx_init`)
3. `buttons_init()`
4. `encoder_init()`
5. `touch_init()`
6. `buzzer_init()`
7. Costruzione del menu + `draw_menu()`
8. Entrata nel ciclo di polling principale

**Ciclo di polling del loop principale (~100 ms):**

| Passo | Chiamata | Bloccante? | Note |
|---|---|---|---|
| 1 | `encoder_read()` | No | Controllato per primo per mantenere l'encoder reattivo |
| 2 | `button_wait_press(100)` | Sì, fino a 100 ms | Cede la CPU tramite `vTaskDelay` per tutta la durata |
| 3 | `touch_read()` | No | Rilevamento del fronte di salita tramite `touch_was_pressed` |

---

## 8. Riferimento della configurazione hardware

Tutte le assegnazioni dei pin sono definite in `hw_config.h` (non fa parte di questo modulo). La tabella seguente riflette i valori effettivi per questa scheda:

| Macro | Valore su questa scheda | Driver |
|---|---|---|
| `BUTTON_1_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_2_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_3_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `ENCODER_A_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `ENCODER_B_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `BUZZER_PIN` | `GPIO_NUM_NC` | `buzzer.c` |
| `TOUCH_I2C_PORT_IDX` | definito dalla scheda | `touch.c` |
| `TOUCH_I2C_SDA_PIN` | definito dalla scheda | `touch.c` |
| `TOUCH_I2C_SCL_PIN` | definito dalla scheda | `touch.c` |
| `TOUCH_I2C_FREQ_HZ` | definito dalla scheda | `touch.c` |
| `TOUCH_I2C_ADDR_LIST` | definito dalla scheda | `touch.c` |
| `TOUCH_RST_PIN` | definito dalla scheda | `touch.c` |
| `TOUCH_IRQ_PIN` | definito dalla scheda | `touch.c` |
| `SCREEN_WIDTH` | 800 | `touch.c` — obiettivo del ridimensionamento |
| `SCREEN_HEIGHT` | 480 | `touch.c` — obiettivo del ridimensionamento |

**Documentazione correlata:**

- Interfacce condivise dei componenti GT911 e I2C → [`touch_drivers`](touch_drivers.md), [`bus_drivers`](bus_drivers.md)
- Menu di recupero che consuma l'output di questo modulo → [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)
- Primitive del display usate per renderizzare gli overlay dei suggerimenti dei pulsanti → [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)
- Modulo dell'applicazione factory principale → [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md)
- Modulo di input equivalente sulla scheda pulsantiera PiBot → [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)
