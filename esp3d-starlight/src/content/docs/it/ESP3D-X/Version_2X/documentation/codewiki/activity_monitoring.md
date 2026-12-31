---
title: "Monitoraggio dell'attività"
---

# Monitoraggio dell'attività

## Introduzione

`activity_monitoring` (`main/display/activity_monitoring.cpp/.h`) è il modulo del livello di presentazione che implementa il timeout di inattività dello schermo e il comportamento di sveglia/sonno per il display della pulsantiera. Collega il componente di livello piattaforma [`esp3d_activity_manager`](esp3d_activity_manager.md) al resto del sistema dell'interfaccia utente: legge il timeout configurato dalle impostazioni NVS, collega l'animazione di dissolvenza della retroilluminazione, si iscrive alle modifiche dello stato della connessione come sorgente di attività e gestisce il controllo periodico del timeout tramite un timer LVGL.

Quando `ESP3D_BRIGHTNESS_CONTROL_FEATURE` è abilitato, il modulo riduce gradualmente la luminosità dello schermo fino al nero dopo un periodo di inattività configurabile e ripristina la luminosità massima al successivo touch dell'utente o a un evento di sistema. Quando la funzione è disabilitata, il modulo inizializza comunque il proprio timer LVGL (corpo no-op), così i chiamanti non devono mai proteggere il codice con il flag di compilazione.

L'intero modulo viene eseguito sul **Core 1** (il task LVGL). Non vengono effettuate chiamate cross-core.

---

## Posizione nel livello dell'interfaccia utente

```mermaid
graph TD
    subgraph "Livello UI - main/display/"
        ACT["activity_monitoring\n(questo modulo)"]
        UI["ui_core\nUIManager / task LVGL"]
        SCR["common_screens\nSchermata iniziale → chiamante di setup()"]
        CNC["cnc_shared\nSchermata principale → chiamante di setup()"]
    end

    subgraph "Componente di piattaforma"
        MGR["esp3d_activity_manager\nC broadcaster + ActivitySubscriber"]
    end

    subgraph "Servizi di piattaforma"
        SETS["ESP3DSettings\n(NVS)"]
        VALS["ESP3DValues\nserver_status"]
        BL["disp_backlight\nbacklight_set()"]
    end

    SCR -->|"ActivityMonitoring::setup()"| ACT
    CNC -->|"ActivityMonitoring::setup()"| ACT
    ACT -->|"ActivitySubscriber\nactivity_process_event"| MGR
    ACT -->|"lv_timer_create (1000 ms)"| UI
    ACT -->|"readUint32 / readByte"| SETS
    ACT -->|"sottoscrizione server_status"| VALS
    ACT -->|"backlight_set()"| BL

    MGR -->|"Callback touch/pulsante BSP\nactivity_process_event()"| BSP["BSP board_init\n(tutte le schede)"]
```

Per l'architettura completa di `esp3d_activity_manager` (broadcaster, macchina a stati `ActivitySubscriber`, pattern di integrazione BSP) vedi [esp3d_activity_manager.md](esp3d_activity_manager.md).

---

## Architettura del modulo

Il modulo ha due artefatti concreti: un **oggetto subscriber globale** e un **timer LVGL privato**, uniti dall'unica funzione pubblica `setup()`.

```mermaid
graph LR
    subgraph "activity_monitoring.cpp"
        GS["g_screenSubscriber\nActivitySubscriber\n(linkedToUI=true)"]
        TIMER["Timer LVGL\n1000 ms"]
        SETUP["setup()"]
        INIT["initialize()\n(chiamato una volta)"]
        SRV["onServerStatusActivity()\nwatcher di server_status"]
    end

    SETUP --> INIT
    INIT -->|"setTimeout(ms)"| GS
    INIT -->|"lv_timer_create"| TIMER
    INIT -->|"esp3dXValues.subscribe"| SRV
    SETUP -->|"enable()"| GS

    TIMER -->|"activity_timer_callback()"| GS
    SRV  -->|"activity_process_event()"| GS
```

### `g_screenSubscriber` — subscriber globale dello schermo

Costruito durante l'inizializzazione statica, prima che venga chiamata `setup()`. Il suo timeout parte da `0` (disabilitato) e viene configurato sul valore NVS dentro `initialize()`.

**Lambda di risveglio** (viene eseguita quando `activity_process_event()` sveglia lo subscriber in sonno):

```
1. ActivitySubscriber::interruptFade() — clears _fading to stop any running fade loop
2. ESP3D_WAKEUP_SOUND macro — plays audible wake tone (board-dependent)
3. backlight_set( readByte(esp3d_brightness_level) ) — restores saved brightness
```

**Lambda di sleep** (si attiva quando `handle()` rileva che il tempo trascorso ≥ timeout):

```
1. _fading = true
2. Read current brightness from NVS
3. Loop: backlight_set(brightness); vTaskDelay(50 ms); brightness -= 10
   Exit condition: brightness <= 0  OR  _fading == false (interrupted by wake-up)
4. backlight_set(0) if loop ended naturally
5. _fading = false
```

> **Nota LVGL:** `vTaskDelay()` viene chiamata all'interno della lambda di sleep, che viene eseguita dentro una callback di un timer LVGL. Il ritardo è limitato (~1.25 s max per una dissolvenza completa) ed è immediatamente interrompibile tramite `interruptFade()`. Non aggiungere lavoro più pesante a questa callback.

---

## Flusso di inizializzazione

```mermaid
flowchart TD
    A["ActivityMonitoring::setup()"] --> B{system_initialized?}

    B -- No --> C["read esp3d_screen_timeout\n(NVS, uint32_t seconds → ms)"]
    C --> D["g_screenSubscriber.setTimeout(timeout_ms)"]
    D --> E["esp3dXValues.subscribe(\n  server_status, onServerStatusActivity)"]
    E --> F["lv_timer_create(\n  activity_timer_callback, 1000 ms, nullptr)"]
    F --> G["system_initialized = true"]
    G --> H

    B -- Sì --> H{ESP3D_BRIGHTNESS\n_CONTROL_FEATURE?}

    H -- No --> Z["return"]
    H -- Sì --> I{"g_screenSubscriber\n.isEnabled()?"}
    I -- Sì --> Z
    I -- No --> J["g_screenSubscriber.enable()\nregistra lo slot con activity_manager\n_isActive = true"]
    J --> Z
```

`setup()` è **idempotente** — è sicuro chiamarla da più schermate:

| Chiamata | Effetto |
|---|---|
| Prima chiamata (ad es., schermata splash) | Esegue l'inizializzazione completa: legge NVS, avvia il timer LVGL, si sottoscrive a `server_status`, abilita il sottoscrittore |
| Chiamate successive (ad es., schermata principale) | Nessuna operazione se il sottoscrittore è già abilitato; lo riabilita se è stato disabilitato esplicitamente |

---

## Flussi di dati

### Controllo periodico del timeout (timer LVGL → sleep)

```mermaid
sequenceDiagram
    participant LVGL as LVGL Task (Core 1)
    participant TCB as activity_timer_callback
    participant GS as g_screenSubscriber.handle()
    participant BL as driver retroilluminazione

    loop Ogni 1000 ms
        LVGL->>TCB: timer di attivazione
        TCB->>GS: handle()
        GS->>GS: elapsed = now - _lastActivityMs

        alt elapsed >= timeout AND _isActive
            GS->>GS: _isActive = false
            GS->>BL: lambda di sleep → dissolvenza a 0 (passi da 50 ms)
        else
            GS->>GS: no-op - ancora entro la finestra di timeout
        end
    end
```

### Evento di stato della connessione → risveglio dello schermo

```mermaid
sequenceDiagram
    participant NET as Rete/trasporto
    participant VAL as ESP3DValues
    participant SRV as onServerStatusActivity
    participant AM as activity_manager
    participant GS as g_screenSubscriber

    NET->>VAL: setValue(server_status, new_value)
    VAL->>SRV: onServerStatusActivity(idx, value, action)
    SRV->>AM: activity_process_event()
    AM->>GS: onNotifyStatic → _lastActivityMs = now
    alt Lo schermo era in sospensione
        GS->>GS: _isActive = true
        GS->>BL: lambda di risveglio → ripristina la luminosità
    end
```

Ciò garantisce che lo schermo si svegli ogni volta che viene stabilita o persa una connessione CNC, anche senza alcun input fisico dell'utente.

### Input hardware → risveglio / pass-through

Questo percorso è gestito dal layer BSP, non da questo modulo. Vedi [esp3d_activity_manager.md](esp3d_activity_manager.md) — *Pattern di integrazione BSP* e *Flusso di dati: dall'evento di input al risveglio dello schermo* per la sequenza completa, incluso il modo in cui `activity_process_event()` restituisce `false` per sopprimere il primo touch al risveglio.

---

## Animazione di dissolvenza della luminosità

```mermaid
flowchart LR
    A["_onSleep() called\n_isActive → false"] --> B["_fading = true"]
    B --> C["brightness = readByte(esp3d_brightness_level)"]
    C --> D{"brightness > 0\nAND _fading?"}
    D -- Sì --> E["backlight_set(brightness)\nvTaskDelay(50 ms)\nbrightness -= 10"]
    E --> D
    D -- No --> F{"_fading ancora true?"}
    F -- Sì --> G["backlight_set(0)\n_fading = false\n(completed)"]
    F -- No --> H["Interrupted by wake-up\nno further write"]

    style G fill:#222,color:#eee
    style H fill:#f90,color:#111
```

La chiamata a `interruptFade()` all'interno della lambda di risveglio azzera `_fading` in modo atomico, facendo sì che il ciclo di dissolvenza esca all'iterazione successiva senza scrivere `backlight_set(0)`. La lambda di risveglio scrive quindi subito dopo la luminosità di destinazione.

---

## Configurazione in tempo di esecuzione

### Impostazioni lette all'inizializzazione

| Indice dell'impostazione | Tipo | Usata per |
|---|---|---|
| `esp3d_screen_timeout` | `uint32_t` (secondi) | Soglia di inattività; `0` disabilita il timeout |
| `esp3d_brightness_level` | `uint8_t` | Luminosità ripristinata al risveglio; punto di partenza della dissolvenza |

Entrambe sono lette tramite `esp3dXsettings`. Vedi [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) per l'API NVS `ESP3DSettings`.

### Aggiornamento del timeout in tempo di esecuzione

La schermata delle impostazioni del timeout dello schermo (`screen_timeout_screen.cpp`) aggiorna il timeout in tempo di esecuzione senza riavviare il sistema:

```cpp
// From screen_timeout_screen.cpp (after user confirms a new value)
ActivityMonitoring::g_screenSubscriber.setTimeout(new_timeout_ms);
```

`setTimeout()` azzera il timer di inattività e imposta `_isActive = true`, impedendo una sospensione immediata spuria se il timeout era già scaduto in precedenza.

---

## Configurazione della build

```cmake
# CMakeLists.txt
option(ESP3D_BRIGHTNESS_CONTROL_FEATURE "Enable display brightness / screen timeout" OFF)
```

| Simbolo | Quando OFF |
|---|---|
| `g_screenSubscriber` | Non compilato |
| Lambda di wake/sleep | Non compilate |
| `onServerStatusActivity` | Non compilato |
| Timer LVGL | Creato, il corpo della callback è un no-op vuoto |
| `setup()` | Sicuro da chiamare; registra `system_initialized`, crea il timer |

Non è necessaria una protezione in fase di compilazione attorno a `ActivityMonitoring::setup()` nei punti chiamante.

---

## API pubblica

### `ActivityMonitoring::setup()`

```cpp
// main/display/activity_monitoring.h
namespace ActivityMonitoring {
    void setup();
}
```

| Proprietà | Dettaglio |
|---|---|
| Thread | Deve essere chiamata dal task LVGL (Core 1) |
| Idempotente | Sì — sicuro da chiamare da qualsiasi schermata, un numero qualsiasi di volte |
| Effetti collaterali alla prima chiamata | Legge NVS, avvia il timer LVGL, si iscrive a `server_status`, abilita il subscriber |
| Effetti collaterali alle chiamate successive | Abilita il subscriber se disabilitato; no-op se già abilitato |
| Protezione della feature necessaria | No — sempre sicuro indipendentemente da `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |

### `ActivityMonitoring::g_screenSubscriber` (protetto da feature)

```cpp
#if ESP3D_BRIGHTNESS_CONTROL_FEATURE
extern ActivitySubscriber g_screenSubscriber;
#endif
```

Esposto per due casi d'uso:
1. **Aggiornamento del timeout a runtime** — `g_screenSubscriber.setTimeout(ms)` dalla schermata delle impostazioni.
2. **Interrogazione dello stato** — `g_screenSubscriber.isActive()`, `g_screenSubscriber.getElapsedTime()` per le schermate di diagnostica.

Per il percorso di notifica standard "l'utente ha fatto qualcosa", chiama `activity_process_event()` dal gestore di attività (le callback BSP lo fanno già).

---

## Decisioni di progettazione principali

| Decisione | Motivazione |
|---|---|
| Timer LVGL (non un task FreeRTOS) | Il controllo del timeout è un controllo leggero eseguito una volta al secondo. Eseguirlo dentro il timer LVGL evita un task dedicato, l'allocazione dello stack e qualsiasi overhead di sincronizzazione. |
| `_fading` come `static volatile bool` | La lambda di sleep viene eseguita dentro la callback del timer LVGL sul Core 1. Anche il percorso di risveglio viene eseguito sul Core 1 (tramite `activity_process_event()` dalla callback di input LVGL). Un flag `volatile` è sufficiente; non serve un mutex perché entrambi i percorsi condividono lo stesso core. |
| `linkedToUI = true` per lo screen subscriber | Il primo touch deve svegliare la schermata, non attivare un elemento dell'interfaccia. Questo viene garantito da `activity_process_event()` che restituisce `false` alla callback di input BSP, la quale segnala quindi `LV_INDEV_STATE_RELEASED` invece di passare le coordinate a LVGL. |
| Sottoscrizione a `server_status` | Gli eventi di connessione sono transizioni di interfaccia significative. La schermata dovrebbe essere sveglia durante le sequenze di connessione/disconnessione, indipendentemente dall'attività fisica. |
| `setup()` idempotente | Le schermate vengono create e distrutte. Chi chiama `setup()` (ad esempio la schermata principale) non sa se la splash screen ha già eseguito l'inizializzazione. Un unico punto di ingresso idempotente elimina la necessità di coordinamento. |

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Macchina a stati completa di ActivitySubscriber, API C del broadcaster, pattern di integrazione BSP, sequenza di consumo dell'input |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Ciclo di vita della schermata; dove `setup()` viene chiamato nelle funzioni `create()` della splash screen e della schermata principale |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Pattern sicuri per i timer LVGL; regole sulla durata degli oggetti che si applicano al timer di attività |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | API `disp_backlight` (`backlight_set`, `backlight_config_t`) usata dalle lambda di wake/sleep |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | Letture NVS di `ESP3DSettings` e API di sottoscrizione `ESP3DValues` |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Come il valore restituito da `activity_process_event()` sopprime il touch di risveglio nella pipeline di input BSP |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contesto del budget dell'heap che spiega il design della tabella statica degli subscriber |
