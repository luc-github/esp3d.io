---
title: "BSP Control Events"
---

# BSP Control Events

## Panoramica

Il modulo **BSP Control Events** definisce il sistema unificato di tipi di evento utilizzato da tutti i driver di input hardware di livello scheda per comunicare con il livello dell'interfaccia web LVGL. Fornisce un vocabolario condiviso — tipi, strutture di evento e ID di evento personalizzati — che collega i controlli hardware fisici (pulsanti, encoder, interruttori, potentiometri, touch) ai gestori di eventi della schermata LVGL. Ogni scheda supportata che dispone di input fisici include una propria copia per scheda di questo modulo all'interno del proprio componente BSP.

La scheda `pibot_pendant_v1_0` ospita inoltre `esp3d_snapshot.h`, un header complementare che tiene traccia dello stato di cattura dei frame del display durante le istantanee della schermata.

---

## Architettura del modulo

```mermaid
graph TD
    subgraph BSP["Livello BSP (per scheda)"]
        CT["control_types.h<br/><i>enum control_family_t</i><br/><i>dichiarazioni di eventi personalizzati</i>"]
        CTIMPL["control_types.c<br/><i>control_events_init()</i>"]
        CE["control_event.h<br/><i>struct control_event_t</i>"]
        SNAP["esp3d_snapshot.h<br/><i>snapshot_state_t</i><br/>(solo pibot_pendant_v1_0)"]
    end

    subgraph PHYS["Driver di input fisici"]
        BTN["phy_buttons"]
        ENC["phy_encoder"]
        SW["phy_switch"]
        POT["phy_potentiometer"]
        TCH["touch_*"]
    end

    subgraph BINIT["Inizializzazione della scheda (board_init.c)"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TKCB["touch_read_cb()"]
        FLUSH["lvgl_flush_cb()"]
    end

    subgraph LVGL["Sistema di eventi LVGL"]
        REG["lv_event_register_id()"]
        SEND["lv_obj_send_event()"]
        SCR["Oggetto schermata attiva"]
    end

    CT --> CE
    CT --> CTIMPL
    CTIMPL -->|"si registra a runtime"| REG
    REG -->|"assegna ID a"| LV_EVT["LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]

    PHYS --> BINIT
    CE --> BCB
    CE --> ECB
    CE --> SCB
    CE --> PCB

    BCB -->|"LV_EVENT_PRESSED/RELEASED + control_event_t"| SEND
    ECB -->|"LV_EVENT_KEY + control_event_t"| SEND
    SCB -->|"LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t"| SEND
    PCB -->|"LV_EVENT_POTENTIOMETER_CHANGED + control_event_t"| SEND
    TKCB -->|"LV_INDEV_STATE_PRESSED/RELEASED"| LVGL

    SEND --> SCR

    SNAP -->|"consumato da"| FLUSH

    style SNAP fill:#ffe0b2,stroke:#e65100
    style LV_EVT fill:#e8f5e9,stroke:#2e7d32
```

---

## File

| File | Ambito delle schede | Scopo |
|---|---|---|
| `boards/*/components/bsp/control_types.h` | Tutte le schede con input | enum `control_family_t` + dichiarazioni extern degli eventi personalizzati |
| `boards/*/components/bsp/control_types.c` | Tutte le schede con input | implementazione di `control_events_init()` |
| `boards/*/components/bsp/control_event.h` | Tutte le schede con input | definizione della struttura `control_event_t` |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | Solo PiBot Pendant V1.0 | `snapshot_state_t` per la cattura dei frame del display |

Il modulo è replicato per ogni scheda (non è condiviso tra le schede). Tutte le schede contengono lo stesso contenuto; l'identità della scheda è incorporata solo nel commento di intestazione del file.

---

## Copertura delle schede

| Scheda | control_event.h | control_types.c | esp3d_snapshot.h |
|---|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `dlc32_max_lcd` | ✓ | — | — |
| `fysetc_wifi_pro` | — | — | — |

---

## Riferimento dei tipi

### `control_family_t` — Classificatore della famiglia di dispositivi di input

Definito in `control_types.h`. Identifica la famiglia hardware che ha originato un evento di controllo.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Physical push buttons
    CONTROL_FAMILY_SWITCH,           // Multi-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved, future use)
    CONTROL_FAMILY_ENCODER,          // Incremental rotary encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer
} control_family_t;
```

| Valore | Numerico | Descrizione |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 0 | Pulsanti fisici (fino a 3 su PiBot Pendant) |
| `CONTROL_FAMILY_SWITCH` | 1 | Interruttore rotativo/a leva a 4 posizioni |
| `CONTROL_FAMILY_TOUCH` | 2 | Touchscreen (riservato a espansioni future) |
| `CONTROL_FAMILY_ENCODER` | 3 | Encoder rotativo incrementale con direzione e conteggio dei passi |
| `CONTROL_FAMILY_POTENTIOMETER` | 4 | Potenziometro analogico mappato sull'intervallo 0–100 |

---

### `control_event_t` — Payload unificato dell'evento di controllo

Definito in `control_event.h`. Veicolato come puntatore `user_data` di ogni evento LVGL originato da un controllo. Le schermate ricevono questa struct nelle loro callback di evento per determinare quale controllo è stato attivato, di che tipo e con quale valore.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL input device handle
    uint32_t          btn_id;         // Index of the button/position within its family
    lv_indev_type_t   type;           // LVGL indev type (BUTTON, ENCODER, POINTER…)
    control_family_t  family_id;      // Hardware family (see control_family_t)
    int32_t           steps;          // Encoder: ±1 per click; 0 for non-encoder inputs
    uint32_t          press_duration; // Duration of press in milliseconds (0 if not applicable)
} control_event_t;
```

| Campo | Tipo | Descrizione |
|---|---|---|
| `indev` | `lv_indev_t *` | Handle del dispositivo di input LVGL che ha generato l'evento. Impostato al momento della callback di lettura. |
| `btn_id` | `uint32_t` | Indice basato su zero che identifica quale pulsante/posizione all'interno della famiglia ha generato l'evento. |
| `type` | `lv_indev_type_t` | Tipo di indev nativo di LVGL (`LV_INDEV_TYPE_BUTTON`, `LV_INDEV_TYPE_ENCODER`, `LV_INDEV_TYPE_POINTER`). |
| `family_id` | `control_family_t` | Famiglia semantica; consente alle schermate di diramare in base al tipo di hardware senza esaminare solo `type`. |
| `steps` | `int32_t` | Direzione e entità del passo dell'encoder (normalizzata a ±1 per evento). `0` per tutte le altre famiglie di input. |
| `press_duration` | `uint32_t` | Per quanto tempo il pulsante è stato tenuto premuto prima del rilascio (ms). Calcolato solo sugli eventi `RELEASED`; `0` su `PRESSED`. |

---

### Codici di evento LVGL personalizzati

Dichiarati `extern` in `control_types.h` e definiti + registrati in `control_types.c`. Questi codici di evento estendono l'insieme integrato di LVGL in modo che gli eventi di interruttore e potenziometro non entrino in collisione con la gestione nativa degli eventi dei widget LVGL.

| Variabile globale | Tipo | Significato |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `lv_event_code_t` | Un interruttore a 4 posizioni si è spostato in una nuova posizione |
| `LV_EVENT_SWITCH_RELEASED` | `lv_event_code_t` | Un interruttore a 4 posizioni è stato rilasciato dalla sua posizione |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `lv_event_code_t` | Il valore del potenziometro è cambiato oltre la soglia configurata |

Tutti e tre sono inizializzati a `LV_EVENT_ALL` (sentinella non valida) a livello di file e ricevono un ID valido a runtime solo dopo che `control_events_init()` è stato chiamato.

---

### `control_events_init()` — Registrazione degli eventi personalizzati

```c
void control_events_init(void);
```

Registra i tre codici di evento personalizzati nell'allocator di ID eventi di LVGL. **Deve essere chiamato dopo `lv_init()` e prima che vengano eseguite le callback di input.** In pratica, `board_init()` lo chiama durante la fase di configurazione di LVGL, dopo che LVGL è stato inizializzato ma prima che i dispositivi di input vengano registrati.

```c
void control_events_init(void)
{
    LV_EVENT_SWITCH_PRESSED        = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_SWITCH_RELEASED       = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_POTENTIOMETER_CHANGED = (lv_event_code_t)lv_event_register_id();
}
```

---

### `snapshot_state_t` — Stato di cattura del frame dello schermo (PiBot Pendant V1.0)

Definito in `esp3d_snapshot.h` e abilitato da `#if ESP3D_SNAPSHOT_FEATURE`. L'istanza globale `g_snapshot` viene accessibile all'interno di `lvgl_flush_cb()` per intercettare i dati dei pixel durante un ciclo di rendering LVGL e scriverli in un file.

```c
typedef struct {
    FILE                *file;              // Open output file
    volatile bool        error;             // Write error flag
    uint32_t             expected_pixels;   // Total pixels expected for one frame
    volatile uint32_t    captured_pixels;   // Pixels written so far (updated atomically)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Snapshot capture in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

| Campo | Modalità di accesso | Scopo |
|---|---|---|
| `file` | Protetto da `mutex` | Destinazione dei dati grezzi dei pixel |
| `error` | `volatile` | Impostato in caso di errore di `fwrite`; interrompe le scritture successive |
| `expected_pixels` | Sola lettura durante la cattura | Soglia di completamento del frame |
| `captured_pixels` | `volatile`, aggiornato nella callback di flush | Contatore di avanzamento; la cattura termina quando ≥ `expected_pixels` |
| `mutex` | `xSemaphoreTake(mutex, 0)` (non bloccante) | Previene le condizioni di gara tra la callback di flush (task LVGL del Core 1) e il controller dello snapshot |
| `initialized` | Impostato una sola volta | Protegge dall'uso prima della prima lettura |
| `ongoing` | `volatile` | Flag singolo che abilita la cattura; azzerato al termine o in caso di errore |

> ⚠️ Il mutex viene acquisito con un **timeout pari a zero** (`xSemaphoreTake(mutex, 0)`) all'interno di `lvgl_flush_cb()` per evitare di bloccare la pipeline di rendering di LVGL. Se il mutex è detenuto dal controller dello snapshot al momento del flush, il ciclo di flush si completa normalmente senza scrivere i dati dello snapshot per quell'area.

---

## Flusso dei dati

### Ciclo di vita degli eventi di controllo

```mermaid
sequenceDiagram
    participant HW as Driver hardware<br/>(phy_buttons / phy_switch / phy_encoder / phy_potentiometer)
    participant CB as Callback di lettura LVGL<br/>(button_read_cb / switch_read_cb / …)
    participant LVGL as Task LVGL (Core 1)
    participant SCR as Schermata attiva

    LVGL->>CB: Polling indev (a ogni tick LVGL)
    CB->>HW: Leggere lo stato hardware
    HW-->>CB: Stato / valore
    alt Stato modificato
        CB->>CB: Compilare control_event_t
        CB->>LVGL: lv_obj_send_event(screen, event_code, &evt)
        LVGL->>SCR: Inoltrare l'evento con payload control_event_t
        SCR->>SCR: Gestire (diramazione in base a family_id / btn_id / steps)
    else Nessuna modifica
        CB-->>LVGL: data->state = RELEASED (operazione nulla)
    end
```

### Mappatura dei codici evento per famiglia di input

| Hardware | Callback di lettura | Codice evento LVGL | `family_id` | Campi principali utilizzati |
|---|---|---|---|---|
| Pulsanti | `button_read_cb` | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` | `CONTROL_FAMILY_BUTTONS` | `btn_id` (0–2), `press_duration` |
| Encoder rotativo | `encoder_read_cb` | `LV_EVENT_KEY` | `CONTROL_FAMILY_ENCODER` | `steps` (±1 per evento) |
| Interruttore a 4 posizioni | `switch_read_cb` | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` | `CONTROL_FAMILY_SWITCH` | `btn_id` (0–3) |
| Potenziometro | `potentiometer_read_cb` | `LV_EVENT_POTENTIOMETER_CHANGED` | `CONTROL_FAMILY_POTENTIOMETER` | `steps` (valore mappato 0–100) |
| Touch | `touch_read_cb` | Eventi puntatore nativi LVGL | — | Solo coordinate LVGL; nessun `control_event_t` |

---

### Flusso di acquisizione del frame istantaneo (PiBot Pendant V1.0)

```mermaid
sequenceDiagram
    participant CTRL as Controller istantanee
    participant FLUSH as lvgl_flush_cb()<br/>(Core 1)
    participant FILE as File SD

    CTRL->>CTRL: Imposta g_snapshot.ongoing = true
    CTRL->>CTRL: Apri FILE, imposta expected_pixels

    loop Ogni flush di rendering LVGL
        FLUSH->>FLUSH: Controlla g_snapshot.ongoing
        FLUSH->>FLUSH: xSemaphoreTake(mutex, 0)
        alt Mutex acquisito
            FLUSH->>FILE: fwrite(px_map, chunk by chunk, 120 B max)
            FLUSH->>FLUSH: captured_pixels += area_pixels
            alt captured_pixels >= expected_pixels
                FLUSH->>FLUSH: ongoing = false (cattura completata)
            end
            FLUSH->>FLUSH: xSemaphoreGive(mutex)
        else Mutex occupato
            FLUSH->>FLUSH: Salta la scrittura, continua il rendering
        end
        FLUSH->>FLUSH: Invio bitmap normale al pannello LCD
    end
```

---

## Sequenza di inizializzazione

```mermaid
flowchart TD
    A["board_init() chiamata"] --> B["lv_init()"]
    B --> C["control_events_init()"]
    C --> D["LV_EVENT_SWITCH_PRESSED assegnato\nLV_EVENT_SWITCH_RELEASED assegnato\nLV_EVENT_POTENTIOMETER_CHANGED assegnato"]
    D --> E["init_lvgl()\nRegistrazione display + dispositivi di input"]
    E --> F["Il task LVGL parte (Core 1)"]
    F --> G["Callback di input lette a ogni tick"]
    G --> H["control_event_t riempito e inviato\nalla schermata attiva"]

    style C fill:#e3f2fd,stroke:#1565c0
    style D fill:#e8f5e9,stroke:#2e7d32
```

> ⚠️ **Vincolo critico:** `control_events_init()` deve essere chiamata **dopo** `lv_init()` e **prima** che qualsiasi dispositivo di input venga registrato. Chamarla prima di `lv_init()` fa sì che `lv_event_register_id()` restituisca codici non validi; chiamarla dopo la registrazione degli indev rischia di far scattare eventi prima che i codici siano validi.

---

## Pattern di gestione degli eventi lato schermata

Le schermate ricevono `control_event_t *` tramite il sistema di eventi di LVGL. Il pattern canonico per un gestore di eventi sulla schermata attiva:

```c
// Example: handling inputs on the active screen
static void my_screen_event_cb(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    control_event_t *ctrl = (control_event_t *)lv_event_get_param(e);

    if (code == LV_EVENT_PRESSED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            switch (ctrl->btn_id) {
                case 0: /* Button 0 pressed */ break;
                case 1: /* Button 1 pressed */ break;
                case 2: /* Button 2 pressed */ break;
            }
        }
    }

    if (code == LV_EVENT_RELEASED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            // ctrl->press_duration holds hold time in ms
        }
    }

    if (code == LV_EVENT_SWITCH_PRESSED && ctrl != NULL) {
        // ctrl->btn_id is the switch position (0–3)
    }

    if (code == LV_EVENT_KEY && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_ENCODER) {
            // ctrl->steps is +1 (CW) or -1 (CCW)
        }
    }
}
```

Per esempi di schermate specifiche per CNC che gestiscono questi pattern di eventi, consulta le implementazioni delle schermate nella documentazione [Schermate comuni CNC](cnc_shared.md).

---

## Dipendenze

```mermaid
graph LR
    CE["control_event.h"] -->|include| CT["control_types.h"]
    CT -->|include| LV["lvgl.h"]
    CTIMPL["control_types.c"] -->|include| CT
    SNAP["esp3d_snapshot.h"] -->|include| LV
    SNAP -->|include| FREERTOS["freertos/semphr.h\nfreertos/task.h"]

    BI["board_init.c"] -->|include| CE
    BI -->|include| CT
    BI -->|include| SNAP
    BI -->|usa| PHYS["bsp_physical_inputs\n(phy_buttons / phy_encoder\n/ phy_switch / phy_potentiometer)"]
```

| Dipendenza | Tipo | Note |
|---|---|---|
| `lvgl.h` | Libreria esterna | Fornisce `lv_indev_t`, `lv_indev_type_t`, `lv_event_code_t`, `lv_event_register_id()` |
| FreeRTOS (`semphr.h`, `task.h`) | Componente ESP-IDF | Richiesto solo da `snapshot_state_t`; protetto da `ESP3D_SNAPSHOT_FEATURE` |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Modulo BSP correlato | Driver fisici utilizzati dalle callback di lettura in `board_init.c` |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Modulo BSP correlato | `board_init()` possiede le callback di lettura che producono `control_event_t` e chiama `control_events_init()` |

---

## Note sul design

### Perché copie per scheda invece di un header condiviso?

Ogni scheda è compilata come componente ESP-IDF indipendente con il proprio scope CMake. Un componente condiviso richiederebbe include espliciti tra componenti e accoppierebbe i BSP delle schede tra loro. La strategia di copia per scheda mantiene ogni scheda autonoma e consente alle schede future di estendere o far divergere `control_family_t` in modo indipendente senza influire sulle altre.

### Perché codici evento personalizzati per l'interruttore e il potenziometro?

I codici evento nativi di LVGL per i pulsanti (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`) sono adatti ai pulsanti a pressione perché il sistema di widget di LVGL non li intercetta a livello di schermata. Tuttavia, i cambi di posizione dell'interruttore e i cambi di valore del potenziometro non hanno un equivalente integrato in LVGL e richiedono codici distinti, così che i gestori delle schermate possano instradarli senza ambiguità. L'uso di `lv_event_register_id()` garantisce che i codici assegnati non entrino mai in collisione con i codici integrati attuali o futuri di LVGL.

### Pulsanti rispetto alla scelta del codice evento dell'interruttore

I pulsanti a pressione riutilizzano `LV_EVENT_PRESSED`/`LV_EVENT_RELEASED` (codici LVGL standard) invece di codici personalizzati. Questo è intenzionale: i pulsanti si mappano naturalmente sul modello press/release di LVGL e i widget LVGL esistenti che ascoltano questi eventi sull'oggetto schermata reagiranno correttamente. Il payload `control_event_t` (`family_id = CONTROL_FAMILY_BUTTONS`, `btn_id`) fornisce contesto sufficiente perché le schermate distinguano gli eventi dei pulsanti dalle altre origini di pressione/rilascio.

### Progettazione della cattura dello snapshot (PiBot Pendant V1.0)

Lo snapshot cattura i dati grezzi dei pixel durante il ciclo di flush di LVGL invece che dopo, evitando un secondo passaggio di rendering. Il mutex non bloccante (`timeout = 0`) in `lvgl_flush_cb` è fondamentale: garantisce che la pipeline del display non si blocchi mai in attesa del controller dello snapshot. Perdere un ciclo di flush durante la cattura è accettabile: i dati dei pixel dei flush persi semplicemente non vengono catturati per quell'area di rendering, e il controllo di completamento (`captured_pixels >= expected_pixels`) gestisce correttamente i frame con flush parziale.
