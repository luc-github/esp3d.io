---
title: "esp32s3_bzm_tft35_gt911_factory_app_input"
---

# esp32s3_bzm_tft35_gt911_factory_app_input

## Introduzione

Il modulo `esp32s3_bzm_tft35_gt911_factory_app_input` è il **sottosistema di input** dell'applicazione factory/recovery di ESP32-S3 BZM TFT3.5 GT911. Fornisce tutti i meccanismi di interazione con l'utente utilizzati dal menu di recovery dell'app factory, che viene eseguita senza LVGL o qualsiasi framework GUI.

Il modulo aggrega quattro sorgenti di input distinte — pulsanti fisici, un encoder rotativo, un touchscreen capacitivo (GT911, I2C) e un buzzer per il feedback udibile — dietro un'unica astrazione `button_id_t`. Tutti i driver condividono uno **schema di protezione GPIO_NUM_NC**: quando una variante della scheda omette una periferica (pin definito come `GPIO_NUM_NC`), il driver corrispondente diventa silenziosamente un no-op, consentendo allo stesso albero sorgente di essere destinato a schede con o senza controlli fisici.

Questo modulo è fratello dei sottomoduli di display e di storage all'interno dell'applicazione factory. Per l'app factory nel suo complesso e il suo contesto di bootloader, vedi [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md). Per il layer di input BSP e LVGL utilizzato dal firmware principale (non dall'app factory), vedi [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md). Per i driver delle periferiche hardware condivise che questo modulo incapsula, vedi [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md).

---

## Architettura del modulo

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app_input["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nPhysical Button Driver"]
        ENCODER["encoder.c\nRotary Encoder Driver"]
        TOUCH["touch.c / touch.h\nGT911 Touch Driver"]
        BUZZER["buzzer.c\nBuzzer Feedback Driver"]
    end

    MAIN["main.c\n(Factory App Main Loop)"]

    BUTTONS --> |"button_id_t"| MAIN
    ENCODER --> |"int (clic)"| MAIN
    TOUCH   --> |"touch_point_t"| MAIN
    MAIN    --> |"buzzer_beep_short()"| BUZZER

    subgraph SharedHW["Driver hardware condivisi"]
        GT911["touch_gt911\n(hardware/common/drivers)"]
        I2C["bus_i2c\n(hardware/common/drivers)"]
        PCNT["ESP-IDF PCNT\n(driver pulse_cnt)"]
        GPIO["ESP-IDF GPIO\n(driver gpio)"]
    end

    TOUCH   --> I2C
    TOUCH   --> GT911
    ENCODER --> PCNT
    BUTTONS --> GPIO
    BUZZER  --> GPIO
```

---

## Analisi dei componenti

### 1. Driver dei pulsanti (`buttons.c`)

Gestisce tre pulsanti fisici (BTN_1, BTN_2, BTN_3) configurati come ingressi GPIO attivi-LOW con resistenze di pull-up interne. Fornisce sia un polling non bloccante sia un'attesa bloccante della pressione con timeout configurabile.

**Scelte di progettazione principali:**
- Il debounce è di 50 ms, applicato tramite `vTaskDelay` dopo il rilevamento iniziale del fronte.
- `button_wait_press()` esegue il polling a intervalli di 20 ms e attende il rilascio prima di tornare, impedendo eventi di ripetizione indesiderati.
- `pin_bit()` è una funzione di supporto che chiama `GPIO_IS_VALID_GPIO()` a runtime per costruire in modo sicuro la bitmask del pin: necessario perché `GPIO_NUM_NC` è negativo e causerebbe un errore di shift in fase di compilazione se usato come letterale.

| Simbolo | Scopo |
|---|---|
| `buttons_init()` | Configura i pin GPIO come INPUT con pull-up; non fa nulla se tutti i pin sono `GPIO_NUM_NC` |
| `button_is_pressed(btn)` | Restituisce `true` se il GPIO del pulsante specificato legge LOW (attivo-LOW) |
| `button_wait_press(timeout_ms)` | Polling bloccante; restituisce `button_id_t` oppure `BTN_NONE` in caso di timeout |
| `pin_bit(pin)` | Funzione di supporto interna; restituisce `1ULL << pin` oppure `0` per i pin non validi |

```c
// Active-LOW detection: pressed = level 0
return gpio_get_level(btn_pins[btn]) == 0;
```

---

### 2. Driver dell'encoder rotativo (`encoder.c`)

Implementa il decodificatore di quadratura utilizzando la periferica hardware **PCNT (Pulse Counter)** dell'ESP32-S3. Due canali (A e B) sono configurati per contare i fronti di salita e di discesa su entrambe le fasi, consentendo un rilevamento accurato della direzione senza interrupt software.

**Scelte di progettazione principali:**
- I limiti del contatore PCNT sono impostati a ±1000 per evitare il wrap-around durante un singolo intervallo di polling.
- Viene applicato un filtro anti-glitch da 1000 ns (uguale all'impostazione BSP del firmware principale).
- `encoder_read()` converte i conteggi grezzi del PCNT in "scatti di detente" usando `PULSES_PER_DETENT = 4`, azzera il contatore dopo la lettura e restituisce un intero con segno (positivo = CW, negativo = CCW).
- Il driver funziona interamente a polling: nessuna coda FreeRTOS né callback ISR.

| Simbolo | Scopo |
|---|---|
| `encoder_init()` | Crea l'unità PCNT e due canali; non fa nulla se i pin dell'encoder sono `GPIO_NUM_NC` |
| `encoder_read()` | Restituisce il conteggio accumulato degli scatti (con segno) dalla chiamata precedente; sempre `0` se non inizializzato |

```c
// Quadrature: edge on A, level on B (and vice versa for channel B)
pcnt_channel_set_edge_action(chan_a,
    PCNT_CHANNEL_EDGE_ACTION_DECREASE, PCNT_CHANNEL_EDGE_ACTION_INCREASE);
pcnt_channel_set_level_action(chan_a,
    PCNT_CHANNEL_LEVEL_ACTION_KEEP, PCNT_CHANNEL_LEVEL_ACTION_INVERSE);
```

### 3. Driver touch (`touch.c` / `touch.h`)

Un wrapper di polling leggero sopra il driver hardware condiviso `touch_gt911` (in `hardware/common/drivers/touch_gt911`). Il GT911 è un controller touch capacitivo collegato tramite I2C; calibra internamente le coordinate sulla risoluzione nativa del pannello usando i flag di swap/invert memorizzati nella propria configurazione, quindi in questo wrapper dell'app di fabbrica non è necessario alcun riscalamento aggiuntivo.

**Scelte di progettazione principali:**
- Riutilizza esattamente lo stesso componente `touch_gt911` del BSP del firmware principale, riducendo il carico di manutenzione.
- Il driver condiviso `bus_i2c` gestisce l'inizializzazione del bus I2C.
- I flag di trasformazione delle coordinate (`swap_xy`, `invert_x`, `invert_y`) provengono dalle macro di `hw_config.h`, mantenendo questo file indipendente dalla scheda.
- Restituisce `pressed=false, x=-1, y=-1` quando non è inizializzato o non viene toccato.

| Simbolo | Scopo |
|---|---|
| `touch_point_t` | Struct: `bool pressed`, `int16_t x`, `int16_t y` |
| `touch_init()` | Inizializza il bus I2C e il GT911; degrada silenziosamente in caso di errore |
| `touch_read()` | Effettua il polling del GT911 e restituisce un `touch_point_t`; non bloccante |

```c
typedef struct {
    bool    pressed;
    int16_t x;
    int16_t y;
} touch_point_t;
```

---

### 4. Driver del buzzer (`buzzer.c`)

Fornisce un breve feedback acustico tramite bit-banging di un'onda quadra sul GPIO del buzzer. Non viene utilizzata alcuna periferica LEDC o PWM: il driver si limita a commutare il GPIO in un ciclo stretto usando `esp_rom_delay_us()`.

**Scelte di progettazione principali:**
- Frequenza: 2700 Hz, durata: 40 ms (108 cicli).
- La stessa tecnica di bit-bang è usata in `hooks.c` del bootloader personalizzato per coerenza.
- `buzzer_beep_short()` è una chiamata bloccante per la sua durata di ~40 ms; questo è accettabile nel ciclo principale dell'app factory poiché si attiva solo in seguito a un input esplicito dell'utente.
- `pin_bit()` è definito localmente (stesso schema di `buttons.c`) per la guardia di convalida della maschera dei pin.

| Simbolo | Scopo |
|---|---|
| `buzzer_init()` | Configura il GPIO del buzzer come OUTPUT e lo porta a LOW; nessuna operazione se `BUZZER_PIN = GPIO_NUM_NC` |
| `buzzer_beep_short()` | Genera un'onda quadra di 40 ms / 2700 Hz; nessuna Operazione se il pin non è valido |
| `pin_bit(pin)` | Helper interno per la costruzione sicura della maschera GPIO |

---

## Flusso dei dati

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN["Pulsanti fisici\n(GPIO, attivi a livello basso)"]
        HW_ENC["Encoder rotativo\n(PCNT, quadratura)"]
        HW_TCH["IC touch GT911\n(I2C)"]
        HW_BUZ["Buzzer\n(GPIO, bit-bang)"]
    end

    subgraph Input_Module["Modulo di input dell'app di fabbrica"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c"]
        BUZZER["buzzer.c"]
    end

    subgraph Main_Loop["main.c - Ciclo del menu di recupero"]
        DISPATCH["dispatch_button()\nbtn_id → azione del menu"]
        HIT_TEST["touch_hint_hit_test()\n(x,y) → btn_id"]
        MENU_MOVE["menu_move()\nscorrimento del menu"]
    end

    HW_BTN --> |"gpio_get_level()"| BUTTONS
    HW_ENC --> |"pcnt_unit_get_count()"| ENCODER
    HW_TCH --> |"touch_gt911_read()"| TOUCH
    BUTTONS --> |"button_id_t"| DISPATCH
    ENCODER --> |"±clic"| MENU_MOVE
    TOUCH   --> |"touch_point_t"| HIT_TEST
    HIT_TEST --> |"button_id_t"| DISPATCH
    DISPATCH --> |"azione di menu"| MENU_MOVE
    DISPATCH --> |"execute_selected_action()"| MENU_MOVE
    DISPATCH -.-> |"buzzer_beep_short()"| BUZZER
    BUZZER  --> |"Toggle GPIO"| HW_BUZ
```

---

## Astrazione unificata `button_id_t`

Tutti e tre i meccanismi di input fisici (pulsanti, encoder, touch) vengono normalizzati nella stessa enum `button_id_t` prima di arrivare a `dispatch_button()`:

```mermaid
graph LR
    subgraph Sources
        B1["Pin BTN_1\n(fisico)"]
        B2["Pin BTN_2\n(fisico)"]
        B3["Pin BTN_3\n(fisico)"]
        ENC_CW["Encoder CW"]
        ENC_CCW["Encoder CCW"]
        TCH_LEFT["Touch: zona sinistra"]
        TCH_MID["Touch: zona centrale"]
        TCH_RIGHT["Touch: zona destra"]
    end

    subgraph Abstraction["button_id_t"]
        ID1["BTN_1 → Su nel menu"]
        ID2["BTN_2 → Giù nel menu"]
        ID3["BTN_3 → Conferma/Seleziona"]
        NONE["BTN_NONE → Nessuna operazione"]
    end

    B1        --> ID1
    ENC_CW    --> ID1
    TCH_LEFT  --> ID1
    B2        --> ID2
    ENC_CCW   --> ID2
    TCH_MID   --> ID2
    B3        --> ID3
    TCH_RIGHT --> ID3
```

La funzione `touch_hint_hit_test()` divide la parte inferiore dello schermo in tre colonne di uguale larghezza, ciascuna mappata su un pulsante virtuale:

```c
// Columns: screen width / 3 each
if      (x < col_w)     // → BTN_1 (Up)
else if (x < 2 * col_w) // → BTN_2 (Down)
else                    // → BTN_3 (Select/OK)
```

---

## Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant AppMain as app_main()
    participant BTN as buttons.c
    participant ENC as encoder.c
    participant TCH as touch.c
    participant BUZ as buzzer.c
    participant I2C as bus_i2c
    participant GT911 as driver touch_gt911
    participant PCNT as ESP-IDF PCNT
    participant GPIO as ESP-IDF GPIO

    AppMain->>BTN: buttons_init()
    BTN->>GPIO: gpio_config(btn_mask, INPUT, PULLUP)
    Note over BTN: Salta completamente se tutti i pin = GPIO_NUM_NC

    AppMain->>ENC: encoder_init()
    ENC->>PCNT: pcnt_new_unit(±1000 limits)
    ENC->>PCNT: pcnt_unit_set_glitch_filter(1000 ns)
    ENC->>PCNT: pcnt_new_channel(chan_a: edge=A, level=B)
    ENC->>PCNT: pcnt_new_channel(chan_b: edge=B, level=A)
    ENC->>PCNT: set_edge_action / set_level_action (decodifica a quadratura)
    ENC->>GPIO: gpio_set_pull_mode(A, B → PULLUP_ONLY)
    ENC->>PCNT: pcnt_unit_enable / clear / start
    Note over ENC: Salta completamente se i pin = GPIO_NUM_NC

    AppMain->>TCH: touch_init()
    TCH->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    TCH->>GT911: touch_gt911_configure(config)
    Note over TCH: Ritorna silenziosamente in caso di errore I2C o GT911

    AppMain->>BUZ: buzzer_init()
    BUZ->>GPIO: gpio_config(BUZZER_PIN, OUTPUT)
    BUZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
    Note over BUZ: Salta completamente se BUZZER_PIN = GPIO_NUM_NC
```

---

## Flusso di polling del ciclo principale

```mermaid
flowchart TD
    START([Iterazione del loop principale])
    SNAP{Snapshot\nenabled?}
    SNAP_CHK["snapshot_check()"]
    ENC_READ["encoder_read()"]
    ENC_ACT{clicks != 0?}
    MENU_UP["menu_move(-1) - Su"]
    MENU_DOWN["menu_move(+1) - Giù"]
    BTN_WAIT["button_wait_press(100 ms)"]
    DISPATCH["dispatch_button(btn_id)"]
    TCH_READ["touch_read()"]
    TCH_NEW{pressed AND\nnot prev?}
    HIT_TEST["touch_hint_hit_test(x, y)"]
    VBTN{vbtn !=\nBTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    DISPATCH2["dispatch_button(vbtn)"]
    UPDATE_PREV["touch_was_pressed = touch.pressed"]

    START --> SNAP
    SNAP -- sì --> SNAP_CHK --> ENC_READ
    SNAP -- no  --> ENC_READ
    ENC_READ --> ENC_ACT
    ENC_ACT -- CW / positivo --> MENU_UP --> BTN_WAIT
    ENC_ACT -- CCW / negativo --> MENU_DOWN --> BTN_WAIT
    ENC_ACT -- zero --> BTN_WAIT
    BTN_WAIT --> DISPATCH --> TCH_READ
    TCH_READ --> TCH_NEW
    TCH_NEW -- sì --> HIT_TEST --> VBTN
    VBTN -- sì --> FEEDBACK --> DISPATCH2 --> UPDATE_PREV
    VBTN -- no  --> UPDATE_PREV
    TCH_NEW -- no --> UPDATE_PREV
    UPDATE_PREV --> START
```

---

## Pattern di protezione GPIO

Tutti e quattro i driver condividono un idiom di sicurezza identico per gestire le schede in cui un periferico non è presente. Quando un pin è definito come `GPIO_NUM_NC` (−1) in `hw_config.h`, la protezione impedisce che una maschera GPIO non valida venga passata ai driver ESP-IDF.

```c
// Safe pin-to-bitmask conversion (avoids negative shift count at compile time)
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}

// Usage in buttons_init():
uint64_t pin_mask = pin_bit(BUTTON_1_PIN) | pin_bit(BUTTON_2_PIN) | pin_bit(BUTTON_3_PIN);
if (pin_mask == 0) { return; }  // no buttons on this board — skip entirely
```

Questo pattern garantisce che `app_main()` dell'app di fabbrica possa chiamare tutte e quattro le funzioni `*_init()` incondizionatamente, mentre ciascun driver si disattiva da solo quando il suo hardware è assente.

---

## Dipendenze

```mermaid
graph TD
    subgraph ThisModule["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c / touch.h"]
        BUZZER["buzzer.c"]
    end

    subgraph BoardConfig["Configurazione della scheda"]
        HWCFG["hw_config.h\nAssegnazioni dei pin, parametri I2C,\nflag di orientamento del touch"]
    end

    subgraph SharedDrivers["hardware/common/drivers"]
        GT911_DRV["touch_gt911\nDriver I2C GT911"]
        I2C_DRV["bus_i2c\nAstrazione del bus I2C"]
    end

    subgraph ESPIDF["ESP-IDF"]
        PCNT_DRV["pulse_cnt\nContatore hardware PCNT"]
        GPIO_DRV["driver/gpio\nDriver GPIO"]
        ROM["esp_rom_sys\nesp_rom_delay_us"]
        RTOS["FreeRTOS\nvTaskDelay"]
    end

    subgraph SiblingModules["Moduli app di fabbrica"]
        MAIN_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_main"]
        DISP_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_display"]
        STOR_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_storage"]
    end

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER

    BUTTONS --> GPIO_DRV
    BUTTONS --> RTOS
    ENCODER --> PCNT_DRV
    ENCODER --> GPIO_DRV
    TOUCH   --> GT911_DRV
    TOUCH   --> I2C_DRV
    BUZZER  --> GPIO_DRV
    BUZZER  --> ROM

    MAIN_MOD --> BUTTONS
    MAIN_MOD --> ENCODER
    MAIN_MOD --> TOUCH
    MAIN_MOD --> BUZZER
    MAIN_MOD --> DISP_MOD
    MAIN_MOD --> STOR_MOD
```

---

## Riferimento dell'API dei componenti

### buttons.c

| Funzione | Firma | Descrizione |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Configura i GPIO dei pulsanti come INPUT con pull-up. Nessuna operazione se tutti i pin sono `GPIO_NUM_NC`. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Restituisce `true` se il GPIO del pulsante legge LOW (logica active-LOW). |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Interroga i pulsanti con debounce. Restituisce il `button_id_t` premuto oppure `BTN_NONE` in caso di timeout. Passa `0` per un'attesa infinita. |

**Costanti:**
- `DEBOUNCE_MS = 50` — Finestra di debounce dopo la pressione, in millisecondi
- `BTN_1`, `BTN_2`, `BTN_3` — ID dei pulsanti validi (mappati su `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` in `hw_config.h`)
- `BTN_NONE` — Valore sentinella restituito in caso di timeout o di nessuna pressione

---

### encoder.c

| Funzione | Firma | Descrizione |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Crea l'unità PCNT e i canali per la decodifica in quadratura. Nessuna operazione (restituisce `ESP_OK`) se i pin sono `GPIO_NUM_NC`. |
| `encoder_read` | `int encoder_read(void)` | Restituisce il numero di click con segno dall'ultima chiamata (positivo = CW, negativo = CCW). Azzera il contatore PCNT dopo la lettura. Restituisce `0` se non inizializzato. |

**Costanti:**
- `PULSES_PER_DETENT = 4` — Impulsi in quadratura per ogni scatto meccanico

---

### touch.c / touch.h

| Simbolo | Tipo | Descrizione |
|---|---|---|
| `touch_point_t` | `struct` | `bool pressed`, `int16_t x`, `int16_t y` — stato corrente del touch |
| `touch_init` | `void touch_init(void)` | Inizializza il bus I2C e il controller GT911. Esce silenziosamente in caso di errore (degradazione graduale). |
| `touch_read` | `touch_point_t touch_read(void)` | Restituisce lo stato corrente del touch. Non bloccante. Restituisce `{false, -1, -1}` se non inizializzato o se lo schermo non viene toccato. |

---

### buzzer.c

| Funzione | Firma | Descrizione |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Configura il GPIO del buzzer come OUTPUT, livello LOW. Nessuna operazione se `BUZZER_PIN = GPIO_NUM_NC`. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Bloccante: emette un'onda quadra di 40 ms a 2700 Hz tramite bit-bang. Nessuna operazione se il pin non è valido. |

**Costanti:**
- `BEEP_FREQ_HZ = 2700` — Frequenza dell'onda quadra del buzzer
- `BEEP_DURATION_MS = 40` — Durata del beep in millisecondi

---

## Relazione con le altre varianti di scheda

La struttura di questo modulo è coerente (con lievi differenze nei periferici) in tutte le schede dell'app di fabbrica del repository BSP:

| Scheda | Controller touch | Encoder | Pulsanti | Buzzer |
|---|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** | GT911 (I2C, capacitivo) | PCNT in quadratura | 3× GPIO + protezione `pin_bit` | Bit-bang GPIO |
| pibot_pendant_v1_0 | Resistivo (personalizzato) | PCNT in quadratura | 3× GPIO (senza protezione `pin_bit`) | Bit-bang GPIO |
| esp32s3_8048s070c | GT911 (I2C, capacitivo) | PCNT in quadratura | 3× GPIO + protezione `pin_bit` | Bit-bang GPIO |
| esp32_3248s035r | XPT2046 (SPI, resistivo) | PCNT in quadratura | 3× GPIO + protezione `pin_bit` | Bit-bang GPIO |
| esp32_3248s035c | FT5x06 (I2C, capacitivo) | PCNT in quadratura | 3× GPIO + protezione `pin_bit` | Bit-bang GPIO |

Il principale elemento distintivo della scheda `bzm_tft35_gt911` è il **controller touch capacitivo GT911** incapsulato da `touch.c`, che delega allo stesso componente `hardware/common/drivers/touch_gt911` utilizzato dal BSP del firmware principale. Questo rende `touch.c` uno strato di adattamento a costo zero: non è necessario alcun rimappaggio delle coordinate, perché il driver GT911 gestisce internamente tutte le trasformazioni di orientamento.

Per il modulo di input equivalente sulla scheda di riferimento pibot pendant, vedi [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md).

---

## Documentazione correlata

- [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) — Applicazione di fabbrica principale (bootloader, main, tutti i sottomoduli)
- [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md) — Logica del menu di ripristino principale e gestori delle azioni
- [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) — Sottosistema del display (ST7796 SPI, livello gfx)
- [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Sottosistema di mount/unmount della scheda SD
- [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) — BSP per il firmware principale (LVGL, percorso touch di produzione tramite `touch_read_cb`)
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Driver hardware condivisi: `touch_gt911`, `bus_i2c`, `phy_encoder`, `phy_buttons`, `buzzer`
- [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) — Modulo di input equivalente per la scheda di riferimento pibot pendant
