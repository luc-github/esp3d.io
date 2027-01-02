---
title: "UI-Framework & Ansichten"
---

# UI-Framework & Ansichten

## Zweck

Das Modul `UI_Framework_&_Screens` (`main/display/`) ist die vollständige Anzeige- und Interaktionsschicht der Pibot CNC Pendant-Firmware. Es verantwortet jedes Pixel auf dem Bildschirm: den Lebenszyklus des LVGL-Tasks, das Designsystem, das Laden von Ressourcen aus dem Flash-Speicher, die Navigation zwischen den Ansichten, wiederverwendbare Widget-Komponenten und alle CNC-Firmware-spezifischen UI-Ansichten. Es läuft ausschließlich auf **Core 1** und ist der einzige Verwender von LVGL-APIs im gesamten Codebestand.

Das Modul ist in vier Ebenen gegliedert:

| Ebene | Sub-Modul | Zuständigkeit |
|------|-----------|----------------|
| Basis | `ui_core` | LVGL-Task-Runner, `UIManager`, Design-Tokens/-Styles, Flash-Ressourcen-Loader |
| Komponenten | `ui_components` | Wiederverwendbare Widgets: Rundmenü, Listenmenü, Panel, virtuelle Tasten, eigene Tastatur |
| Ansichten | `common_screens`, `activity_monitoring` | Von der Übertragung unabhängige Ansichten (Splash, Eingabe, Nachrichtenfeld, Scan, Einstellungsauswahlen) |
| CNC-Firmware-UI | `cnc_shared`, `fluidnc_module`, `grbl_module`, `grblhal_module` | Maschinenspezifische Ansichten: Hauptansicht, Jog, Status, GC-Status, Dateien, Sonde, Werkzeugwechsel |

Neben der UI des CNC-Handbediengeräts existieren zwei weitere UI-Builds, die über CMake ausgewählt werden:

| Build | Ordner | Status |
|---|---|---|
| **Kleine UI-Ebene** (`UI_TIER=SMALL` → `ESP3D_UI_SMALL`) | `main/display/small_ui/` (`ESP3DSmallUi`) | Einfaches, eigenständiges schreibgeschütztes Dashboard für kleine Displays (1.47" 172×320). Verwendet nichts aus der UI des Handbediengeräts: eigenen LVGL-Task, nur eingebaute LVGL-Schriften und -Symbole (kein `ui_resources`). Die Seiten werden über die Seitentaste des Boards gewechselt: (1) Symbol der Fernverbindung (WiFi STA / AP / USB / BT), Netzwerkstatus, IP, Fortschrittsbogen für Auftrag oder Update; (2) Status der SD-Karte und SSID. `cmake/sanity_check.cmake` akzeptiert nur `SMALL` (oder nicht gesetzt) und erfordert `TFT_UI_SERVICE=ON` |
| **3D-Drucker-UI** (`TARGET_FW_MARLIN` / `REPETIER` / `SMOOTHIEWARE`) | `main/display/3dprinter/` | Grundlage: Hauptansicht, Kopfzeile der Einstellungsansicht und Makro-Manager; die anderen Ordner enthalten `dummy.c`-Platzhalter |

---

## Architektur

### Modulübersicht

```mermaid
graph TD
    subgraph UI_Framework_and_Screens["UI-Framework & Bildschirme (main/display/)"]
        direction TB
        CORE["ui_core\nesp3d_x_ui / UIManager\nDesignsystem / Ressourcen"]
        COMP["ui_components\nCircularMenu / ListMenu\nPanel / VirtualButtons\nCustomKeyboard"]
        COMMON["common_screens\nSplash / Input / MessageBox\nNetworkScan / SettingsPickers\nConnectionStatus / Update"]
        ACT["activity_monitoring\nBildschirm-Timeout / Abblendung der Hintergrundbeleuchtung"]
        SHARED["cnc_shared\nMain / Jog / Status / GcState\nSettings / Macros\nFirmwareStatus / CriticalAlert"]

        subgraph Firmware_Modules["Firmwarespezifische Module"]
            FLUID["fluidnc_module\nConnectionStatus\nChangeTool / Files / Probe"]
            GRBL["grbl_module\nConnectionStatus\nChangeTool / Files / Probe\nAnsichts-Router"]
            GRBLHAL["grblhal_module\nConnectionStatus\nChangeTool / Files / Probe\nAnsichts-Router"]
        end

        CORE --> COMP
        CORE --> COMMON
        COMP --> COMMON
        COMP --> SHARED
        COMMON --> SHARED
        ACT --> SHARED
        SHARED --> Firmware_Modules
    end

    subgraph Platform["Kernplattform & Infrastruktur"]
        VALS["ESP3DValues\n(beobachtbares System)"]
        SETS["ESP3DSettings (NVS)"]
        TRANS["ESP3DTranslationService"]
        LOG["esp3d_log"]
    end

    subgraph Hardware["BSP / Hardware-Treiber"]
        BSP["board_init.c\nlvgl_flush_cb / increase_lvgl_tick"]
        BL["disp_backlight"]
        PART["ui_resources-Partition\n(Flash, XIP)"]
    end

    subgraph CNC["CNC-Firmware-Integration"]
        GH["esp3dGcodeHandler\n(pro Firmware-Ziel)"]
    end

    CORE -->|liest/schreibt| SETS
    CORE -->|meldet die Ausrichtung| VALS
    CORE -->|startet bei Sprachwechsel neu| TRANS
    CORE -->|spi_flash_mmap| PART
    CORE -->|auf Core 1 fixierte Aufgabe| BSP
    ACT -->|backlight_set| BL
    ACT -->|server_status registrieren| VALS
    SHARED -->|Observables registrieren| VALS
    Firmware_Modules -->|sendGcode| GH
    GH -->|Observables aktualisieren| VALS
```

### Lebenszyklus des LVGL-Tasks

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
    UM->>UM: esp3d_sound.reloadDefinitions() (Buzzer-Builds)
    UM->>UM: loadThemeNames
    UM->>UM: esp3dXValues.initialize()
    UM->>UM: esp3dTranslationService.begin()
    UM->>UM: criticalAlert::begin() (CNC-Ziele)
    UM->>UM: loadStateFromSettings / applyTheme / initializeStyles
    Task->>LVGL: create_application() → splash_screen::create()
    loop Jeder LVGL-Tick
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

### Design- und Style-Pipeline

```mermaid
flowchart LR
    PART["ui_resources-Partition\nBlobs: Theme 0..3\n104 Bytes Tokens + Name"]
    FALLBACK["esp3d_theme_palettes.h\neingebaute Standardwerte"]
    TOKENS["ThemeTokens\n26 semantische RGBA-Tokens\n(Hintergrund, Text, Akzent, Glow,\nIndikator-Gruppen)"]
    STYLES["ThemeStyles\n~40 lv_style_t-Objekte\napply*-API"]
    WIDGETS["LVGL-Widgets\n(alle Ansichten & Komponenten)"]

    PART -->|"esp3d_resources_get_blob()"| TOKENS
    FALLBACK -->|"Partition nicht vorhanden oder veraltet"| TOKENS
    TOKENS -->|"initializeStyles()"| STYLES
    STYLES -->|"applyButtonDefaultStyle()\napplyListNodeStyle()\napplyCircularMenuStyle()\n…"| WIDGETS
```

### Bildschirmnavigation (gemeinsamer CNC-Ablauf)

```mermaid
stateDiagram-v2
    [*] --> Splash
    Splash --> Main : Verbindung hergestellt oder Zeitüberschreitung
    Main --> Jog : Menübereich → Jog
    Main --> Status : Menübereich → Status
    Main --> Settings : Menübereich → Settings
    Main --> FirmwareStatus : Menübereich → Console
    Settings --> SettingsList : Untereinstellungen
    Settings --> Information : Info
    Status --> GcState : Ansicht 3, Parserstatus
    GcState --> Status : Zurück
    SettingsList --> RangeEditor : Handradempfindlichkeit
    RangeEditor --> SettingsList : Übernehmen / Zurück
    Status --> ChangeTool : M6 angefordert (Firmware-Ereignis)
    Jog --> ChangeTool : Benutzer navigiert
    ChangeTool --> Probe : optionale Werkzeugsonde
    Probe --> ChangeTool : Ergebnis zurückgegeben
    Status --> Files : Dateimenü
    Files --> Status : Auftrag gestartet
    Files --> MessageBox : bestätigen / löschen
    MessageBox --> Files : Zurück
    Settings --> ConnectionStatus : Transportinformationen
    Settings --> WiFiScan : mit WiFi verbinden
    Settings --> ServerScan : mit TCP-Server verbinden
    Settings --> BtScan : mit BT-Host verbinden
    Settings --> Baudrate : Baudrate-Auswahl
    Settings --> Language : Sprachauswahl
    Settings --> ScreenTimeout : Timeout-Auswahl
    Settings --> Polling : Abfrageintervall-Auswahl
    Settings --> OutputSelection : Transportauswahl
    Jog --> Input : Schritt/Vorschub bearbeiten
    Status --> Input : Übersteuerungen bearbeiten
    Input --> Jog
    Input --> Status
```

Der **critical alert** (`main/display/cnc/components/critical_alert.cpp`) ist kein Navigationsziel: Er registriert sich für den Wert `critical_alert` und öffnet ein Meldungsfenster über dem Bildschirm, der auch gerade aktiv ist, wenn eine Bedingung, die außerhalb der Benutzeroberfläche ausgelöst wurde, den Benutzer benötigt (Eingabeüberlauf, Recover-Aktion).

### Arbeitseinheiten (inch / mm)

Zwei gemeinsame Header enthalten die Einheitenlogik, die von mehreren Bildschirmen verwendet wird:

- `main/display/esp3d_unit_sections.h` — die Jog-Schritt-/Vorschublisten enthalten einen Abschnitt pro Arbeitseinheit (`mm;0.01;0.1;1;10;in;0.001;0.01;0.1;1`); der Abschnitt wird durch G20 / G21 ausgewählt, eine Umrechnung findet nie statt.
- `main/display/cnc/screens/position_unit.h` — die Beschriftung `mm` / `in` neben den Positionen folgt der **Berichtseinheit** (`$13` / `report_inches`), nicht G20 / G21; ebenso das aktive WCS-Badge der Positionsschaltfläche.

Details: [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

### Komponenten-Hierarchie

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

---

## Dokumentation der Kernkomponenten

| Submodul | Pfad | Wichtige Dateien | Dokumentation |
|-----------|------|-----------|---------------|
| **ui_core** — LVGL-Task, UIManager, Design, Ressourcen | `main/display/` | `esp3d_x_ui.h/cpp`, `esp3d_ui.h/cpp`, `esp3d_resources.cpp`, `esp3d_snapshot.h`, `esp3d_translations_id_map.h` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md), [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md), [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| **ui_components** — wiederverwendbare Widgets | `main/display/components/` | `circular_menu_component.h`, `list_menu_component.h`, `panel_component.h`, `virtual_buttons_component.h`, `custom_keyboard_component.h/cpp` | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **common_screens** — transportsunabhängige Ansichten | `main/display/screens/` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h`, `input_screen.*`, `message_box_screen.*`, `splash_screen.*`, `wifi_scan_screen.*`, `connection_status_screen.*`, `range_editor_screen.*` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **activity_monitoring** — Bildschirm-Timeout/Hintergrundbeleuchtung | `main/display/activity_monitoring.cpp` | `activity_monitoring.cpp/.h` | `components/esp3d_activity_manager/` |
| **cnc_shared** — gemeinsame CNC-Ansichten | `main/display/cnc/screens/` | `main_screen.cpp`, `jog_screen.cpp`, `status_screen.cpp`, `settings_screen.cpp`, `macros_screen.cpp`, `macro_manager.h/cpp`, `firmware_status_screen.cpp`, `information_screen.cpp`, `gc_state_screen.cpp`, `position_unit.h`; `components/critical_alert.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **fluidnc_module** — FluidNC-spezifische UI | `main/display/cnc/fluidnc/` | `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grbl_module** — grbl-spezifische UI | `main/display/cnc/grbl/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grblhal_module** — grblHAL-spezifische UI | `main/display/cnc/grblhal/` | `esp3d_screen_type.cpp`, `connection_status.h`, `change_tool_screen.cpp`, `files_screen.cpp`, `probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |

### Verwandte Dokumentation

| Thema | Dokument |
|-------|---------|
| Bildschirmarchitektur, `GenericScreen`-Basis, Registrierungsmuster | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Sicheres Timer-basiertes Idiom für Bildschirmübergänge | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Eingabesystem (Encoder, Tasten, Schalter, Potentiometer) | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Architektur der Display-Treiber (SPI / RGB / I80, Orientierungsberechnung) | [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
| Binärformat der `ui_resources`-Partition, `generate_resources.py`, SD-Update | [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| 26 semantische Farb-Tokens, RGBA-Werte pro Design, Design-Konventionen | [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| `ThemeStyles`-Architektur, `apply*`-Katalog, Style-Inventar pro Bildschirm | [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Hinzufügen/Ändern von Icons und Schriftarten, Workflow für SD-Karten-Updates | [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) |
| FluidNC / grblHAL UX-Flows Bildschirm für Bildschirm | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| UI-Sounds (semantische `ESP3DSoundEvent`-API, `ESP3D_SELECTION_BEEP` …) | [`docs/architecture/sound_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) |
| Encoder-Jog, Einstellung der Handrad-Empfindlichkeit | [`docs/architecture/handwheel_jog.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md) |
| Strategie der UI-Stufen (SMALL / MEDIUM / BIG; Dashboard 1.47") | [`docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md) |
| Speicherbeschränkungen (Heap, Fragmentierung, WiFi vs. BT) | [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |

---

## Kritische Einschränkungen

| Regel | Begründung |
|------|--------|
| Alle `lv_obj_*` / `lv_style_*`-Aufrufe müssen innerhalb von `_lock_acquire` / `_lock_release` oder innerhalb von LVGL-Ereignis-/Timer-Callbacks liegen | LVGL ist auf Core 1 strikt single-threaded |
| LVGL-Objekte niemals innerhalb eines Ereignis-Callbacks zerstören | `lv_timer_create()`-Cleanup-Timer verwenden — siehe `screen_transitions_flow.md` |
| `initializeStyles()` / `resetStyles()` nur aus dem LVGL-Task oder vor dessen Start aufrufen | Die `lv_style_*`-APIs sind nicht threadsicher |
| `lv_obj_remove_style_all()` niemals an Widgets aufrufen, die über `apply*Style()` gestaltet werden | Styles sind gemeinsame Objekte; das Entfernen aller Styles nimmt sie aus dem gemeinsamen Pool |
| Nach `esp3d_resources_write_blob()` ist die mmap-Ansicht veraltet | Der Update-Dienst muss sofort nach einem erfolgreichen Blob-Write neu starten |
| Alle `calloc`/`malloc`-Aufrufe im Display-Code müssen überprüft werden; bei Fehlschlag gesamte freie Speichergröße plus größten Block protokollieren | Im Bluetooth-Modus kann der Heap auf ~10 KB sinken; ein stiller Allokationsfehler stürzt das System ab |
