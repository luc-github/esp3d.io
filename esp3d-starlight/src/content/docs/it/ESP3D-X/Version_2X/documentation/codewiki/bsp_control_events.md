---
title: "Eventi di controllo BSP"
---

# Eventi di controllo BSP

## Introduzione

Il modulo `bsp_control_events` è il livello di **ponte eventi hardware-UI** del Board Support Package (BSP). Definisce la struttura unificata del payload degli eventi (`control_event_t`) e il sistema di registrazione personalizzato degli eventi LVGL (`control_events_init`) che convertono gli ingressi hardware fisici — pulsanti, encoder rotativi, interruttori a 4 posizioni, potentiometri e touchscreen — in eventi LVGL utilizzabili dalle schermate dell'interfaccia.

Ogni scheda supportata contiene una propria copia di questi file, ma la struttura e l'API sono identiche su tutte le schede. Questa uniformità consente al codice delle schermate dei livelli superiori di gestire gli eventi di controllo indipendentemente dall'hardware fisico o dalla scheda presente.

Questo modulo è un figlio diretto di [bsp_board_initialization](bsp_board_initialization.md) (che chiama `control_events_init()`) ed è un fratello di [bsp_physical_inputs](bsp.md) (che fornisce le funzioni di lettura hardware grezza). Gli eventi che produce vengono consumati dalle [schermate del UI Framework](UI_Framework_and_Screens.md) e dalle [schermate dell'interfaccia CNC](cnc_shared.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph BSP["Pacchetto di supporto alla scheda (BSP)"]
        direction TB
        HW["Driver hardware fisici<br/>(bsp_physical_inputs)"]
        CB["Callback di lettura LVGL<br/>button_read_cb / encoder_read_cb<br/>switch_read_cb / potentiometer_read_cb<br/>touch_read_cb"]
        CE["bsp_control_events<br/>control_event_t · control_family_t<br/>control_events_init()"]
    end

    subgraph LVGL["Sistema di eventi LVGL"]
        STD["Eventi standard<br/>LV_EVENT_PRESSED<br/>LV_EVENT_RELEASED<br/>LV_EVENT_KEY"]
        CUSTOM["Eventi personalizzati (registrati a runtime)<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]
    end

    subgraph UI["Livello UI"]
        SCREEN["Schermata attiva<br/>(lv_screen_active())"]
        CNC["Schermate CNC<br/>jog_screen · status_screen<br/>macro_screen…"]
    end

    HW -->|letture grezze| CB
    CB -->|genera control_event_t| CE
    CE -->|lv_obj_send_event| STD
    CE -->|lv_obj_send_event| CUSTOM
    STD --> SCREEN
    CUSTOM --> SCREEN
    SCREEN --> CNC
```

---

## File dei moduli

Il modulo è replicato per scheda in `boards/<board>/components/bsp/`. Tutte le schede condividono una **struttura identica** per `control_event_t` e `control_family_t`.

| File | Ruolo |
|------|------|
| `control_types.h` | Definizioni dei tipi: enum `control_family_t`, dichiarazioni `extern` degli eventi personalizzati, prototipo di `control_events_init()` |
| `control_types.c` | Implementazione di `control_events_init()` — registra gli ID degli eventi personalizzati con LVGL |
| `control_event.h` | Definisce la struct payload unificata `control_event_t` (include `control_types.h`) |
| `esp3d_snapshot.h` | *(solo `pibot_pendant_v1_0`)* `snapshot_state_t` thread-safe per la cattura dello schermo |

### Copertura delle schede

| Scheda | `control_event.h` | `control_types.c` | `esp3d_snapshot.h` |
|-------|:-----------------:|:-----------------:|:------------------:|
| `dlc32_max_lcd` | ✓ | — | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |

---

## Strutture dati

### `control_family_t` — Famiglia di input hardware

Definita in `control_types.h`. Classifica la sorgente fisica di un evento di controllo.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Momentary push buttons (up to 3)
    CONTROL_FAMILY_SWITCH,           // 4-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved for future use)
    CONTROL_FAMILY_ENCODER,          // Rotary quadrature encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer (ADC)
} control_family_t;
```

### `control_event_t` — Payload unificato degli eventi

Definita in `control_event.h`. Questa struct viene passata come puntatore `user_data` in ogni chiamata `lv_obj_send_event()` effettuata dalle callback di lettura del BSP. La schermata che riceve l'evento esegue di nuovo il cast dei dati dell'evento a `control_event_t *`.

```c
typedef struct {
    lv_indev_t        *indev;          // LVGL input device handle for this control
    uint32_t           btn_id;         // 0-based index: which button/switch position fired
    lv_indev_type_t    type;           // LVGL device type (BUTTON, ENCODER, POINTER…)
    control_family_t   family_id;      // Which hardware family fired this event
    int32_t            steps;          // Encoder: ±1 per detent; Potentiometer: 0–100 mapped
    uint32_t           press_duration; // Time button was held (ms); 0 for non-buttons
} control_event_t;
```

**Semantica dei campi per famiglia:**

| `family_id` | `btn_id` | `steps` | `press_duration` | Codice evento LVGL inviato |
|-------------|----------|---------|------------------|----------------------|
| `CONTROL_FAMILY_BUTTONS` | 0, 1, 2 | 0 | ms di pressione | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` |
| `CONTROL_FAMILY_SWITCH` | 0–3 (posizione) | 0 | 0 | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` |
| `CONTROL_FAMILY_ENCODER` | 0 | +1 (CW) / -1 (CCW) | 0 | `LV_EVENT_KEY` |
| `CONTROL_FAMILY_POTENTIOMETER` | 0 | 0–100 (ADC mappato) | 0 | `LV_EVENT_POTENTIOMETER_CHANGED` |
| `CONTROL_FAMILY_TOUCH` | — | — | — | Eventi touch nativi LVGL (nessun `control_event_t`) |

### `snapshot_state_t` — Stato di cattura della schermata *(solo pibot_pendant_v1_0)*

Definita in `esp3d_snapshot.h`, compilata condizionalmente sotto `#if ESP3D_SNAPSHOT_FEATURE`.

```c
typedef struct {
    FILE                *file;              // Open output file handle
    volatile bool        error;             // Error flag (set on I/O failure)
    uint32_t             expected_pixels;   // Total pixel count for the full capture
    volatile uint32_t    captured_pixels;   // Pixels written so far (volatile, atomic access)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Capture in progress (replaces .active)
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Questa struttura viene accessibile sia dal task di rendering LVGL (Core 1) sia dal codice di gestione degli snapshot. I marcatori `mutex` e `volatile` garantiscono un accesso concorrente sicuro. Consulta la [documentazione sullo snapshot della Factory App](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) per la gestione del ciclo di vita degli snapshot.

---

## Eventi LVGL personalizzati

Il modulo registra tre eventi che estendono l'insieme di eventi integrato di LVGL. Poiché vengono registrati tramite `lv_event_register_id()` a runtime, ricevono ID esterni all'intervallo riservato di LVGL e **non vengono mai intercettati dal routing nativo degli eventi dei widget di LVGL**.

| Variabile globale | Registrata da | Emessa quando |
|-----------------|---------------|------------|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` | Un interruttore a 4 posizioni passa a una nuova posizione |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` | La posizione precedente dell'interruttore viene rilasciata |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` | Il valore ADC del potenziometro supera la soglia di variazione adattiva |

Tutti e tre sono dichiarati `extern` in `control_types.h` e inizializzati a `LV_EVENT_ALL` (sentinella) a livello di modulo in `control_types.c`. Gli ID validi vengono assegnati solo dopo l'esecuzione di `control_events_init()`.

> ⚠️ **Vincolo LVGL:** non usare queste variabili di codice evento prima che `control_events_init()` sia stata chiamata. Il loro valore iniziale `LV_EVENT_ALL` corrisponderà a ogni evento e provocherà uno smistamento errato degli eventi.

---

## Riferimento API

### `control_events_init()`

```c
void control_events_init(void);
// Declared in: control_types.h
// Implemented in: control_types.c
```

**Registra i tre codici evento personalizzati di LVGL.** Deve essere chiamato **dopo** `lv_init()` e **prima** che qualsiasi callback di lettura possa essere attivato.

- Chiamato incondizionatamente da `board_init()` su ogni scheda che dispone di un display (`#if ESP3D_DISPLAY_FEATURE`).
- Internamente chiama `lv_event_register_id()` tre volte, memorizzando i codici restituiti nelle variabili globali `lv_event_code_t`.
- Può essere chiamato in sicurezza una sola volta per avvio; chiamarlo di nuovo causerebbe una doppia registrazione e uno spreco di ID evento.

---

## Flusso di inizializzazione

```mermaid
sequenceDiagram
    participant App as Applicazione (main.cpp)
    participant BI as board_init()
    participant HW as Inizializzazione dell'hardware fisico
    participant LVGL as init_lvgl()
    participant CEI as control_events_init()

    App->>BI: board_init()
    BI->>HW: phy_buttons_configure() [se funzione BUTTONS]
    BI->>HW: phy_encoder_configure() [se funzione ENCODER]
    BI->>HW: phy_switch_configure() [se funzione SWITCH]
    BI->>HW: phy_potentiometer_configure() [se funzione POTENTIOMETER]
    BI->>LVGL: init_lvgl() → lv_init() + registrazione delle callback indev
    BI->>CEI: control_events_init()
    Note over CEI: lv_event_register_id() × 3<br/>assegna LV_EVENT_SWITCH_PRESSED<br/>assegna LV_EVENT_SWITCH_RELEASED<br/>assegna LV_EVENT_POTENTIOMETER_CHANGED
    CEI-->>BI: restituisce
    BI-->>App: ESP_OK
```

> ⚠️ **Vincolo di ordine critico:** `control_events_init()` deve essere eseguito dopo `lv_init()`. Questo è garantito dalla sequenza di chiamata di `board_init()`. Chiamarlo prima di `lv_init()` produrrà ID evento non definiti.

---

## Flusso dei dati: input hardware → schermata LVGL

```mermaid
flowchart LR
    subgraph HW["Livello hardware"]
        PHY["Input fisico<br/>(GPIO / ADC / PCNT)"]
    end

    subgraph BSP_CB["Callback BSP (Core 1 - task LVGL)"]
        direction TB
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TCB["touch_read_cb()"]
    end

    subgraph EVT["Costruzione dell'evento"]
        CET["control_event_t<br/>{indev, btn_id, type,<br/>family_id, steps,<br/>press_duration}"]
    end

    subgraph LVGL_E["Invio LVGL"]
        SEND["lv_obj_send_event(<br/>active_screen,<br/>event_code,<br/>&control_event)"]
    end

    subgraph UI_S["Gestore schermata UI"]
        SCR["on_xxx_press() / on_xxx_release()<br/>encoder_event_handler()<br/>switch_event_cb()<br/>potentiometer_event_cb()"]
    end

    PHY -->|phy_buttons_read| BCB
    PHY -->|phy_encoder_read| ECB
    PHY -->|phy_switch_read| SCB
    PHY -->|phy_potentiometer_read| PCB
    PHY -->|driver touch| TCB

    BCB -->|PREMUTO / RILASCIATO| CET
    ECB -->|TASTO + passi| CET
    SCB -->|SWITCH_PRESSED / RELEASED| CET
    PCB -->|POTENTIOMETER_CHANGED| CET
    CET --> SEND
    SEND --> SCR
```

### Mappatura dei codici evento

| Callback di lettura | Innesco evento | Codice evento LVGL inviato |
|---------------|--------------|----------------------|
| `button_read_cb` | Pressione rilevata (fronte di salita) | `LV_EVENT_PRESSED` |
| `button_read_cb` | Rilascio rilevato (fronte di discesa) | `LV_EVENT_RELEASED` (con `press_duration`) |
| `encoder_read_cb` | Rotazione rilevata (throttle adattivo) | `LV_EVENT_KEY` (un evento per scatto, max 5 per chiamata) |
| `switch_read_cb` | Posizione precedente rilasciata | `LV_EVENT_SWITCH_RELEASED` |
| `switch_read_cb` | Nuova posizione premuta | `LV_EVENT_SWITCH_PRESSED` |
| `potentiometer_read_cb` | La variazione ADC supera la soglia adattiva | `LV_EVENT_POTENTIOMETER_CHANGED` |

---

## Integrazione con Activity Manager

Tutte le callback di lettura interagiscono con l'activity manager (vedi [Piattaforma principale e servizi applicativi](Core_Platform_and_Infrastructure.md)) tramite `activity_process_event()` prima di inviare gli eventi. Ciò implementa **la logica di risveglio dello schermo**:

- Se `activity_process_event()` restituisce `false`, l'input è stato consumato come **evento di risveglio** — non viene inviato alcun evento LVGL per quella pressione/rotazione.
- Se `true`, la normale distribuzione degli eventi LVGL prosegue.
- La callback dell'encoder applica un **throttle di 100 ms** alle chiamate di `activity_process_event()` per evitare controlli di risveglio eccessivi durante una rotazione prolungata.

```mermaid
flowchart TD
    A["Input rilevato"] --> B{"activity_process_event()"}
    B -->|"restituisce false\n(risveglio consumato)"| C["Sopprimi evento LVGL\nsegna pulsante come consumato"]
    B -->|"restituisce true\n(sistema già attivo)"| D["Costruisci control_event_t\nlv_obj_send_event()"]
```

La callback del pulsante tiene traccia anche di un flag `button_consumed_for_wakeup[]` per indice di pulsante, per sopprimere il corrispondente evento di **rilascio** quando la pressione è stata usata per il risveglio.

---

## PiBot Pendant: matrice di controllo completa

La scheda `pibot_pendant_v1_0` è la configurazione con il maggior numero di input e mette in azione simultaneamente tutti i valori di `control_family_t`:

```mermaid
graph LR
    subgraph Inputs["Input fisici (pibot_pendant_v1_0)"]
        B0["Pulsante 0"] & B1["Pulsante 1"] & B2["Pulsante 2"]
        ENC["Encoder rotativo"]
        SW0["Interruttore pos 0"] & SW1["Interruttore pos 1"] & SW2["Interruttore pos 2"] & SW3["Interruttore pos 3"]
        POT["Potenziometro (ADC)"]
        TS["Touchscreen (XPT2046)"]
    end

    subgraph LVGL_I["Handle indev LVGL"]
        ID_B["pulsante indev\n(CONTROL_FAMILY_BUTTONS)"]
        ID_E["encoder indev\n(CONTROL_FAMILY_ENCODER)"]
        ID_S["interruttore indev\n(CONTROL_FAMILY_SWITCH)"]
        ID_P["puntatore indev\n(CONTROL_FAMILY_POTENTIOMETER)"]
        ID_T["touch indev\n(CONTROL_FAMILY_TOUCH)"]
    end

    B0 & B1 & B2 --> ID_B
    ENC --> ID_E
    SW0 & SW1 & SW2 & SW3 --> ID_S
    POT --> ID_P
    TS --> ID_T
```

### Velocità adattiva dell'encoder

La callback dell'encoder implementa una **limitazione adattiva a 4 livelli** per bilanciare reattività e carico della CPU sul Core 1:

| Tempo dall'ultimo evento | Intervallo minimo applicato | Caso d'uso |
|----------------------|-----------------------|----------|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Rotazione lenta e deliberata |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Rotazione normale |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Rotazione veloce |
| < soglia veloce | 10 ms | Rotazione molto veloce |

Un limite massimo di **5 eventi per invocazione della callback** impedisce il sovraccarico del task LVGL durante le rotazioni rapide.

### Soglia adattiva del potenziometro

La callback del potenziometro usa una **soglia adattiva sensibile alla direzione** (valore ADC mappato su 0–100) per distinguere le variazioni intenzionali dal rumore dell'ADC:

| Condizione | Soglia | Motivo |
|-----------|-----------|--------|
| Dopo `POT_INACTIVITY_THRESHOLD_MS` di silenzio | `POT_WAKE_THRESHOLD_MAPPED` | Filtra il rumore dell'ADC durante l'inattività per prevenire risvegli falsi |
| Inversione di direzione rilevata | 1 | Ultra-sensibile in inversione (uso attivo) |
| Valore decrescente (100→0) | 2 | Più reattivo per la riduzione dell'override della velocità di avanzamento CNC |
| Valore crescente (0→100) | 3 | Sensibilità normale |

---

## Diagramma d'interazione dei componenti

```mermaid
graph TD
    subgraph BSP_CE["bsp_control_events (questo modulo)"]
        CTH["control_types.h\nenum control_family_t\ndichiarazioni extern LV_EVENT_xxx\nprototipo di control_events_init()"]
        CTC["control_types.c\nimplementazione di control_events_init()\nlv_event_register_id() × 3"]
        CEH["control_event.h\nstruct control_event_t"]
        SSH["esp3d_snapshot.h\nsnapshot_state_t\n(solo pibot_pendant_v1_0)"]
    end

    subgraph BSP_BOARD["bsp_board_initialization"]
        BI["board_init()\nchiama control_events_init()\ndopo lv_init()"]
        CB["Callback di lettura\nbutton_read_cb()\nencoder_read_cb()\nswitch_read_cb()\npotentiometer_read_cb()"]
    end

    subgraph PHY["bsp_physical_inputs"]
        PHY_DRV["phy_buttons\nphy_encoder\nphy_switch\nphy_potentiometer"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LVGL_INIT["lv_init()"]
        LVGL_REG["lv_event_register_id()"]
        LVGL_SEND["lv_obj_send_event()"]
    end

    subgraph UI["Schermate dell'interfaccia"]
        GENERIC["Schermate generiche\n(UI Framework)"]
        CNC_SCR["Schermate CNC\n(UI del firmware CNC)"]
    end

    CTH --> CEH
    CTH --> CTC
    LVGL_INIT -->|deve precedere| CTC
    CTC -->|registra ID personalizzati| LVGL_REG

    BI -->|chiama dopo lv_init| CTC
    CB -->|legge l'hardware tramite| PHY_DRV
    CB -->|crea| CEH
    CB -->|invia eventi tramite| LVGL_SEND

    LVGL_SEND --> GENERIC
    LVGL_SEND --> CNC_SCR
```

---

## Decisioni di progettazione principali

### Perché un `control_event_t` unificato?

Invece di strutture separate per ogni tipo di input, un unico payload consente alle schermate di registrare **un solo gestore di eventi LVGL** ed eseguire il dispatch in base a `family_id`. Questo mantiene il livello UI disaccoppiato dalle specificità hardware ed evita divergenze nel codice delle schermate da una scheda all'altra.

### Perché eventi LVGL personalizzati per Switch e Potentiometer?

`LV_EVENT_PRESSED` e `LV_EVENT_RELEASED` vengono intercettati e consumati dal sistema di widget di LVGL (pulsanti, elenchi, ecc.) prima di propagarsi all'oggetto schermata. I codici di evento personalizzati registrati tramite `lv_event_register_id()` bypassano l'intercettazione dei widget — raggiungono direttamente l'oggetto schermata, consentendo agli eventi di switch e potenziometro di guidare la logica a livello di schermata senza interferenze.

### Perché duplicare per scheda invece di usare un componente condiviso?

Il componente BSP di ogni scheda è intenzionalmente autonomo. La coppia `control_types.h` / `control_event.h` è piccola (nessuna logica specifica della scheda), il che rende la duplicazione a basso costo. Il sistema di build resta semplice — il `CMakeLists.txt` di ogni scheda configura solo il proprio componente BSP, senza dipendenze tra schede.

---

## Documentazione correlata

| Documento | Relazione |
|----------|-------------|
| [bsp_board_initialization](bsp_board_initialization.md) | Chiama `control_events_init()` da `board_init()` dopo l'inizializzazione di LVGL; implementa le callback di lettura |
| [bsp (bsp_physical_inputs)](bsp.md) | Fornisce le funzioni `phy_xxx_read()` consumate dalle callback di lettura |
| [Framework UI e schermate generiche](UI_Framework_and_Screens.md) | Le schermate ricevono e gestiscono `control_event_t` tramite i gestori di eventi LVGL |
| [Schermate UI del firmware CNC](cnc_shared.md) | `switch_event_cb`, `encoder_event_handler`, `potentiometer_event_cb` elaborano gli eventi di controllo |
| [Piattaforma principale e servizi dell'applicazione](Core_Platform_and_Infrastructure.md) | `activity_manager` / `activity_process_event()` integrato in tutte le callback di lettura |
| [Architettura del sistema di input](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Descrizione di livello più elevato della strategia di gestione degli input |
| [Factory App — Sistema di snapshot](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Ciclo di vita e dettagli sull'uso di `snapshot_state_t` |
