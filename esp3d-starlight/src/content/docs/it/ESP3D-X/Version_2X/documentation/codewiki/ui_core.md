---
title: "ui_core — UI Framework Core"
---

# ui_core — UI Framework Core

## Introduzione

`ui_core` è il livello fondamentale del sistema di display ESP3D TFT. Fornisce una gestione centralizzata di ogni elemento dello stato a livello di UI: ciclo di vita del task LVGL, registri delle schermate e dei componenti, sistema dei temi (token di colore + stili LVGL), orientamento del display, selezione della lingua, blocco della UI e caricamento delle risorse dalla partizione flash.

Tutte le schermate, i componenti riutilizzabili e i moduli UI del firmware CNC in `ui_components`, `common_screens` e `cnc_shared` si basano su `ui_core`. Esegue esclusivamente sul **Core 1** — l'unico thread che possiede LVGL — ed è l'unica origine valida di oggetti `lv_style_t` usati nel resto dell'interfaccia.

**File sorgente:**

| File | Ruolo |
|------|------|
| `main/display/esp3d_x_ui.h/.cpp` | Esecutore del task LVGL FreeRTOS (`ESP3DXUi`) |
| `main/display/esp3d_ui.h/.cpp` | Manager centralizzato dello stato + registro degli stili (`UIManager`) |
| `main/display/esp3d_resources.cpp` | mmap della partizione, loader di immagini/font/blob |
| `main/display/esp3d_snapshot.h` | Stato della cattura dello schermo (`snapshot_state_t`) |
| `main/display/esp3d_translations_id_map.h` | Ricerca ID file numerico ↔ enum `ESP3DLabel` |
| `main/display/esp3d_screen_transition.h` | Macro `ESP3D_TRANSITION_START` / corpo del timer (con guardia per le eccezioni) |
| `main/display/esp3d_unit_sections.h` | Divisione della lista dei passi jog / feedrate per unità di lavoro (sezioni `mm` / `in`) |

Il livello Small UI (`main/display/small_ui/`) **non** utilizza `ui_core`: ha un proprio task LVGL e non usa `UIManager`, temi o `ui_resources`. La base dell'interfaccia della stampante 3D (`main/display/3dprinter/`) si basa su `ui_core` come l'interfaccia CNC. Vedi [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph ui_core ["ui_core  (main/display/)"]
        XSYS["ESP3DXUi\nesp3d_x_ui.h/cpp\nLVGL eseguitore di task"]
        UM["UIManager  ui_manager\nesp3d_ui.h/cpp\nRegistro di stato + stili"]
        RES["Sistema risorse\nesp3d_resources.cpp\nmmap della partizione + caricamento dei font"]
        SNAP["snapshot_state_t\nesp3d_snapshot.h"]
        TID["Mappa degli ID di traduzione\nesp3d_translations_id_map.h"]
    end

    subgraph Platform ["Piattaforma principale"]
        NVS["ESP3DSettings (NVS)"]
        VALS["ESP3DValues"]
        LOG["esp3d_log"]
    end

    subgraph Hardware ["BSP / driver hardware"]
        BSP["board_init.c\nlvgl_flush_cb / tick"]
        RENDER["RenderingClient"]
        PART["partizione ui_resources\n(sottotipo flash 0x42)"]
    end

    subgraph Consumers
        COMP["ui_components"]
        SCREENS["common_screens"]
        CNC["cnc_shared / moduli del firmware"]
    end

    XSYS -->|"Core 1 vincolato\ncreate_application()"| BSP
    XSYS -->|gestisce il ciclo di vita| RENDER
    XSYS -->|gestisce ogni tick| UM
    UM -->|lettura/scrittura| NVS
    UM -->|notifica orientamento| VALS
    UM -->|riavvio al cambio di lingua| TID
    UM -->|API di stile apply*| COMP
    UM -->|registerScreen/Component| SCREENS
    UM -->|getTokens / getStyles| CNC
    RES -->|spi_flash_mmap| PART
    UM -->|esp3d_resources_init| RES
```

Vedi [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) per i dettagli su `ESP3DSettings`, `ESP3DValues` ed `esp3d_log`. Vedi [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) per i dettagli su BSP e `RenderingClient`.

---

## Dettaglio dei componenti

### 1. `ESP3DXUi` — Esecutore del task LVGL

**File:** `esp3d_x_ui.h`, `esp3d_x_ui.cpp`  
**Istanza globale:** `esp3dXui`

`ESP3DXUi` possiede il task FreeRTOS (`tft_ui_task`) che gestisce LVGL sul **Core 1**. Nulla dell'interfaccia viene eseguito fuori dal contesto di questo task.

#### Ciclo di vita

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Core 1)
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>XUi: renderingClient.begin()
    XUi->>XUi: xSemaphoreCreateBinary() × 2
    XUi->>Task: esp3d_task_create_pinned(Core 1)
    Task->>LVGL: _lock_acquire → create_application() → _lock_release
    loop Ogni tick LVGL (min_delay..100 ms)
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: time_till_next = lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

**Costanti di configurazione del task:**

| Costante | Scopo |
|----------|---------|
| `LVGL_TASK_CORE` | Core CPU bloccato (sempre Core 1) |
| `LVGL_TASK_PRIORITY` | Priorità FreeRTOS |
| `LVGL_TASK_STACK_SIZE` | Dimensione dello stack in byte |
| `LVGL_TICK_PERIOD_MS` | Ritardo minimo tra le chiamate del gestore dei timer |

#### Semaphore di sincronizzazione all'avvio

| Metodo | Segnalato quando | Utilizzato da |
|--------|---------------|---------|
| `waitFirstFrameRendered(ms)` | Dopo il primo passaggio di `lv_timer_handler()` successivo a `create_application()` | Sequenza di avvio — è possibile eseguire in sicurezza le azioni successive allo splash screen quando il display è attivo |
| `waitUpdateCompletionRendered(ms)` | Dopo che `updateScreen::isCompletionHandled()` restituisce true | Sequenza di avvio — attende che la schermata del risultato dell'aggiornamento sia visibile prima di riavviare |

> ⚠️ **Regola del lock di LVGL:** ogni chiamata `lv_obj_*` / `lv_style_*` deve avvenire all'interno di `_lock_acquire(lvgl_lock)` / `_lock_release(lvgl_lock)`, oppure dall'interno di una callback di evento/timer di LVGL (che viene già eseguita all'interno del task). Ignorare questa regola causa condizioni di race nel renderer LVGL a thread singolo.

---

### 2. `UIManager` — Gestore centralizzato dello stato

**File:** `esp3d_ui.h`, `esp3d_ui.cpp`  
**Istanza globale:** `ui_manager`

`UIManager` è il singleton con cui tutte le schermate e tutti i componenti interagiscono per lo stato dell'interfaccia. Possiede la configurazione del tema (token + stili), i registry delle schermate/componenti attivi e tutte le impostazioni persistenti dell'interfaccia.

```mermaid
classDiagram
    class UIManager {
        -user_lock_: bool
        -system_lock_: bool
        -hide_lock_: bool
        -current_orientation_: Orientation
        -current_theme_: Theme
        -current_language_: string
        -theme_: ThemeConfig
        -active_screens_: unordered_map
        -active_components_: unordered_map
        -screens_mutex_: mutex
        -components_mutex_: mutex
        +initialize() bool
        +cleanup()
        +getLockState() bool
        +userSetLockState(bool, save) bool
        +systemSetLockState(bool) bool
        +setHideLock(bool, save) bool
        +setOrientation(Orientation, save) bool
        +rotateCW() bool
        +rotateCCW() bool
        +setTheme(Theme, save) bool
        +nextTheme() bool
        +previousTheme() bool
        +setLanguage(string, save) bool
        +registerScreen(type, obj) bool
        +unregisterScreen(type) bool
        +getScreen(type) lv_obj_t
        +getActiveScreen() ESP3DScreenType
        +registerComponent(screen, component, ptr) bool
        +unregisterComponent(screen, component) bool
        +getComponent(screen, component) void
        +initializeStyles() bool
        +resetStyles()
        +applyButtonDefaultStyle(obj, radius)
        +applyListNodeStyle(obj, selected)
    }
    class ThemeConfig {
        +tokens: ThemeTokens
        +styles: ThemeStyles
    }
    class ThemeTokens {
        +bg_main: uint32_t
        +bg_panel: uint32_t
        +bg_overlay: uint32_t
        +bg_disabled: uint32_t
        +text_primary: uint32_t
        +text_secondary: uint32_t
        +text_disabled: uint32_t
        +icon_idle: uint32_t
        +border_idle: uint32_t
        +border_focus: uint32_t
        +accent_select: uint32_t
        +accent_active: uint32_t
        +accent_alert: uint32_t
        +accent_action: uint32_t
        +glow_select: uint32_t
        +glow_active: uint32_t
        +glow_alert: uint32_t
        +glow_action: uint32_t
        +text_on_select: uint32_t
        +text_on_active: uint32_t
        +text_on_alert: uint32_t
        +text_on_action: uint32_t
        +indicator_success: uint32_t
        +indicator_info: uint32_t
        +indicator_error: uint32_t
        +indicator_warning: uint32_t
    }
    class ThemeStyles {
        +screen_background: lv_style_t
        +screen_container: lv_style_t
        +button_default: lv_style_t
        +button_selected: lv_style_t
        +button_disabled: lv_style_t
        +label_small: lv_style_t
        +label_medium: lv_style_t
        +label_big: lv_style_t
        +container_transparent: lv_style_t
        +container_framed: lv_style_t
        +list_node: lv_style_t
        +list_node_selected: lv_style_t
        +circular_menu_styles: lv_style_t
        +panel_item_styles: lv_style_t
        +axis_button_styles: lv_style_t
        +progress_bar_styles: lv_style_t
        +textarea_input: lv_style_t
        +initialized: bool
    }
    UIManager --> ThemeConfig
    ThemeConfig --> ThemeTokens
    ThemeConfig --> ThemeStyles
```

#### 2.1 Sequenza di inizializzazione

```mermaid
flowchart TD
    A([inizializza]) --> B[esp3d_system_message_hook_log_errors]
    B --> C[esp3d_resources_init]
    C --> C2["esp3d_sound.reloadDefinitions\n(costruzione del buzzer)"]
    C2 --> D[loadThemeNames dai blob di partizione]
    D --> E{esp3dXValues\ninizializzato?}
    E -- No --> F[esp3dXValues.initialize]
    E -- Sì --> G
    F --> G{Servizio di traduzione\navviato?}
    G -- No --> H[esp3dTranslationService.begin]
    H --> H2["criticalAlert::begin\n(target CNC)"]
    G -- Sì --> H2
    H2 --> I[loadStateFromSettings]
    I --> J["Legge hide_lock → user_lock\nLegge orientation\nLegge theme → applyTheme\nLegge language"]
    J --> K[Sincronizza l'orientamento con ESP3DValues]
    K --> L[initializeStyles]
    L --> M([is_initialized_ = true])
```

#### 2.2 Stato di blocco (doppia origine)

L'interfaccia web è considerata **bloccata** quando `user_lock_` o `system_lock_` è true. Ogni origine è indipendente:

| Origine | Setter | Persistente | Soggetto a `hide_lock_` |
|--------|--------|-----------|------------------------|
| `user_lock_` | `userSetLockState()` | Sì (NVS) | Sì — costretto a false quando `hide_lock_` è impostato |
| `system_lock_` | `systemSetLockState()` | No (solo runtime) | No |
| `hide_lock_` | `setHideLock()` | Sì (NVS) | — forza `user_lock_ = false` quando è attivato |

> **Build con `ESP3D_NO_CONNECTION_LOCK_FEATURE`:** `systemSetLockState()` è un no-op. Il blocco di sistema non si attiva mai — utile per testare l'interfaccia web mentre la CNC è disconnessa.

#### 2.3 Registro di schermate e componenti

Solo **una** schermata può essere attiva alla volta. Tutti i tipi di componente sono **globalmente unici** (una istanza per tipo in tutte le schermate).

```mermaid
flowchart LR
    S1[La schermata crea lv_obj_t] -->|registerScreen| MAP_S[("active_screens_\nESP3DScreenType → lv_obj_t*")]
    C1[Il componente crea la struct] -->|registerComponent| MAP_C[("active_components_\nscreenType_componentType → void*")]
    MAP_S -->|getActiveScreen| S2["Restituisce ESP3DScreenType::none\nse vuoto"]
    MAP_C -->|getComponent| C2[Restituisce un puntatore tipizzato al chiamante]
    MAP_S -->|unregisterScreen alla distruzione| S3[Voce eliminata]
    MAP_C -->|unregisterComponent su destroy| C3[Voce cancellata]
```

Entrambe le mappe usano `std::mutex` (`screens_mutex_` e `components_mutex_` separati) per l'accesso thread-safe da qualsiasi task. Le chiavi dei componenti sono la stringa `"screenType_componentType"`.

`registerScreen(type, screen, destructor)` memorizza anche la funzione di pulizia della schermata stessa (la `prepareForDestruction()` statica che essa passa quando apre un'altra schermata; opzionale, `nullptr` = sconosciuto). `getActiveScreenDestructor()` la restituisce, così il codice esterno al flusso delle schermate — l'avviso critico — può aprire una schermata sopra qualsiasi cosa venga visualizzata, esattamente come farebbe la schermata attiva (Pattern 3 di [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)).

**Segnale di transizione globale** — `beginScreenTransition()` viene chiamata quando una transizione è pianificata (`ESP3D_TRANSITION_START`, Pattern 3 `create()`, componente di stato del firmware); `registerScreen()` della schermata successiva la azzera. `isScreenTransitionPending()` è l'unico modo perché il codice esterno a una schermata sappia che la schermata attiva sta per essere sostituita (i flag per schermata sono locali al file). Il segnale è considerato obsoleto dopo 2 s (`ESP3D_SCREEN_TRANSITION_STALE_MS`, transizione non riuscita), quindi non può mai bloccare all'infinito. Solo thread LVGL.

**Guardia per le eccezioni** — il corpo del timer di transizione (`esp3d_screen_transition.h`) racchiude `create_screen_func()` in `try` / `catch`: i costruttori di schermate e componenti possono generare eccezioni (`std::runtime_error`, `std::bad_alloc`) e un'eccezione non gestita in una callback del timer LVGL chiama `std::terminate` (reset della scheda). In caso di errore registra il log e torna alla schermata principale.

#### 2.4 Orientamento

```
Deg0 (0°) → rotateCW → Deg90 (90°) → rotateCW → Deg180 (180°) → rotateCW → Deg270 (270°) → rotateCW → Deg0
```

Gli angoli vengono persistiti in NVS e sincronizzati con `ESP3DValues` (indice `orientation`) così le schermate possono reagire agli eventi di rotazione tramite il sistema osservabile. Vedi [values.md](values.md) per sapere come `ESP3DValues` notifica gli osservatori.

#### 2.5 Lingua

`setLanguage(code)` memorizza la stringa del locale in NVS e chiama `esp3dTranslationService.end()` seguito da `esp3dTranslationService.begin()` per ricaricare il pacchetto binario `.lng`. Vedi [translations.md](translations.md) per la pipeline di traduzione completa e il formato binario.

---

### 3. Sistema dei temi

#### 3.1 ThemeTokens — vocabolario semantico dei colori

26 token RGBA memorizzati in DRAM (104 byte in totale, formato `0xRRGGBBAA`). Il byte meno significativo è l'opacità LVGL:

| Gruppo | Token | Uso tipico |
|-------|--------|-------------|
| **Sfondi** | `bg_main`, `bg_panel`, `bg_overlay`, `bg_disabled` | Riempimenti delle schermate, pannelli, overlay semitrasparenti, controlli disabilitati |
| **Testo** | `text_primary`, `text_secondary`, `text_disabled` | Valori, etichette, suggerimenti su sfondi scuri |
| **Icone** | `icon_idle` | Ricolorazione dell'icona del menu circolare/virtuale nello stato di riposo |
| **Bordi** | `border_idle`, `border_focus` | Bordi inattivi; anello di focus dell'encoder/touch |
| **Riempimenti di accento** | `accent_select`, `accent_active`, `accent_alert`, `accent_action` | Stati selezionato, in esecuzione, errore, indietro/annulla |
| **Bagliori** | `glow_select`, `glow_active`, `glow_alert`, `glow_action` | `outline` LVGL che simula aloni neon (tonalità più scura dell'accento corrispondente) |
| **Testo su accento** | `text_on_select`, `text_on_active`, `text_on_alert`, `text_on_action` | Testo/iconi disegnati su ciascun sfondo di accento |
| **Indicatori di stato** | `indicator_success`, `indicator_info`, `indicator_error`, `indicator_warning` | Puntini di connessione, etichette di stato su sfondo scuro |

**Helper di accesso ai token** (inline, overhead zero):

```cpp
lv_color_t color = esp3d_token_lv_color(tokens.accent_select); // RGBA → lv_color_t (RGB)
lv_opa_t   opa   = esp3d_token_opa(tokens.accent_select);       // RGBA → alpha byte
uint32_t   rgb   = esp3d_token_rgb(tokens.accent_select);       // RGBA → 0xRRGGBB
```

Per i valori dei token di riferimento per tema, le convenzioni di denominazione dei token e le motivazioni del design, consulta [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md).

#### 3.2 Archiviazione della palette e fallback

```mermaid
flowchart LR
    subgraph Flash
        PART_BLOB["partizione ui_resources\nblob: temi 0..3\n104 byte di token + 24 byte di nome"]
        FALLBACK["esp3d_theme_palettes.h\n(valori predefiniti compilati)\n400 byte .rodata"]
    end
    subgraph DRAM ["DRAM - 104 byte"]
        TOK["ThemeTokens\ncurrent_theme_"]
    end
    PART_BLOB -- "esp3d_resources_get_blob(THEME_PALETTE_IDS[idx])" --> TOK
    FALLBACK -- "partizione assente o nessun blob per questo tema" --> TOK
```

`applyTheme()` tenta prima di caricare i token dal blob della partizione. Se non disponibile (partizione precedente, partizione assente, voce corrotta), ricorre silenziosamente alla palette compilata nel codice — il sistema rimane completamente funzionante. I controlli di contrasto basati sulla luminanza BT.601 vengono registrati nei log dopo il caricamento per segnalare una separazione insufficiente tra primo piano e sfondo.

#### 3.3 Nome del tema

Ogni blob di palette della partizione può aggiungere un nome di visualizzazione opzionale di 24 byte dopo il blocco di colori di 104 byte. `loadThemeNames()` legge questi nomi una sola volta durante `initialize()`. Se assente, `getThemeName()` restituisce `"Theme 1"` … `"Theme 4"`.

#### 3.4 Aggiornamento del tema da scheda SD

```mermaid
sequenceDiagram
    participant UPD  as Servizio di aggiornamento
    participant UI   as esp3d_theme_colors_update_from_sd()
    participant SD   as /esp3dtheme.ini
    participant PART as partizione ui_resources

    UPD->>UI: chiamata su ESP3DUpdateType::theme_colors
    UI->>PART: legge i blob della palette corrente → valori base
    UI->>SD: analizza le sezioni [theme1]..[theme4] tramite ESP3DConfigFile
    note right of SD: 'keys: bg_main=0xRRGGBB, accent_select=...\nname=My Theme (facoltativo)'
    loop ogni sezione rilevata
        UI->>PART: esp3d_resources_write_blob(THEME_PALETTE_IDS[i], tokens+name)
    end
    UI-->>UPD: restituisce il conteggio scritto (0 = errore)
    UPD->>UPD: riavvia (la vista mmap è obsoleta dopo la scrittura)
```

I valori INI accettano sia `0xRRGGBB` (6 cifre esadecimali, alpha aggiunto come `0xFF`) sia `0xRRGGBBAA` (8 cifre, alpha esplicito). Le sezioni parziali e le chiavi mancanti sono consentite — le chiavi mancanti mantengono i valori correnti della partizione. Consulta [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) e i file preset `esp3dtheme.ini.example` per lo schema ini completo.

#### 3.5 ThemeStyles — Registro degli stili LVGL

`initializeStyles()` alloca in DRAM circa 40 struct `lv_style_t` a partire dai `ThemeTokens` attivi. Tutte le schermate e tutti i componenti **devono** usare i metodi `apply*Style()` di `UIManager` invece di chiamare direttamente `lv_style_init()`. In questo modo una singola chiamata a `setTheme()` aggiorna in modo atomico tutti gli stili:

```mermaid
flowchart TD
    SET[setTheme] --> SAVE[salva l'indice del tema in NVS]
    SAVE --> APPLY[applyTheme]
    APPLY --> LOAD[Carica i ThemeTokens dal blob della partizione o dal fallback]
    LOAD --> RST{styles.initialized?}
    RST -- Sì --> RESET["resetStyles - lv_style_reset() su tutti i ~40 stili"]
    RST -- No --> INIT
    RESET --> INIT["initializeStyles - lv_style_init() su tutti da nuovi token"]
    INIT --> INV[lv_obj_invalidate active_screen]
```

**Categorie di stile e relativa API `apply*`:**

| Categoria | Metodi principali |
|----------|-------------|
| Schermo | `applyScreenBackgroundStyle`, `applyScreenContainerStyle`, `applyRotaryContainerStyle`, `applyFramedContainerStyle` |
| Pulsanti | `applyButtonDefaultStyle(obj, radius)`, `applyButtonSelectedStyle(obj, state)`, `applyButtonDisabledStyle(obj)` |
| Etichette | `applyLabelStyle(obj, LabelFontSize::small/medium/big)` |
| Contenitori | `applyTransparentContainerStyle`, `applyFramedContainerStyle` |
| Indicatori di stato | `applyStatusIndicatorStyle`, `applyStatusClickableAreaStyle`, `applyStatusPressCircleStyle` |
| Menu circolare | `applyCircularMenuContainerStyle`, `applyCircularMenuOuterCircleStyle`, `applyCircularMenuInnerCircleStyle`, `applyCircularMenuCenterRingStyle`, `applyCircularMenuCenterLabelStyle`, `applyCircularMenuOuterArcStyle`, `applyCircularMenuInnerArcStyle`, `applyCircularMenuClickZoneStyle`, `applyCircularMenuHandleStyle` |
| Elementi del pannello | `applyPanelItemStyle(obj, PanelItemStyleState::Default/Focused/Active)` |
| Menu a elenco | `applyListContainerStyle`, `applyListHeaderStyle`, `applyListNodeStyle(obj, selected)`, `tagListNodeStatusColor`, `tagListNodeNonSelectable` |
| Jog / Probe | `applyAxisButtonStyle(obj, active)`, `applyPinLabelStyle(obj, inverted)`, `applyProgressBarStyle`, `applyPotentiometerBarStyle` |
| Schermata di stato | `applySpindleButtonStyle(obj, active)`, `applyPinIndicatorStyle(obj, active)`, `applyJobProgressBarStyle` |
| Schermata Probe | `applyParamButtonStyle(obj, focused)` |
| Editor di intervallo | `applyRangeArcStyle(obj)` (traccia dell'arco, indicatore del valore, manopola) |
| Generico / modale | `applyTitleSectionStyle`, `applyMessageListStyle`, `applyContentBoxStyle`, `applyTextareaInputStyle`, `applyTextareaCursorStyle`, `applySpinnerStyle`, `applyMessageBoxStyle` |

> **Regola di condivisione degli stili:** gli stili sono oggetti condivisi: **non** chiamare `lv_obj_remove_style_all()` su un widget con stile applicato. Usa `lv_obj_remove_style(obj, &style, part)` per rimuovere uno stile specifico lasciando intatti gli altri.

Per l'inventario completo degli stili per schermata, la checklist di revisione visiva e le decisioni di design, consulta [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

#### 3.6 `applyListNodeStyle` — Logica di propagazione speciale

`applyListNodeStyle()` gestisce un caso limite dell'ereditarietà di LVGL: gli stili di classe bloccano l'ereditarietà dei token attraverso le etichette figlie. Il metodo imposta direttamente `text_on_active` (nodo selezionato) o `text_primary` (nodo non selezionato) sugli oggetti etichetta figli. Due flag utente di LVGL controllano il comportamento per singolo nodo:

| Flag | Significato |
|------|---------|
| `LV_OBJ_FLAG_USER_1` | Il nodo usa il colore di stato (ad es. indicatore): salta il ricolorare il testo |
| `LV_OBJ_FLAG_USER_2` | Il nodo non è selezionabile: salta lo stile di selezione |

#### 3.7 Suoni dell'interfaccia e stato del suono durante le operazioni

`esp3d_ui.h` associa le macro dei suoni dell'interfaccia agli eventi semantici del modulo audio (`main/modules/buzzer/`, vedi [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)); le tonalità stesse sono definite dal modulo audio (valori predefiniti compilati, modificabili da `ui_resources` / `/esp3dsound.ini`), non nell'interfaccia:

| Macro | Evento |
|---|---|
| `ESP3D_SELECTION_BEEP` | `ESP3DSoundEvent::selection` |
| `ESP3D_MOVEMENT_BACKWARD_BEEP` / `_FORWARD_BEEP` | `backward` / `forward` |
| `ESP3D_ACTIVE_ITEM_BEEP` | `active_item` |
| `ESP3D_RESPONSE_NO_BEEP` | `response_no` |
| `ESP3D_ERROR_BEEP` | `error` |
| `ESP3D_BACK_BEEP` | `back` |
| `ESP3D_LOCK_BEEP` / `ESP3D_UNLOCK_BEEP` | `lock` / `unlock` |
| `ESP3D_WAKEUP_SOUND` / `ESP3D_SUCCESS_SOUND` / `ESP3D_STARTING_SOUND` | `wakeup` / `success` / `startup` |

Senza `ESP3D_BUZZER_FEATURE` le macro sono vuote. `ESP3D_TICK_BEEP` non esiste più.

`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` chiamano `esp3d_sound.muteAndSave()` / `esp3d_sound.restoreMute()` per sopprimere i suoni durante le operazioni silenziose. Un contatore (`mute_count`) consente chiamate nidificate; lo stato di abilitazione salvato viene ripristinato quando il contatore torna a 0:

```cpp
ESP3D_SAVE_SOUND_STATE_AND_DISABLE   // → esp3d_sound.muteAndSave()
// ... silent operation ...
ESP3D_RESTORE_SOUND_STATE            // → esp3d_sound.restoreMute()
```

---

### 4. Sistema di risorse — `esp3d_resources.cpp`

Il sistema di risorse esegue il memory mapping dell'intera partizione flash `ui_resources` e risolve immagini, font e blob in descriptor pronti per LVGL all'avvio. Consulta [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) per la specifica completa del formato binario, la configurazione della tabella delle partizioni e l'integrazione nella pipeline di build.

#### 4.1 Layout binario della partizione

```
Offset 0
┌───────────────────────────────────────────┐
│  PartitionHeader  (24 bytes)              │
│  magic="ESP3", variant_key[12],           │
│  num_images, num_fonts, data_section_off  │
├───────────────────────────────────────────┤
│  ImageDirEntry[num_images]  (20 B each)   │
│  id, cf, w, h, stride,                    │
│  data_offset, data_size                   │
├───────────────────────────────────────────┤
│  FontDirEntry[num_fonts]  (16 B each)     │
│  id, data_offset, data_size, slot_size    │
│  (theme palette blobs share this space)   │
├───────────────────────────────────────────┤  ← data_section_offset
│  DATA SECTION                             │
│  ├─ Image pixel data  (XIP read)         │
│  ├─ Font blobs (header+bitmaps, XIP)     │
│  └─ Theme palette blobs (104 B + name)   │
└───────────────────────────────────────────┘
```

`variant_key` (12 byte, ASCII con padding di byte nulli) deve corrispondere alla costante di compilazione `RESOURCES_VARIANT`. In caso di mancata corrispondenza viene registrato un messaggio di log e tutte le risorse restano sui rispettivi fallback compilati: il sistema continua a funzionare.

#### 4.2 Risoluzione delle immagini

```mermaid
flowchart LR
    DIR["ImageDirEntry\nid, cf, w, h, stride\ndata_offset, data_size"]
    MAP["Mappa statica ID→lv_image_dsc_t*\ncostruita dalla macro ESP3D_IMAGES_LIST"]
    DSC["lv_image_dsc_t\nheader.cf/w/h/stride\ndata → puntatore XIP in flash"]
    FALL["g_fallback_img_dsc\nL8 in scala di grigi compilata\n24×24 o 32×32"]
    DIR -->|ricerca ID| MAP
    MAP -->|corrispondenza| DSC
    MAP -->|nessuna corrispondenza| FALL
```

Tutti i descrittori di immagine usano come predefinito `g_fallback_img_dsc` (un segnaposto in scala di grigi L8 abbinato alla risoluzione, selezionato da `RESOURCES_ICON_SIZE` in fase di compilazione). Le immagini trovate nella directory della partizione sovrascrivono in-place il descrittore predefinito.

#### 4.3 Caricamento dei font — XIP + pattern shadow

Le bitmap dei glifi dei font restano in flash (lette tramite la cache XIP — zero copie in DRAM). Solo le piccole strutture di risoluzione dei puntatori risiedono in DRAM:

```mermaid
flowchart LR
    subgraph Flash["Flash (XIP)"]
        BLOB["Blob del font\nFontBlobHeader (48 B)\nglyph_bitmap[]\nglyph_dsc[]"]
    end
    subgraph DRAM["DRAM (~150-250 byte/font)"]
        SHADOW["Esp3dFontShadow\ncmaps[ESP3D_FONT_MAX_CMAPS]\nunion kern (coppie o classi)\ndsc: lv_font_fmt_txt_dsc_t"]
    end
    BLOB -->|"load_font()\ncorrezione offset, nessun memcpy di pixel"| SHADOW
    SHADOW -->|puntatore dsc| LV["lv_font_t\nget_glyph_dsc → flash\nget_glyph_bitmap → flash"]
```

`ESP3D_FONT_MAX_CMAPS = 5` è tarato sui 5 intervalli cmap del font medio. `load_font()` convalida ogni offset della tabella rispetto a `font_size` prima di costruire qualsiasi puntatore — un blob corrotto con un magic valido viene rifiutato invece di produrre una lettura fuori dai limiti della flash in fase di rendering.

Due controlli `static_assert` validano le assunzioni sul layout:
- `LV_FONT_FMT_TXT_LARGE == 0` — richiesto per il layout binario cmap/kern
- `sizeof(lv_font_fmt_txt_glyph_dsc_t) == 8` — richiesto per il passo dell'array dei descrittori di glifo

#### 4.4 Accesso ai blob (palette dei temi)

I blob delle palette dei temi sono memorizzati in slot `FontDirEntry`, condividendo la stessa directory e lo stesso spazio dei nomi ID dei font. `esp3d_resources_get_blob(id, &size)` restituisce un puntatore const direttamente nella partizione mappata in memoria — valido fintanto che la partizione è mappata e nessuna chiamata a `esp3d_resources_write_blob()` l'ha invalidato.

#### 4.5 Strategia di fallback

| Risorsa | Fallback quando la partizione non è disponibile |
|----------|----------------------------------------|
| Immagine non presente nella directory | `g_fallback_img_dsc` — segnaposto in scala di grigi L8 della risoluzione di compilazione |
| Font non presente nella directory | `lv_font_montserrat_14` (integrato in LVGL) |
| Blob della palette del tema assente | `THEME_PALETTES[]` — valori predefiniti compilati in FLASH (400 byte `.rodata`) |
| Partizione assente o variante errata | Tutte le immagini/font restano sul fallback; il sistema rimane funzionante |

#### 4.6 Meccanismo di patch su SD

È possibile applicare singole sostituzioni di risorse senza un nuovo flash completo del firmware, tramite file posizionati in `/esp3dres/` sulla scheda SD:

```mermaid
sequenceDiagram
    participant UPD  as Servizio di aggiornamento
    participant PATCH as esp3d_resources_patch_sd()
    participant SD   as /esp3dres/
    participant PART as partizione ui_resources

    UPD->>PATCH: chiamata su ESP3DUpdateType::resource_patches
    PATCH->>SD: opendir /esp3dres
    loop ogni *.bin (immagine) o *.fnt (font)
        PATCH->>SD: fread PatchImageHeader / PatchFontHeader
        PATCH->>PART: rilettura della directory della partizione
        PATCH->>PART: convalida di id / dimensioni / dimensione dello slot
        PATCH->>PART: settore R-M-E-W tramite patch_write_to_partition()
        PATCH->>SD: rinomina in *.ok (successo) o *.bad (fallimento)
    end
    PATCH-->>UPD: restituisce il numero applicati
```

- Patch di immagine `*.bin`: deve corrispondere a `cf`, `w`, `h`, `stride` e `data_size` della voce di directory esistente.
- Patch di font `*.fnt`: il blob deve rientrare in `slot_size` (gli slot con riempimento consentono sostituzioni più piccole). Il campo `data_size` nella directory viene aggiornato in modo atomico tramite una scrittura separata del settore dopo la scrittura dei dati.
- Un'interruzione di alimentazione tra la scrittura dei dati e la ridenominazione lascia il file senza ridenominazione; la patch viene riapplicata in sicurezza al boot successivo.

Consulta [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) per il flusso di aggiornamento completo della scheda SD.

---

### 5. Sistema di snapshot — `esp3d_snapshot.h`

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato, `snapshot_state_t` monitora una cattura dello schermo in tempo reale attraverso più callback di flush del BSP:

| Campo | Tipo | Scopo |
|-------|------|---------|
| `file` | `FILE*` | File di output aperto che riceve le righe di pixel grezze |
| `error` | `volatile bool` | Flag di errore impostato dalla callback di flush in caso di scrittura non riuscita |
| `expected_pixels` | `uint32_t` | Pixel totali del frame per il rilevamento del completamento |
| `captured_pixels` | `volatile uint32_t` | Contatore incrementato a ogni chiamata di flush |
| `mutex` | `SemaphoreHandle_t` | Serializza l'accesso concorrente alla struct di stato |
| `initialized` | `volatile bool` | Protegge l'hook di flush dall'accesso a uno stato non inizializzato |
| `ongoing` | `volatile bool` | Flag di cattura attiva; protegge il percorso dell'hook di flush del BSP |

L'istanza globale `g_snapshot` è dichiarata in `esp3d_snapshot.h` ed è usata sia dalla callback di flush del BSP sia da `esp3d_snapshot_deinit()` in `main/core/esp3d_lvgl.cpp`.

---

### 6. Mappa degli ID di traduzione — `esp3d_translations_id_map.h`

Fornisce una ricerca bidirezionale tra gli ID numerici dei file usati nei pacchetti binari `.lng` e l'enum `ESP3DLabel` tipizzato usato in tutto il sorgente dell'interfaccia.

```cpp
// Flash-stored lookup table (X-macro generated from .inc definition files)
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[];

// Bidirectional API (inline, linear scan):
ESP3DLabel label = getLabelFromFileId(file_id);            // .lng numeric ID → enum
uint16_t   id    = getFileIdFromLabel(ESP3DLabel::btn_ok); // enum → .lng numeric ID
```

La tabella è memorizzata in `.rodata` (flash) per evitare pressioni sulla DRAM. Un ID di file sconosciuto restituisce `ESP3DLabel::unknown_index`; un'etichetta sconosciuta restituisce `UINT16_MAX`.

Vedi [translations.md](translations.md) per il formato binario `.lng` completo e la pipeline di `ESP3DTranslationService`.

---

## Diagrammi del flusso dei dati

### Flusso di inizializzazione completo

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main"]
    XUI["esp3dXui.begin()"]
    TASK["tft_ui_task\n(Core 1 vincolato)"]
    CA["create_application()"]
    UM_INIT["ui_manager.initialize()"]
    RES_INIT["esp3d_resources_init()"]
    MMAP["spi_flash_mmap\npartizione ui_resources"]
    IMG["Risoluzione immagini\n→ lv_image_dsc_t[]"]
    FONT["Caricamento font\n→ Esp3dFontShadow + lv_font_t"]
    BLOB["Conservare la directory dei font\nper get_blob()"]
    THEME_N["loadThemeNames()"]
    VALS["esp3dXValues.initialize()"]
    TRANS["esp3dTranslationService.begin()"]
    SETT["loadStateFromSettings()\nNVS → orientamento/tema/lingua/blocchi"]
    APPLY["applyTheme()\nblob della partizione o fallback → ThemeTokens"]
    STYLES["initializeStyles()\nThemeTokens → ~40 lv_style_t"]
    SPLASH["Schermata iniziale\nlv_timer_handler() primo frame"]
    SEM["notifyFirstFrameRendered()"]

    MAIN --> XUI --> TASK
    TASK --> CA --> UM_INIT
    UM_INIT --> RES_INIT --> MMAP --> IMG & FONT & BLOB
    UM_INIT --> THEME_N
    UM_INIT --> VALS
    UM_INIT --> TRANS
    UM_INIT --> SETT --> APPLY --> STYLES
    CA --> SPLASH --> SEM
```

### Flusso di cambio tema

```mermaid
sequenceDiagram
    participant SCR as Schermata impostazioni
    participant UM  as UIManager
    participant NVS as NVS
    participant PAR_X as partizione ui_resources
    participant LV  as LVGL

    SCR->>UM: setTheme(Theme::Theme_2)
    UM->>NVS: writeByte(esp3d_theme_color, 2)
    UM->>UM: applyTheme()
    UM->>PAR_X: esp3d_resources_get_blob(THEME_PALETTE_IDS[2])
    alt Blob presente
        PAR_X-->>UM: ThemeTokens (104 B) + nome facoltativo
    else Partizione assente o nessun blob
        UM->>UM: usa il fallback interno compilato THEME_PALETTES[2]
    end
    UM->>UM: registra i controlli di coerenza del contrasto (luminanza BT.601)
    UM->>UM: resetStyles() - lv_style_reset ~40 stili
    UM->>UM: initializeStyles() - lv_style_init da nuovi token
    UM->>LV: lv_obj_invalidate(active_screen)
```

### Flusso di patch SD delle risorse

```mermaid
flowchart LR
    SD["/esp3dres/icon_home.bin\nPatchImageHeader + pixel"] --> PATCH
    PATCH["esp3d_resources_patch_sd()"] --> VALID{"Valida\nid / dimensioni / slot_size"}
    VALID -- OK --> RMEW["settore R-M-E-W\nnella partizione"]
    RMEW --> REN_OK["rinomina → icon_home.ok"]
    VALID -- Errore --> REN_BAD["rinomina → icon_home.bad"]
```

---

## Integrazione con altri moduli

| Modulo | Relazione |
|--------|-------------|
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `UIManager` legge/scrive NVS tramite `esp3dXsettings`; notifica `ESP3DValues` al cambio di orientamento; usa le macro `esp3d_log` in tutta l'interfaccia |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | `ESP3DXUi` avvia il `RenderingClient`; `lvgl_flush_cb` / `increase_lvgl_tick` del BSP sono forniti dal `board_init.c` di ogni scheda |
| [values.md](values.md) | `esp3dXValues.handle()` viene chiamato all'interno del ciclo tick di LVGL per propagare i cambiamenti di valore osservabili ai widget dell'interfaccia senza polling |
| [translations.md](translations.md) | `UIManager::setLanguage()` riavvia `ESP3DTranslationService`; `ESP3DTranslationIdMap` mappa gli ID numerici dei pacchetti `.lng` sui valori dell'enum `ESP3DLabel` usati in tutto il codice sorgente dell'interfaccia |

---

## Vincoli critici

| Regola | Motivazione |
|------|-----------|
| Tutte le chiamate `lv_obj_*` / `lv_style_*` devono essere all'interno di `_lock_acquire` / `_lock_release` o nelle callback di evento/timer di LVGL | LVGL è rigorosamente single-thread sul Core 1 |
| Non distruggere mai oggetti LVGL all'interno di una callback di evento | Usa i timer di pulizia creati con `lv_timer_create()` — vedi [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| `initializeStyles()` / `resetStyles()` solo dal task LVGL o prima che venga avviato | Le API `lv_style_*` non sono thread-safe |
| Non chiamare mai `lv_obj_remove_style_all()` sui widget con stile applicato tramite `apply*Style()` | Gli stili sono oggetti condivisi: rimuoverli tutti li elimina dal pool condiviso, con ripercussioni su tutti gli altri widget che usano lo stesso stile |
| `esp3d_resources_init()` è idempotente: è sicuro chiamarlo più volte | Protetto dal controllo `g_img_base != nullptr` |
| Dopo `esp3d_resources_write_blob()`, la vista mmap non è più aggiornata | Il servizio di aggiornamento deve riavviare immediatamente dopo una scrittura riuscita |
| Tutte le `calloc`/`malloc` nei percorsi di aggiornamento delle risorse e dei temi devono essere controllate | Il sistema opera con una heap limitata (fino a 10 KB liberi in modalità BT); ogni fallimento di allocazione deve essere registrato con il totale libero e il blocco più grande |
| `LV_FONT_FMT_TXT_LARGE == 0` deve valere | Necessario per il layout binario del blob del font ipotizzato da `load_font()`; validato in fase di build tramite `static_assert` |

---

## Documentazione correlata

| Documento | Contenuto |
|----------|---------|
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Tipi base delle schermate, ereditarietà e pattern di registrazione di `GenericScreen` / `CircularMenuScreen` / `ListMenuScreen` |
| [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Pattern per transizioni di schermata sicure basate su timer; idiom del timer di pulizia per la distruzione sicura degli oggetti |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato binario della partizione `ui_resources` (mappa dei byte), API completa di `esp3d_resources.h`, `generate_resources.py`, meccanismi di aggiornamento da scheda SD |
| [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Riferimento autorevole dei 26 token; valori RGBA per tema; convenzioni di design |
| [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Architettura di `ThemeStyles`; catalogo completo di `apply*`; inventario degli stili per schermata e checklist di revisione visiva |
| [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Come aggiungere/modificare icone e font; rigenerare `ui_resources.bin`; aggiornamento da scheda SD e flusso di lavoro senza PC |
| [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Macro `esp3d_log` / `esp3d_log_d` e registrazione delle hook usata da `esp3d_system_message_hook_log_errors()` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Linee guida sulla frammentazione della heap; perché `largest_free_block` conta più dell'heap totale libero |


## Documenti di progettazione (repository)

- [Lvgl refresh optimization guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/Lvgl%20refresh%20optimization%20guide.md)
- [ui_resources_customization](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md)
