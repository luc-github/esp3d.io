---
title: "Inizializzazione della scheda BSP — Ingressi fisici"
---

# Inizializzazione della scheda BSP — Ingressi fisici

## Panoramica

Il modulo `bsp_board_initialization_inputs` contiene le quattro callback di lettura dei dispositivi di input (indev) LVGL che collegano l'hardware fisico grezzo al sistema di eventi di LVGL sulla scheda **PiBot CNC Pendant v1.0**. È l'unica scheda del firmware multi-scheda che include questo modulo, perché è l'unico target che integra un pannello di controllo fisico completo oltre a un touchscreen.

Le quattro callback definite qui sono:

| Callback | Guard | Dispositivo fisico | Tipo indev LVGL |
|---|---|---|---|
| `button_read_cb` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 3 pulsanti | `LV_INDEV_TYPE_BUTTON` |
| `encoder_read_cb` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Encoder rotativo a quadratura | `LV_INDEV_TYPE_ENCODER` |
| `switch_read_cb` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Selettore a 4 posizioni | `LV_INDEV_TYPE_BUTTON` |
| `potentiometer_read_cb` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Potenziometro analogico (ADC) | `LV_INDEV_TYPE_POINTER` |

Tutte e quattro le callback condividono lo stesso contratto di progettazione:

1. **Lettura** dello stato hardware grezzo dal driver fisico sottostante (vedi [bsp_physical_inputs.md](bsp_physical_inputs.md)).
2. **Validazione** delle variazioni di stato con il rilevamento di frontiera — solo le transizioni generano eventi, non i livelli mantenuti.
3. **Filtraggio** degli eventi attraverso `activity_manager`, così che il primo input dopo un timeout del display svegli lo schermo senza attivare un'azione funzionale.
4. **Invio** di un payload `control_event_t` tipizzato alla schermata LVGL attiva tramite `lv_obj_send_event()`.

Le callback sono *registrate* all'interno di `init_lvgl()` (vedi [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)) e i codici di evento LVGL personalizzati che utilizzano sono registrati da `control_events_init()` (vedi [bsp_bsp_control_events.md](bsp_bsp_control_events.md)).

---

## Posizione del modulo

| Attributo | Valore |
|---|---|
| **File sorgente** | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` |
| **Scheda** | solo `pibot_pendant_v1_0` |
| **Modulo genitore** | [bsp_board_initialization.md](bsp_board_initialization.md) |
| **Moduli fratelli** | [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md), [bsp_board_initialization_display.md](bsp_board_initialization_display.md), [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) |
| **Driver fisici** | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Tipi di evento** | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph BSP_Layer["BSP - pibot_pendant_v1_0"]
        BI["board_init()"]
        IL["init_lvgl()"]
        CE["control_events_init()"]

        subgraph Callbacks["Callback di input (questo modulo)"]
            BRC["button_read_cb()"]
            ERC["encoder_read_cb()"]
            SRC["switch_read_cb()"]
            PRC["potentiometer_read_cb()"]
        end
    end

    subgraph Physical_Drivers["Driver di input fisici\nbsp_physical_inputs"]
        PB["phy_buttons_read()"]
        PE["phy_encoder_read()"]
        PS["phy_switch_read()"]
        PP["phy_potentiometer_read()"]
    end

    subgraph LVGL_Layer["Framework Indev LVGL"]
        BINDEV["button_indev\nLV_INDEV_TYPE_BUTTON"]
        EINDEV["encoder_indev\nLV_INDEV_TYPE_ENCODER"]
        SINDEV["switch_indev\nLV_INDEV_TYPE_BUTTON"]
        PINDEV["potentiometer_indev\nLV_INDEV_TYPE_POINTER"]
    end

    subgraph Application["Livello applicazione"]
        AM["activity_manager\nactivity_process_event()"]
        AS["Schermata LVGL attiva\nlv_screen_active()"]
    end

    BI --> IL
    BI --> CE
    IL --> BINDEV & EINDEV & SINDEV & PINDEV

    BINDEV -- "poll di read_cb" --> BRC
    EINDEV -- "read_cb poll" --> ERC
    SINDEV -- "read_cb poll" --> SRC
    PINDEV -- "read_cb poll" --> PRC

    BRC --> PB
    ERC --> PE
    SRC --> PS
    PRC --> PP

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC -- "control_event_t\nLV_EVENT_PRESSED / RELEASED" --> AS
    ERC -- "control_event_t\nLV_EVENT_KEY" --> AS
    SRC -- "control_event_t\nLV_EVENT_SWITCH_PRESSED / RELEASED" --> AS
    PRC -- "control_event_t\nLV_EVENT_POTENTIOMETER_CHANGED" --> AS
```

---

## Flusso dei dati

```mermaid
flowchart LR
    HW["Hardware fisico\nGPIO / PCNT / ADC"]

    subgraph PHY["driver phy_*"]
        PB["phy_buttons_read(states[3])"]
        PE["phy_encoder_read(&clicks)"]
        PS["phy_switch_read(states[4])"]
        PP["phy_potentiometer_read(&adc_value)"]
    end

    subgraph CBACKS["Callback BSP (questo modulo)"]
        BRC["button_read_cb\nrilevamento fronte x3\ngating del wake-up\ntracciamento press_duration"]
        ERC["encoder_read_cb\nregolazione adattiva della velocità\nopzione di inversione rotazione\nmax 5 eventi / poll"]
        SRC["switch_read_cb\nrilevamento fronte x4\nrifiuto stato non valido"]
        PRC["potentiometer_read_cb\nmappatura ADC a 0..100\nsoglia adattiva\ntracciamento della direzione"]
    end

    subgraph EVENTS["Eventi LVGL inviati alla schermata attiva"]
        E1["LV_EVENT_PRESSED\nLV_EVENT_RELEASED\n(CONTROL_FAMILY_BUTTONS)"]
        E2["LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"]
        E3["LV_EVENT_SWITCH_PRESSED\nLV_EVENT_SWITCH_RELEASED\n(CONTROL_FAMILY_SWITCH)"]
        E4["LV_EVENT_POTENTIOMETER_CHANGED\n(CONTROL_FAMILY_POTENTIOMETER)"]
    end

    AM["activity_manager\nwake-up arbitration"]

    HW --> PB & PE & PS & PP
    PB --> BRC
    PE --> ERC
    PS --> SRC
    PP --> PRC

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC --> E1
    ERC --> E2
    SRC --> E3
    PRC --> E4
```

---

## Payload `control_event_t`

Tutte e quattro le callback riempiono una struct `control_event_t` e la passano come puntatore user-data dell'evento LVGL. La schermata che riceve l'evento esamina `family_id` per distinguere la sorgente di input quando più tipi di indev sono attivi simultaneamente.

```c
typedef struct {
    lv_indev_t      *indev;          // Handle of the LVGL indev that fired
    uint32_t         btn_id;         // Button / switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type
    control_family_t family_id;      // BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;          // Encoder: +/-1 per click  |  Potentiometer: 0-100
    uint32_t         press_duration; // Buttons: hold time ms    |  others: 0
} control_event_t;
```

| Callback | `btn_id` | `family_id` | `steps` | `press_duration` |
|---|---|---|---|---|
| `button_read_cb` | 0 / 1 / 2 | `CONTROL_FAMILY_BUTTONS` | 0 | ms dalla pressione |
| `encoder_read_cb` | 0 | `CONTROL_FAMILY_ENCODER` | +1 o -1 | 0 |
| `switch_read_cb` | 0 / 1 / 2 / 3 | `CONTROL_FAMILY_SWITCH` | 0 | 0 |
| `potentiometer_read_cb` | 0 | `CONTROL_FAMILY_POTENTIOMETER` | 0-100 | 0 |

---

## Dettagli delle callback

### `button_read_cb`

**Guardia:** `ESP3D_HARDWARE_BUTTONS_FEATURE`  
**Gestisce:** 3 pulsanti (indici 0, 1, 2)  
**Tipo indev LVGL:** `LV_INDEV_TYPE_BUTTON`

La callback utilizza il rilevamento completo dei fronti su tutti e tre i pulsanti all'interno di un singolo poll LVGL. Processa deliberatamente **tutti i fronti di rilascio prima di tutti i fronti di pressione** per evitare di perdere transizioni quando entrambi si verificano nella stessa finestra di poll.

#### Variabili di stato

| Variabile | Scopo |
|---|---|
| `last_states[3]` | Stato precedente di ogni pulsante (rilevamento dei fronti) |
| `button_consumed_for_wakeup[3]` | Segna una pressione che ha causato un risveglio — anche il rilascio associato viene soppresso |
| `press_start_time[3]` | Timestamp (ms) di ogni inizio pressione, usato per calcolare `press_duration` al rilascio |
| `button_events[3]` | `control_event_t` preallocato per pulsante; `btn_id` = 0/1/2, `family_id` = `CONTROL_FAMILY_BUTTONS` |

#### Flusso di elaborazione

```mermaid
flowchart TD
    A["button_read_cb invocata"] --> B["phy_buttons_read(states[3])"]
    B -- "ESP_ERR" --> Z["return - nessun evento"]
    B -- "ESP_OK" --> C

    C["Passata 1: scansiona tutti i pulsanti per RELEASE\nlast=pressed AND current=released"] --> D{{"Transizione trovata\nper il pulsante i?"}}
    D -- "sì" --> E{"consumed_for_wakeup[i]?"}
    E -- "sì" --> F["Azzera il flag\nSalta l'evento di rilascio"]
    E -- "no" --> G["activity_process_event()\nCalcola press_duration\nInvia LV_EVENT_RELEASED con control_event_t"]
    D -- "no" --> H["Continua al Passaggio 2"]
    F --> H
    G --> H

    H["Pass 2: scan all buttons for PRESS\nlast=released AND current=pressed"] --> I{{"Transition found\nfor button i?"}}
    I -- "sì" --> J{"activity_process_event()\nreturns true?"}
    J -- "true (attivo)" --> K["Record press_start_time\nSend LV_EVENT_PRESSED with control_event_t"]
    J -- "false (risveglio)o)" --> L["Set consumed_for_wakeup[i]=true\nSuppress event"]
    I -- "no" --> M["Fine"]
    K --> M
    L --> M
```

#### Eventi inviati

| Evento LVGL | Condizione |
|---|---|
| `LV_EVENT_PRESSED` | Fronte di salita, il sistema era già attivo |
| `LV_EVENT_RELEASED` | Fronte di discesa, la pressione non era un risveglio |

---

### `encoder_read_cb`

**Guardia:** `ESP3D_HARDWARE_ENCODER_FEATURE`  
**Gestisce:** Un singolo encoder rotativo a quadratura (basato su PCNT di ESP32)  
**Tipo indev LVGL:** `LV_INDEV_TYPE_ENCODER`

Il driver dell'encoder accumula i conteggi degli impulsi tra un polling e l'altro. Questa callback converte il conteggio accumulato in eventi `LV_EVENT_KEY` limitati mediante un sistema di velocità adattivo che riduce la latenza nelle rotazioni rapide filtrando comunque il rumore alle velocità lente.

#### Soglie di velocità adattive

| `time_since_last` | `min_interval` applicato | Effetto |
|---|---|---|
| >= `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Rotazione lenta — gating più permissivo |
| >= `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Rotazione normale |
| >= `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Rotazione rapida |
| < `ENCODER_SPEED_THRESHOLD_FAST_MS` | 10 ms | Molto rapida — soppressione minima |

Vengono generati al massimo **5 eventi** per ciclo di polling per prevenire la saturazione della coda di LVGL durante le rotazioni rapide.

#### Flusso di elaborazione

```mermaid
flowchart TD
    A["encoder_read_cb invocato"] --> B["phy_encoder_read(&clicks)"]
    B -- "clicks == 0" --> Z["data->RELEASED, return"]
    B -- "clicks != 0" --> C

    C["Limitazione dell'attività: finestra di 100 ms"] --> D{"activity_process_event()\nrisveglio?"}
    D -- "risveglio (false)" --> Z2["Ignora tutti gli eventi dell'encoder\ndata->RELEASED, return"]
    D -- "attivo (true)" --> E

    E["time_since_last = now - last_output_time"] --> F{"< 10 ms?"}
    F -- "sì" --> Z3["Salta: troppo veloce\ndata->RELEASED, return"]
    F -- "no" --> G

    G["Seleziona min_interval\nin base a time_since_last"] --> H{"time_since_last\n>= min_interval?"}
    H -- "no" --> Z4["Salta\ndata->RELEASED, return"]
    H -- "sì" --> I

    I["Applica il flag ENCODER_INVERT_ROTATION\nstep = +/-1, key = LV_KEY_RIGHT/LEFT\nevents_to_send = min(abs_clicks, 5)"] --> J["Ciclo: invia N x LV_EVENT_KEY\ncon control_event_t.steps = step"]
    J --> K["Aggiorna last_output_time dopo ogni evento"]
```

#### Eventi inviati

| Evento LVGL | `data->key` | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_KEY` (senso orario) | `LV_KEY_RIGHT` | +1 |
| `LV_EVENT_KEY` (senso antiorario) | `LV_KEY_LEFT` | -1 |

---

### `switch_read_cb`

**Protezione:** `ESP3D_HARDWARE_SWITCH_FEATURE`  
**Gestisce:** selettore a 4 posizioni (indici 0, 1, 2, 3)  
**Tipo indev LVGL:** `LV_INDEV_TYPE_BUTTON`

Il selettore codifica una posizione fisica come esattamente un GPIO attivo tra quattro. La callback valida la lettura, rifiuta gli stati non validi (ad esempio più posizioni attive contemporaneamente durante il rimbalzo meccanico) e genera un evento di pressione al cambio di posizione e un evento di rilascio quando la vecchia posizione viene disattivata.

> **Importante:** gli stati non validi (`ESP_ERR_INVALID_RESPONSE`) vengono scartati silenziosamente *senza* chiamare `activity_process_event()`. Questo impedisce risvegli indesiderati del display durante le transizioni meccaniche dell'interruttore.

#### Flusso di elaborazione

```mermaid
flowchart TD
    A["switch_read_cb invocata"] --> B["phy_switch_read(states[4])"]
    B -- "ESP_ERR_INVALID_RESPONSE" --> W["Log warning\nDo NOT trigger activity\nreturn"]
    B -- "Altro ESP_ERR" --> E2["Log error, return"]
    B -- "ESP_OK" --> C

    C["Scan for RELEASE\nlast=true AND current=false"] --> D{{"La posizione i è rilasciata?"}}
    D -- "sì" --> F["Send LV_EVENT_SWITCH_RELEASED\nlast_states[i]=false\nreturn"]
    D -- "nessuna corrispondenza" --> G

    G["Scan for PRESS\nlast=false AND current=true"] --> H{{"Posizione i premuta?"}}
    H -- "sì" --> I["activity_process_event()\nInvia LV_EVENT_SWITCH_PRESSED\nlast_states[i]=true\nreturn"]
    H -- "nessuna corrispondenza" --> Z["Nessuna modifica"]
```

#### Eventi distribuiti (codici personalizzati registrati a runtime)

| Evento LVGL | Registrato da |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` tramite `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` tramite `lv_event_register_id()` |

---

### `potentiometer_read_cb`

**Protezione:** `ESP3D_HARDWARE_POTENTIOMETER_FEATURE`  
**Gestisce:** singolo potenziometro analogico su un canale ADC di un ESP32  
**Tipo indev LVGL:** `LV_INDEV_TYPE_POINTER`

Il potenziometro fornisce una lettura ADC continua a 12 bit (0–4095) mappata su un intervallo intero da 0 a 100. Le letture ADC contengono rumore termico ed elettrico che può oscillare attorno a una posizione meccanica stabile. La callback usa una soglia adattiva che si stringe durante l'uso attivo e si allarga durante l'inattività, per separare il movimento reale dal rumore.

#### Logica della soglia adattiva

| Condizione | Soglia | Motivazione |
|---|---|---|
| Dopo `POT_INACTIVITY_THRESHOLD_MS` di inattività | `POT_WAKE_THRESHOLD_MAPPED` (alta) | Il rumore a riposo non deve svegliare il display |
| Inversione di direzione (uso attivo) | 1 | Cattura immediatamente le inversioni per un'interfaccia reattiva |
| Discesa (da 100 a 0) durante l'uso attivo | 2 | Leggermente più sensibile in discesa |
| Salita (da 0 a 100) durante l'uso attivo | 3 | Soglia standard in salita |

#### Flusso di elaborazione

```mermaid
flowchart TD
    A["potentiometer_read_cb invocata"] --> B["phy_potentiometer_read(&adc_value)"]
    B -- "ESP_ERR_INVALID_RESPONSE\nnessuna modifica a livello di driver" --> Z["data->RELEASED, return"]
    B -- "Altro ESP_ERR" --> E2["Registra l'errore\ndata->RELEASED, return"]
    B -- "ESP_OK" --> C

    C["mapped = adc_value x 100 / 4095"] --> D{"Prima lettura\ninizializzazione?"}
    D -- "sì" --> INIT["Salva last_mapped_value = mapped\nSalva last_activity_time = now\nReturn RELEASED"]
    D -- "no" --> E

    E["delta = mapped - last_mapped_value\nRileva cambio di direzione"] --> F

    F{"Inattivo > POT_INACTIVITY_THRESHOLD_MS?"}
    F -- "sì" --> G["soglia = POT_WAKE_THRESHOLD_MAPPED"]
    F -- "no" --> H{"Direzione cambiata?"}
    H -- "sì" --> I["soglia = 1"]
    H -- "no, delta < 0" --> J["soglia = 2"]
    H -- "no, delta >= 0" --> K["soglia = 3"]

    G & I & J & K --> L{"abs(delta) >= soglia?"}
    L -- "no" --> Z2["data->RELEASED"]
    L -- "sì" --> M["Update last_activity_time\nactivity_process_event()\ncontrol_event_t.steps = mapped\nSend LV_EVENT_POTENTIOMETER_CHANGED\nUpdate last_mapped_value + direction"]
```

#### Eventi distribuiti (codici personalizzati registrati a runtime)

| Evento LVGL | Registrato da | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` tramite `lv_event_register_id()` | Valore mappato 0–100 |

---

## Integrazione con Activity Manager

Ogni callback si integra con `activity_process_event()` del componente `esp3d_activity_manager`. La funzione resetta simultaneamente il timer di inattività **e** restituisce un valore booleano che indica se il sistema era già attivo:

- `true` — il sistema era attivo; elabora normalmente l'evento e inoltralo all'interfaccia.
- `false` — questo evento *ha causato* il risveglio; consumalo silenziosamente, non inoltrarlo all'interfaccia.

```mermaid
sequenceDiagram
    participant LVGL as Tick LVGL
    participant CB as Callback di input
    participant AM as activity_manager
    participant SCR as Schermata attiva

    Note over LVGL,SCR: Timeout display - schermo in sleep
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: false (era in sleep, ora sveglio)
    CB->>CB: segna l'evento come consumed_for_wakeup
    CB-->>LVGL: data->RELEASED (evento soppresso)

    Note over LVGL,SCR: Uso normale attivo
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: true (già attivo)
    CB->>SCR: lv_obj_send_event(screen, LV_EVENT_*, &control_event_t)
    SCR-->>CB: LV_RES_OK
```

La callback dell'interruttore **non** chiama `activity_process_event()` negli stati non validi, impedendo risvegli causati dal rumore durante il rimbalzo meccanico.

---

## Riepilogo della registrazione degli indev LVGL

La tabella seguente riassume come viene configurato ciascun indev all'interno di `init_lvgl()`. Gli indev a pulsante e a interruttore usano coordinate di punto fittizie `{-1, -1}` perché l'instradamento degli eventi viene eseguito manualmente tramite `lv_obj_send_event()`, evitando il hit-testing interno di LVGL da pulsante a punto.

| Handle indev | `lv_indev_type_t` | `read_cb` | Configurazione aggiuntiva |
|---|---|---|---|
| `button_indev` | `LV_INDEV_TYPE_BUTTON` | `button_read_cb` | `button_points[3]` impostati tutti su `{-1, -1}` |
| `encoder_indev` | `LV_INDEV_TYPE_ENCODER` | `encoder_read_cb` | — |
| `switch_indev` | `LV_INDEV_TYPE_BUTTON` | `switch_read_cb` | `switch_points[4]` impostati tutti su `{-1, -1}` |
| `potentiometer_indev` | `LV_INDEV_TYPE_POINTER` | `potentiometer_read_cb` | — |

---

## Guardie delle funzionalità in fase di compilazione

Ogni callback e la relativa registrazione dell'indev sono racchiuse singolarmente in guardie delle funzionalità, il che consente di compilare il target `pibot_pendant_v1_0` con qualsiasi sottoinsieme di ingressi fisici abilitato.

```mermaid
graph LR
    subgraph Guards["Guardie delle funzionalità - CMakeLists.txt"]
        F1["ESP3D_HARDWARE_BUTTONS_FEATURE"]
        F2["ESP3D_HARDWARE_ENCODER_FEATURE"]
        F3["ESP3D_HARDWARE_SWITCH_FEATURE"]
        F4["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"]
    end

    F1 --> BRC["button_read_cb\n+ button_indev registration"]
    F2 --> ERC["encoder_read_cb\n+ encoder_indev registration"]
    F3 --> SRC["switch_read_cb\n+ switch_indev registration"]
    F4 --> PRC["potentiometer_read_cb\n+ potentiometer_indev registration"]
```

---

## Contesto della sequenza di inizializzazione

Queste callback vengono registrate come ultimo passaggio hardware all'interno di `init_lvgl()`, che a sua volta viene chiamata vicino alla fine di `board_init()`. `control_events_init()` deve essere eseguita *dopo* `init_lvgl()` perché `lv_event_register_id()` richiede che LVGL sia inizializzato prima.

```mermaid
sequenceDiagram
    participant APP as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant DISP as Driver display
    participant PHY as Driver phy_*
    participant IL as init_lvgl()
    participant CE as control_events_init()

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>DISP: backlight_configure() + ili9341_spi_configure()
    BI->>BI: init_touch_controller()         [se TOUCH_FEATURE]
    BI->>PHY: phy_buttons_configure()        [se BUTTONS]
    BI->>PHY: phy_encoder_configure()        [se ENCODER]
    BI->>PHY: phy_switch_configure()         [se SWITCH]
    BI->>PHY: phy_potentiometer_configure()  [se POTENTIOMETER]
    BI->>PHY: buzzer_configure()             [se BUZZER]
    BI->>IL: init_lvgl()
    Note over IL: Registra button_read_cb,<br/>encoder_read_cb,<br/>switch_read_cb,<br/>potentiometer_read_cb<br/>come callback di lettura indev di LVGL
    IL-->>BI: ESP_OK
    BI->>CE: control_events_init()
    Note over CE: lv_event_register_id() per<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED
    CE-->>BI: fatto
    BI-->>APP: ESP_OK
```

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Modulo principale — orchestrazione di `board_init()`, panoramica di tutte le schede |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Collegato — implementazione di `init_lvgl()`; dove vengono registrate queste callback |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | Collegato — `lvgl_flush_cb`, `notify_lvgl_flush_ready`, pipeline del display |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Collegato — `touch_read_cb`, `init_touch_controller()` |
| [bsp_physical_inputs.md](bsp_physical_inputs.md) | Livello del driver fisico: `phy_buttons`, `phy_encoder`, `phy_potentiometer`, `phy_switch` |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Tipo `control_event_t`, `control_events_init()`, ID di evento LVGL personalizzati |
