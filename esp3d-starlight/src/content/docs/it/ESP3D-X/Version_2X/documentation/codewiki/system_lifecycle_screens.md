---
title: "Schermate del ciclo di vita del sistema"
---

# Schermate del ciclo di vita del sistema

## Introduzione

Il modulo delle **schermate del ciclo di vita del sistema** comprende le due schermate che delimitano la vita operativa del firmware: la **schermata di avvio** (splash screen) mostrata immediatamente al primo avvio e la **schermata di aggiornamento** visualizzata ogni volta che viene applicato un aggiornamento del firmware, delle risorse o della configurazione dalla scheda SD. Entrambe le schermate esistono al di fuori dell'albero di navigazione del normale flusso di lavoro CNC: vi si accede in modo incondizionato dalla sequenza di avvio e le si lascia solo quando la loro missione, una tantum, è completata (passaggio alla schermata principale o riavvio).

**File sorgente:**
- `main/display/screens/splash_screen.cpp`
- `main/display/screens/update_screen.cpp`

---

## Ruolo nella sequenza di avvio complessiva

Le due schermate occupano fasi distinte e non sovrapposte del ciclo di vita del dispositivo:

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin()
    participant Update as ESP3DUpdateService
    participant UI as tft_ui_task (Core 1)
    participant Splash as splashScreen
    participant UpdateScr as updateScreen
    participant Main as main_screen / status_screen

    Boot->>Update: detect() - ricerca i file fw/config/resources su SD
    alt Aggiornamento in sospeso trovato
        Boot->>UI: createScreen(ESP3DScreenType::update)
        UI->>UpdateScr: updateScreen::create()
        Boot->>Update: executeXxxUpdate(updateCallbackWithDisplay)
        Update-->>UpdateScr: updateCallbackWithDisplay(percent, status)
        UpdateScr-->>UI: esp3dXValues.set_value(update_progress / update_status)
        UpdateScr-->>UI: onUpdateValueChange() - aggiorna la barra di avanzamento
        alt Successo
            UpdateScr->>UI: showSuccess() - notifyUpdateCompletionRendered()
            Boot->>Boot: waitUpdateCompletionRendered() - esp_restart()
        else Errore
            UpdateScr->>UI: showError() - mostra il pulsante OK
            UI-->>Boot: l'utente tocca OK - esp_restart()
        end
    else Nessun aggiornamento
        Boot->>UI: createScreen(ESP3DScreenType::splash)
        UI->>Splash: splashScreen::create()
        Splash->>Splash: carica le macro, avvia il timer da 1500 ms
        Splash->>Main: createScreen(ESP3DScreenType::main)
    end
```

---

## Architettura dei moduli

```mermaid
graph TD
    subgraph system_lifecycle_screens["system_lifecycle_screens (questo modulo)"]
        SS[splashScreen\nsplash_screen.cpp]
        US[updateScreen\nupdate_screen.cpp]
    end

    subgraph ui_core["UI core (vedi ui_core.md)"]
        XUI[ESP3DXUi\nesp3dXui]
        UIM[UIManager\nui_manager]
        GS[GenericScreen]
    end

    subgraph common_screens["Schermate comuni (vedi common_screens.md)"]
        VB[VirtualButtonsComponent]
    end

    subgraph core_platform["Piattaforma core (vedi core_platform.md)"]
        VAL[ESP3DValues\nesp3dXValues]
        SET[ESP3DSettings\nesp3dXsettings]
        TR[ESP3DTranslationService\nesp3dTranslationService]
    end

    subgraph storage["Archiviazione e aggiornamento (vedi storage_and_configuration.md)"]
        UPD[ESP3DUpdateService\nesp3dUpdateService]
        MM[macroManager]
    end

    SS -->|set_current_screen| XUI
    SS -->|loadFromFile| MM
    SS -->|readByte macros_enabled| SET
    SS -->|lv_timer_create createScreen| GS

    US -->|new GenericScreen| GS
    US -->|getVirtualButtons| VB
    US -->|sottoscrizione / disiscrizione| VAL
    US -->|set_value update_progress| VAL
    US -->|getPendingUpdate / getStatus| UPD
    US -->|updateCallbackWithDisplay| UPD
    US -->|translate| TR
    US -->|registerScreen / unregisterScreen| UIM
    US -->|waitUpdateCompletionRendered| XUI
    US -->|applyLabelStyle| UIM
```

---

## Schermata splash

### Scopo

La schermata splash è la primissima schermata che l'utente vede dopo l'accensione. I suoi obiettivi sono:

1. Offrire un momento di "caricamento" con il marchio mentre l'inizializzazione in background si completa.
2. Caricare l'elenco delle macro dal file SD/Flash (`macroManager::loadFromFile`) mentre il logo è visibile.
3. Passare automaticamente alla schermata operativa principale.

### Configurazione

| Simbolo | Effetto |
|---|---|
| `ESP3D_SPLASH_DELAY` | Se `0`, la schermata splash viene **completamente saltata** — `create()` chiama immediatamente `createScreen(NEXT_SCREEN)` e ritorna. Altrimenti il logo viene mostrato per circa 1 500 ms. |
| `ESP3D_STARTING_SOUND` | Macro emessa alla creazione riuscita della schermata; attiva la melodia di avvio del buzzer. |
| `ESP3DSettingIndex::esp3d_macros_enabled` | Byte NVS. Se impostato, `macroManager::loadFromFile()` viene chiamata durante il ritardo della schermata splash. |

### Layout della schermata

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│           ┌───────────┐             │
│           │  [LOGO]   │  (centered) │
│           └───────────┘             │
│                                     │
│  Black background, no scrollbar     │
└─────────────────────────────────────┘
```

L'immagine del logo (`logo`) viene caricata dalla partizione `ui_resources` a runtime. La sua rotazione è allineata all'orientamento corrente del display tramite `ui_manager.getOrientationAngle()`, usando gli stili `transform_angle` / `transform_pivot` di LVGL applicati direttamente al widget dell'immagine — questo evita di ruotare l'intero oggetto schermo.

### Flusso di creazione

```mermaid
flowchart TD
    A([splashScreen::create]) --> B{ESP3D_SPLASH_DELAY == 0?}
    B -- Sì --> C[createScreen NEXT_SCREEN\nimmediate jump to main]
    B -- No --> D[lv_obj_create screen\nlv_screen_load]
    D --> E{schermata precedente valida?}
    E -- Sì --> F[lv_obj_del previous screen\nvTaskDelay 50 ms]
    E -- No --> G[Set black bg\nScrollbar off]
    F --> G
    G --> H[lv_image_create img\nset_src logo\nalign CENTER]
    H --> I[Leggi angolo di orientamento\nImposta transform_pivot_x/y\nImposta transform_angle]
    I --> J[set_current_screen splash\nESP3D_STARTING_SOUND]
    J --> K{macros_enabled?}
    K -- Sì --> L[macroManager::loadFromFile]
    K -- No --> M[lv_timer_create 1500 ms]
    L --> M
    M --> N([Splash visibile - in attesa del timer])
    N --> O[Il timer scatta: lv_timer_delete\ncreateScreen NEXT_SCREEN]
```

### Callback del ciclo di vita

| Callback | Trigger | Azione |
|---|---|---|
| `onDestroy` | `LV_EVENT_DELETE` sull'oggetto schermo | Registra la dimensione libera dell'heap; chiama `ui_manager.debugPrintAllInstances()` nelle build di debug. **Non** esegue alcuna pulizia delle risorse — questa schermata non effettua sottoscrizioni né allocazioni nell'heap. |

### Sicurezza dei timer

Il modulo protegge dalla creazione rientrante di timer:

```cpp
if (transition_timer) {
    lv_timer_delete(transition_timer);
    transition_timer = nullptr;
}
```

La callback del timer è una lambda che elimina sé stessa (`lv_timer_delete(transition_timer)`) prima di chiamare `createScreen`, evitando un use-after-free se `create()` viene invocata di nuovo in modo imprevisto.

---

## Schermata di aggiornamento

### Scopo

La schermata di aggiornamento gestisce il feedback visivo per tutti i tipi di aggiornamento avviati dalla scheda SD:

| Tipo di aggiornamento | `ESP3DUpdateType` | Chiave di traduzione del titolo |
|---|---|---|
| Binario del firmware | `firmware` | `ESP3DLabel::firmware_update` |
| Partizione delle risorse dell'interfaccia | `resources` | `ESP3DLabel::resources_update` |
| Patch delle risorse | `resource_patches` | `ESP3DLabel::resources_update` |
| Colori del tema | `theme_colors` | `ESP3DLabel::resources_update` |
| Suoni dell'interfaccia (`/esp3dsound.ini`, a14) | `sounds` | `ESP3DLabel::resources_update` |
| INI di configurazione | *(tutti gli altri)* | `ESP3DLabel::settings_update` |

Protetto dal flag di funzionalità a tempo di compilazione `ESP3D_UPDATE_FEATURE`.

### Layout della schermata

```
┌──────────────────────────────────────┐
│  [Title: "Firmware Update" / ...]    │  ← title_label (montserrat_14)
│                                      │
│  ┌────────────────────────────────┐  │
│  │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│  │  ← progress_bar (animated)
│  └────────────────────────────────┘  │
│                  42%                 │  ← percent_label
│                                      │
│          Please wait…                │  ← status_label
│       (or error / success msg)       │
│                                      │
│  [     ]  [    OK    ]  [     ]      │  ← VirtualButtonsComponent
│   hidden   (error only)   hidden     │
└──────────────────────────────────────┘
```

Tutti i riferimenti ai font in questa schermata sono forzati a `lv_font_montserrat_14` — un font compilato nel binario del firmware stesso — anziché i font XIP personalizzati caricati dalla partizione `ui_resources`. Questo è intenzionale: un **aggiornamento delle risorse** cancella e riscrive quella partizione mentre la schermata è attiva, rendendo non sicuri i puntatori ai font XIP. Anche l'immagine del pulsante OK usa un simbolo compilato staticamente `ok_b_static` per lo stesso motivo.

### Macchina a stati

```mermaid
stateDiagram-v2
    [*] --> Created : "updateScreen.create()"

    Created --> InProgress : "updateCallbackWithDisplay(pct, status)"

    InProgress --> InProgress : "callback di avanzamento\nonUpdateValueChange()\naggiorna barra + etichetta percentuale"

    InProgress --> Success : "ESP3DUpdateStatus.success\ncompletion_handled = true"
    InProgress --> Failed : "ESP3DUpdateStatus.failed\ncompletion_handled = true"

    Success --> Rebooting : "showSuccess()\nESP3D_SUCCESS_SOUND\nil servizio chiama esp_restart()"
    Rebooting --> [*]

    Failed --> WaitingUser : "showError()\netichetta di stato rossa\nESP3D_ERROR_BEEP\npulsante OK visibile"
    WaitingUser --> Rebooting : "l'utente tocca OK\nonOkButtonRelease()\nesp_restart()"
```

### Catena di callback di avanzamento

I chiamanti esterni (`ESP3DUpdateService`, in esecuzione sul Core 0 / il task di boot) riportano l'avanzamento tramite `updateCallbackWithDisplay`. La schermata di aggiornamento non tocca mai direttamente gli oggetti LVGL dal Core 0: tutte le modifiche passano dalla coda `ESP3DValues` e vengono eseguite sul Core 1 dal task LVGL.

```mermaid
sequenceDiagram
    participant Svc as ESP3DUpdateService (Core 0)
    participant CB as updateCallbackWithDisplay (Core 0)
    participant Val as ESP3DValues (coda thread-safe)
    participant LVGL as Task LVGL (Core 1)
    participant Bar as progress_bar / percent_label / status_label

    Svc->>CB: updateCallbackWithDisplay(42, "writing...")
    CB->>Val: set_value(update_progress, "42")
    CB->>Val: set_value(update_status, "writing...")
    Note over Val: Aggiornamenti accodati in sicurezza
    LVGL->>Val: esp3dXValues.handle() nel ciclo dell'interfaccia
    Val-->>LVGL: onUpdateValueChange(update_progress, "42")
    LVGL->>Bar: lv_bar_set_value(42, LV_ANIM_ON)
    LVGL->>Bar: lv_label_set_text("42%")
    LVGL->>LVGL: checkCompletionState()
    Note over LVGL: completion_handled protegge\ndalle chiamate duplicate
```

### Sincronizzazione della sequenza di avvio

`ESP3DXUi` fornisce due metodi basati su semafori, usati per coordinare il boot task con il task LVGL:

| Metodo | Segnalato quando | Consumatore |
|---|---|---|
| `waitFirstFrameRendered(timeout_ms)` | Primo passaggio di rendering LVGL dopo la creazione della schermata | Il boot task attende prima di chiamare `executeXxxUpdate()` per garantire che la schermata sia visibile |
| `waitUpdateCompletionRendered(timeout_ms)` | Dopo che `isCompletionHandled()` è `true` e lo stato finale è stato disegnato | Il boot task attende prima di chiamare `esp_restart()` per garantire che l'utente veda il risultato |

`isCompletionHandled()` è il predicato pubblico che il task LVGL interroga tra un ciclo di rendering e l'altro per decidere quando chiamare `notifyUpdateCompletionRendered()`.

### Callback del ciclo di vita

| Callback | Trigger | Azione |
|---|---|---|
| `onScreenDestroy` | `LV_EVENT_DELETE` sull'oggetto della schermata | Annulla entrambe le sottoscrizioni `update_progress` e `update_status`; chiama `ui_manager.unregisterScreen`; elimina l'istanza di `GenericScreen`; azzera tutti i puntatori ai widget. |
| `onOkButtonPress` | Pressione del pulsante virtuale (indice 1, centro) | Riproduce `ESP3D_SELECTION_BEEP`. |
| `onOkButtonRelease` | Rilascio del pulsante virtuale (indice 1, centro) | `esp_hal::wait(100)` e poi `esp_restart()`. |

### Note sulla gestione delle risorse

- L'istanza di `GenericScreen` viene allocata nell'heap con `new (std::nothrow)` per evitare un abort in caso di fallimento dell'allocazione; il codice controlla il puntatore e termina correttamente invece di generare un'eccezione.
- `completion_handled` viene reimpostato a `false` all'inizio di ogni chiamata a `create()`, garantendo che il flag sia corretto anche se la schermata viene ricreata.
- Tutti e quattro i puntatori ai widget (`progress_bar`, `status_label`, `title_label`, `percent_label`) vengono esplicitamente azzerati in `onScreenDestroy` prima dell'esecuzione del distruttore di `GenericScreen`, impedendo l'uso di puntatori obsoleti in eventuali callback di valore residue.

## Mappa delle dipendenze

| Dipendenza | Modulo | Scopo |
|---|---|---|
| `GenericScreen` | [common_screens](common_screens.md) | Contenitore della schermata + striscia di pulsanti virtuali |
| `VirtualButtonsComponent` | [common_screens](common_screens.md) | Barra inferiore a tre pulsanti; pulsante centrale mostrato/nascosto dinamicamente |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Registrazione della schermata, applicazione dello stile, angolo di orientamento |
| `ESP3DXUi` / `esp3dXui` | [ui_core](ui_core.md) | Tracciamento della schermata corrente; semafori della sequenza di avvio |
| `ESP3DValues` / `esp3dXValues` | [core_platform](Core_Platform_and_Infrastructure.md) | Bus di valori thread-safe che collega gli aggiornamenti di avanzamento del Core 0 alle mutazioni LVGL del Core 1 |
| `ESP3DSettings` / `esp3dXsettings` | [core_platform](Core_Platform_and_Infrastructure.md) | Lettura di byte NVS per `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [core_platform](Core_Platform_and_Infrastructure.md) | Tutte le stringhe visibili all'utente tradotte a runtime |
| `ESP3DUpdateService` / `esp3dUpdateService` | [storage_and_configuration](Storage_and_Configuration.md) | Query del tipo/dello stato di aggiornamento; riceve `updateCallbackWithDisplay` come hook di avanzamento |
| `macroManager` | [cnc_shared](cnc_shared.md) | Elenco delle macro caricato dal file durante la pausa della schermata iniziale |
| `esp3d_log` / `esp3d_log_e` | [core_platform](Core_Platform_and_Infrastructure.md) | Logging di heap e di stato in entrambe le schermate |

---

## Decisioni di design

### Perché la schermata iniziale non usa `GenericScreen`

La schermata iniziale non ha una striscia di pulsanti, nessun contenitore e nessuna sottoscrizione a un sistema di valori. Usare `GenericScreen` aggiungerebbe un overhead di memoria non necessario durante il breve intervallo di avvio, quando la pressione sull'heap è al massimo. Una schermata `lv_obj_create(NULL)` semplice è sufficiente e non comporta allocazioni aggiuntive.

### Perché la schermata di aggiornamento usa font e immagini integrati nel firmware

Durante un **aggiornamento della partizione delle risorse** la partizione flash `ui_resources` viene cancellata e riscritta mentre la schermata di aggiornamento è attiva. Qualsiasi puntatore a quella partizione (font XIP, descrittore di immagine da `esp3d_resources.cpp`) fa riferimento a memoria che sta venendo modificata attivamente, il che causerebbe una corruzione dei dati o un errore di coerenza della cache flash. La schermata di aggiornamento è l'unica schermata del progetto che:

- Sostituisce `ui_manager.applyLabelStyle()` con un riferimento fisso a `lv_font_montserrat_14` (compilato nell'ELF del firmware).
- Usa un simbolo di immagine compilato staticamente `ok_b_static` (generato in `res_320_240/ok_b_static.c` o `res_480_320/ok_b_static.c` al momento della build).

Consulta `docs/ui_resources/development.md` per il formato binario e i meccanismi di aggiornamento della partizione `ui_resources`.

### Perché gli aggiornamenti di avanzamento passano da `ESP3DValues`

L'aggiornamento viene eseguito sul Core 0 (il task di boot), mentre tutte le mutazioni degli oggetti LVGL devono avvenire sul Core 1 (il task LVGL) per rispettare il vincolo a thread singolo di LVGL. L'invio dei valori tramite `ESP3DValues` fornisce una FIFO thread-safe che viene consumata da `esp3dXValues.handle()` all'interno del loop del task LVGL, eliminando qualsiasi mutex esplicito o `xTaskNotify` nel codice della schermata. Consulta `docs/architecture/screens_architecture.md` per il modello di threading LVGL più generale.

### Protezione di completamento (`completion_handled`)

`checkCompletionState()` viene chiamato a ogni invocazione di `onUpdateValueChange`. Senza la protezione `completion_handled`, una raffica rapida di callback di avanzamento vicino al 100 % (seguita da un aggiornamento di stato finale) potrebbe invocare più volte `showSuccess()` o `showError()`, corrompendo lo stato dei widget o provocando un doppio `esp_restart()`.


## Documenti di design (repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
