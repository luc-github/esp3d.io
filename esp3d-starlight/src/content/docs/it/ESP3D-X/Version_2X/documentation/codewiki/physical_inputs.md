---
title: "Modulo di input fisici"
---

# Modulo di input fisici

## Introduzione

Il modulo **physical_inputs** fornisce driver hardware di basso livello per i dispositivi di input discreti e non touch usati sulle schede pulsantiera CNC. È l'unico sotto-modulo del livello BSP che si occupa esclusivamente di controlli meccanici azionati dall'utente: pulsanti, un encoder rotativo quadraturale, un selettore a più posizioni e un potenziometro analogico.

Ogni driver è autonomo: espone un ciclo di vita **configure / read / deinit** e resta indipendente dalla scheda. Il cablaggio specifico della scheda (numeri GPIO, canali ADC, politica di pull-up, tempi di debounce, ecc.) viene iniettato a runtime tramite strutture di configurazione tipizzate, mantenendo il codice del driver condiviso tra tutte le varianti di scheda supportate.

Il modulo si trova in:

```
hardware/common/drivers/
├── phy_buttons/
│   ├── phy_buttons_config.h        ← configuration type
│   └── phy_buttons.h / .c          ← implementation
├── phy_encoder/
│   ├── phy_encoder_config.h        ← configuration type
│   └── phy_encoder.h / .c          ← implementation (PCNT-based)
├── phy_potentiometer/
│   ├── phy_potentiometer_config.h  ← configuration type
│   └── phy_potentiometer.h / .c    ← implementation (ADC oneshot)
└── phy_switch/
    ├── phy_switch_config.h         ← configuration type
    └── phy_switch.h / .c           ← implementation
```

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph physical_inputs["physical_inputs - hardware/common/drivers"]
        BTN["phy_buttons\nGPIO + debounce\n3 push-buttons"]
        ENC["phy_encoder\nESP-IDF PCNT\nquadrature decoding"]
        POT["phy_potentiometer\nADC oneshot\nwiper position"]
        SWT["phy_switch\nGPIO + debounce\n4-position selector"]
    end

    subgraph bsp["Livello BSP - boards/pibot_pendant_v1_0/components/bsp"]
        BI["board_init()\ninit_lvgl()"]
        BRC["button_read_cb()"]
        ERC["encoder_read_cb()"]
        PRC["potentiometer_read_cb()"]
        SRC["switch_read_cb()"]
    end

    subgraph lvgl_indev["Livello dispositivi di input LVGL"]
        BTN_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(buttons)"]
        ENC_INDEV["lv_indev\nLV_INDEV_TYPE_ENCODER"]
        POT_INDEV["lv_indev\nLV_INDEV_TYPE_POINTER\n(potentiometer)"]
        SWT_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(switch)"]
    end

    subgraph events["Sistema di eventi di controllo"]
        CE["control_event_t\nDescrittore di evento unificato"]
        CEI["control_events_init()\nCodici evento LVGL personalizzati"]
    end

    SCR["Schermata attiva\nlv_screen_active()"]

    BTN -->|"phy_buttons_read()"| BRC
    ENC -->|"phy_encoder_read()"| ERC
    POT -->|"phy_potentiometer_read()"| PRC
    SWT -->|"phy_switch_read()"| SRC

    BRC --> BTN_INDEV
    ERC --> ENC_INDEV
    PRC --> POT_INDEV
    SRC --> SWT_INDEV

    BTN_INDEV -->|"LV_EVENT_PRESSED / RELEASED\n+ control_event_t"| SCR
    ENC_INDEV -->|"LV_EVENT_KEY\n+ control_event_t"| SCR
    POT_INDEV -->|"LV_EVENT_POTENTIOMETER_CHANGED\n+ control_event_t"| SCR
    SWT_INDEV -->|"LV_EVENT_SWITCH_PRESSED / RELEASED\n+ control_event_t"| SCR

    BI -->|"phy_buttons_configure()"| BTN
    BI -->|"phy_encoder_configure()"| ENC
    BI -->|"phy_potentiometer_configure()"| POT
    BI -->|"phy_switch_configure()"| SWT
    BI --> CEI
    CEI --> CE
```

---

## Descrizione dei componenti

### 1. `phy_buttons` — Pulsanti fisici

**File:** `phy_buttons_config.h`, `phy_buttons.h`, `phy_buttons.c`

Gestisce fino a **3 pulsanti indipendenti** collegati a pin GPIO. Il driver gestisce internamente il debounce e la polarità del livello attivo, esponendo una semplice interfaccia di lettura basata su un array di booleani.

#### Struttura di configurazione

```c
typedef struct {
    gpio_num_t button_pins[3]; // GPIO pins for the 3 buttons
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
    bool       active_low;      // true = pressed when GPIO reads 0
} phy_buttons_config_t;
```

| Campo              | Tipo         | Descrizione                                            |
|--------------------|--------------|--------------------------------------------------------|
| `button_pins[3]`   | `gpio_num_t` | Numeri GPIO, uno per pulsante (indice 0–2)             |
| `pullups_enabled`  | `bool`       | Abilita le resistenze di pull-up interne di ESP-IDF    |
| `debounce_ms`      | `uint32_t`   | Filtro antirimbalzo dei contatti, tipicamente 20–50 ms |
| `active_low`       | `bool`       | `true` per pulsanti collegati a GND; `false` per il lato VCC |

#### API

| Funzione | Descrizione |
|---|---|
| `phy_buttons_configure(const phy_buttons_config_t *)` | Inizializza i pin GPIO e lo stato del debounce |
| `phy_buttons_read(bool states[3])` | Riempie `states[]` con lo stato corrente premuto/rilasciato |
| `phy_buttons_deinit(void)` | Libera le risorse GPIO |

---

### 2. `phy_encoder` — Encoder rotativo quadraturale

**File:** `phy_encoder_config.h`, `phy_encoder.h`, `phy_encoder.c`

Implementa la decodifica quadraturale accelerata hardware tramite la periferica **PCNT (Pulse Counter)** di ESP-IDF. Due canali PCNT decodificano entrambi i fronti di entrambi i segnali di fase (**risoluzione 4×**). I watch point attivano le callback ISR quando il contatore raggiunge i limiti configurati, così una rotazione veloce non viene mai persa silenziosamente.

#### Struttura di configurazione

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool       pullups_enabled;     // Enable internal pull-ups
    uint32_t   debounce_us;         // Informational; hardware uses pcnt_glitch_ns
    uint32_t   min_step_interval_us;// Reserved — not used in PCNT mode
    uint32_t   steps_per_rev;       // Mechanical steps per revolution
    int32_t    pcnt_high_limit;     // PCNT upper bound before auto-reset
    int32_t    pcnt_low_limit;      // PCNT lower bound before auto-reset
    uint32_t   pcnt_glitch_ns;      // Hardware glitch filter threshold in nanoseconds
} phy_encoder_config_t;
```

| Campo | Descrizione |
|---|---|
| `pin_a` / `pin_b` | Connessioni GPIO delle fasi A e B (coppia di segnali in quadratura) |
| `steps_per_rev` | Usata dai livelli superiori per convertire i click grezzi → rivoluzioni |
| `pcnt_high_limit` / `pcnt_low_limit` | Punti di controllo ISR; il contatore PCNT si azzera automaticamente a questi limiti per impedire il riavvolgimento |
| `pcnt_glitch_ns` | Debounce hardware; il valore predefinito di 500 ns bilancia il rifiuto del rumore e la sensibilità |

#### API

| Funzione | Descrizione |
|---|---|
| `phy_encoder_configure(const phy_encoder_config_t *)` | Inizializza l'unità PCNT, entrambi i canali, i punti di controllo e la coda ISR |
| `phy_encoder_read(int32_t *steps)` | Restituisce i click di delta dall'ultima lettura; azzera il contatore PCNT interno |
| `phy_encoder_get_total_steps(int32_t *total_steps)` | Restituisce i passi totali accumulati dall'inizializzazione |
| `phy_encoder_reset_steps(void)` | Azzera l'accumulatore totale dei passi |
| `phy_encoder_get_config(phy_encoder_config_t *)` | Copia in uscita la configurazione corrente |
| `phy_encoder_deinit(void)` | Ferma, disabilita ed elimina l'unità PCNT; libera la coda FreeRTOS |

#### Callback ISR PCNT interna

```c
// ISR context — sends the watch-point value to the FreeRTOS queue
static bool encoder_pcnt_on_reach(pcnt_unit_handle_t unit,
                                  const pcnt_watch_event_data_t *edata,
                                  void *user_ctx);
```

Esegue in **contesto ISR**. Invia il valore del watch-point a `encoder_queue` tramite `xQueueSendFromISR`. La funzione principale `phy_encoder_read()` svuota la coda: se trova un evento di limite, azzera il contatore PCNT e pulisce `accumulated_pulses`.

#### Decodifica a quadratura 4× — configurazione dei canali

```mermaid
graph LR
    subgraph ChanA["Canale PCNT A  (fronti su pin_a, livello su pin_b)"]
        A1["Rising edge → +1\nwhen pin_b = LOW"]
        A2["Falling edge → −1\nwhen pin_b = LOW"]
        A3["INVERSE action\nwhen pin_b = HIGH"]
    end
    subgraph ChanB["Canale PCNT B  (fronti su pin_b, livello su pin_a)"]
        B1["Rising edge → +1\nwhen pin_a = HIGH"]
        B2["Falling edge → −1\nwhen pin_a = HIGH"]
        B3["INVERSE action\nwhen pin_a = LOW"]
    end
    formula["4 PCNT counts = 1 logical click\nclicks = accumulated_pulses / 4"]
```

Ogni frontale su entrambi i canali contribuisce al conteggio. `phy_encoder_read()` converte le unità grezze PCNT in click logici:

```c
int32_t new_clicks = accumulated_pulses / 4;
int32_t clicks     = new_clicks - encoder_steps; // delta since last read
```

---

### 3. `phy_potentiometer` — potenziometro analogico

**File:** `phy_potentiometer_config.h`, `phy_potentiometer.h`, `phy_potentiometer.c`

Legge un segnale di posizione continuo da un potenziometro resistivo tramite l'API **ADC oneshot** di ESP-IDF. Il valore grezzo ADC a 12 bit viene opzionalmente mediato su più campioni per ridurre il rumore prima di essere restituito al chiamante.

#### Struttura di configurazione

```c
typedef struct {
    gpio_num_t      pin;             // GPIO pin connected to wiper
    adc_channel_t   channel;         // ADC channel number
    adc_bitwidth_t  width;           // ADC resolution (typically ADC_BITWIDTH_12)
    adc_atten_t     atten;           // Input voltage range (attenuation)
    bool            filter_enabled;  // Enable sample averaging
    uint32_t        filter_samples;  // Number of samples to average
} phy_potentiometer_config_t;
```

| Campo | Descrizione |
|---|---|
| `channel` | Mappato da `pin` utilizzando le assegnazioni di canale ADC specifiche della scheda |
| `width` | `ADC_BITWIDTH_12` → intervallo grezzo 0–4095 |
| `atten` | `ADC_ATTEN_DB_11` → scala intera ≈ 3,3 V (il più comune) |
| `filter_enabled` / `filter_samples` | Media su più campioni; riduce il rumore dell'ADC a costo di una maggiore latenza |

#### API

| Funzione | Descrizione |
|---|---|
| `phy_potentiometer_configure(const phy_potentiometer_config_t *)` | Inizializza l'handle ADC oneshot e la calibrazione del canale |
| `phy_potentiometer_read(uint32_t *value)` | Legge il valore grezzo dell'ADC (0–4095); restituisce `ESP_ERR_INVALID_RESPONSE` se la variazione è inferiore alla soglia del driver |
| `phy_potentiometer_deinit(void)` | Elimina l'handle ADC oneshot |

---

### 4. `phy_switch` — Selettore rotativo a 4 posizioni

**File:** `phy_switch_config.h`, `phy_switch.h`, `phy_switch.c`

Decodifica un **selettore rotativo a 3 fili e 4 posizioni** in cui ogni posizione del selettore attiva una combinazione unica di 3 ingressi GPIO. Il driver verifica che il pattern di bit GPIO sia uno stato valido noto prima di segnalare una posizione e restituisce `ESP_ERR_INVALID_RESPONSE` durante gli stati di transizione meccanica.

#### Struttura di configurazione

```c
typedef struct {
    gpio_num_t pins[3];        // Three GPIO pins encoding the 4 positions
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
} phy_switch_config_t;
```

| Campo | Descrizione |
|---|---|
| `pins[3]` | Ogni pin codifica un bit dello stato a 4 posizioni |
| `pullups_enabled` | Abilita i pull-up GPIO (il cursore porta un pin a GND in ogni posizione) |
| `debounce_ms` | Impedisce transizioni spurie durante la commutazione dei contatti meccanici |

#### API

| Funzione | Descrizione |
|---|---|
| `phy_switch_configure(const phy_switch_config_t *)` | Inizializza i pin GPIO |
| `phy_switch_read(bool states[4])` | Riempie `states[]` con lo stato a 4 posizioni decodificato; restituisce `ESP_ERR_INVALID_RESPONSE` per schemi di pin non validi |
| `phy_switch_deinit(void)` | Rilascia le risorse GPIO |

> **Importante:** il `switch_read_cb` del BSP tratta `ESP_ERR_INVALID_RESPONSE` come un'operazione nulla silenziosa e **non** chiama `activity_process_event()` per gli stati non validi. Questo impedisce risvegli fantasma del display durante il rimbalzo dei contatti meccanici tra le posizioni.

---

## Flusso dei dati

```mermaid
sequenceDiagram
    participant HW as Hardware (GPIO / ADC / PCNT)
    participant DRV as Driver phy_*
    participant CB as *_read_cb (BSP)
    participant ACT as activity_manager
    participant LVGL as Timer indev LVGL (~10 ms)
    participant SCR as Schermata attiva

    LVGL->>CB: tick di polling
    CB->>DRV: phy_*_read()
    DRV->>HW: lettura GPIO / contatore PCNT / ADC
    HW-->>DRV: valore grezzo
    DRV-->>CB: stato elaborato / delta

    alt Ingresso modificato (soglia superata)
        CB->>ACT: activity_process_event()
        ACT-->>CB: true = normale / false = risveglio
        alt Funzionamento normale
            CB->>SCR: lv_obj_send_event(active_screen, EVENT_CODE, &control_event_t)
            SCR-->>CB: LV_RES_OK
        else Ciclo di risveglio (lo schermo era in sospensione)
            CB-->>LVGL: Consuma l'evento silenziosamente, nessuna notifica all'interfaccia
        end
    else Nessuna modifica o stato non valido
        CB-->>LVGL: LV_INDEV_STATE_RELEASED
    end
```

---

## Sistema di eventi di controllo

Tutti e quattro i tipi di ingresso fisico condividono un descrittore di eventi unificato che viene passato come `user_data` nelle callback di evento LVGL:

```c
// boards/pibot_pendant_v1_0/components/bsp/control_event.h
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle (set per callback)
    uint32_t         btn_id;         // Button/switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type of the source
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS | CONTROL_FAMILY_ENCODER
                                     // | CONTROL_FAMILY_POTENTIOMETER | CONTROL_FAMILY_SWITCH
    int32_t          steps;          // Encoder: ±1 per click; Pot: mapped 0–100 value
    uint32_t         press_duration; // Buttons: ms held before release; others: 0
} control_event_t;
```

Le istanze statiche `control_event_t` sono dichiarate per callback (non allocate nell'heap per singolo evento), evitando qualsiasi allocazione dinamica nel percorso critico del polling.

### Codici di evento LVGL personalizzati

Due codici di evento LVGL aggiuntivi vengono registrati all'avvio da `control_events_init()` (chiamato alla fine di `board_init()`):

| Codice evento | Callback di origine | Significato |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `switch_read_cb` | Interruttore spostato in una nuova posizione valida |
| `LV_EVENT_SWITCH_RELEASED` | `switch_read_cb` | Interruttore che lascia una posizione (transizione in corso) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `potentiometer_read_cb` | Valore del cursore modificato oltre la soglia adattiva |

Codici di evento LVGL standard usati per gli ingressi rimanenti:

| Codice evento | Callback di origine | Significato |
|---|---|---|
| `LV_EVENT_PRESSED` | `button_read_cb` | Pulsante premuto |
| `LV_EVENT_RELEASED` | `button_read_cb` | Pulsante rilasciato (trasporta `press_duration`) |
| `LV_EVENT_KEY` | `encoder_read_cb` | Encoder ruotato: `LV_KEY_LEFT` o `LV_KEY_RIGHT` |

---

## Integrazione LVGL

Ogni ingresso fisico è registrato come **dispositivo di input LVGL** (`lv_indev_t`) all'interno di `init_lvgl()`, protetto da un flag di funzionalità a tempo di compilazione:

```mermaid
graph TD
    subgraph init_lvgl["init_lvgl() - registrazione condizionale di indev"]
        T["ESP3D_TOUCH_FEATURE"]                 --> TI["lv_indev  TYPE_POINTER\ntouch_read_cb  (polling di 10 ms)"]
        B["ESP3D_HARDWARE_BUTTONS_FEATURE"]       --> BI["lv_indev  TYPE_BUTTON\nbutton_read_cb  (3 punti virtuali)"]
        E["ESP3D_HARDWARE_ENCODER_FEATURE"]       --> EI["lv_indev  TYPE_ENCODER\nencoder_read_cb"]
        S["ESP3D_HARDWARE_SWITCH_FEATURE"]        --> SI["lv_indev  TYPE_BUTTON\nswitch_read_cb  (4 punti virtuali)"]
        P["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"] --> PI["lv_indev  TYPE_POINTER\npotentiometer_read_cb"]
    end
```

> ⚠️ **Sicurezza del thread LVGL:** tutte le funzioni `*_read_cb` vengono eseguite sul **Core 1** all'interno del task timer di LVGL. Non devono mai bloccarsi, non devono mai eseguire allocazioni dinamiche nel percorso critico e devono completarsi rapidamente. Il task LVGL deve rimanere reattivo in ogni momento — consulta [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per i vincoli globali di LVGL.

### Encoder: limitazione adattiva della frequenza

La callback dell'encoder applica un throttling adattivo alla velocità prima di inoltrare `LV_EVENT_KEY`, per evitare che LVGL venga sovraccaricato durante una rotazione rapida:

| Tempo trascorso dall'ultimo evento inviato | Intervallo minimo di invio |
|---|---|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms |
| < soglia veloce | 10 ms |

Inoltre, il numero di eventi per tick di polling è limitato a `max_events_per_call = 5`. La direzione può essere opzionalmente invertita tramite il flag di compilazione `ENCODER_INVERT_ROTATION`.

### Potenziometro: soglia adattiva

La callback del potenziometro utilizza una strategia di isteresi per distinguere l'input reale dell'utente dal rumore dell'ADC. I valori grezzi dell'ADC (0–4095) vengono mappati linearmente su 0–100 prima di applicare la soglia:

| Condizione | Soglia di variazione mappata |
|---|---|
| Dopo `POT_INACTIVITY_THRESHOLD_MS` di inattività | `POT_WAKE_THRESHOLD_MAPPED` (alta) |
| Inversione di direzione durante l'uso attivo | 1 unità |
| Valore decrescente durante l'uso attivo | 2 unità |
| Valore crescente durante l'uso attivo | 3 unità |

### Pulsante: consumo al risveglio

Quando la pressione di un pulsante sveglia il sistema dal sonno del display, quel specifico ciclo di pressione e rilascio viene consumato completamente (non viene inoltrato alla schermata attiva):

```c
if (activity_process_event()) {
    // System was already awake — dispatch LV_EVENT_PRESSED normally
    button_consumed_for_wakeup[i] = false;
} else {
    // System just woke up — suppress this press event
    button_consumed_for_wakeup[i] = true;
}
// The subsequent LV_EVENT_RELEASED for a consumed press is also suppressed.
```

---

## Sequenza di inizializzazione

```mermaid
flowchart TD
    A["board_init()"] --> B["activity_manager_init()"]
    B --> C["Display driver init\n(ILI9341 SPI + backlight)"]
    C --> D{"ESP3D_TOUCH_FEATURE?"}
    D -->|Sì| E["init_touch_controller()"]
    D -->|No| F
    E --> F{"ESP3D_HARDWARE_BUTTONS_FEATURE?"}
    F -->|Sì| G["phy_buttons_configure()"]
    F -->|No| H
    G --> H{"ESP3D_HARDWARE_ENCODER_FEATURE?"}
    H -->|Sì| I["phy_encoder_configure()\nPCNT unit + ISR queue"]
    H -->|No| J
    I --> J{"ESP3D_HARDWARE_SWITCH_FEATURE?"}
    J -->|Sì| K["phy_switch_configure()"]
    J -->|No| L
    K --> L{"ESP3D_HARDWARE_POTENTIOMETER_FEATURE?"}
    L -->|Sì| M["phy_potentiometer_configure()\nGestione ADC one-shot"]
    L -->|No| N
    M --> N["init_lvgl()\nCrea lv_indev per ogni funzionalità abilitata"]
    N --> O["control_events_init()\nRegistra ID di evento LVGL personalizzati"]
    O --> P["Scheda pronta"]
```

---

## Matrice di supporto delle schede

Il codice del driver degli ingressi fisici è condiviso tra tutte le schede tramite `hardware/common/drivers/`. Attualmente solo `pibot_pendant_v1_0` abilita tutti e quattro i tipi di ingresso fisico tramite i propri feature flag:

| Scheda | Pulsanti (3×) | Encoder | Interruttore (4 posizioni) | Potenziometro |
|---|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — |
| `esp32_3248s035c` | — | — | — | — |
| `esp32_3248s035r` | — | — | — | — |
| `esp32s3_4827s043c` | — | — | — | — |
| `esp32s3_8048*` (pannelli touch) | — | — | — | — |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — |
| `esp32s3_hmi43v3` | — | — | — | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — |
| `dlc32_max_lcd` | — | — | — | — |
| `fysetc_wifi_pro` | — | — | — | — |

Le schede prive di ingressi fisici seguono lo stesso schema `board_init`; le chiamate `phy_*_configure()` sono assenti perché i relativi feature flag sono impostati su `OFF` nei rispettivi `CMakeLists.txt`.

---

## Vincoli di memoria e tempo reale

| Driver | Allocazione heap | Uso delle interruzioni |
|---|---|---|
| `phy_buttons` | Nessuna — solo stato GPIO statico | Nessuno |
| `phy_encoder` | `xQueueCreate(10)` una volta al momento di `configure` | `encoder_pcnt_on_reach` viene eseguito nell'ISR; viene usato solo `xQueueSendFromISR` |
| `phy_potentiometer` | Gestore ADC oneshot una volta al momento di `configure` | Nessuno |
| `phy_switch` | Nessuna — solo stato GPIO statico | Nessuno |

**Nessuna allocazione dinamica** avviene durante il funzionamento normale (dopo il completamento di `board_init`). L'ISR dell'encoder usa esclusivamente `xQueueSendFromISR`, l'unica chiamata FreeRTOS sicura dal contesto ISR. Tutte le callback di lettura del BSP usano solo variabili locali allocate sullo stack e variabili `static` per evitare la frammentazione dell'heap. Consulta [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per la politica di allocazione a livello di piattaforma.

---

## Mappa delle dipendenze

```mermaid
graph LR
    physical_inputs --> ESP_IDF_GPIO["ESP-IDF\ndriver/gpio.h\npulsanti + interruttore"]
    physical_inputs --> ESP_IDF_PCNT["ESP-IDF\ndriver/pulse_cnt.h\nsolo encoder"]
    physical_inputs --> ESP_IDF_ADC["ESP-IDF\nesp_adc/adc_oneshot.h\nsolo potenziometro"]
    physical_inputs --> FREERTOS["Coda FreeRTOS\nISR PCNT → task di lettura"]
    physical_inputs --> ESP3D_LOG["esp3d_log\nmacro di logging"]

    BSP["BSP board_init\nboards/pibot_pendant_v1_0"] --> physical_inputs
    BSP --> LVGL_INDEV["LVGL lv_indev API"]
    BSP --> ACT["activity_manager\ncomponents/esp3d_activity_manager"]
```

- **Driver GPIO di ESP-IDF** — usato da `phy_buttons` e `phy_switch` per l'I/O digitale.
- **Driver PCNT di ESP-IDF** — usato esclusivamente da `phy_encoder` per la decodifica quadraturale hardware.
- **ADC oneshot di ESP-IDF** — usato esclusivamente da `phy_potentiometer`.
- **Coda FreeRTOS** — collega la ISR del PCNT a `phy_encoder_read()` nel contesto del task.
- **`esp3d_log`** — vedi [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) per l'uso delle macro e i livelli di log.
- **`activity_manager`** — chiamato dalle callback del BSP (non dai driver) per mantenere l'attività del display e rilevare i cicli di risveglio.
- **LVGL** — i dispositivi di input vengono registrati dal livello BSP, non dai driver stessi. Vedi [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) e [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per sapere come le schermate consumano i payload `control_event_t`.

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Come le schermate dell'interfaccia web consumano i dispositivi di input LVGL |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Pattern di gestione degli eventi delle schermate e regole del thread LVGL |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Come gli input fisici attivano le transizioni tra le schermate |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Driver di display SPI/RGB/i80 inizializzati insieme in `board_init` |
| [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Assegnazioni dei pin GPIO, schemi e layout della scheda |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Vincoli dell'heap ESP32 e regole di allocazione |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Uso delle macro di log, livelli e flusso di lavoro di debug |
