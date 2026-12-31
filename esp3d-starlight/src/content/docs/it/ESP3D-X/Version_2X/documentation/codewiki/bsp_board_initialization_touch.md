---
title: "Inizializzazione della BSP della scheda — Sottosistema touch"
---

# Inizializzazione della BSP della scheda — Sottosistema touch

Il modulo `bsp_board_initialization_touch` fornisce l'inizializzazione del controller touch e il livello di integrazione con i dispositivi di input LVGL per ogni scheda che include un touchscreen capacitivo. Si trova all'interno della BSP a livello di scheda e viene chiamato come parte di `board_init()`, collegando un IC touch hardware al modello di dispositivo di input puntatore di LVGL attraverso una macchina a stati condivisa che gestisce anche gli eventi di risveglio dell'activity-manager.

---

## Indice

1. [Panoramica](#panoramica)
2. [Posizione del modulo nella gerarchia BSP](#posizione-del-modulo-nella-gerarchia-bsp)
3. [Schede e controller touch supportati](#schede-e-controller-touch-supportati)
4. [Architettura](#architettura)
5. [Descrizione dei componenti](#descrizioni-dei-componenti)
   - [init_touch_controller](#init_touch_controller)
   - [touch_read_cb](#touch_read_cb)
6. [Macchina a stati di risveglio](#macchina-a-stati-di-risveglio)
7. [Flusso dei dati](#flusso-dei-dati)
8. [Variazioni specifiche della scheda](#variazioni-specifiche-della-scheda)
9. [Integrazione con LVGL](#integrazione-con-lvgl)
10. [Sequenza di inizializzazione](#sequenza-di-inizializzazione)
11. [Dipendenze](#dipendenze)
12. [Vincoli principali](#vincoli-principali)

---

## Panoramica

Ogni scheda supportata da questo modulo usa un IC touch capacitivo collegato tramite I2C. Il modulo si occupa di due attività:

- **Inizializzazione hardware** (`init_touch_controller`): avvia il bus I2C e configura il driver dell'IC touch perché inizi a produrre coordinate touch grezze.
- **Ponte LVGL** (`touch_read_cb`): funge da callback di lettura del dispositivo di input LVGL, traducendo i dati touch grezzi in eventi puntatore di LVGL e applicando al contempo il protocollo di risveglio dell'activity-manager.

Il modulo è protetto dal flag di compilazione `ESP3D_TOUCH_FEATURE`; sulle schede in cui tale flag è disabilitato le funzioni vengono completamente escluse dalla compilazione.

---

## Posizione del modulo nella gerarchia BSP

```mermaid
graph TD
    board_init["board_init()"]
    init_touch["init_touch_controller()"]
    init_lvgl["init_lvgl() - [bsp_board_initialization_lvgl]"]
    touch_cb["touch_read_cb() - registrato come lv_indev"]
    display_cb["lvgl_flush_cb() - [bsp_board_initialization_display]"]
    activity["activity_manager - [Piattaforma core]"]
    touch_drv["Driver IC touch - [bsp_touch_controllers]"]
    i2c_bus["bus_i2c - [bsp_bus_drivers]"]

    board_init --> init_touch
    board_init --> init_lvgl
    init_touch --> i2c_bus
    init_touch --> touch_drv
    init_lvgl --> touch_cb
    init_lvgl --> display_cb
    touch_cb --> touch_drv
    touch_cb --> activity
```

`bsp_board_initialization_touch` è un sottomodulo di [`bsp_board_initialization`](bsp_board_initialization.md). I suoi sottomoduli correlati sono:

| Modulo correlato | Responsabilità |
|---|---|
| [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) | Inizializzazione della libreria LVGL, timer di tick, buffer di disegno |
| [`bsp_board_initialization_display`](bsp_board_initialization_display.md) | `lvgl_flush_cb`, callback di flush pronto VSYNC/i80 |
| [`bsp_board_initialization_inputs`](bsp_board_initialization_inputs.md) | Pulsanti, encoder, interruttore, potenziometro (solo pibot) |

---

## Schede e controller touch supportati

| Scheda | File sorgente | IC touch | Configurazione bus I2C | Scala delle coordinate |
|---|---|---|---|---|
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/components/bsp/board_init.c` | **GT911** | Porta dedicata | **Sì** — risoluzione nativa GT911 → pixel del display |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c` | **GT911** | Porta dedicata | No |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/components/bsp/board_init.c` | **FT5x06** | Condiviso con espansore IO TCA9554 | No |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c` | **FT5x06** | Porta dedicata | No |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | **FT6336U** | Porta dedicata | No |

I dettagli del driver per GT911, FT5x06 e FT6336U sono documentati in [`bsp_touch_controllers`](bsp_touch_controllers.md).

---

## Architettura

```mermaid
graph LR
    subgraph Hardware
        IC_GT911["GT911\n(I2C)"]
        IC_FT5X06["FT5x06\n(I2C)"]
        IC_FT6336U["FT6336U\n(I2C)"]
    end

    subgraph bsp_touch_controllers
        drv_gt911["touch_gt911_read()\ntouch_gt911_configure()"]
        drv_ft5x06["touch_ft5x06_read()\ntouch_ft5x06_configure()"]
        drv_ft6336u["touch_ft6336u_read()\ntouch_ft6336u_configure()"]
    end

    subgraph bsp_board_initialization_touch
        init_touch["init_touch_controller()"]
        read_cb["touch_read_cb()"]
        state["stato statico\nlast_pressed_state\ntouch_consumed_for_wakeup"]
    end

    subgraph activity_manager
        activity["activity_process_event()"]
    end

    subgraph LVGL
        indev["lv_indev_t POINTER\nlv_indev_data_t"]
    end

    IC_GT911 -->|I2C| drv_gt911
    IC_FT5X06 -->|I2C| drv_ft5x06
    IC_FT6336U -->|I2C| drv_ft6336u

    drv_gt911 --> init_touch
    drv_ft5x06 --> init_touch
    drv_ft6336u --> init_touch

    drv_gt911 --> read_cb
    drv_ft5x06 --> read_cb
    drv_ft6336u --> read_cb

    read_cb <--> state
    read_cb --> activity
    read_cb --> indev
```

---

## Descrizioni dei componenti

### `init_touch_controller`

```c
static esp_err_t init_touch_controller(void);
```

**Scopo:** Avviare il bus I2C e configurare l'IC touch specifico della scheda.

**Comportamento (tutte le schede tranne hmi43v3):**

```mermaid
flowchart TD
    A([init_touch_controller chiamato]) --> B["bus_i2c_init\n(port, SDA, SCL, freq)"]
    B --> C{I2C OK?}
    C -- No --> D[esp3d_log_e\nreturn ESP_FAIL]
    C -- Sì --> E["touch_xxx_configure\n(default_config)"]
    E --> F{Configurazione OK?}
    F -- No --> G[esp3d_log_e\nreturn ESP_FAIL]
    F -- Sì --> H([return ESP_OK])
```

**Caso speciale — `esp32s3_hmi43v3`:**

In questa scheda il bus I2C è condiviso tra l'espanditore IO TCA9554 (abilitazione della retroilluminazione, reset del touch) e il FT5x06. Il bus viene quindi inizializzato in `init_io_expander()`, che viene eseguito prima di `init_touch_controller()` in `board_init()`. Di conseguenza, `init_touch_controller()` su hmi43v3 **chiama solo** `touch_ft5x06_configure()` — non viene effettuata alcuna chiamata a `bus_i2c_init()`.

```mermaid
sequenceDiagram
    participant board_init
    participant init_io_expander
    participant bus_i2c
    participant io_tca9554
    participant init_touch_controller
    participant touch_ft5x06

    board_init->>init_io_expander: chiamata
    init_io_expander->>bus_i2c: bus_i2c_init(shared port)
    init_io_expander->>io_tca9554: io_tca9554_configure()
    board_init->>init_touch_controller: chiamata
    Note over init_touch_controller: I2C già attivo - salta bus_i2c_init
    init_touch_controller->>touch_ft5x06: touch_ft5x06_configure()
```

**Configurazione I2C per scheda:**

| Scheda | Costante porta | SDA | SCL | Frequenza |
|---|---|---|---|---|
| esp32s3_8048s070c | `I2C_PORT_IDX` | `I2C_SDA_PIN` | `I2C_SCL_PIN` | `I2C_FREQ_HZ` |
| esp32s3_bzm_tft35_gt911 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_hmi43v3 | `TOUCH_I2C_PORT_IDX` *(tramite io_expander)* | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_zx3d50ce02s_usrc_4832 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| pibot_pendant_v1_0 | da `touch_ft6336u_default_config.i2c_port` | `TOUCH_SDA_PIN` | `TOUCH_SCL_PIN` | dalla struct di configurazione |

Tutte le costanti dei pin e delle porte sono definite per scheda in `board_config.h` (non fanno parte di questo modulo).

---

### `touch_read_cb`

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Scopo:** callback di lettura del dispositivo di input LVGL per il puntatore touch. Chiamato dal task di input di LVGL ogni **10 ms** (periodo impostato esplicitamente tramite `lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10)`).

**Responsabilità:**
1. Leggere i dati touch grezzi dal driver specifico della scheda.
2. Applicare la scalatura delle coordinate se necessario (solo esp32s3_8048s070c).
3. Eseguire la macchina a stati di risveglio dell'activity-manager.
4. Compilare `data->state` e `data->point` per LVGL.

**Variabili di stato statiche (per istanza di callback):**

| Variabile | Tipo | Scopo |
|---|---|---|
| `last_pressed_state` | `bool` | Traccia se il polling precedente ha segnalato una pressione — usato per rilevare le transizioni di bordo |
| `touch_consumed_for_wakeup` | `bool` | Impostato quando la pressione iniziale è stata usata solo per svegliare il sistema; sopprime il corrispondente evento di rilascio |
| `last_x`, `last_y` | `uint16_t` | Coordinate riscaldate salvate — solo esp32s3_8048s070c, per una segnalazione stabile della pressione prolungata |

---

## Macchina a stati di risveglio

Tutte le schede implementano lo stesso protocollo di risveglio. `activity_process_event()` viene chiamata **solo durante le transizioni di pressione e rilascio**, mai durante una pressione prolungata.

```mermaid
stateDiagram-v2
    [*] --> Idle : avvio del sistema

    Idle --> PressTransition : touch premuto ED era stato rilasciato prima

    PressTransition --> ActivePress : activity_process_event restituisce true\ndeliver PRESSED\ntouch_consumed_for_wakeup = false
    PressTransition --> SuppressedPress : activity_process_event restituisce false\ndeliver RELEASED\ntouch_consumed_for_wakeup = true

    ActivePress --> ActivePress : ancora premuto\ndeliver PRESSED\naggiorna point.x e point.y
    SuppressedPress --> SuppressedPress : ancora premuto\ndeliver RELEASED

    ActivePress --> ReleaseTransition : touch rilasciato ED era stato premuto prima
    SuppressedPress --> SuppressedRelease : touch rilasciato ED era stato premuto prima

    ReleaseTransition --> Idle : activity_process_event\ndeliver RELEASED
    SuppressedRelease --> Idle : azzera touch_consumed_for_wakeup\nrilascio ignorato silenziosamente da LVGL
```

**Riepilogo delle regole:**

| Condizione | `data->state` consegnato a LVGL | Attività notificata |
|---|---|---|
| Transizione released→pressed, sistema attivo | `LV_INDEV_STATE_PRESSED` | Sì (restituisce `true`) |
| Transizione released→pressed, sistema in sleep | `LV_INDEV_STATE_RELEASED` | Sì (restituisce `false`, il sistema si sveglia) |
| Press prolungato, non un press di risveglio | `LV_INDEV_STATE_PRESSED` | No |
| Press prolungato, era un press di risveglio | `LV_INDEV_STATE_RELEASED` | No |
| Transizione pressed→released, normale | `LV_INDEV_STATE_RELEASED` | Sì |
| Transizione pressed→released, era di risveglio | `LV_INDEV_STATE_RELEASED` | No (rilascio ignorato silenziosamente) |

---

## Flusso dei dati

```mermaid
sequenceDiagram
    participant LVGL_Timer as LVGL Timer 10 ms
    participant touch_read_cb
    participant touch_driver as Driver IC touch
    participant activity as activity_manager
    participant LVGL_Core as LVGL Core

    LVGL_Timer->>touch_read_cb: poll
    touch_read_cb->>touch_driver: touch_xxx_read()
    touch_driver-->>touch_read_cb: touch_xxx_data_t {is_pressed, x, y}

    alt Touch premuto e transizione da rilasciato a premuto
        touch_read_cb->>activity: activity_process_event()
        activity-->>touch_read_cb: true attivo o false risveglio

        alt Sistema attivo
            touch_read_cb->>LVGL_Core: state=PRESSED, point={x,y}
        else Risveglio
            touch_read_cb->>LVGL_Core: state=RELEASED, pressione consumata
        end

    else Touch ancora premuto
        touch_read_cb->>LVGL_Core: state=PRESSED se non è un wake-up, altrimenti RELEASED

    else Touch rilasciato e transizione da premuto a rilasciato
        alt Rilascio normale
            touch_read_cb->>activity: activity_process_event()
            touch_read_cb->>LVGL_Core: state=RELEASED
        else Rilascio da wake-up
            touch_read_cb->>LVGL_Core: state=RELEASED ignorato silenziosamente
        end
    end
```

---

## Variazioni specifiche della scheda

### Ridimensionamento delle coordinate — `esp32s3_8048s070c` (GT911)

La risoluzione touch interna del GT911 è indipendente dalla griglia di pixel del pannello. Su questa scheda l'area touch può essere maggiore del display, quindi le coordinate grezze devono essere mappate:

```c
uint16_t x = touch_data.x * DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
uint16_t y = touch_data.y * DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

`touch_gt911_get_x_max()` e `touch_gt911_get_y_max()` sono fornite dal driver GT911 (vedi [`bsp_touch_controllers`](bsp_touch_controllers.md)). Il risultato ridimensionato viene memorizzato nella cache nelle variabili statiche `last_x`/`last_y`, così le segnalazioni di press prolungato restano stabili anche se le successive letture grezze restituiscono valori intermedi leggermente diversi.

### Bus I2C condiviso — `esp32s3_hmi43v3` (FT5x06 + TCA9554)

Questa scheda instrada l'abilitazione della retroilluminazione e il reset del touch tramite un espansore IO TCA9554 che condivide il bus I2C con il circuito integrato touch FT5x06. Il bus deve essere attivo prima che l'espansore IO venga configurato e l'espansore IO deve essere configurato prima che il circuito integrato touch venga liberato dal reset. `board_init()` impone questo ordine rigoroso:

```
activity_manager_init()
→ init_io_expander()        ← bus_i2c_init() + io_tca9554_configure()
→ disp_rm68120_configure()
→ init_touch_controller()   ← touch_ft5x06_configure() only (bus already up)
→ init_lvgl()
```

Vedi [`bsp_io_expanders`](bsp_io_expanders.md) per i dettagli del driver TCA9554.

### Cache della posizione per pressioni prolungate — solo `esp32s3_8048s070c`

Poiché la scalatura delle coordinate viene applicata a ogni lettura, la variante 8048s070c memorizza l'ultima posizione valida scalata in `last_x`/`last_y` e la riutilizza quando segnala una pressione continuata. Le altre quattro schede passano direttamente `touch_data.x`/`touch_data.y` senza cache, perché non è necessaria alcuna mappatura.

---

## Integrazione con LVGL

La registrazione del touch avviene all'interno di `init_lvgl()` (gestita da [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md)), subito dopo l'inizializzazione di LVGL:

```c
touch_indev = lv_indev_create();
lv_indev_set_type(touch_indev, LV_INDEV_TYPE_POINTER);
lv_indev_set_read_cb(touch_indev, touch_read_cb);
lv_indev_set_display(touch_indev, lvgl_display);
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);  // 10 ms
```

L'handle `touch_indev` è esposto tramite `get_touch_indev()` per l'uso da parte del livello UI.

**Vincoli critici di LVGL:**
- `touch_read_cb` viene eseguito sul **Core 1** all'interno del task LVGL: nessuna chiamata bloccante, nessuna allocazione nell'heap, nessuna creazione di task FreeRTOS.
- La callback deve restituire rapidamente; viene chiamata incondizionatamente ogni 10 ms dal timer di input di LVGL.
- `LV_INDEV_TYPE_POINTER` significa che LVGL lo tratta come un puntatore assoluto (touchscreen), non come un encoder relativo o un dispositivo a tastiera.

---

## Sequenza di inizializzazione

```mermaid
flowchart TD
    A([board_init called]) --> B[activity_manager_init]
    B --> C{ESP3D_DISPLAY_FEATURE?}
    C -- No --> Z([return ESP_OK])
    C -- Sì --> D[backlight_configure\nbacklight_set 0]
    D --> E["Configurazione del IC del display\nad es. disp_ek9716_configure"]
    E --> F{ESP3D_TOUCH_FEATURE?}
    F -- No --> G[init_lvgl]
    F -- Sì --> H[init_touch_controller]
    H --> H1["bus_i2c_init\ntranne hmi43v3 - già fatto"]
    H1 --> H2[touch_xxx_configure]
    H2 --> G
    G --> I1[lv_init]
    I1 --> I2[lv_display_create / imposta i buffer]
    I2 --> I3[lv_display_set_flush_cb → lvgl_flush_cb]
    I3 --> I4[avvio di esp_timer → increase_lvgl_tick]
    I4 --> I5{ESP3D_TOUCH_FEATURE?}
    I5 -- Sì --> I6["lv_indev_create POINTER\nlv_indev_set_read_cb → touch_read_cb\nperiodo del timer = 10 ms"]
    I6 --> J[backlight_set DEFAULT_LEVEL]
    I5 -- No --> J
    J --> K[control_events_init]
    K --> Z
```

---

## Dipendenze

### Dipendenze interne

| Dipendenza | Ruolo | Documentazione |
|---|---|---|
| `bus_i2c` | Inizializzazione del bus I2C (`bus_i2c_init`) | [`bsp_bus_drivers`](bsp_bus_drivers.md) |
| Driver dei circuiti integrati touch (GT911, FT5x06, FT6336U) | Lettura dei dati touch grezzi, configurazione del driver, interrogazioni della risoluzione massima | [`bsp_touch_controllers`](bsp_touch_controllers.md) |
| `io_tca9554` | Espansore IO su hmi43v3; il bus I2C condiviso deve essere inizializzato prima del touch | [`bsp_io_expanders`](bsp_io_expanders.md) |
| `activity_manager` | Tracciamento degli eventi di risveglio tramite `activity_process_event()` | [`bsp_board_initialization`](bsp_board_initialization.md) |
| `bsp_board_initialization_lvgl` | Gestisce `init_lvgl()` dove l'indev LVGL viene creato e registrato | [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) |
| `bsp_board_initialization_display` | Gestisce il percorso di flush del display; touch e display condividono la chiamata a `init_lvgl()` | [`bsp_board_initialization_display`](bsp_board_initialization_display.md) |

### API esterne ESP-IDF / LVGL utilizzate

| API | Scopo |
|---|---|
| `lv_indev_create()` | Crea il dispositivo di input LVGL |
| `lv_indev_set_type(…, LV_INDEV_TYPE_POINTER)` | Dichiara il dispositivo come puntatore assoluto (touchscreen) |
| `lv_indev_set_read_cb(…, touch_read_cb)` | Registra la callback di lettura |
| `lv_indev_set_display()` | Collega il dispositivo di input al display |
| `lv_timer_set_period(lv_indev_get_read_timer(…), 10)` | Sostituisce il periodo di polling predefinito con 10 ms |
| `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` | Interroga la risoluzione nativa del GT911 per il ridimensionamento delle coordinate |

---

## Vincoli principali

| Vincolo | Dettaglio |
|---|---|
| **LVGL a thread singolo** | `touch_read_cb` viene eseguito sul Core 1 all'interno del task LVGL. Non deve bloccarsi, allocare memoria dinamicamente né chiamare alcuna API che non sia task-safe a questa priorità. |
| **Protocollo activity manager** | `activity_process_event()` viene chiamata **solo durante le transizioni di pressione/rilascio**, mai durante una pressione prolungata. Chiamarla a ogni polling causerebbe reset dell'attività non desiderati e un rilevamento errato del risveglio. |
| **Soppressione della pressione di risveglio** | La prima pressione dopo un risveglio viene nascosta intenzionalmente a LVGL per impedire che tap accidentali inneschino azioni dell'interfaccia durante il risveglio dello schermo. |
| **Disponibilità del ridimensionamento delle coordinate (8048s070c)** | `touch_gt911_get_x_max()` e `touch_gt911_get_y_max()` devono restituire valori validi dopo il ritorno da `init_touch_controller()`. Vengono valorizzate dal driver GT911 durante `touch_gt911_configure()`. |
| **Ordine del bus I2C (hmi43v3)** | Su hmi43v3, `init_io_expander()` **deve** essere eseguito prima di `init_touch_controller()`. L'espansore TCA9554 controlla la linea di reset del FT5x06; chiamare `touch_ft5x06_configure()` prima che l'espansore sia pronto lascia il circuito integrato touch in reset e causa un errore di inizializzazione. |
| **Periodo di polling di 10 ms** | Il periodo di polling di input predefinito di LVGL è `LV_DEF_REFR_PERIOD` (~30 ms). Questo modulo lo sostituisce con 10 ms per ridurre la latenza tra touch ed evento ed evitare di perdere cicli rapidi di pressione/rilascio su tutte le schede supportate. |
| **Nessuna allocazione nell'heap nella callback** | Le struct dei dati touch sono dichiarate come variabili locali sullo stack dentro `touch_read_cb`: nessuna allocazione dinamica per ciclo di polling. |
