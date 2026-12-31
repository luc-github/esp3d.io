---
title: "Modulo FluidNC"
---

# Modulo FluidNC

## Panoramica

Il `fluidnc_module` fornisce il **livello UI specifico per FluidNC** per il firmware del pulsantiera CNC Pibot. Si trova alla base della gerarchia `UI_Framework_&_Screens` e implementa tre schermate operative più un componente condiviso, specifici del protocollo di comunicazione del firmware FluidNC.

FluidNC utilizza estensioni GCode e formati di stato distinti (`$SD/List`, `M6T<n>`, `M61Q<n>`, `[PRB:...]`, `$SD/Run=`, `$SD/Delete=`, `$SD/Rename=`) che differiscono da grbl e grblHAL. Questo modulo incapsula tutta quella logica specifica del protocollo e mantiene pulite le schermate CNC condivise.

### Posizione nell'architettura

```
UI_Framework_&_Screens
└── cnc_shared                    (shared CNC screens: jog, status, macros, settings)
    └── fluidnc_module            ← THIS MODULE
        ├── components/
        │   └── connection_status (clickable connection state indicator)
        └── screens/
            ├── change_tool       (M6T / M61Q tool change workflow)
            ├── files             (SD card browser: $SD/List)
            └── probe             (G38.2 touch-probe sequence)
```

I moduli analoghi per altri firmware di destinazione seguono lo stesso modello:
- `grbl_module` — schermate specifiche di grbl
- `grblhal_module` — schermate specifiche di grblHAL

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph fluidnc_module["fluidnc_module  (main/display/cnc/fluidnc/)"]
        CSS["ConnectionStatusComponent\ncomponents/connection_status.h"]
        CTS["change_tool_screen\nscreens/change_tool_screen.cpp"]
        FS["files_screen\nscreens/files_screen.cpp"]
        PS["probe_screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared_ui["Infrastruttura UI condivisa"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        PC["PanelComponent"]
        VB["VirtualButtonsComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph platform["Piattaforma core"]
        XV["ESP3DValues (observable)"]
        GH["esp3dGcodeHandler"]
        UM["UIManager"]
        TS["ESP3DTranslationService"]
    end

    CTS --> GS
    CTS --> PC
    CTS --> CSS
    CTS --> FSC
    FS  --> LMS
    PS  --> GS
    PS  --> PC
    PS  --> CSS
    PS  --> FSC

    CTS --> XV
    CTS --> GH
    FS  --> XV
    FS  --> GH
    PS  --> XV
    PS  --> GH
    CSS --> XV
    CSS --> UM
```

---

## Relazioni tra i componenti e flusso dei dati

```mermaid
sequenceDiagram
    participant FW as Firmware FluidNC
    participant GH as GcodeHandler
    participant XV as ESP3DValues
    participant Screen as Schermata FluidNC
    participant LVGL as Interfaccia LVGL (Core 1)

    FW->>GH: Risposta di stato (posizione, stato, [PRB:...])
    GH->>XV: aggiorna i valori osservabili
    XV->>Screen: callback di sottoscrizione (Core 1)
    Screen->>LVGL: aggiorna etichette / icone (cambiamento rilevato)
    LVGL->>Screen: evento di pulsante / encoder
    Screen->>GH: sendGcode(command)
    GH->>FW: comando GCode / tempo reale
```

---

## Sotto-moduli

### 1. Componente di stato della connessione

**File:** `main/display/cnc/fluidnc/components/connection_status.h`  
**Documentazione:** [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md)

Un componente overlay leggero e riutilizzabile che rappresenta l'attuale stato della connessione come un'icona cliccabile. Mappa cinque caratteri di stato della connessione (`?`, `A`, `T`, `C`, `.`) a stati visivi distinti e apre al click la `connection_status_screen` condivisa.

Posizionato in un angolo di ogni schermata di FluidNC (`change_tool`, `probe`), espone un'API statica di ausilio per il posizionamento (`get_alignment()`, `get_x_position()`, `get_y_position()`) così che le schermate possano collocarlo correttamente indipendentemente dall'orientamento dello schermo.

```mermaid
stateDiagram-v2
    [*] --> Unknown : "?" (predefinito)
    Unknown --> Connecting : "T" (trasporto)
    Connecting --> Connected : "C" (connesso)
    Connected --> AuthFailed : "A" (errore di autenticazione)
    Unknown --> RadioOff : "." (radio disattivata)
    Connected --> RadioOff : "." (radio disattivata)
    AuthFailed --> Connecting : riprova
```

---

### 2. Schermata cambio utensile

**File:** `main/display/cnc/fluidnc/screens/change_tool_screen.cpp`  
**Documentazione:** [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md)

Implementa l'intero flusso di cambio utensile di FluidNC, supportando due modalità:

| Modalità | GCode | Comportamento |
|------|-------|----------|
| **SET** (M61Q) | `M61Q<n>` | Imposta il numero dell'utensile corrente senza movimento. Veloce, sempre consentito. |
| **CHANGE** (M6T) | `M6T<n>` | Sequenza manuale completa dell'ATC: spostamento alla posizione di cambio utensile → pausa HOLD → l'utente installa l'utensile → ripresa → sonda ETS. |

Macchina a stati interna:

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> MOVING_TO_CHANGE : M6T inviato (modalità CHANGE)
    IDLE --> SUCCESS : M61Q inviato (modalità SET)
    MOVING_TO_CHANGE --> WAITING_USER : rilevato HOLD del firmware
    WAITING_USER --> PROBING : l'utente riprende (avvio del ciclo)
    PROBING --> SUCCESS : il firmware torna a IDLE
    MOVING_TO_CHANGE --> FAILED : allarme / annulla / timeout
    WAITING_USER --> CANCELLED : l'utente preme annulla
    PROBING --> FAILED : allarme durante il sondaggio
    SUCCESS --> [*]
    FAILED --> IDLE : rientra nello stato modificabile
    CANCELLED --> IDLE : il firmware torna a IDLE
```

Dopo il successo di un M61Q (SET), la schermata naviga opzionalmente alla [`probe_screen`](fluidnc_module_probe.md) per eseguire la sonda touch della nuova lunghezza dell'utensile.

**Caratteristiche principali dell'implementazione:**
- Visualizzazione della posizione (MPos + WPos per X/Y/Z) con throttling a 250 ms per proteggere LVGL da inondazioni a 10 Hz
- Timeout di sicurezza di 60 secondi con ripristino controllato di `M61Q` alla scadenza
- Selettore utensile navigabile con l'encoder (cambio modalità + numero dell'utensile di destinazione) tramite `PanelComponent`

---

### 3. Schermata file

**File:** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Documentazione:** [fluidnc_module_files.md](fluidnc_module_files.md)

Un browser di file della scheda SD costruito su `ListMenuScreen` che utilizza il protocollo in streaming `$SD/List` di FluidNC. I file arrivano in modo asincrono come righe `[DIR:name]` / `[FILE:name|SIZE:bytes]` pubblicate tramite `ESP3DValuesIndex::firmware_file_entry`.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Searching : start_sd_listing() per sottodirectory
    Idle --> Collecting : start_sd_listing() per root
    Searching --> Collecting : Trovata la profondità DIR di destinazione
    Collecting --> Done : marcatore di fine ricevuto
    Collecting --> Error : rilevato errore di mount
    Collecting --> Timeout : watchdog attivo (blocco di 10 s)
    Done --> [*]
    Error --> [*]
    Timeout --> [*]
```

**Quattro modalità di azione sui file** (controllate da un interruttore hardware o dal toggle nel footer touch):

| Modalità | Azione sulla selezione del file |
|------|--------------------------|
| Elaborazione | Avvia `$SD/Run=<path>` → passa alla schermata di stato |
| Macro | Attiva/disattiva il file come macro tramite `macroManager` |
| Rinomina | Apre l'input di testo → `$SD/Rename=<old>><new>` |
| Elimina | Dialogo di conferma → `$SD/Delete=<path>` |

**Sicurezza della memoria:** la raccolta si interrompe quando l'heap libero scende sotto 30 KB. Un timer watchdog di 10 secondi viene attivato se non arrivano nuove voci.

---

### 4. Schermata di sonda

**File:** `main/display/cnc/fluidnc/screens/probe_screen.cpp`  
**Documentazione:** [fluidnc_module_probe.md](fluidnc_module_probe.md)

Implementa una sequenza di sonda touch in 4 passaggi usando G-code standard (G38.2, G1, G10 L20 P0). Supporta tutti gli assi FluidNC (X/Y/Z/A/B/C) con set di parametri per asse (Offset, MaxTravel, Retract, FeedRate).

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PRE_CHECK : l'utente preme START
    PRE_CHECK --> SEEK : il firmware conferma IDLE
    SEEK --> RETRACT : [PRB:...:1] contatto rilevato
    SEEK --> FAILED : [PRB:...:0] nessun contatto / timeout
    RETRACT --> FEED : il firmware restituisce IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] contatto preciso
    FEED --> FAILED : [PRB:...:0] nessun contatto / timeout
    APPLY_OFFSET --> SUCCESS : il firmware restituisce IDLE
    SUCCESS --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

| Passo | GCode inviato | Scopo |
|------|-----------|---------|
| PRE_CHECK | `?` (realtime) | Verifica che la macchina sia in IDLE |
| SEEK | `G91 G38.2 <axis><travel> F<rate>` | Passata di sonda veloce |
| RETRACT | `G91 G1 <axis><retract> F200` | Allontanarsi dalla superficie |
| FEED | `G91 G38.2 <axis><travel> F<rate/2>` | Sonda lenta e precisa |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Imposta lo zero delle coordinate di lavoro |

**Sicurezza del timeout:** calcolato dinamicamente come `(|max_travel| / feed_rate) × 60 × 1.5 + 5s`, con limite compreso tra 10s e 120s.

La schermata restituisce un `ProbeResult` (`SUCCESS` / `FAILED` / `CANCELLED` / `NONE`) tramite un'API statica tra schermate, consentendo a `change_tool_screen` di concatenare la sonda dopo l'impostazione dell'utensile.

---

## Pattern condivisi principali

### Sottoscrizioni ai valori

Tutte le schermate FluidNC si sottoscrivono agli observables di `ESP3DValues` e reagiscono alle modifiche nel task LVGL (Core 1). Il ciclo di vita di sottoscrizione/disiscrizione è legato alla creazione della schermata e a `prepareForDestruction()`.

| Indice valore | Usato da |
|-------------|---------|
| `server_status` | ConnectionStatusComponent (tutte le schermate) |
| `firmware_status` | change_tool, probe, files |
| `parser_state` | change_tool (estrapola l'utensile corrente `T<n>`) |
| `firmware_file_entry` | files (stream dell'elenco SD) |
| `probe_status` | probe (`[PRB:x,y,z:ok]`) |
| `position_wx/wy/wz` | change_tool, probe |
| `position_mx/my/mz` | change_tool, probe |
| `axis_count` | probe |
| `axis_names` | probe (supporto UVW di grblHAL) |
| `pin_states` | probe (indicatori dei finecorsa) |

### Pattern di transizione tra schermate

Tutte le schermate seguono lo stesso pattern di transizione sicuro a due timer per evitare di distruggere oggetti LVGL all'interno delle callback di evento:

```mermaid
sequenceDiagram
    participant User as Evento utente
    participant Screen as Schermo
    participant CT as cleanup_timer (1-shot)
    participant TT as transition_timer (ritardo)
    participant NS as Schermo successivo

    User->>Screen: rilascio del pulsante
    Screen->>CT: lv_timer_create(cleanup_timer_cb)
    CT->>Screen: prepareForDestruction()
    CT->>TT: lv_timer_create(transition_timer_cb)
    TT->>NS: createScreen(target_type)
```

Le macro `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY` e `ESP3D_TRANSITION_TIMER_BODY` codificano questo pattern in modo coerente.

### Throttling della visualizzazione della posizione

Tutte le schermate che mostrano la posizione della macchina/di lavoro implementano un throttling per gruppo di 250 ms, più un timer di flush per recuperare i valori saltati:

```
Subscription rate:  ~10 Hz per axis (6 axes = 60 callbacks/s)
Throttle gate:      250 ms per WPos group / 250 ms per MPos group
position_flush_timer: ~300 ms period, fires if any pending flag is set
```

Questo è fondamentale per la reattività di LVGL — aggiornamenti non limitati innescherebbero 60 ridisegni al secondo.

---

## Dipendenze

| Dipendenza | Ruolo |
|------------|------|
| `UI_Framework_&_Screens` → `cnc_shared` | GenericScreen, ListMenuScreen, FirmwareStatusComponent, PanelComponent, VirtualButtonsComponent |
| `Core_Platform_&_Infrastructure` | ESP3DValues, ESP3DSettings, ESP3DTranslationService |
| `CNC_Firmware_Integration` | esp3dGcodeHandler, ESP3DGCodeHandlerService (target FluidNC) |
| LVGL (componente ESP-IDF) | Rendering dell'interfaccia, timer, eventi |

---

## Documentazione correlata

- [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) — Dettagli di ConnectionStatusComponent
- [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) — Dettagli della schermata di cambio utensile
- [fluidnc_module_files.md](fluidnc_module_files.md) — Dettagli della schermata dei file
- [fluidnc_module_probe.md](fluidnc_module_probe.md) — Dettagli della schermata di sonda


## Documenti di progettazione (repository)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
