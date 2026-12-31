---
title: "Ingressi fisici BSP"
---

# Ingressi fisici BSP

Il modulo `bsp_physical_inputs` fornisce driver di basso livello per i dispositivi di ingresso fisici della pulsantiera CNC PiBot (`pibot_pendant_v1_0`). Astrae quattro periferiche hardware distinte — pulsanti, un encoder rotativo, un potenziometro analogico e un interruttore rotativo a 4 posizioni — in un'API coerente di configurazione/lettura, utilizzata dal layer BSP.

Questi driver si trovano alla base dello stack di ingresso: gestiscono il ciclo di vita delle periferiche hardware (GPIO, PCNT, ADC) ed espongono semplici funzioni di lettura. Le callback di init della scheda BSP adattano tali letture in eventi del dispositivo di ingresso LVGL e li inoltrano alla schermata attiva come struct `control_event_t` tipizzate.

---

## Posizione del modulo nella HAL

```mermaid
graph TD
    subgraph Application["Livello applicativo"]
        CNC["Schermate CNC<br/>(stato, jog, macro…)"]
    end

    subgraph BSP["Livello BSP - pibot_pendant_v1_0"]
        BINIT["board_init.c<br/>button_read_cb / encoder_read_cb<br/>potentiometer_read_cb / switch_read_cb"]
        CE["control_event_t<br/>+ eventi LVGL personalizzati"]
        CTI["control_events_init()"]
    end

    subgraph PHY["bsp_physical_inputs - Driver di input fisici"]
        BTN["phy_buttons<br/>Lettura GPIO con debounce"]
        ENC["phy_encoder<br/>Decodifica quadratura PCNT"]
        POT["phy_potentiometer<br/>ADC oneshot + filtro"]
        SW["phy_switch<br/>Decodifica posizione GPIO"]
    end

    subgraph HW["Periferiche hardware ESP32"]
        GPIO["GPIO"]
        PCNT["Unità PCNT"]
        ADC["ADC Oneshot"]
    end

    CNC -- "LV_EVENT_PRESSED/KEY<br/>LV_EVENT_SWITCH_PRESSED/RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED" --> BINIT
    BINIT -- "phy_buttons_read()" --> BTN
    BINIT -- "phy_encoder_read()" --> ENC
    BINIT -- "phy_potentiometer_read()" --> POT
    BINIT -- "phy_switch_read()" --> SW
    BTN --> GPIO
    SW --> GPIO
    ENC --> PCNT
    POT --> ADC
    CTI --> CE
    CE --> BINIT
```

> **Ambito della scheda:** Questi driver sono utilizzati esclusivamente da `pibot_pendant_v1_0`. Le schede solo touchscreen (ad es. `esp32s3_8048s043c`, `esp32_2432s028r`) non istanziano alcun driver `phy_*`. Vedi [bsp_board_initialization.md](bsp_board_initialization.md) per il contesto completo dell'inizializzazione della scheda e [bsp_bsp_control_events.md](bsp_bsp_control_events.md) per il livello di inoltro degli eventi.

---

## Architettura dei componenti

```mermaid
graph LR
    subgraph bsp_physical_inputs
        subgraph phy_buttons["phy_buttons"]
            BC["phy_buttons_config.h<br/>phy_buttons_config_t"]
            BH["phy_buttons.h<br/>configura / leggi"]
        end
        subgraph phy_encoder["phy_encoder"]
            EC["phy_encoder_config.h<br/>phy_encoder_config_t"]
            EH["phy_encoder.h<br/>configura / leggi / deinit"]
            EI["phy_encoder.c<br/>PCNT + coda ISR"]
        end
        subgraph phy_potentiometer["phy_potentiometer"]
            PC["phy_potentiometer_config.h<br/>phy_potentiometer_config_t"]
            PH["phy_potentiometer.h<br/>configura / leggi"]
        end
        subgraph phy_switch["phy_switch"]
            SC["phy_switch_config.h<br/>phy_switch_config_t"]
            SH["phy_switch.h<br/>configure / read / get_state"]
        end
    end

    BC --> BH
    EC --> EH
    EH --> EI
    PC --> PH
    SC --> SH
```

Ogni sub-driver segue lo stesso schema:

| File | Ruolo |
|---|---|
| `phy_<device>_config.h` | Struct di configurazione (pin, timing, parametri ADC) |
| `phy_<device>.h` | Dichiarazioni dell'API pubblica |
| `phy_<device>.c` | Implementazione; contiene lo stato hardware statico |

---

## Riferimento dei driver

### phy_buttons — Pulsanti

**File:** `hardware/common/drivers/phy_buttons/`

#### Configurazione

```c
typedef struct {
    gpio_num_t button_pins[3];  // GPIO pins for the 3 buttons
    bool pullups_enabled;       // Enable internal pull-up resistors
    uint32_t debounce_ms;       // Debounce window (milliseconds)
    bool active_low;            // true → pressed = GPIO low
} phy_buttons_config_t;
```

#### API

| Funzione | Descrizione |
|---|---|
| `phy_buttons_configure(config)` | Inizializza i pin GPIO in base alla config |
| `phy_buttons_read(bool states[3])` | Legge tutti e 3 i pulsanti con debounce; imposta `states[i] = true` quando premuto |

#### Note sul comportamento
- Tutti e tre i pulsanti vengono letti in una singola chiamata; il BSP elabora le transizioni di pressione e rilascio in passaggi separati per evitare di perdere eventi con più pulsanti.
- `active_low = true` è il valore predefinito hardware sulla pulsantiera (i pulsanti collegano il GPIO a GND quando premuti, pull-up abilitati).

---

### phy_encoder — Encoder rotativo

**File:** `hardware/common/drivers/phy_encoder/`

#### Configurazione

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool pullups_enabled;           // Enable internal pull-ups
    uint32_t debounce_us;           // (reserved — PCNT glitch filter used instead)
    uint32_t min_step_interval_us;  // (reserved — adaptive throttle in BSP)
    uint32_t steps_per_rev;         // Pulses per full revolution (informational)
    int32_t pcnt_high_limit;        // PCNT counter upper wrap limit
    int32_t pcnt_low_limit;         // PCNT counter lower wrap limit
    uint32_t pcnt_glitch_ns;        // Glitch filter threshold (nanoseconds)
} phy_encoder_config_t;
```

#### API

| Funzione | Descrizione |
|---|---|
| `phy_encoder_configure(config)` | Crea l'unità PCNT, due canali a quadratura, il filtro glitch, le callback dei watch-point e avvia il conteggio |
| `phy_encoder_read(int32_t *steps)` | Restituisce i clic delta dalla chiamata precedente; azzera il contatore PCNT |
| `phy_encoder_get_total_steps(int32_t *total)` | Restituisce il numero assoluto di clic accumulati dall'inizializzazione |
| `phy_encoder_reset_steps()` | Azzera il contatore accumulato e ripulisce l'unità PCNT |
| `phy_encoder_get_config(config)` | Copia la configurazione attiva nella struttura fornita dal chiamante |
| `phy_encoder_deinit()` | Ferma, disabilita ed elimina l'unità PCNT; libera la coda degli eventi |

#### Interno: decodifica quadraturale del PCNT

```mermaid
sequenceDiagram
    participant HW as "Pin dell'encoder (A, B)"
    participant PCNT as "Unità PCNT (ESP-IDF)"
    participant ISR as "encoder_pcnt_on_reach (ISR)"
    participant Q as "Coda FreeRTOS"
    participant Read as "phy_encoder_read()"

    HW->>PCNT: Transizioni di fronte su A/B
    PCNT->>PCNT: Decodifica a quadratura (±1 per click, modalità 4X)
    PCNT-->>ISR: Watch point raggiunto (limite alto/basso)
    ISR->>Q: xQueueSendFromISR(watch_point_value)
    Read->>PCNT: pcnt_unit_get_count()
    Read->>Q: Svuotamento degli eventi di watch → reset se il limite è raggiunto
    Read->>Read: accumulated += raw_count<br/>clicks = accumulated/4 − last_clicks
    Read->>PCNT: pcnt_unit_clear_count()
    Read-->>BSP: delta di click
```

- **Modalità 4X** — vengono contati entrambi i bordi di A e B, ottenendo 4 impulsi per ogni scatto meccanico.
- **Punti di controllo limite** (`pcnt_high_limit`, `pcnt_low_limit`) attivano un'ISR quando il contatore va a capo; l'ISR accoda l'evento in modo che `phy_encoder_read()` possa azzerare l'accumulatore al poll successivo.
- **Filtro glitch** — un filtro hardware da 500 ns (codificato, sovrascrive `pcnt_glitch_ns`) sopprime il rimbalzo dei contatti a livello PCNT.
- **Priorità di interrupt 1** viene utilizzata per mantenere bassa la latenza IRQ dell'encoder senza conflitti con periferiche di priorità superiore.

---

### phy_potentiometer — Potenziometro analogico

**File:** `hardware/common/drivers/phy_potentiometer/`

#### Configurazione

```c
typedef struct {
    gpio_num_t pin;              // GPIO / ADC input pin
    adc_channel_t channel;       // ESP-IDF ADC channel
    adc_bitwidth_t width;        // ADC resolution (e.g. ADC_BITWIDTH_12)
    adc_atten_t atten;           // Input attenuation (e.g. ADC_ATTEN_DB_12)
    bool filter_enabled;         // Enable multi-sample averaging
    uint32_t filter_samples;     // Number of samples to average
} phy_potentiometer_config_t;
```

#### API

| Funzione | Descrizione |
|---|---|
| `phy_potentiometer_configure(config)` | Inizializza l'handle ADC oneshot con il canale e l'attenuazione indicati |
| `phy_potentiometer_read(uint32_t *value)` | Restituisce la lettura ADC grezza (0–4095 a 12 bit); applica la media multi-campione quando `filter_enabled = true` |

#### Utilizzo nel BSP

Il BSP `potentiometer_read_cb` converte il valore grezzo 0–4095 in 0–100 e applica **soglie di rumore adattive**:

| Condizione | Soglia applicata |
|---|---|
| Dopo `POT_INACTIVITY_THRESHOLD_MS` senza modifiche | `POT_WAKE_THRESHOLD_MAPPED` (alta — impedisce il risveglio causato dal rumore ADC) |
| Inversione di direzione rilevata (uso attivo) | 1 (ultrasensibile) |
| Direzione discendente (uso attivo) | 2 |
| Direzione ascendente (uso attivo) | 3 |

Quando una soglia viene superata, il BSP genera `LV_EVENT_POTENTIOMETER_CHANGED` con `control_event_t.steps` impostato sul valore mappato 0–100.

Il potenziometro viene usato come **selettore di vista** nella schermata di stato CNC (`status_screen.cpp`) per scorrere tra le viste dei dati di posizione / override / planner. Vedi [cnc_common_screens.md](cnc_shared.md) per l'utilizzo a livello di schermata.

---

### phy_switch — interruttore rotativo a 4 posizioni

**File:** `hardware/common/drivers/phy_switch/`

#### Configurazione

```c
typedef struct {
    gpio_num_t pins[3];      // 3 GPIO pins encoding 4 positions (binary)
    bool pullups_enabled;    // Enable internal pull-up resistors
    uint32_t debounce_ms;    // Debounce window (milliseconds)
} phy_switch_config_t;
```

#### API

| Funzione | Descrizione |
|---|---|
| `phy_switch_configure(config)` | Inizializza i pin GPIO in base alla config |
| `phy_switch_read(bool *states)` | Decodifica la posizione corrente; riempie `states[4]` in one-hot (solo `states[pos] = true`); restituisce `ESP_ERR_INVALID_RESPONSE` per combinazioni di pin non valide (rumore di transizione) |
| `phy_switch_get_state(uint32_t *key_code)` | Restituisce l'indice della posizione corrente (0–3) |

#### Note sul comportamento
- **3 pin GPIO → 4 posizioni** usando la codifica binaria. Le combinazioni non valide (che non corrispondono a uno schema a 3 bit valido per le posizioni 0–3) restituiscono `ESP_ERR_INVALID_RESPONSE`.
- Il BSP ignora i valori non validi senza chiamare `activity_process_event()`, evitando risvegli indesiderati dello schermo durante le transizioni di posizione.
- Gli eventi dello switch guidano la selezione dell'asse e dell'incremento nella schermata jog e nelle schermate macro. Vedi [cnc_common_screens.md](cnc_shared.md).

---

## Flusso dei dati: dall'input fisico alla schermata LVGL

```mermaid
flowchart TD
    subgraph HW["Hardware"]
        BTN_HW["Pulsanti<br/>GPIO x3"]
        ENC_HW["Encoder<br/>GPIO A/B → PCNT"]
        POT_HW["Potenziometro<br/>GPIO → ADC"]
        SW_HW["Selettore rotativo<br/>GPIO x3"]
    end

    subgraph PHY["bsp_physical_inputs"]
        BTN_DRV["phy_buttons_read()"]
        ENC_DRV["phy_encoder_read()"]
        POT_DRV["phy_potentiometer_read()"]
        SW_DRV["phy_switch_read()"]
    end

    subgraph BSP["BSP board_init - callback indev LVGL"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        PCB["potentiometer_read_cb()"]
        SCB["switch_read_cb()"]
        ACT["activity_process_event()"]
    end

    subgraph LVGL_EVT["Smistamento eventi LVGL"]
        EVT_P["LV_EVENT_PRESSED / RELEASED<br/>(control_family: BUTTONS)"]
        EVT_K["LV_EVENT_KEY<br/>(control_family: ENCODER, steps: ±1)"]
        EVT_SW["LV_EVENT_SWITCH_PRESSED / RELEASED<br/>(control_family: SWITCH, btn_id: 0-3)"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED<br/>(control_family: POTENTIOMETER, steps: 0-100)"]
    end

    subgraph APP["Schermata LVGL attiva"]
        SCREEN["on_button_event / switch_event_cb<br/>encoder_event_handler / potentiometer_event_cb"]
    end

    BTN_HW --> BTN_DRV --> BCB
    ENC_HW --> ENC_DRV --> ECB
    POT_HW --> POT_DRV --> PCB
    SW_HW --> SW_DRV --> SCB

    BCB -->|controllo di risveglio| ACT
    ECB -->|controllo di risveglio| ACT
    PCB -->|controllo di risveglio| ACT
    SCB -->|solo stato valido| ACT

    BCB --> EVT_P
    ECB --> EVT_K
    PCB --> EVT_POT
    SCB --> EVT_SW

    EVT_P --> SCREEN
    EVT_K --> SCREEN
    EVT_POT --> SCREEN
    EVT_SW --> SCREEN
```

---

## Struttura dell'evento di controllo

Tutti e quattro i driver segnalano tramite il tipo condiviso `control_event_t` definito nel BSP:

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input-device handle (set by BSP callback)
    uint32_t         btn_id;          // Button index (0–2) or switch position (0–3)
    lv_indev_type_t  type;            // LV_INDEV_TYPE_BUTTON / LV_INDEV_TYPE_ENCODER / LV_INDEV_TYPE_POINTER
    control_family_t family_id;       // CONTROL_FAMILY_BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;           // Encoder: ±1 per normalised click; Potentiometer: mapped 0–100
    uint32_t         press_duration;  // Buttons: ms held before release; others: 0
} control_event_t;
```

I codici di evento LVGL personalizzati vengono registrati all'avvio da `control_events_init()`:

```c
LV_EVENT_SWITCH_PRESSED        = lv_event_register_id();
LV_EVENT_SWITCH_RELEASED       = lv_event_register_id();
LV_EVENT_POTENTIOMETER_CHANGED = lv_event_register_id();
```

Gli eventi LVGL standard (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`, `LV_EVENT_KEY`) vengono riutilizzati rispettivamente per i pulsanti e per l'encoder.

Vedi [bsp_bsp_control_events.md](bsp_bsp_control_events.md) per la tassonomia completa degli eventi di controllo e il ciclo di vita della registrazione.

---

## Throttling adattivo della velocità dell'encoder

La callback dell'encoder del BSP limita la frequenza di output in base alla velocità con cui l'utente ruota, evitando la saturazione della coda LVGL e mantenendo fluida la risposta durante le rotazioni rapide:

```mermaid
flowchart TD
    R["phy_encoder_read() → clicks ≠ 0"]
    T["Misura time_since_last (ms)"]
    S1{"≥ soglia SLOW?"}
    S2{"≥ soglia NORMAL?"}
    S3{"≥ soglia FAST?"}

    R --> T --> S1
    S1 -- sì --> I1["min_interval = 80 ms"]
    S1 -- no --> S2
    S2 -- sì --> I2["min_interval = 40 ms"]
    S2 -- no --> S3
    S3 -- sì --> I3["min_interval = 20 ms"]
    S3 -- no --> I4["min_interval = 10 ms"]

    I1 & I2 & I3 & I4 --> CHK{"time_since_last ≥ min_interval?"}
    CHK -- sì --> SEND["Invia fino a 5 eventi LV_EVENT_KEY<br/>(passo = ±1 ciascuno, direzione = LV_KEY_LEFT/RIGHT)"]
    CHK -- no --> SKIP["Salta (data->state = RELEASED)"]
```

- Massimo 5 eventi per chiamata di callback, per impedire un accumulo a cascata nella coda LVGL durante le rotazioni rapide.
- Il flag di compilazione `ENCODER_INVERT_ROTATION` inverte `clicks` prima della mappatura della direzione, consentendo il montaggio fisico in qualsiasi orientamento senza modifiche al driver.

---

## Integrazione del risveglio

Tutte e quattro le callback del BSP partecipano all'**activity manager** per supportare le funzionalità di riduzione della luminosità e di sospensione dello schermo:

```mermaid
sequenceDiagram
    participant DRV as "driver phy_*"
    participant CB as "callback di lettura BSP"
    participant AM as "activity_process_event()"
    participant UI as "Schermata LVGL attiva"

    CB->>DRV: legge lo stato dell'hardware
    DRV-->>CB: stato modificato
    CB->>AM: activity_process_event()
    alt Il sistema era in sleep
        AM-->>CB: restituisce false (evento di risveglio)
        CB->>CB: consuma l'input - NON inviarlo all'interfaccia
        Note over CB: Previene jog/azioni accidentali al risveglio
    else Il sistema era già attivo
        AM-->>CB: restituisce true
        CB->>UI: lv_obj_send_event(active_screen, …, &control_event)
    end
```

**Differenza principale:** `phy_switch_read()` restituisce `ESP_ERR_INVALID_RESPONSE` per combinazioni GPIO non valide (rumore di transizione meccanica). Il `switch_read_cb` del BSP salta completamente `activity_process_event()` in questo caso, impedendo risvegli accidentali dovuti al rimbalzo dell'interruttore tra le posizioni.

---

## Ciclo di vita dell'encoder PCNT

```mermaid
stateDiagram-v2
    [*] --> Unconfigured
    Unconfigured --> Configured : phy_encoder_configure()
    note right of Configured
        Unità PCNT creata
        Due canali a quadratura installati
        Filtro glitch impostato (500 ns)
        Watch point: limiti superiore + inferiore
        Callback ISR registrata
        Coda creata (profondità 10)
        Contatore azzerato e avviato
    end note
    Configured --> Counting : pcnt_unit_start()
    Counting --> Counting : pcnt_unit_get_count() + clear [a ogni lettura]
    Counting --> LimitHit : Watch point attivato → ISR → coda
    LimitHit --> Counting : phy_encoder_read() svuota la coda → azzera l'accumulatore
    Counting --> Unconfigured : phy_encoder_deinit()
    note right of Unconfigured
        pcnt_unit_stop()
        pcnt_unit_disable()
        pcnt_del_unit()
        vQueueDelete()
        Variabili di stato azzerate
    end note
```

---

## Matrice di supporto delle schede

| Scheda | Pulsanti | Encoder | Potenziometro | Interruttore | Touch |
|---|:---:|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — | ✅ |
| `esp32_3248s035c/r` | — | — | — | — | ✅ |
| `esp32s3_4827s043c` | — | — | — | — | ✅ |
| `esp32s3_8048s043c/050c/070c` | — | — | — | — | ✅ |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — | ✅ |
| `esp32s3_hmi43v3` | — | — | — | — | ✅ |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — | ✅ |
| `dlc32_max_lcd` | — | — | — | — | ✅ |
| `fysetc_wifi_pro` | — | — | — | — | — |

I driver dei controller touch per tutte le schede sono trattati in [bsp_touch_controllers.md](bsp_touch_controllers.md).

---

## Riepilogo dell'uso delle periferiche ESP-IDF

| Driver | Periferica ESP-IDF | API principale |
|---|---|---|
| `phy_buttons` | GPIO | `gpio_config()`, `gpio_get_level()` |
| `phy_encoder` | PCNT (Pulse Counter Unit) | `pcnt_new_unit()`, `pcnt_new_channel()`, `pcnt_unit_register_event_callbacks()`, `pcnt_unit_get_count()` |
| `phy_potentiometer` | ADC Oneshot | `adc_oneshot_new_unit()`, `adc_oneshot_config_channel()`, `adc_oneshot_read()` |
| `phy_switch` | GPIO | `gpio_config()`, `gpio_get_level()` |

> **Nota sulla memoria:** Lo stato di tutti i driver è contenuto in variabili statiche. Dopo `phy_encoder_configure()` non si verifica alcuna allocazione nell'heap (che alloca una coda FreeRTOS di profondità 10 per gli eventi PCNT). Ciò soddisfa il vincolo del progetto secondo cui i percorsi critici evitano l'allocazione nell'heap a runtime. Consulta `docs/guides/esp32_memory_constraints.md` per la politica di allocazione completa.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Contiene il `board_init()` del BSP che chiama `phy_*_configure()` e registra le callback indev LVGL |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Definisce `control_event_t`, `control_family_t` e ID di eventi LVGL personalizzati utilizzati dai chiamanti di questo modulo |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Sottosistema di input parallelo per touch capacitivo/resistivo; condivide lo stesso ciclo di vita `board_init` del BSP |
| [bsp_bus_drivers.md](bsp_bus_drivers.md) | Driver del bus I2C/SPI usati dai controller touch; nessuna dipendenza diretta dai driver `phy_*` |
| [bsp_sensor_analog.md](bsp_sensor_analog.md) | Driver di sensore ADC di uso generale; `phy_potentiometer` è un'istanza specializzata dello stesso pattern ADC oneshot |
| [cnc_common_screens.md](cnc_shared.md) | Schermate dell'interfaccia CNC che consumano gli eventi `control_event_t` provenienti da pulsanti, encoder, potenziometro e interruttore |
