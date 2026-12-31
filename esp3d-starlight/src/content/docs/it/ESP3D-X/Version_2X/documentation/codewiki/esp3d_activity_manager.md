---
title: "ESP3D Activity Manager"
---

# ESP3D Activity Manager

## Panoramica

Il modulo `esp3d_activity_manager` fornisce un **sistema centralizzato di rilevamento dell'attività dell'utente e di notifica** per il firmware della pulsantiera. Le sue responsabilità principali sono:

- **Rilevare l'input dell'utente** (touch, pulsanti, encoder, potentiometro) nelle callback di input del BSP di ogni scheda.
- **Diffondere gli eventi di attività** a tutti i sottoscrittori interessati tramite un broadcaster leggero, senza heap.
- **Gestire i timeout di inattività** per ciascun sottoscrittore, attivando le callback di sleep e di risveglio con un'animazione di dissolvenza associata che riduce la luminosità dello schermo.
- **Controllare il consumo dell'input**: quando lo schermo si sveglia dallo sleep, il primo evento touch viene assorbito in modo che non attivi accidentalmente un elemento dell'interfaccia web.

Il modulo è un componente ESP-IDF obbligatorio, inizializzato dal `board_init()` del BSP di ogni scheda supportata e utilizzato dal livello dell'interfaccia web tramite lo spazio dei nomi `ActivityMonitoring`.

---

## Architettura

Il modulo è suddiviso in tre livelli, ciascuno con un ruolo chiaramente delimitato:

```mermaid
graph TD
    subgraph "ESP-IDF Component (components/esp3d_activity_manager/)"
        AM["activity_manager.c/.h<br/><b>Broadcaster C</b><br/>Array statico di 4 slot di sottoscrittore<br/>activity_manager_init()<br/>activity_manager_register/unregister()<br/>activity_process_event()"]
        AS["ActivitySubscriber.h/.cpp<br/><b>Wrapper RAII C++</b><br/>Macchina a stati del timeout<br/>Callback Wake / Sleep<br/>Flag di interruzione del fade"]
    end

    subgraph "UI Layer (main/display/)"
        AMon["activity_monitoring.cpp<br/><b>Namespace ActivityMonitoring</b><br/>g_screenSubscriber<br/>Timer LVGL (1 s)<br/>setup()"]
    end

    subgraph "BSP Layer (boards/*/components/bsp/)"
        BSP["board_init.c<br/>touch_read_cb()<br/>button_read_cb()<br/>encoder_read_cb()<br/>…"]
    end

    BSP -->|"activity_manager_init() all'avvio"| AM
    BSP -->|"activity_process_event() a ogni evento di input"| AM
    AM -->|"trasmette agli slot registrati"| AS
    AS -->|"enable() / disable() registrano/annullano la registrazione dello slot"| AM
    AS -->|"di proprietà di"| AMon
    AMon -->|"Il timer LVGL chiama handle() ogni 1 s"| AS
    AMon -->|"sottoscrive il valore server_status"| AM
```

### File dei componenti

| File | Linguaggio | Ruolo |
|---|---|---|
| `components/esp3d_activity_manager/activity_manager.h` | C | API C pubblica, tipi, costanti |
| `components/esp3d_activity_manager/activity_manager.c` | C | Implementazione del broadcaster |
| `components/esp3d_activity_manager/ActivitySubscriber.h` | C++ | Dichiarazione del wrapper RAII |
| `components/esp3d_activity_manager/ActivitySubscriber.cpp` | C++ | Implementazione del wrapper RAII |
| `main/display/activity_monitoring.h` | C++ | API pubblica di `ActivityMonitoring` |
| `main/display/activity_monitoring.cpp` | C++ | Sottoscrittore della schermata + timer LVGL |

---

## Livello C: `activity_manager`

### Tipi e costanti

```c
// Maximum number of simultaneous subscribers (compile-time, default 4)
#ifndef ACTIVITY_MANAGER_MAX_SUBSCRIBERS
#define ACTIVITY_MANAGER_MAX_SUBSCRIBERS 4
#endif

// Subscriber handle type
typedef uint8_t activity_subscriber_id_t;
#define ACTIVITY_SUBSCRIBER_ID_INVALID 0xFF

// Callback signature:
// - user_data:    context pointer provided at registration
// - is_ui_linked: output — set true if this subscriber is tied to the UI
// - returns true  on wake-up (first activity after sleep) → event consumed
// - returns false for normal activity                     → event processed
typedef bool (*activity_callback_t)(void *user_data, bool *is_ui_linked);
```

La tabella interna dei sottoscrittori è un **array statico** in DRAM — nessuna allocazione nell'heap, nessun rischio di frammentazione:

```c
typedef struct {
    activity_callback_t callback;
    void *user_data;
} subscriber_entry_t;

static subscriber_entry_t subscribers[ACTIVITY_MANAGER_MAX_SUBSCRIBERS];
```

### API pubblica

| Funzione | Descrizione |
|---|---|
| `activity_manager_init()` | Azzera la tabella dei sottoscrittori. Chiamata una volta dal `board_init()` del BSP. |
| `activity_manager_register(callback, user_data)` | Trova il primo slot vuoto e memorizza la callback. Restituisce l'indice dello slot (ID) o `ACTIVITY_SUBSCRIBER_ID_INVALID`. |
| `activity_manager_unregister(id)` | Libera lo slot. Restituisce `ESP_ERR_INVALID_ARG` o `ESP_ERR_NOT_FOUND` in caso di uso improprio. |
| `activity_process_event()` | Chiama ogni callback non nulla. Restituisce **`true`** se l'evento deve essere inoltrato a LVGL, **`false`** se un sottoscrittore collegato all'interfaccia si è appena svegliato e l'evento deve essere consumato. |
| `activity_manager_get_subscriber_count()` | Restituisce il numero di slot attivi (non nulli). |
| `activity_process_system_event()` | Come `activity_process_event()`, per un evento che **non è un input utente** (cambio di stato della connessione). Durante la sua diffusione, `activity_event_is_user_input()` restituisce `false`. |
| `activity_event_is_user_input()` | Per la callback di un sottoscrittore: `true` quando l'evento proviene da un input utente (touch, pulsante, encoder, interruttore, potenziometro), `false` all'interno di `activity_process_system_event()`. Un evento utente diffuso nello stesso momento da un altro task viene quindi considerato un evento di sistema (senza effetti collaterali). |

### Sottoscrittori

| Sottoscrittore | Collegato all'interfaccia | Ruolo |
|---|---|---|
| `ActivityMonitoring::g_screenSubscriber` | Sì | Timeout dello schermo: sleep (dissolvenza) e risveglio (luminosità ripristinata); il touch di risveglio viene consumato |
| MPG di grblHAL (`ESP3DGCodeHandlerService::_onActivityEvent`, registrato in `begin()`) | No | Solo input utente: riprende un token MPG restituito, oppure riavvia il ritardo di rilascio inattivo mentre viene tenuto premuto (vedi `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5). Non consuma mai l'input. |

### Logica di elaborazione degli eventi

```mermaid
flowchart TD
    A["activity_process_event() chiamata"] --> B["Itera tutti gli slot dei sottoscrittori"]
    B --> C{"slot.callback\n!= NULL?"}
    C -- No --> B
    C -- Sì --> D["Chiama callback(user_data, &is_ui_linked)"]
    D --> E{"ha restituito true\n(riattivazione)?"}
    E -- No --> B
    E -- "Sì + is_ui_linked = true" --> F["any_ui_wake_up = true"]
    F --> B
    E -- "Sì + is_ui_linked = false" --> G["Registra la riattivazione non-UI\n(NON blocca l'input)"]
    G --> B
    B --> H{"any_ui_wake_up?"}
    H -- Sì --> I["return false\n(evento consumato)"]
    H -- No --> J["return true\n(evento elaborato normalmente)"]
```

## Livello C++: `ActivitySubscriber`

`ActivitySubscriber` è un **oggetto RAII move-only** che incapsula uno slot di sottoscrizione con:

- Un **timeout** di inattività configurabile (`uint64_t`, millisecondi, misurato tramite i tick di FreeRTOS).
- Una **callback di risveglio** (`std::function<void()>`) invocata la prima volta che viene rilevata attività dopo che il sottoscrittore è andato in sleep.
- Una **callback di sleep** invocata quando il timeout scade senza attività nel frattempo.
- Un flag **`linkedToUI`** che controlla se un risveglio comporta o meno il consumo dell'evento di input che lo ha generato da parte di LVGL.
- Un **flag `_fading` condiviso** (static, volatile) che consente al ciclo di dissolvenza dello sleep di essere interrotto in modo pulito da un risveglio concorrente.

### Macchina a stati

```mermaid
stateDiagram-v2
    [*] --> Disabled : costruito
    Disabled --> Active : enable()\nregistra lo slot\n_isActive = (timeout > 0)
    Active --> Sleeping : handle() rileva\nelapsed >= timeout\nonSleep() attivato
    Sleeping --> Active : onNotify() chiamata dal broadcaster\nonWakeUp() attivato\nrestituisce true (risveglio)
    Active --> Active : onNotify() chiamata\nrestituisce false (attività normale)\n_lastActivityMs aggiornato
    Active --> Disabled : disable() o distruttore
    Sleeping --> Disabled : disable() o distruttore
```

### Metodi principali

| Metodo | Descrizione |
|---|---|
| `enable()` | Si registra presso l'activity manager; avvia il timer di inattività. Guardia idempotente — restituisce `false` se già registrato. |
| `disable()` | Deregistra lo slot. Chiamato automaticamente dal distruttore. |
| `handle()` | Chiamato dal timer LVGL ogni 1 s. Verifica `elapsed >= _timeoutMs`; se è vero, passa allo stato di sleep e invoca `_onSleep`. |
| `onNotify(is_ui_linked*)` | Callback interna invocata tramite un trampolino statico. Aggiorna `_lastActivityMs`. Restituisce `true` sulla transizione di risveglio, `false` in caso di attività normale. Imposta `*is_ui_linked` da `_linkedToUI`. |
| `setTimeout(ms)` | Aggiorna il timeout e azzera il timer di attività. Sicuro da chiamare mentre il subscriber è abilitato. |
| `getElapsedTime()` | Restituisce i millisecondi trascorsi dall'ultima attività rilevata. |
| `isActive()` | `true` finché il subscriber è attivo e il timeout non è scaduto. |
| `isFading()` / `setFading()` / `interruptFade()` | Helper statici per coordinare l'animazione di dissolvenza della retroilluminazione tra le callback di sleep e di risveglio. |

### Flag `linkedToUI`

Questo flag distingue due classi di subscriber:

| `linkedToUI` | Comportamento al risveglio |
|---|---|
| `true` (ad es., retroilluminazione dello schermo) | `activity_process_event()` restituisce `false` → il BSP **sopprime l'input** così che il primo touch non attivi un'azione dell'interfaccia. |
| `false` (ad es., encoder MPG) | `activity_process_event()` restituisce `true` → il BSP **elabora l'input normalmente** — i controlli fisici rispondono sempre immediatamente, anche quando svegliano lo schermo. |

---

## Livello UI: namespace `ActivityMonitoring`

Definito in `main/display/activity_monitoring.h/.cpp`, questo namespace possiede il subscriber concreto dello schermo e lo collega al loop di eventi LVGL.

### Subscriber globale dello schermo

```cpp
ActivitySubscriber g_screenSubscriber(
    0,              // timeout disabled initially; set by initialize() from NVS
    wakeUpCallback, // restores saved brightness; emits ESP3D_WAKEUP_SOUND
    sleepCallback,  // gradual fade: current brightness → 0 in 50 ms steps,
                    //               interruptible by concurrent wake-up
    true            // linkedToUI: consume first touch on wake-up
);
```

La **callback di sleep** esegue un fade bloccante all'interno di un ciclo `vTaskDelay`. A ogni iterazione controlla `ActivitySubscriber::isFading()`: se un risveglio concorrente azzera il flag tramite `interruptFade()`, il ciclo esce in anticipo e lascia la retroilluminazione al livello corrente. La **callback di risveglio** la ripristina quindi sulla luminosità salvata in NVS (`esp3d_brightness_level`).

### Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant BSP as BSP board_init()
    participant AM as activity_manager.c
    participant UI as ActivityMonitoring::setup()
    participant Sub as g_screenSubscriber
    participant Val as ESP3DValues / ESP3DSettings

    BSP->>AM: activity_manager_init()
    Note over AM: tabella dei sottoscrittori azzerata

    UI->>UI: initialize() [solo alla prima chiamata]
    UI->>Val: esp3dXsettings.readUint32(esp3d_screen_timeout)
    UI->>Sub: setTimeout(timeout_ms)
    UI->>Val: esp3dXValues.subscribe(server_status, onServerStatusActivity)
    UI->>AM: lv_timer_create(activity_timer_callback, 1000 ms)
    Note over AM: il timer LVGL invoca handle() ogni secondo

    UI->>Sub: enable()
    Sub->>AM: activity_manager_register(onNotifyStatic, this)
    AM-->>Sub: subscriber_id (ad esempio slot 0)
```

`ActivityMonitoring::setup()` è **idempotente**: è sicuro chiamarlo da più schermate. Il flag interno `system_initialized` assicura che `initialize()` venga eseguito una sola volta. Una chiamata successiva si limita a chiamare `enable()` se lo subscriber non è ancora registrato.

Chiamato da: `main/display/cnc/screens/main_screen.cpp` (funzione `create()`).

### Stato del server come sorgente di attività

Oltre all'input hardware diretto, qualsiasi modifica al valore osservabile `server_status` (vedi [valori](values.md)) genera un evento di attività:

```cpp
static bool onServerStatusActivity(ESP3DValuesIndex idx,
                                    const char *value,
                                    ESP3DValuesCbAction action)
{
    if (idx == ESP3DValuesIndex::server_status) {
        activity_process_system_event();   // keeps screen awake on connection events
    }
    return true;   // remain subscribed
}
```

Questo impedisce allo schermo di spegnersi durante i cambi di stato della connessione CNC (connessione in corso, connesso, disconnessione). È un evento di **sistema**, non un input dell'utente: lo subscriber MPG lo ignora (restituire il token MPG cambia lo stato; come input dell'utente prenderebbe di nuovo immediatamente il token).

### Configurazione del timeout

Il valore di timeout viene letto da NVS all'inizializzazione:

```
ESP3DSettingIndex::esp3d_screen_timeout  →  uint32_t (seconds)  →  converted to ms
```

Può essere aggiornato a runtime dalla schermata delle impostazioni Screen Timeout (`main/display/screens/screen_timeout_screen.cpp`):

```cpp
ActivityMonitoring::g_screenSubscriber.setTimeout(timeout_ms);
```

Una chiamata a `setTimeout()` mentre il subscriber è abilitato azzera il timer di inattività e imposta `_isActive = true`, impedendo un immediato innesco spurio dello sleep.

---

## Flusso di dati: dall'evento di input al risveglio dello schermo

```mermaid
sequenceDiagram
    participant HW as Hardware (touch / pulsante / encoder)
    participant BSP as Callback di input BSP
    participant AM as activity_manager.c
    participant Sub as g_screenSubscriber
    participant LVGL as motore LVGL

    HW->>BSP: input grezzo rilevato
    BSP->>AM: activity_process_event()
    AM->>Sub: onNotifyStatic(userData, &is_ui_linked)
    Sub->>Sub: _lastActivityMs = now (tick FreeRTOS)

    alt Lo schermo era in sleep (_isActive == false)
        Sub->>Sub: _isActive = true
        Sub->>Sub: _onWakeUp() - ripristina la luminosità
        Sub-->>AM: return true (risveglio), *is_ui_linked = true
        AM-->>BSP: return false (evento consumato)
        BSP->>LVGL: annulla l'input (state = RELEASED)
    else Lo schermo era già attivo (_isActive == true)
        Sub-->>AM: return false (attività normale), *is_ui_linked = true
        AM-->>BSP: return true (elabora normalmente)
        BSP->>LVGL: inoltra le coordinate di input
    end
```

---

## Flusso di dati: timeout di inattività → sleep dello schermo

```mermaid
sequenceDiagram
    participant Timer as LVGL Timer (1 s)
    participant Sub as g_screenSubscriber
    participant BL as Driver retroilluminazione

    Timer->>Sub: handle()
    Sub->>Sub: elapsed = now - _lastActivityMs

    alt elapsed >= _timeoutMs
        Sub->>Sub: _isActive = false
        Sub->>Sub: _onSleep() - avvia il fade
        Sub->>BL: setFading(true)
        loop ogni 50 ms, luminosità -10
            Sub->>BL: backlight_set(brightness--)
            alt evento di risveglio durante il fade
                Note over Sub,BL: interruptFade() azzera il flag _fading
                Sub->>Sub: uscita anticipata dal ciclo
            end
        end
        Sub->>BL: backlight_set(0) se non interrotto
        Sub->>Sub: setFading(false)
    else elapsed < _timeoutMs
        Note over Sub: lo schermo resta attivo, nulla da fare
    end
```

---

## Pattern di integrazione BSP

Il `board_init()` di ogni scheda supportata segue lo stesso pattern:

```c
// 1. Initialize at board startup (before LVGL starts)
ret = activity_manager_init();

// 2a. In touch / button callbacks — on press start:
//     Check if the event should reach LVGL or be consumed for wake-up.
if (activity_process_event()) {
    // Event processed normally — forward coordinates to LVGL
    data->state   = LV_INDEV_STATE_PRESSED;
    data->point.x = x;
    data->point.y = y;
} else {
    // Event consumed for screen wake-up — do not forward to LVGL
    data->state = LV_INDEV_STATE_RELEASED;
    touch_consumed_for_wakeup = true;
}

// 2b. On release — always signal activity (sustains screen while gesture runs)
if (!touch_consumed_for_wakeup) {
    activity_process_event();
}
```

Il flag locale `touch_consumed_for_wakeup` garantisce che **l'intera sequenza pressione-trascinamento-rilascio** venga soppressa al risveglio, non solo il touch-down iniziale.

---

## Memoria e vincoli

| Proprietà | Valore |
|---|---|
| Subscriber massimi | 4 (`ACTIVITY_MANAGER_MAX_SUBSCRIBERS` a tempo di compilazione) |
| Occupazione di DRAM | `4 × sizeof(subscriber_entry_t)` ≈ 32 byte |
| Allocazioni heap | **Nessuna** — solo array statico |
| Dipendenza da FreeRTOS | `xTaskGetTickCount()` per i timestamp in ms tramite `pdTICKS_TO_MS()` |
| Sicurezza del thread | Tutte le chiamate provengono dal task LVGL (Core 1). Nessuna sincronizzazione cross-core necessaria per l'attuale insieme di subscriber. |
| Flag `_fading` | `volatile bool` — visibile attraverso qualsiasi eventuale confine di task tra il fade di sleep e le callback di risveglio. |

> ⚠️ **Regola sui thread LVGL**: `ActivitySubscriber::handle()` e tutte le chiamate ad `ActivityMonitoring` vengono eseguite sul Core 1 (task LVGL). Chiamare `activity_process_event()` da un task del Core 0 richiederebbe un mutex attorno alla tabella dei subscriber.

---

## Dipendenze

```mermaid
graph LR
    AM["esp3d_activity_manager\n(componente)"] --> LOG["esp3d_log\n(componente)"]
    AM --> IDF["ESP-IDF\nesp_err.h / FreeRTOS"]
    AMon["activity_monitoring.cpp"] --> AM
    AMon --> LVGL["LVGL\nlv_timer_create"]
    AMon --> VAL["ESP3DValues\nsottoscrizione server_status"]
    AMon --> SET["ESP3DSettings\nesp3d_screen_timeout\nesp3d_brightness_level"]
    AMon --> BL["driver BSP disp_backlight\nbacklight_set()"]
    BSP["BSP board_init.c\n(tutte le schede)"] --> AM
```

- **[esp3d_log](esp3d_log.md)**: macro `esp3d_log()` / `esp3d_log_e()` usate in tutto il codice.
- **[values](values.md)**: sistema di valori osservabili; la sottoscrizione di `server_status` mantiene lo schermo attivo in corrispondenza degli eventi di connessione.
- **ESP3DSettings**: impostazioni basate su NVS; `esp3d_screen_timeout` e `esp3d_brightness_level` vengono lette rispettivamente all'inizializzazione e a ogni risveglio.
- **[bsp_board_initialization](bsp_board_initialization.md)**: il `board_init()` di ogni scheda chiama `activity_manager_init()` come primo passaggio e condiziona tutte le callback di input successive a `activity_process_event()`.
- **driver di retroilluminazione del display BSP**: `disp_backlight.h` / `backlight_set()` — controllo hardware della luminosità, protetto dal flag di compilazione `ESP3D_BRIGHTNESS_CONTROL_FEATURE`.
- **LVGL**: `lv_timer_create()` genera la chiamata periodica `handle()` ogni 1 secondo.

---

## Configurazione della build

Il componente è dichiarato come dipendenza nel file `CMakeLists.txt` del BSP di ogni scheda:

```cmake
# boards/<board>/components/bsp/CMakeLists.txt
idf_component_register(
    ...
    REQUIRES "esp3d_activity_manager"
)
```

Il componente stesso richiede solo `esp3d_log`:

```cmake
# components/esp3d_activity_manager/CMakeLists.txt
idf_component_register(
    SRCS "activity_manager.c" "ActivitySubscriber.cpp"
    INCLUDE_DIRS .
    REQUIRES "esp3d_log"
)
```

L'opzione CMake `ESP3D_BRIGHTNESS_CONTROL_FEATURE` controlla tutta la logica di dissolvenza della retroilluminazione in `activity_monitoring.cpp`. Quando è disabilitata, il timer LVGL viene comunque creato (per estensibilità) ma `g_screenSubscriber` non viene istanziato e non vengono effettuate chiamate alla retroilluminazione.

---

## Aggiunta di un nuovo sottoscrittore

Per aggiungere un secondo sottoscrittore (ad es. un indicatore di risveglio MPG):

```cpp
// 1. Construct with linkedToUI = false — physical input is never blocked
ActivitySubscriber mpgSubscriber(
    30000,                          // 30-second inactivity timeout
    []() { /* wake indication */ },
    []() { /* sleep indication */ },
    false                           // linkedToUI = false: never consumes input
);

// 2. Enable during setup (before LVGL starts processing events)
mpgSubscriber.enable();

// 3. handle() must be called periodically.
//    Either reuse the existing LVGL timer in activity_monitoring.cpp,
//    or create a dedicated lv_timer_create() call for this subscriber.
```

La tabella dei sottoscrittori supporta fino a `ACTIVITY_MANAGER_MAX_SUBSCRIBERS` (predefinito 4) slot concorrenti. Aumenta questa costante se sono necessari più sottoscrittori — il costo in DRAM è di 8 byte per ogni slot aggiuntivo.

---

## Documentazione correlata

- [bsp_board_initialization](bsp_board_initialization.md) — la `board_init()` di ogni scheda integra questo modulo.
- [bsp_board_initialization_inputs](bsp_board_initialization_inputs.md) — pattern delle callback di input del BSP in cui `activity_process_event()` è subordinata a una condizione.
- [bsp_board_initialization_display](bsp_board_initialization_display.md) — inizializzazione del display e della retroilluminazione controllata dalle callback di sleep/wake.
- [values](values.md) — sistema di valori osservabili; `server_status` genera eventi di attività.
- [esp3d_log](esp3d_log.md) — macro di logging usate in tutto questo modulo.
