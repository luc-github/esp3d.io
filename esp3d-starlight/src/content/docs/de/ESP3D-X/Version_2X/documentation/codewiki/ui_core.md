---
title: "ui_core — UI Framework Core"
---

# ui_core — UI Framework Core

## Einführung

`ui_core` ist die Basisschicht des ESP3D-TFT-Anzeigesystems. Sie bietet eine zentrale Verwaltung für jeden Zustand auf UI-Ebene: den Lebenszyklus des LVGL-Tasks, die Registries für Ansichten und Komponenten, das Designsystem (Farb-Tokens + LVGL-Styles), die Displayausrichtung, die Sprachauswahl, die UI-Sperre und das Laden von Ressourcen aus der Flash-Partition.

Alle Ansichten, wiederverwendbaren Komponenten und UI-Module der CNC-Firmware in `ui_components`, `common_screens` und `cnc_shared` bauen auf `ui_core` auf. Die Schicht läuft ausschließlich auf **Core 1** — dem einzigen Thread, der LVGL gehört — und ist die einzige gültige Quelle für `lv_style_t`-Objekte, die im restlichen UI verwendet werden.

**Quelldateien:**

| Datei | Rolle |
|------|------|
| `main/display/esp3d_x_ui.h/.cpp` | LVGL-FreeRTOS-Task-Runner (`ESP3DXUi`) |
| `main/display/esp3d_ui.h/.cpp` | Zentrale Zustandsverwaltung + Style-Registry (`UIManager`) |
| `main/display/esp3d_resources.cpp` | Partition-mmap, Loader für Bilder/Schriften/Blobs |
| `main/display/esp3d_snapshot.h` | Zustand der Bildschirmaufnahme (`snapshot_state_t`) |
| `main/display/esp3d_translations_id_map.h` | Numerische Datei-ID ↔ `ESP3DLabel`-Enum-Nachschlagen |
| `main/display/esp3d_screen_transition.h` | `ESP3D_TRANSITION_START` / Makros für den Timer-Body (mit Exception-Guard) |
| `main/display/esp3d_unit_sections.h` | Jog-Schritt-/Vorschubliste getrennt nach Arbeitseinheit (`mm`- / `in`-Abschnitte) |

Die Small-UI-Ebene (`main/display/small_ui/`) verwendet `ui_core` **nicht**: Sie hat einen eigenen LVGL-Task und keinen `UIManager`, kein Design und keine `ui_resources`. Die Grundlagen der 3D-Drucker-UI (`main/display/3dprinter/`) bauen ebenso wie die CNC-UI auf `ui_core` auf. Siehe [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph ui_core ["ui_core  (main/display/)"]
        XSYS["ESP3DXUi\nesp3d_x_ui.h/cpp\nLVGL-Task-Runner"]
        UM["UIManager  ui_manager\nesp3d_ui.h/cpp\nZustand + Stil-Registry"]
        RES["Ressourcensystem\nesp3d_resources.cpp\nPartition-mmap + Font-Loader"]
        SNAP["snapshot_state_t\nesp3d_snapshot.h"]
        TID["Übersetzungs-ID-Zuordnung\nesp3d_translations_id_map.h"]
    end

    subgraph Platform ["Kernplattform"]
        NVS["ESP3DSettings (NVS)"]
        VALS["ESP3DValues"]
        LOG["esp3d_log"]
    end

    subgraph Hardware ["BSP / Hardware-Treiber"]
        BSP["board_init.c\nlvgl_flush_cb / tick"]
        RENDER["RenderingClient"]
        PART["ui_resources-Partition\n(Flash-Subtyp 0x42)"]
    end

    subgraph Consumers
        COMP["ui_components"]
        SCREENS["common_screens"]
        CNC["cnc_shared / Firmware-Module"]
    end

    XSYS -->|"auf Core 1 gepinnt\ncreate_application()"| BSP
    XSYS -->|verwaltet den Lebenszyklus| RENDER
    XSYS -->|steuert jeden Tick| UM
    UM -->|Lesen/Schreiben| NVS
    UM -->|Ausrichtungsbenachrichtigung| VALS
    UM -->|Neustart bei Sprachwechsel| TID
    UM -->|apply*-Stil-API| COMP
    UM -->|registerScreen/Component| SCREENS
    UM -->|getTokens / getStyles| CNC
    RES -->|spi_flash_mmap| PART
    UM -->|esp3d_resources_init| RES
```

Siehe [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) für Details zu `ESP3DSettings`, `ESP3DValues` und `esp3d_log`. Siehe [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) für Details zu BSP und `RenderingClient`.

---

## Komponentendetails

### 1. `ESP3DXUi` — LVGL-Task-Runner

**Dateien:** `esp3d_x_ui.h`, `esp3d_x_ui.cpp`  
**Globale Instanz:** `esp3dXui`

`ESP3DXUi` besitzt den FreeRTOS-Task (`tft_ui_task`), der LVGL auf **Core 1** steuert. Nichts in der UI läuft außerhalb dieses Task-Kontexts.

#### Lebenszyklus

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Kern 1)
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>XUi: renderingClient.begin()
    XUi->>XUi: xSemaphoreCreateBinary() × 2
    XUi->>Task: esp3d_task_create_pinned(Core 1)
    Task->>LVGL: _lock_acquire → create_application() → _lock_release
    loop Jeder LVGL-Tick (min_delay..100 ms)
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: time_till_next = lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

**Konstanten der Task-Konfiguration:**

| Konstante | Zweck |
|----------|---------|
| `LVGL_TASK_CORE` | Fest zugewiesener CPU-Core (immer Core 1) |
| `LVGL_TASK_PRIORITY` | FreeRTOS-Priorität |
| `LVGL_TASK_STACK_SIZE` | Stackgröße in Bytes |
| `LVGL_TICK_PERIOD_MS` | Minimale Verzögerung zwischen den Aufrufen des Timer-Handlers |

#### Semaphore zur Synchronisierung beim Hochfahren

| Methode | Signalisiert, wann | Verwendet von |
|--------|---------------|---------|
| `waitFirstFrameRendered(ms)` | Nach dem ersten `lv_timer_handler()`-Durchlauf nach `create_application()` | Boot-Sequenz — sicher, Aktionen nach dem Splash-Screen auszuführen, sobald das Display aktiv ist |
| `waitUpdateCompletionRendered(ms)` | Nachdem `updateScreen::isCompletionHandled()` true zurückgibt | Boot-Sequenz — wartet, bis der Bildschirm mit dem Update-Ergebnis sichtbar ist, bevor neu gestartet wird |

> ⚠️ **LVGL-Lock-Regel:** Jeder Aufruf von `lv_obj_*` / `lv_style_*` muss innerhalb von `_lock_acquire(lvgl_lock)` / `_lock_release(lvgl_lock)` erfolgen oder aus einem LVGL-Event-/Timer-Callback heraus (dieser wird bereits innerhalb des Tasks ausgeführt). Verstöße führen zu Race Conditions im LVGL-Renderer mit nur einem Thread.

---

### 2. `UIManager` — Zentralisierter State-Manager

**Dateien:** `esp3d_ui.h`, `esp3d_ui.cpp`  
**Globale Instanz:** `ui_manager`

`UIManager` ist der Singleton, mit dem alle Bildschirme und Komponenten für den UI-Zustand interagieren. Er besitzt die Design-Konfiguration (Tokens + Styles), die aktiven Bildschirm-/Komponenten-Registrierungen und alle persistenten UI-Einstellungen.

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

#### 2.1 Initialisierungsablauf

```mermaid
flowchart TD
    A([initialisieren]) --> B[esp3d_system_message_hook_log_errors]
    B --> C[esp3d_resources_init]
    C --> C2["esp3d_sound.reloadDefinitions\n(Buzzer baut Definitionen)"]
    C2 --> D[loadThemeNames aus Partition-Blobs]
    D --> E{esp3dXValues\ninitialisiert?}
    E -- Nein --> F[esp3dXValues.initialize]
    E -- Ja --> G
    F --> G{Übersetzungsdienst\ngestartet?}
    G -- Nein --> H[esp3dTranslationService.begin]
    H --> H2["criticalAlert::begin\n(CNC-Ziele)"]
    G -- Ja --> H2
    H2 --> I[loadStateFromSettings]
    I --> J["hide_lock → user_lock lesen\nAusrichtung lesen\nDesign lesen → applyTheme\nSprache lesen"]
    J --> K[Ausrichtung an ESP3DValues synchronisieren]
    K --> L[initializeStyles]
    L --> M([is_initialized_ = true])
```

#### 2.2 Sperrzustand (doppelte Quelle)

Die Weboberfläche gilt als **gesperrt**, wenn entweder `user_lock_` oder `system_lock_` true ist. Jede Quelle ist unabhängig:

| Quelle | Setter | Persistiert | Unterliegt `hide_lock_` |
|--------|--------|-------------|------------------------|
| `user_lock_` | `userSetLockState()` | Ja (NVS) | Ja — wird auf false gezwungen, wenn `hide_lock_` gesetzt ist |
| `system_lock_` | `systemSetLockState()` | Nein (nur zur Laufzeit) | Nein |
| `hide_lock_` | `setHideLock()` | Ja (NVS) | — erzwingt `user_lock_ = false`, wenn aktiviert |

> **Builds mit `ESP3D_NO_CONNECTION_LOCK_FEATURE`:** `systemSetLockState()` ist ein No-op. Der System-Lock wird nie aktiviert — nützlich für UI-Tests, während der CNC getrennt ist.

#### 2.3 Bildschirm- und Komponenten-Registry

Es kann immer nur **ein** Bildschirm aktiv sein. Alle Komponententypen sind **global eindeutig** (eine Instanz pro Typ über alle Bildschirme hinweg).

```mermaid
flowchart LR
    S1[Screen erstellt lv_obj_t] -->|registerScreen| MAP_S[("active_screens_\nESP3DScreenType → lv_obj_t*")]
    C1[Component erstellt Struct] -->|registerComponent| MAP_C[("active_components_\nscreenType_componentType → void*")]
    MAP_S -->|getActiveScreen| S2["Gibt ESP3DScreenType::none zurück\nwenn leer"]
    MAP_C -->|getComponent| C2[Gibt typisierten Zeiger an den Aufrufer zurück]
    MAP_S -->|unregisterScreen beim Zerstören| S3[Eintrag gelöscht]
    MAP_C -->|unregisterComponent beim Zerstören| C3[Eintrag gelöscht]
```

Beide Maps verwenden `std::mutex` (getrennte `screens_mutex_` und `components_mutex_`) für threadsicheren Zugriff aus beliebigen Tasks. Die Schlüssel der Komponenten sind die Zeichenkette `"screenType_componentType"`.

`registerScreen(type, screen, destructor)` speichert zusätzlich die eigene Aufräumfunktion des Bildschirms (die statische `prepareForDestruction()`, die er übergibt, wenn er einen anderen Bildschirm öffnet; optional, `nullptr` = unbekannt). `getActiveScreenDestructor()` gibt sie zurück, damit Code außerhalb des Bildschirmablaufs — die kritische Warnung — einen Bildschirm über dem gerade angezeigten Inhalt öffnen kann, genau so wie es der aktive Bildschirm tun würde (Muster 3 aus [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)).

**Globales Transitionssignal** — `beginScreenTransition()` wird aufgerufen, wenn ein Übergang geplant wird (`ESP3D_TRANSITION_START`, Muster 3 `create()`, Firmware-Statuskomponente); `registerScreen()` des nächsten Bildschirms löscht es wieder. `isScreenTransitionPending()` ist die einzige Möglichkeit für Code außerhalb eines Bildschirms zu erkennen, dass der aktive Bildschirm ersetzt wird (die Flags pro Bildschirm sind datei-lokal). Das Signal gilt nach 2 s als abgelaufen (`ESP3D_SCREEN_TRANSITION_STALE_MS`, fehlgeschlagener Übergang), daher kann es niemals dauerhaft blockieren. Nur LVGL-Thread.

**Ausnahmebehandlung** — Der Rumpf des Transition-Timers (`esp3d_screen_transition.h`) wickelt `create_screen_func()` in `try` / `catch` ein: Konstruktoren von Ansichten und Komponenten können eine Ausnahme werfen (`std::runtime_error`, `std::bad_alloc`), und eine nicht abgefangene Ausnahme in einem LVGL-Timer-Callback ruft `std::terminate` auf (Board-Reset). Im Fehlerfall wird protokolliert und zur Hauptansicht zurückgefallen.

#### 2.4 Ausrichtung

```
Deg0 (0°) → rotateCW → Deg90 (90°) → rotateCW → Deg180 (180°) → rotateCW → Deg270 (270°) → rotateCW → Deg0
```

Die Winkel werden in NVS gespeichert und mit `ESP3DValues` synchronisiert (Index `orientation`), damit Ansichten über das beobachtbare System auf Rotationsereignisse reagieren können. Siehe [values.md](values.md), wie `ESP3DValues` Beobachter benachrichtigt.

#### 2.5 Sprache

`setLanguage(code)` speichert den Locale-String in NVS und ruft `esp3dTranslationService.end()` und anschließend `esp3dTranslationService.begin()` auf, um das binäre `.lng`-Paket neu zu laden. Siehe [translations.md](translations.md) für die vollständige Übersetzungspipeline und das Binärformat.

---

### 3. Designsystem

#### 3.1 ThemeTokens — semantisches Farb-Vokabular

26 RGBA-Tokens, die in DRAM gespeichert werden (insgesamt 104 Bytes, Format `0xRRGGBBAA`). Das niederwertige Byte ist die LVGL-Deckkraft:

| Gruppe | Tokens | Typische Verwendung |
|-------|--------|-------------|
| **Hintergründe** | `bg_main`, `bg_panel`, `bg_overlay`, `bg_disabled` | Bildschirmfüllungen, Panels, halbtransparente Overlays, deaktivierte Steuerelemente |
| **Text** | `text_primary`, `text_secondary`, `text_disabled` | Werte, Beschriftungen, Hinweise auf dunklen Hintergründen |
| **Symbole** | `icon_idle` | Umfärbung des Symbols im Kreis-/Virtuell-Menü im Ruhezustand |
| **Rahmen** | `border_idle`, `border_focus` | Rahmen im Ruhezustand; Fokusring für Encoder/Touch |
| **Akzentfüllungen** | `accent_select`, `accent_active`, `accent_alert`, `accent_action` | Zustände ausgewählt, laufend, Fehler, Zurück/Rückgängig |
| **Leuchteffekte** | `glow_select`, `glow_active`, `glow_alert`, `glow_action` | LVGL `outline` zur Simulation von Neon-Halos (dunklere Schattierung des passenden Akzents) |
| **Text auf Akzent** | `text_on_select`, `text_on_active`, `text_on_alert`, `text_on_action` | Text/Symbole, die auf dem jeweiligen Akzenthintergrund gezeichnet werden |
| **Zustandsanzeigen** | `indicator_success`, `indicator_info`, `indicator_error`, `indicator_warning` | Verbindungspunkte, Statusbeschriftungen auf dunklem Hintergrund |

**Helfer für den Token-Zugriff** (inline, ohne Overhead):

```cpp
lv_color_t color = esp3d_token_lv_color(tokens.accent_select); // RGBA → lv_color_t (RGB)
lv_opa_t   opa   = esp3d_token_opa(tokens.accent_select);       // RGBA → alpha byte
uint32_t   rgb   = esp3d_token_rgb(tokens.accent_select);       // RGBA → 0xRRGGBB
```

Die maßgeblichen Token-Werte pro Design, die Benennungskonventionen für Tokens und die Design-Grundlagen finden Sie in [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md).

#### 3.2 Speicherung der Palette und Fallback

```mermaid
flowchart LR
    subgraph Flash
        PART_BLOB["ui_resources-Partition\nBlobs: Theme 0..3\n104 Bytes Tokens + 24 Byte Name"]
        FALLBACK["esp3d_theme_palettes.h\n(kompilierte Standardwerte)\n400 Bytes .rodata"]
    end
    subgraph DRAM ["DRAM - 104 Bytes"]
        TOK["ThemeTokens\ncurrent_theme_"]
    end
    PART_BLOB -- "esp3d_resources_get_blob(THEME_PALETTE_IDS[idx])" --> TOK
    FALLBACK -- "Partition fehlt oder kein Blob für dieses Design" --> TOK
```

`applyTheme()` versucht zuerst, die Tokens aus dem Partition-Blob zu laden. Ist dies nicht möglich (alte Partition, fehlende Partition, beschädigter Eintrag), wird stillschweigend auf die fest einkompilierte Palette zurückgegriffen — das System bleibt voll funktionsfähig. Nach dem Laden werden Kontrastprüfungen anhand der BT.601-Luminanz protokolliert, um eine unzureichende Trennung von Vorder- und Hintergrund zu kennzeichnen.

#### 3.3 Designname

Jeder Partition-Paletten-Blob kann nach dem 104 Byte großen Farbblock einen optionalen Anzeigenamen mit 24 Byte anhängen. `loadThemeNames()` liest diese einmal bei `initialize()`. Ist keiner vorhanden, gibt `getThemeName()` `"Theme 1"` … `"Theme 4"` zurück.

#### 3.4 Design-Update über die SD-Karte

```mermaid
sequenceDiagram
    participant UPD  as Update-Dienst
    participant UI   as esp3d_theme_colors_update_from_sd()
    participant SD   as /esp3dtheme.ini
    participant PART as ui_resources-Partition

    UPD->>UI: Aufruf bei ESP3DUpdateType::theme_colors
    UI->>PART: aktuelle Palette-Blobs lesen → Basiswerte
    UI->>SD: Abschnitte [theme1]..[theme4] über ESP3DConfigFile parsen
    note right of SD: 'Schlüssel: bg_main=0xRRGGBB, accent_select=...\nname=My Theme (optional)'
    loop jeder Abschnitt gelesen
        UI->>PART: esp3d_resources_write_blob(THEME_PALETTE_IDS[i], tokens+name)
    end
    UI-->>UPD: Anzahl zurückgeben (0 = Fehler)
    UPD->>UPD: Neustart (mmap-Ansicht ist nach dem Schreiben veraltet)
```

INI-Werte akzeptieren entweder `0xRRGGBB` (6 Hex-Ziffern, Alpha wird als `0xFF` angehängt) oder `0xRRGGBBAA` (8 Ziffern, explizites Alpha). Teilhafte Abschnitte und fehlende Schlüssel sind zulässig — fehlende Schlüssel behalten die aktuellen Werte der Partition bei. Siehe [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) und die Preset-Dateien `esp3dtheme.ini.example` für das vollständige ini-Schema.

#### 3.5 ThemeStyles — LVGL-Style-Registry

`initializeStyles()` allokiert etwa 40 `lv_style_t`-Strukturen im DRAM aus den aktiven `ThemeTokens`. Alle Ansichten und Komponenten **müssen** die `apply*Style()`-Methoden von `UIManager` verwenden anstatt `lv_style_init()` direkt aufzurufen. Dies stellt sicher, dass ein einziger Aufruf von `setTheme()` alle Styles atomar aktualisiert:

```mermaid
flowchart TD
    SET[setTheme] --> SAVE[Design-Index in NVS speichern]
    SAVE --> APPLY[applyTheme]
    APPLY --> LOAD[ThemeTokens aus Partitions-Blob oder Fallback laden]
    LOAD --> RST{styles.initialized?}
    RST -- Ja --> RESET["resetStyles - lv_style_reset() für alle ~40 Styles"]
    RST -- Nein --> INIT
    RESET --> INIT["initializeStyles - lv_style_init() alle aus neuen Tokens"]
    INIT --> INV[lv_obj_invalidate active_screen]
```

**Stilkategorien und ihre `apply*`-API:**

| Kategorie | Wichtigste Methoden |
|----------|-------------|
| Bildschirm | `applyScreenBackgroundStyle`, `applyScreenContainerStyle`, `applyRotaryContainerStyle`, `applyFramedContainerStyle` |
| Buttons | `applyButtonDefaultStyle(obj, radius)`, `applyButtonSelectedStyle(obj, state)`, `applyButtonDisabledStyle(obj)` |
| Beschriftungen | `applyLabelStyle(obj, LabelFontSize::small/medium/big)` |
| Container | `applyTransparentContainerStyle`, `applyFramedContainerStyle` |
| Statusanzeigen | `applyStatusIndicatorStyle`, `applyStatusClickableAreaStyle`, `applyStatusPressCircleStyle` |
| Rundes Menü | `applyCircularMenuContainerStyle`, `applyCircularMenuOuterCircleStyle`, `applyCircularMenuInnerCircleStyle`, `applyCircularMenuCenterRingStyle`, `applyCircularMenuCenterLabelStyle`, `applyCircularMenuOuterArcStyle`, `applyCircularMenuInnerArcStyle`, `applyCircularMenuClickZoneStyle`, `applyCircularMenuHandleStyle` |
| Panelelemente | `applyPanelItemStyle(obj, PanelItemStyleState::Default/Focused/Active)` |
| Listenmenü | `applyListContainerStyle`, `applyListHeaderStyle`, `applyListNodeStyle(obj, selected)`, `tagListNodeStatusColor`, `tagListNodeNonSelectable` |
| Jog / Probe | `applyAxisButtonStyle(obj, active)`, `applyPinLabelStyle(obj, inverted)`, `applyProgressBarStyle`, `applyPotentiometerBarStyle` |
| Statusbildschirm | `applySpindleButtonStyle(obj, active)`, `applyPinIndicatorStyle(obj, active)`, `applyJobProgressBarStyle` |
| Probebildschirm | `applyParamButtonStyle(obj, focused)` |
| Bereichseditor | `applyRangeArcStyle(obj)` (Bogenbahn, Wertanzeige, Knopf) |
| Generisch / modal | `applyTitleSectionStyle`, `applyMessageListStyle`, `applyContentBoxStyle`, `applyTextareaInputStyle`, `applyTextareaCursorStyle`, `applySpinnerStyle`, `applyMessageBoxStyle` |

> **Regel zur Stilweitergabe:** Stile sind gemeinsame Objekte — rufen Sie `lv_obj_remove_style_all()` für ein stilisiertes Widget **nicht** auf. Verwenden Sie `lv_obj_remove_style(obj, &style, part)`, um einen bestimmten Stil zu entfernen, während die anderen unverändert bleiben.

Eine vollständige Stilübersicht pro Bildschirm, eine Checkliste für die visuelle Prüfung und die Designentscheidungen finden Sie in [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

#### 3.6 `applyListNodeStyle` — Besondere Propagierungslogik

`applyListNodeStyle()` behandelt einen Sonderfall der LVGL-Vererbung: Klassenstile blockieren die Token-Vererbung an untergeordneten Beschriftungen. Die Methode setzt `text_on_active` (ausgewählter Knoten) oder `text_primary` (nicht ausgewählt) direkt auf den untergeordneten Beschriftungsobjekten. Zwei LVGL-Benutzerflags steuern das Verhalten pro Knoten:

| Flag | Bedeutung |
|------|---------|
| `LV_OBJ_FLAG_USER_1` | Knoten verwendet eine Statusfarbe (z. B. Anzeige) — Textumfärbung überspringen |
| `LV_OBJ_FLAG_USER_2` | Knoten ist nicht auswählbar — Auswahlstilierung überspringen |

#### 3.7 UI-Sounds und Soundzustand während Operationen

`esp3d_ui.h` ordnet die UI-Sound-Makros den semantischen Ereignissen des Soundmoduls zu (`main/modules/buzzer/`, siehe [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)); die Töne selbst werden vom Soundmodul definiert (kompilierte Standardwerte, überschreibbar über `ui_resources` / `/esp3dsound.ini`), nicht in der UI:

| Makro | Ereignis |
|---|---|
| `ESP3D_SELECTION_BEEP` | `ESP3DSoundEvent::selection` |
| `ESP3D_MOVEMENT_BACKWARD_BEEP` / `_FORWARD_BEEP` | `backward` / `forward` |
| `ESP3D_ACTIVE_ITEM_BEEP` | `active_item` |
| `ESP3D_RESPONSE_NO_BEEP` | `response_no` |
| `ESP3D_ERROR_BEEP` | `error` |
| `ESP3D_BACK_BEEP` | `back` |
| `ESP3D_LOCK_BEEP` / `ESP3D_UNLOCK_BEEP` | `lock` / `unlock` |
| `ESP3D_WAKEUP_SOUND` / `ESP3D_SUCCESS_SOUND` / `ESP3D_STARTING_SOUND` | `wakeup` / `success` / `startup` |

Ohne `ESP3D_BUZZER_FEATURE` sind die Makros leer. `ESP3D_TICK_BEEP` gibt es nicht mehr.

`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` rufen `esp3d_sound.muteAndSave()` / `esp3d_sound.restoreMute()` auf, um Geräusche während stiller Operationen zu unterdrücken. Ein Zähler (`mute_count`) erlaubt verschachtelte Aufrufe; der gespeicherte Aktivierungsstatus wird wiederhergestellt, wenn er 0 erreicht:

```cpp
ESP3D_SAVE_SOUND_STATE_AND_DISABLE   // → esp3d_sound.muteAndSave()
// ... silent operation ...
ESP3D_RESTORE_SOUND_STATE            // → esp3d_sound.restoreMute()
```

---

### 4. Ressourcensystem — `esp3d_resources.cpp`

Das Ressourcensystem bindet die gesamte Flash-Partition `ui_resources` per Memory-Mapping in den Speicher ein und löst Bilder, Schriftarten und Blobs beim Hochfahren in LVGL-fertige Deskriptoren auf. Auf [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) finden Sie die vollständige Spezifikation des Binärformats, die Konfiguration der Partitionstabelle und die Integration in die Build-Pipeline.

#### 4.1 Binärlayout der Partition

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

`variant_key` (12 Bytes, ASCII mit Nullen aufgefüllt) muss mit der Compile-Time-Konstante `RESOURCES_VARIANT` übereinstimmen. Bei einer Abweichung wird dies protokolliert, und alle Ressourcen bleiben bei ihren fest einkompilierten Ersatzwerten — das System bleibt funktionsfähig.

#### 4.2 Auflösung von Bildern

```mermaid
flowchart LR
    DIR["ImageDirEntry\nid, cf, w, h, stride\ndata_offset, data_size"]
    MAP["Statische ID→lv_image_dsc_t*-Zuordnung\n aus dem ESP3D_IMAGES_LIST-Makro erstellt"]
    DSC["lv_image_dsc_t\nheader.cf/w/h/stride\ndata → Flash-XIP-Zeiger"]
    FALL["g_fallback_img_dsc\neingebettetes L8-Graustufenbild\n24×24 oder 32×32"]
    DIR -->|ID-Suche| MAP
    MAP -->|Treffer| DSC
    MAP -->|kein Treffer| FALL
```

Alle Bilddeskriptoren verweisen standardmäßig auf `g_fallback_img_dsc` (einen an die Auflösung angepassten L8-Graustufen-Platzhalter, der zur Compile-Zeit über `RESOURCES_ICON_SIZE` ausgewählt wird). Bilder, die im Partitionsverzeichnis gefunden werden, überschreiben den Standarddeskriptor direkt an dessen Stelle.

#### 4.3 Font-Laden — XIP + Shadow-Muster

Die Bitmaps der Font-Glyphen verbleiben im Flash (Lesen über den XIP-Cache — keine DRAM-Kopie). Nur die kleinen Zeiger-Auflösungsstrukturen liegen im DRAM:

```mermaid
flowchart LR
    subgraph Flash["Flash (XIP)"]
        BLOB["Font-Blob\nFontBlobHeader (48 B)\nglyph_bitmap[]\nglyph_dsc[]"]
    end
    subgraph DRAM["DRAM (~150-250 Bytes/Font)"]
        SHADOW["Esp3dFontShadow\ncmaps[ESP3D_FONT_MAX_CMAPS]\nkern-Union (Paare oder Klassen)\ndsc: lv_font_fmt_txt_dsc_t"]
    end
    BLOB -->|"load_font()\nOffset-Korrektur, kein Pixel-Memcpy"| SHADOW
    SHADOW -->|dsc-Pointer| LV["lv_font_t\nget_glyph_dsc → Flash\nget_glyph_bitmap → Flash"]
```

`ESP3D_FONT_MAX_CMAPS = 5` ist auf die 5 cmap-Bereiche der mittleren Schrift abgestimmt. `load_font()` prüft jeden Tabellenoffset gegen `font_size`, bevor ein Zeiger erstellt wird — ein beschädigter Blob mit gültigem Magic wird abgelehnt, statt beim Rendern einen Flash-Lesezugriff außerhalb des Bereichs zu erzeugen.

Zwei `static_assert`-Absicherungen prüfen die Annahmen zum Layout:
- `LV_FONT_FMT_TXT_LARGE == 0` — erforderlich für das binäre cmap/kern-Layout
- `sizeof(lv_font_fmt_txt_glyph_dsc_t) == 8` — erforderlich für die Schrittbreite des Glyphen-Deskriptor-Arrays

#### 4.4 Blob-Zugriff (Theme-Paletten)

Theme-Paletten-Blobs werden in `FontDirEntry`-Slots gespeichert und teilen dasselbe Verzeichnis und denselben ID-Namensraum wie Fonts. `esp3d_resources_get_blob(id, &size)` gibt einen const-Zeiger direkt in die gemappte Partition zurück — gültig, solange die Partition gemappt ist und kein Aufruf von `esp3d_resources_write_blob()` ihn ungültig gemacht hat.

#### 4.5 Fallback-Strategie

| Ressource | Fallback, wenn die Partition nicht verfügbar ist |
|----------|----------------------------------------|
| Bild nicht im Verzeichnis | `g_fallback_img_dsc` — L8-Graustufen-Platzhalter in Build-Auflösung |
| Font nicht im Verzeichnis | `lv_font_montserrat_14` (in LVGL eingebaut) |
| Theme-Paletten-Blob fehlt | in den FLASH kompilierte Standardwerte aus `THEME_PALETTES[]` (400 Bytes `.rodata`) |
| Partition fehlt oder falsche Variante | Alle Bilder/Fonts bleiben beim Fallback; das System bleibt funktionsfähig |

#### 4.6 SD-Patch-Mechanismus

Einzelne Ressourcen-Überschreibungen können ohne ein vollständigeserneutes Flashen der Firmware angewendet werden, indem Dateien in `/esp3dres/` auf der SD-Karte abgelegt werden:

```mermaid
sequenceDiagram
    participant UPD  as Update-Dienst
    participant PATCH as esp3d_resources_patch_sd()
    participant SD   as /esp3dres/
    participant PART as ui_resources-Partition

    UPD->>PATCH: Aufruf von ESP3DUpdateType::resource_patches
    PATCH->>SD: opendir /esp3dres
    loop je *.bin (Image) oder *.fnt (Schriftart)
        PATCH->>SD: fread PatchImageHeader / PatchFontHeader
        PATCH->>PART: Partitionsverzeichnis erneut lesen
        PATCH->>PART: ID / Abmessungen / Slotgröße überprüfen
        PATCH->>PART: Sektor R-M-E-W über patch_write_to_partition()
        PATCH->>SD: in *.ok (Erfolg) oder *.bad (Fehler) umbenennen
    end
    PATCH-->>UPD: Anzahl der angewendeten Patches zurückgeben
```

- `*.bin`-Image-Patch: muss mit `cf`, `w`, `h`, `stride` und `data_size` des vorhandenen Verzeichniseintrags übereinstimmen.
- `*.fnt`-Schriftart-Patch: Der Blob muss innerhalb von `slot_size` passen (mit Padding versehene Slots ermöglichen kleinere Ersetzungen). Das Feld `data_size` im Verzeichnis wird atomar über einen separaten Sektor-Write aktualisiert, nachdem die Daten geschrieben wurden.
- Ein Stromausfall zwischen dem Schreiben der Daten und dem Umbenennen lässt die Datei ohne Umbenennung; der Patch wird beim nächsten Booten sicher erneut angewendet.

Siehe [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) für den SD-Karten-Update-Workflow von Anfang bis Ende.

---

### 5. Snapshot-System — `esp3d_snapshot.h`

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, verfolgt `snapshot_state_t` eine laufende Bildschirmaufnahme über mehrere BSP-Flush-Callbacks hinweg:

| Feld | Typ | Zweck |
|-------|------|---------|
| `file` | `FILE*` | Offene Ausgabedatei, die die rohen Pixelzeilen empfängt |
| `error` | `volatile bool` | Fehlerflag, das im Flush-Callback bei einem Schreibfehler gesetzt wird |
| `expected_pixels` | `uint32_t` | Gesamtzahl der Frame-Pixel zur Erkennung des Abschlusses |
| `captured_pixels` | `volatile uint32_t` | Zähler, der bei jedem Flush-Aufruf erhöht wird |
| `mutex` | `SemaphoreHandle_t` | Serialisiert den gleichzeitigen Zugriff auf die Struktur |
| `initialized` | `volatile bool` | Schützt den Flush-Hook gegen Zugriff auf einen nicht initialisierten Zustand |
| `ongoing` | `volatile bool` | Flag für eine laufende Aufnahme; schützt den Pfad des BSP-Flush-Hooks |

Die globale Instanz `g_snapshot` ist in `esp3d_snapshot.h` deklariert und wird sowohl vom BSP-Flush-Callback als auch von `esp3d_snapshot_deinit()` in `main/core/esp3d_lvgl.cpp` verwendet.

---

### 6. Übersetzungs-ID-Zuordnung — `esp3d_translations_id_map.h`

Bietet eine bidirektionale Nachschlagefunktion zwischen den numerischen Datei-IDs, die in den binären `.lng`-Paketen verwendet werden, und der stark typisierten `ESP3DLabel`-Enum, die im gesamten UI-Quellcode verwendet wird.

```cpp
// Flash-stored lookup table (X-macro generated from .inc definition files)
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[];

// Bidirectional API (inline, linear scan):
ESP3DLabel label = getLabelFromFileId(file_id);            // .lng numeric ID → enum
uint16_t   id    = getFileIdFromLabel(ESP3DLabel::btn_ok); // enum → .lng numeric ID
```

Die Tabelle ist in `.rodata` (Flash) gespeichert, um DRAM-Druck zu vermeiden. Eine unbekannte Datei-ID gibt `ESP3DLabel::unknown_index` zurück; ein unbekanntes Label gibt `UINT16_MAX` zurück.

Siehe [translations.md](translations.md) für das vollständige `.lng`-Binärformat und die `ESP3DTranslationService`-Pipeline.

---

## Datenflussdiagramme

### Vollständiger Initialisierungsablauf

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main"]
    XUI["esp3dXui.begin()"]
    TASK["tft_ui_task\n(auf Core 1 fixiert)"]
    CA["create_application()"]
    UM_INIT["ui_manager.initialize()"]
    RES_INIT["esp3d_resources_init()"]
    MMAP["spi_flash_mmap\nui_resources-Partition"]
    IMG["Bilder auflösen\n→ lv_image_dsc_t[]"]
    FONT["Schriften laden\n→ Esp3dFontShadow + lv_font_t"]
    BLOB["Font-Verzeichnis beibehalten\nfür get_blob()"]
    THEME_N["loadThemeNames()"]
    VALS["esp3dXValues.initialize()"]
    TRANS["esp3dTranslationService.begin()"]
    SETT["loadStateFromSettings()\nNVS → Ausrichtung/Design/Sprache/Sperren"]
    APPLY["applyTheme()\nPartition-Blob oder Fallback → ThemeTokens"]
    STYLES["initializeStyles()\nThemeTokens → ~40 lv_style_t"]
    SPLASH["Startbildschirm\nlv_timer_handler() erster Frame"]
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

### Ablauf des Designwechsels

```mermaid
sequenceDiagram
    participant SCR as Einstellungsansicht
    participant UM  as UIManager
    participant NVS as NVS
    participant PAR_X as ui_resources-Partition
    participant LV  as LVGL

    SCR->>UM: setTheme(Theme::Theme_2)
    UM->>NVS: writeByte(esp3d_theme_color, 2)
    UM->>UM: applyTheme()
    UM->>PAR_X: esp3d_resources_get_blob(THEME_PALETTE_IDS[2])
    alt Blob vorhanden
        PAR_X-->>UM: ThemeTokens (104 B) + optionaler Name
    else Partition nicht vorhanden oder kein Blob
        UM->>UM: THEME_PALETTES[2] als einkompilierten Fallback verwenden
    end
    UM->>UM: Plausibilitätsprüfungen des Kontrasts protokollieren (BT.601-Leuchtdichte)
    UM->>UM: resetStyles() - lv_style_reset für ~40 Stile
    UM->>UM: initializeStyles() - lv_style_init aus neuen Tokens
    UM->>LV: lv_obj_invalidate(active_screen)
```

### Ablauf des Ressourcen-SD-Patches

```mermaid
flowchart LR
    SD["/esp3dres/icon_home.bin\nPatchImageHeader + Pixel"] --> PATCH
    PATCH["esp3d_resources_patch_sd()"] --> VALID{"Prüfen\nid / dims / slot_size"}
    VALID -- OK --> RMEW["Sektor R-M-E-W\nin Partition"]
    RMEW --> REN_OK["umbenennen → icon_home.ok"]
    VALID -- Fehler --> REN_BAD["umbenennen → icon_home.bad"]
```

---

## Integration in andere Module

| Modul | Beziehung |
|--------|-------------|
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `UIManager` liest/schreibt NVS über `esp3dXsettings`; benachrichtigt `ESP3DValues` bei einer Richtungsänderung; verwendet durchgehend die `esp3d_log`-Makros |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | `ESP3DXUi` startet den `RenderingClient`; `lvgl_flush_cb` / `increase_lvgl_tick` des BSP werden von der `board_init.c` jedes Boards bereitgestellt |
| [values.md](values.md) | `esp3dXValues.handle()` wird in der LVGL-Tick-Schleife aufgerufen, um beobachtete Wertänderungen ohne Polling an die UI-Widgets weiterzugeben |
| [translations.md](translations.md) | `UIManager::setLanguage()` startet `ESP3DTranslationService` neu; `ESP3DTranslationIdMap` bildet die numerischen IDs aus den `.lng`-Paketen auf die `ESP3DLabel`-Enum-Werte ab, die in allen UI-Quelltexten verwendet werden |

---

## Kritische Einschränkungen

| Regel | Begründung |
|------|-----------|
| Alle `lv_obj_*`- / `lv_style_*`-Aufrufe müssen innerhalb von `_lock_acquire` / `_lock_release` oder innerhalb von LVGL-Ereignis-/Timer-Callbacks stehen | LVGL ist auf Core 1 strikt single-threaded |
| LVGL-Objekte niemals innerhalb eines Ereignis-Callbacks zerstören | Cleanup-Timer mit `lv_timer_create()` verwenden — siehe [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| `initializeStyles()` / `resetStyles()` nur aus dem LVGL-Task oder vor dessen Start | Die `lv_style_*`-APIs sind nicht threadsicher |
| `lv_obj_remove_style_all()` niemals für Widgets aufrufen, die über `apply*Style()` gestaltet werden | Styles sind gemeinsame Objekte; das Entfernen aller Styles nimmt sie aus dem gemeinsamen Pool und betrifft alle anderen Widgets, die denselben Style verwenden |
| `esp3d_resources_init()` ist idempotent — das mehrfache Aufrufen ist unkritisch | Geschützt durch die Prüfung `g_img_base != nullptr` |
| Nach `esp3d_resources_write_blob()` ist die mmap-Ansicht veraltet | Der Update-Dienst muss unmittelbar nach einem erfolgreichen Schreibvorgang neu starten |
| Alle `calloc`/`malloc`-Aufrufe in den Pfaden für Ressourcen- und Design-Updates müssen geprüft werden | Das System arbeitet mit einem begrenzten Heap (im BT-Modus nur noch 10 KB frei); jeder Allokationsfehler muss mit dem gesamten freien Speicher und dem größten Block protokolliert werden |
| `LV_FONT_FMT_TXT_LARGE == 0` muss gelten | Erforderlich für das von `load_font()` angenommene Binärlayout des Font-Blobs; wird zur Build-Zeit über `static_assert` überprüft |

---

## Verwandte Dokumentation

| Dokument | Inhalt |
|----------|---------|
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Grundtypen für Bildschirme, `GenericScreen` / `CircularMenuScreen` / `ListMenuScreen`-Vererbung und Registrierungsmuster |
| [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Timer-basierte sichere Übergangsmuster für Bildschirme; Cleanup-Timer-Idiom für die sichere Zerstörung von Objekten |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Binärformat der `ui_resources`-Partition (Byte-Map), vollständige API von `esp3d_resources.h`, `generate_resources.py`, SD-Karten-Update-Mechanismen |
| [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Maßgebliche Referenz mit 26 Tokens; RGBA-Werte pro Design; Design-Konventionen |
| [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | `ThemeStyles`-Architektur; vollständiger `apply*`-Katalog; Style-Inventar pro Bildschirm und Checkliste für die visuelle Prüfung |
| [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Hinzufügen/Ändern von Icons und Fonts; `ui_resources.bin` neu generieren; SD-Karten-Update und Arbeitsablauf ohne PC |
| [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | `esp3d_log`- / `esp3d_log_d`-Makros und Hook-Registrierung, die von `esp3d_system_message_hook_log_errors()` verwendet werden |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Hinweise zur Heap-Fragmentierung; warum `largest_free_block` wichtiger ist als der gesamte freie Heap |


## Designdokumente (Repository)

- [Lvgl refresh optimization guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/Lvgl%20refresh%20optimization%20guide.md)
- [ui_resources_customization](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md)
