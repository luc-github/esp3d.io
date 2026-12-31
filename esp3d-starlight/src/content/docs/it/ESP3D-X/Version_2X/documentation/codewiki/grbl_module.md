---
title: "Modulo GRBL"
---

# Modulo GRBL

## Panoramica

`grbl_module` è il **livello UI specifico del firmware GRBL** della pulsantiera CNC Pibot. Fornisce un set completo di schermate LVGL, un componente di overlay per lo stato della connessione e un router centralizzato delle schermate — tutto ottimizzato per il protocollo classico del controller CNC GRBL (non FluidNC o grblHAL).

Le sue responsabilità sono:

- Analizzare e reagire ai report di stato GRBL (`<Idle|MPos:…>`, `[PRB:…]`, `error:…`, ecc.) tramite le sottoscrizioni di `ESP3DValues`
- Visualizzare lo stato della macchina in tempo reale (posizioni, stato del firmware, stato dei pin)
- Consentire all'operatore di interagire con la macchina: cambi utensile, probing, streaming di file, impostazioni
- Instradare ogni richiesta di creazione della schermata verso la funzione `create()` corretta tramite un unico dispatcher `createScreen()`

Il modulo si trova in `main/display/cnc/grbl/` e viene compilato solo quando nel sistema di build viene selezionata la destinazione CNC GRBL.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph grbl_module["Modulo GRBL - main/display/cnc/grbl/"]
        router["Screen Router\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["Schermate"]
            change_tool["changeTool\nScreen"]
            files["files\nScreen"]
            probe["probe\nScreen"]
            shared_screens["Shared Screens\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["Componenti GRBL"]
            conn_status["Connection Status\nComponent"]
        end
    end

    subgraph shared_cnc["Shared CNC Screens\nmain/display/cnc/screens/"]
        jog_s["Jog"]
        status_s["Stato"]
        main_s["Principale"]
        settings_s["Impostazioni"]
        macros_s["Macro"]
    end

    subgraph infra["Infrastruttura principale"]
        values["ESP3DValues\n(observables)"]
        gcode_host["GCode Host\ngcodeHostService"]
        gcode_handler["GRBL GCode\nHandler"]
        globalfs["GlobalFS\n(pendant SD)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### Vincoli architetturali principali

| Vincolo | Dettaglio |
|---|---|
| **LVGL single-thread** | Tutte le operazioni dell'interfaccia utente vengono eseguite sul Core 1. Nessuna chiamata LVGL dai task di scansione FreeRTOS. |
| **Transizioni tra schermate tramite timer** | Distruzione e creazione usano `lv_timer_create` per evitare di distruggere oggetti all'interno delle callback di evento (macro `ESP3D_TRANSITION_TIMER_BODY`). |
| **Aggiornamenti dei valori tramite sottoscrizioni** | Le schermate si sottoscrivono agli observables di `ESP3DValues`; le callback vengono distribuite dal gestore GCode GRBL sul thread LVGL. |
| **Sicurezza della memoria** | Tutte le allocazioni sull'heap usano `std::nothrow` con controlli espliciti su `nullptr`. I parametri della sonda sono memorizzati in una `std::map` con guard statico per schermata. |
| **Annullamento collaborativo** | Il task asincrono di scansione SD controlla un flag `scan_cancel_requested` all'interno del suo ciclo `readdir` — non viene mai terminato forzatamente. |

---

## Componenti del modulo

### 1. Router delle schermate

**File:** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

Un unico dispatcher `createScreen(ESP3DScreenType)` che associa ogni valore dell'enum `ESP3DScreenType` alla funzione `create()` corrispondente. È l'**unico punto di ingresso** per la navigazione tra le schermate all'interno del modulo GRBL e applica guard di funzionalità a tempo di compilazione (`ESP3D_WIFI_FEATURE`, `ESP3D_BT_SERIAL_FEATURE`, ecc.) in modo che i tipi di schermata non utilizzati siano esclusi dal binario.

→ Vedi [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. Componente di stato della connessione

**File:** `main/display/cnc/grbl/components/connection_status.h`

Un widget LVGL overlay leggero posizionato nell'angolo in alto a destra di qualsiasi schermata che necessita di un feedback sullo stato della connessione. Si sottoscrive agli observables `server_status` e `transport_status`, ricava un'icona visiva dai codici di stato di due caratteri e apre la `connection_status_screen` al click.

| Carattere | Significato |
|---|---|
| `?` | Disconnesso / non connesso |
| `A` | Autenticazione non riuscita |
| `T` | Connessione in corso (handshake del transport o del server) |
| `C` | Connesso — controllo CNC completo attivo |
| `.` | Radio disattivata |

→ Vedi [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. Schermata di cambio utensile

**File:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

Interfaccia per l'operatore per i cambi utensile CNC. Supporta due modalità:

- **Modalità SET (M61Q)** — imposta immediatamente il numero dell'utensile corrente nel firmware senza movimenti.
- **Modalità CHANGE (M6T)** — cambio utensile completamente automatico tramite la macro `atc_manual` di FluidNC (si sposta alla posizione di cambio → va in pausa per consentire all'operatore di inserire l'utensile → sonda a avanzamento lento).

Dopo un M61Q, all'operatore viene offerta una fase di sonda facoltativa tramite un pulsante **Probe** integrato che passa il controllo alla schermata di sonda e restituisce il risultato.

Macchina a stati: `IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ Vedi [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. Schermata File

**File:** `main/display/cnc/grbl/screens/files_screen.cpp`

Browser di file per la **scheda SD locale della pulsantiera** (GRBL non ha una SD lato firmware). Funzionalità principali:

- **Scansione asincrona della directory** (task FreeRTOS) che mantiene animato lo spinner LVGL mentre la scheda SD viene letta — zero chiamate LVGL nel task, zero chiamate al filesystem nel thread LVGL.
- **Quattro modalità di azione sui file** (Process/Macro/Rename/Delete) che si alternano tramite l'interruttore hardware o un tap touch sul footer.
- **Streaming dei job** tramite `gcodeHostService.addStream()` — l'host GCode invia le righe usando il controllo di flusso `ok` al controller GRBL connesso.
- Supporta il filtro per estensione dei file, il tagging delle macro tramite `MacroManager`, la ridenominazione e l'eliminazione.
- Meccanismo di reindirizzamento: dopo il lancio di un job, la schermata passa alla schermata di stato tramite un timer differito.

→ Vedi [grbl_module_files.md](grbl_module_files.md)

---

### 5. Schermata di sonda

**File:** `main/display/cnc/grbl/screens/probe_screen.cpp`

Interfaccia di sonda CNC con una **macchina a stati in quattro fasi**:

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

I parametri configurabili dall'operatore per asse (offset, corsa massima, distanza di rientro, avanzamento) sono memorizzati in una `std::map` statica, persistente tra le ricreazioni della schermata, e modificati tramite la `inputScreen` condivisa. Supporta fino a 6 assi (X Y Z A B C), il rilevamento della sonda disconnessa `|Pn:O` di grblHAL, indicatori dei pin in tempo reale e il calcolo dinamico del timeout.

→ Vedi [grbl_module_probe.md](grbl_module_probe.md)

---

## Flusso dei dati: ciclo di vita della schermata

```mermaid
sequenceDiagram
    participant Op as Operatore
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as Gestore GCode GRBL

    Op->>Router: navigazione (pulsante / indietro / menu)
    Router->>Screen: create()
    Screen->>Screen: Assegnazione oggetti LVGL
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop Aggiornamenti in tempo reale
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: Aggiornamento etichette / macchina a stati del driver
    end

    Op->>Screen: pulsante / encoder
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: Indietro
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [tramite lv_timer]
```

---

## Flusso dei dati: throttle della visualizzazione della posizione

Tutte le schermate GRBL che mostrano MPos/WPos applicano un pattern di throttle condiviso (intervallo minimo di 250 ms) per evitare di inondare il thread LVGL con aggiornamenti di posizione a 10 Hz inviati dal controller GRBL:

```mermaid
flowchart TD
    A["Callback on_positions_update\n(sottoscrizione ESP3DValues)"] --> B{Tempo trascorso < 250 ms?}
    B -- sì --> C["Imposta il flag pendente\n(wpos_pending / mpos_pending)\nMemorizza il valore più recente"]
    B -- no --> D["Aggiorna l'etichetta/e immediatamente\nAzzera il flag pendente\nRegistra il timestamp"]
    C --> E["position_flush_timer_cb\nviene attivato ogni 300 ms"]
    E --> F{È impostato qualche flag pendente?}
    F -- sì --> G["Legge tutti gli assi da\nESP3DValues store\nAggiorna tutte le etichette di posizione\nAzzera i flag"]
    F -- no --> H["Nessuna operazione"]
```

---

## Pattern di scansione SD asincrona (schermata File)

La schermata dei file utilizza un rigoroso modello di proprietà a due livelli per mantenere la sicurezza tra i thread fra il task di scansione FreeRTOS e il thread dell'interfaccia LVGL:

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL (Core 1)
    participant Task as Task di scansione (FreeRTOS)
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: Mostra lo spinner, avvia scan_check_timer

    loop Scansione della directory
        Task->>SD: readdir()
        Task->>Task: Aggiungi a staging_entries_
        Task->>Task: Controlla il flag scan_cancel_requested
    end

    Task->>Task: Imposta scan_completed = true
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb controlla scan_completed
    LVGL->>LVGL: Copia staging_entries_ → entries_
    LVGL->>LVGL: Ricostruisci l'interfaccia dell'elenco dei file
    LVGL->>LVGL: Elimina scan_check_timer
```

**Regola**: il task di scansione **non** chiama mai alcuna funzione `lv_*`. Il timer LVGL **non** chiama mai alcuna funzione del filesystem.

---

## Relazioni con gli altri moduli

| Modulo | Relazione |
|---|---|
| **fluidnc_module** | Modulo fratello per il firmware FluidNC; struttura delle schermate identica, gestore GCode differente |
| **grblhal_module** | Modulo fratello per il firmware grblHAL; aggiunge gli assi UVW, la denominazione `$376`, il rilevamento della sonda `|Pn:O` |
| **Framework UI e schermate** | Modulo principale; fornisce `GenericScreen`, `ListMenuScreen`, `UIManager`, le schermate CNC condivise (principale, jog, stato, impostazioni, macro) |
| **Integrazione del firmware CNC** | `ESP3DGCodeHandlerService` (destinazione GRBL) analizza le risposte del controller e invia i valori a `ESP3DValues`; `gcodeHostService` trasmette in streaming i file GCode |
| **Piattaforma e infrastruttura principali** | Sistema osservabile `ESP3DValues`, `ESP3DSettings` (NVS), macro di logging |
| **Archiviazione e configurazione** | `GlobalFileSystem` utilizzato dalla schermata dei file per l'elenco SD, la rinomina e l'eliminazione |

---

## Indice della documentazione dei sottomoduli

| Sottomodulo | Descrizione | File |
|---|---|---|
| Router delle schermate | Dispatcher `createScreen()` centralizzato per tutte le schermate GRBL | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| Componente di stato della connessione | Widget di overlay che monitora lo stato della connessione con apertura al clic | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Schermata di cambio utensile | Cambio utensile M6T / M61Q con macchina a stati e sonda opzionale | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Schermata File | Browser dei file SD della pulsantiera con scansione asincrona e streaming dei job GCode | [grbl_module_files.md](grbl_module_files.md) |
| Schermata sonda | Sequenza di sonda CNC in 4 passaggi con parametri per asse e indicatori dei pin | [grbl_module_probe.md](grbl_module_probe.md) |


## Documenti di progettazione (repository)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
