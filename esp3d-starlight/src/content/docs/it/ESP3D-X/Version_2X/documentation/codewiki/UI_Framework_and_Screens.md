---
title: "Framework UI e schermate"
---

# Framework UI e schermate

## Scopo

Il modulo `UI_Framework_&_Screens` (`main/display/`) è il livello completo di visualizzazione e interazione del firmware della pulsantiera CNC Pibot. Gestisce ogni pixel sullo schermo: ciclo di vita del task LVGL, sistema dei temi, caricamento delle risorse dalla flash, navigazione tra le schermate, componenti widget riutilizzabili e tutte le schermate dell'interfaccia specifiche del firmware CNC. Esegue esclusivamente sul **Core 1** ed è l'unico consumatore delle API LVGL in tutta la base di codice.

Il modulo è strutturato in quattro livelli:

| Livello | Sottomodulo | Responsabilità |
|------|-----------|----------------|
| Base | `ui_core` | Esecutore del task LVGL, `UIManager`, token e stili del tema, caricatore di risorse dalla flash |
| Componenti | `ui_components` | Widget riutilizzabili: menu circolare, menu a elenco, pannello, pulsanti virtuali, tastiera personalizzata |
| Schermate | `common_screens`, `activity_monitoring` | Schermate indipendenti dal trasporto (splash, input, casella di messaggio, scansione, selettori delle impostazioni) |
| Interfaccia del firmware CNC | `cnc_shared`, `fluidnc_module`, `grbl_module`, `grblhal_module` | Schermate specifiche della macchina: principale, jog, stato, stato GC, file, sonda, cambio utensile |

Accanto all'interfaccia della pulsantiera CNC esistono altre due build, selezionate da CMake:

| Build | Cartella | Stato |
|---|---|---|
| **Livello Small UI** (`UI_TIER=SMALL` → `ESP3D_UI_SMALL`) | `main/display/small_ui/` (`ESP3DSmallUi`) | Dashboard di sola lettura, base e autonoma, per display piccoli (1.47" 172×320). Non utilizza nulla dell'interfaccia della pulsantiera: task LVGL proprio, solo font e simboli LVGL integrati (niente `ui_resources`). Pagine alternate dal pulsante pagina della scheda: (1) icona del link remoto (WiFi STA / AP / USB / BT), stato della rete, IP, arco di avanzamento del job o dell'aggiornamento; (2) stato della scheda SD e SSID. `cmake/sanity_check.cmake` accetta solo `SMALL` (o non impostato) e richiede `TFT_UI_SERVICE=ON` |
| **Interfaccia della stampante 3D** (`TARGET_FW_MARLIN` / `REPETIER` / `SMOOTHIEWARE`) | `main/display/3dprinter/` | Preliminari: schermata principale, intestazione della schermata delle impostazioni e gestore delle macro; le altre cartelle contengono segnaposto `dummy.c` |

---

## Architettura

### Panoramica del modulo

```mermaid
graph TD
    subgraph UI_Framework_and_Screens["Framework UI e schermate (main/display/)"]
        direction TB
        CORE["ui_core\nesp3d_x_ui / UIManager\nSistema temi / Risorse"]
        COMP["ui_components\nCircularMenu / ListMenu\nPanel / VirtualButtons\nCustomKeyboard"]
        COMMON["common_screens\nSplash / Input / MessageBox\nNetworkScan / SettingsPickers\nConnectionStatus / Update"]
        ACT["activity_monitoring\nTimeout schermo / Dissolvenza retroilluminazione"]
        SHARED["cnc_shared\nMain / Jog / Status / GcState\nSettings / Macros\nFirmwareStatus / CriticalAlert"]

        subgraph Firmware_Modules["Moduli specifici del firmware"]
            FLUID["fluidnc_module\nConnectionStatus\nChangeTool / Files / Probe"]
            GRBL["grbl_module\nConnectionStatus\nChangeTool / Files / Probe\nRouter schermate"]
            GRBLHAL["grblhal_module\nConnectionStatus\nChangeTool / Files / Probe\nRouter schermate"]
        end

        CORE --> COMP
        CORE --> COMMON
        COMP --> COMMON
        COMP --> SHARED
        COMMON --> SHARED
        ACT --> SHARED
        SHARED --> Firmware_Modules
    end

    subgraph Platform["Piattaforma principale e infrastruttura"]
        VALS["ESP3DValues\n(sistema osservabile)"]
        SETS["ESP3DSettings (NVS)"]
        TRANS["ESP3DTranslationService"]
        LOG["esp3d_log"]
    end

    subgraph Hardware["BSP / driver hardware"]
        BSP["board_init.c\nlvgl_flush_cb / increase_lvgl_tick"]
        BL["disp_backlight"]
        PART["partizione ui_resources\n(flash, XIP)"]
    end

    subgraph CNC["Integrazione del firmware CNC"]
        GH["esp3dGcodeHandler\n(per firmware target)"]
    end

    CORE -->|lettura/scrittura| SETS
    CORE -->|notifica l'orientamento| VALS
    CORE -->|riavvia al cambio di lingua| TRANS
    CORE -->|spi_flash_mmap| PART
    CORE -->|task vincolato al Core 1| BSP
    ACT -->|backlight_set| BL
    ACT -->|sottoscrizione server_status| VALS
    SHARED -->|sottoscrizione observables| VALS
    Firmware_Modules -->|sendGcode| GH
    GH -->|aggiornamento observables| VALS
```

### Ciclo di vita del task LVGL

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Core 1)
    participant UM   as UIManager
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>Task: xTaskCreatePinnedToCore(Core 1)
    Task->>UM: ui_manager.initialize()
    UM->>UM: esp3d_resources_init() → spi_flash_mmap
    UM->>UM: esp3d_sound.reloadDefinitions() (build con buzzer)
    UM->>UM: loadThemeNames
    UM->>UM: esp3dXValues.initialize()
    UM->>UM: esp3dTranslationService.begin()
    UM->>UM: criticalAlert::begin() (target CNC)
    UM->>UM: loadStateFromSettings / applyTheme / initializeStyles
    Task->>LVGL: create_application() → splash_screen::create()
    loop Ogni tick di LVGL
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

### Pipeline di tema e stile

```mermaid
flowchart LR
    PART["partizione ui_resources\nblob: tema 0..3\n104 byte di token + nome"]
    FALLBACK["esp3d_theme_palettes.h\nvalori predefiniti integrati"]
    TOKENS["ThemeTokens\n26 token semantici RGBA\n(sfondo, testo, accento, bagliore,\ngruppi indicatori)"]
    STYLES["ThemeStyles\n~40 oggetti lv_style_t\nAPI apply*"]
    WIDGETS["Widget LVGL\n(tutte le schermate e i componenti)"]

    PART -->|"esp3d_resources_get_blob()"| TOKENS
    FALLBACK -->|"partizione assente o obsoleta"| TOKENS
    TOKENS -->|"initializeStyles()"| STYLES
    STYLES -->|"applyButtonDefaultStyle()\napplyListNodeStyle()\napplyCircularMenuStyle()\n…"| WIDGETS
```

### Navigazione tra schermate (flusso condiviso CNC)

```mermaid
stateDiagram-v2
    [*] --> Splash
    Splash --> Main : connessione stabilita o timeout
    Main --> Jog : sezione del menu → Jog
    Main --> Status : sezione del menu → Stato
    Main --> Settings : sezione del menu → Impostazioni
    Main --> FirmwareStatus : sezione del menu → Console
    Settings --> SettingsList : sotto-impostazioni
    Settings --> Information : informazioni
    Status --> GcState : vista 3, stato del parser
    GcState --> Status : indietro
    SettingsList --> RangeEditor : sensibilità della manovella
    RangeEditor --> SettingsList : imposta / indietro
    Status --> ChangeTool : M6 richiesto (evento del firmware)
    Jog --> ChangeTool : l'utente naviga
    ChangeTool --> Probe : sonda utensile opzionale
    Probe --> ChangeTool : risultato restituito
    Status --> Files : menu file
    Files --> Status : lavoro avviato
    Files --> MessageBox : conferma / elimina
    MessageBox --> Files : torna indietro
    Settings --> ConnectionStatus : informazioni sul trasporto
    Settings --> WiFiScan : connessione a WiFi
    Settings --> ServerScan : connessione a server TCP
    Settings --> BtScan : connessione a host BT
    Settings --> Baudrate : selezione baud
    Settings --> Language : selettore lingua
    Settings --> ScreenTimeout : selettore timeout
    Settings --> Polling : selettore intervallo di polling
    Settings --> OutputSelection : selettore transport
    Jog --> Input : modifica step/feedrate
    Status --> Input : modifica override
    Input --> Jog
    Input --> Status
```

Il **critical alert** (`main/display/cnc/components/critical_alert.cpp`) non è una destinazione di navigazione: si iscrive al valore `critical_alert` e apre una casella di messaggio sopra la schermata attiva in quel momento, quando una condizione generata all'esterno dell'interfaccia richiede l'utente (overflow dell'input, azione Recover).

### Unità di lavoro (pollice / mm)

Due header condivisi contengono la logica delle unità usata da diverse schermate:

- `main/display/esp3d_unit_sections.h` — gli elenchi del jog step / feedrate contengono una sezione per unità di lavoro (`mm;0.01;0.1;1;10;in;0.001;0.01;0.1;1`); la sezione viene selezionata da G20 / G21 e non viene mai eseguita alcuna conversione.
- `main/display/cnc/screens/position_unit.h` — l'etichetta `mm` / `in` accanto alle posizioni segue l'**unità di report** (`$13` / `report_inches`), non G20 / G21; lo stesso vale per il badge WCS attivo del pulsante di posizione.

Dettagli: [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

### Gerarchia dei componenti

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        +handleEncoderEvent(lv_event_t*)
        +setDebounceThreshold(int64_t)
        #processEncoderStep(dir, step, total)*
    }
    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +updateOrientation(orientation)
        +updateThemeColor()
        +enableEncoderFor(index)
        +prepareForDestruction()
    }
    class ListMenuComponent {
        +move_up() / move_down()
        +updateItemList(items, count)
        +setEncoderInterceptCallback(cb)
        +prepareForDestruction()
    }
    class PanelComponent {
        +addItem(obj, values) int32_t
        +setFocusedItem(id)
        +enableEncoderFor(mode)
        +activateItem(id)
        +prepareForDestruction()
    }
    class VirtualButtonsComponent {
        +update_button(idx, icon, enabled)
        +simulate_click(idx)
        +updateOrientation(orientation)
        +attachSwitchEmulation(obj, n)$
        +prepareForDestruction()
    }
    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig) lv_obj_t*
        +set_type(obj, KeyboardType)
        +finalize_numeric_input(obj, allowLeadingZeros)
    }
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

## Documentazione dei componenti principali

| Sotto-modulo | Percorso | File principali | Documentazione |
|-----------|------|-----------|---------------|
| **ui_core** — task LVGL, UIManager, tema, risorse | `main/display/` | `esp3d_x_ui.h/cpp`, `esp3d_ui.h/cpp`, `esp3d_resources.cpp`, `esp3d_snapshot.h`, `esp3d_translations_id_map.h` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md), [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md), [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| **ui_components** — widget riutilizzabili | `main/display/components/` | `circular_menu_component.h`, `list_menu_component.h`, `panel_component.h`, `virtual_buttons_component.h`, `custom_keyboard_component.h/cpp` | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **common_screens** — schermate indipendenti dal trasporto | `main/display/screens/` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h`, `input_screen.*`, `message_box_screen.*`, `splash_screen.*`, `wifi_scan_screen.*`, `connection_status_screen.*`, `range_editor_screen.*` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **activity_monitoring** — timeout e retroilluminazione delle schermate | `main/display/activity_monitoring.cpp` | `activity_monitoring.cpp/.h` | `components/esp3d_activity_manager/` |
| **cnc_shared** — schermate CNC condivise | `main/display/cnc/screens/` | `main_screen.cpp`, `jog_screen.cpp`, `status_screen.cpp`, `settings_screen.cpp`, `macros_screen.cpp`, `macro_manager.h/cpp`, `firmware_status_screen.cpp`, `information_screen.cpp`, `gc_state_screen.cpp`, `position_unit.h`; `components/critical_alert.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **fluidnc_module** — UI specifica di FluidNC | `main/display/cnc/fluidnc/` | `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grbl_module** — UI specifica di grbl | `main/display/cnc/grbl/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grblhal_module** — UI specifica di grblHAL | `main/display/cnc/grblhal/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |

### Documentazione correlata

| Argomento | Documento |
|-------|---------|
| Architettura delle schermate, base `GenericScreen`, pattern di registrazione | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Idioma sicuro per le transizioni di schermata basate su timer | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Sistema di input (encoder, pulsanti, interruttore, potenziometro) | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Architettura dei driver del display (SPI / RGB / I80, calcoli di orientamento) | [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
| Formato binario della partizione `ui_resources`, `generate_resources.py`, aggiornamento da SD | [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| 26 token di colore semantici, valori RGBA per tema, convenzioni di design | [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Architettura di `ThemeStyles`, catalogo `apply*`, inventario degli stili per schermata | [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Aggiunta/modifica di icone e font, flusso di aggiornamento tramite scheda SD | [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) |
| Flussi UX schermata per schermata di FluidNC / grblHAL | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| Suoni dell'interfaccia (API semantica `ESP3DSoundEvent`, `ESP3D_SELECTION_BEEP` …) | [`docs/architecture/sound_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) |
| Jog dell'encoder, impostazione della sensibilità della manopola | [`docs/architecture/handwheel_jog.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md) |
| Strategia dei livelli dell'interfaccia (SMALL / MEDIUM / BIG; dashboard da 1.47") | [`docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md) |
| Vincoli di memoria (heap, frammentazione, WiFi vs BT) | [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |

---

## Vincoli critici

| Regola | Motivo |
|------|--------|
| Tutte le chiamate `lv_obj_*` / `lv_style_*` devono essere all'interno di `_lock_acquire` / `_lock_release` o nelle callback di evento/timer di LVGL | LVGL è rigorosamente single-thread sul Core 1 |
| Non distruggere mai oggetti LVGL all'interno di una callback di evento | Usa i timer di pulizia creati con `lv_timer_create()` — vedi `screen_transitions_flow.md` |
| `initializeStyles()` / `resetStyles()` solo dal task LVGL o prima che venga avviato | Le API `lv_style_*` non sono thread-safe |
| Non chiamare mai `lv_obj_remove_style_all()` sui widget con stile applicato tramite `apply*Style()` | Gli stili sono oggetti condivisi; rimuoverli tutti li elimina dal pool condiviso |
| Dopo `esp3d_resources_write_blob()`, la vista mmap non è più aggiornata | Il servizio di aggiornamento deve riavviare immediatamente dopo una scrittura del blob riuscita |
| Tutte le chiamate `calloc`/`malloc` nel codice del display devono essere controllate; registra la memoria libera totale e il blocco più grande in caso di errore | L'heap può scendere a ~10 KB in modalità Bluetooth; un fallimento di allocazione silenzioso blocca il sistema |
