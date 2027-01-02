---
title: "firmware_status-Modul"
---

# firmware_status-Modul

## Einführung

Das Modul `firmware_status` ist ein CNC-spezifisches UI-Modul, das den Bediener über den aktuellen Zustand der angeschlossenen CNC-Firmware informiert. Es besteht aus zwei ergänzenden Teilen:

| Teil | Dateien | Rolle |
|---|---|---|
| **FirmwareStatusComponent** | `main/display/cnc/components/firmware_status.h` | Kompaktes, dauerhaft sichtbares Symbol, das in anderen Ansichten eingebettet ist. Ein Klick darauf öffnet die Vollbildansicht. |
| **FirmwareStatusScreen** | `main/display/cnc/screens/firmware_status_screen.h/.cpp` | Vollbildansicht mit dynamischem Kopfbereich, scrollbarer Nachrichtenhistorie und kontextbezogenen Steuerschaltflächen. |

Beide Teile sind reine Konsumenten. Alle CNC-Statusinformationen kommen über den beobachtbaren Bus `esp3dXValues` (siehe [values](values.md)), und die zugrunde liegenden Daten werden vom zielboardspezifischen GCode-Handler-Dienst bereitgestellt (siehe [CNC-Firmware-Integration](CNC_Firmware_Integration.md)).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Data_Providers["Datenanbieter (Andere Module)"]
        GH["esp3dGcodeHandler\n(CNC-Firmware-Parser)"]
        SH["esp3d_system_message_history\n(CNC-Handbediengerät-Systemprotokoll)"]
        XV["esp3dXValues\n(Observable-Bus)"]
    end

    subgraph firmware_status_module["firmware_status-Modul"]
        FSC["FirmwareStatusComponent\n(Eingebettetes Icon-Widget)"]
        FSS["FirmwareStatusScreen\n(Vollbildansicht)"]
    end

    subgraph Host_Screens["Host-Ansichten"]
        JS["Jog-Ansicht"]
        SS["Statusansicht"]
        OS["Andere CNC-Ansichten"]
    end

    GH -->|"firmware_status\nmessage_history"| XV
    SH -->|"local_message_history"| XV

    XV -->|"subscribe(firmware_status)"| FSC
    XV -->|"subscribe(connection_status)"| FSC
    XV -->|"subscribe(firmware_status\nmessage_history\nlocal_message_history)"| FSS

    FSC -->|"eingebettet in"| JS
    FSC -->|"eingebettet in"| SS
    FSC -->|"eingebettet in"| OS

    FSC -->|"Klick → öffnen"| FSS

    GH -->|"getMessageHistory()"| FSS
    SH -->|"get_history()"| FSS
```

---

## Komponente 1: FirmwareStatusComponent

### Zweck

`FirmwareStatusComponent` ist ein wiederverwendbares LVGL-Widget, in das Host-Bildschirme eingebettet werden, um dem Bediener einen dauerhaften, auf einen Blick erkennbaren Überblick über den Zustand der CNC-Firmware zu geben. Es handelt sich um ein anklickbares Symbol: Ein Tippen darauf wechselt zu `FirmwareStatusScreen`.

### Konfiguration

```cpp
// firmware_status.h
struct FirmwareStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_LEFT;
    int32_t x_offset = 0;
    int32_t y_offset = 0;
    ESP3DScreenType return_screen = ESP3DScreenType::main;
    void (*prepare_parent_screen_destruction)(void) = nullptr;
};
```

| Feld | Beschreibung |
|---|---|
| `align` | LVGL-Alignments-Anker innerhalb des übergeordneten Containers |
| `x_offset` / `y_offset` | Positionsversätze vom Ankerpunkt aus |
| `return_screen` | Bildschirm, zu dem zurückgewechselt wird, wenn der Bediener `FirmwareStatusScreen` schließt |
| `prepare_parent_screen_destruction` | Optionaler Callback, der aufgerufen wird, bevor der Host-Bildschirm während des Navigationsübergangs zerstört wird |

### Visuelle Struktur

```
┌─────────────────────────┐
│  [Status Icon]          │  ← lv_img (icon changes with firmware state)
│  [Press Circle]         │  ← feedback circle on tap
└─────────────────────────┘
```

Die Symbolbilder sind `ESP3DFirmwareState`-Werten zugeordnet (definiert in `main/display/cnc/esp3d_firmware_states.h`):

| Zustand | Symbolvariable | Bedeutung |
|---|---|---|
| `Unknown` | `status_s` | Nicht verbunden / Zustand unbekannt |
| `idle` | `idle_s` | Maschine im Leerlauf, bereit |
| `run` | `run_s` | Auftrag wird ausgeführt |
| `alarm` | `alarm_s` | Alarmzustand |
| `check` | `check_s` | Prüfmodus (Trockendurchlauf) |
| `door` | `door_s` | Türverriegelung offen |
| `hold` | `hold_s` | Vorschub-Anhalten aktiv |
| `home` | `home_s` | Referenzfahrt |
| `sleep` | `sleep_s` | Schlafmodus |
| `jog` | `jog_s` | Jogging |
| `tool` | `tools_s` | Werkzeugwechsel |
| `error` | `error_s` | Fehlerzustand |

### Wert-Registrierungen

| Index | Handler | Wirkung |
|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `static_on_status_update` | Zeichnet das Symbol neu, um zum neuen Firmware-Zustand zu passen |
| `ESP3DValuesIndex::server_status` | `static_on_connection_update` | Zeigt oder verbirgt die Komponente je nach Verfügbarkeit der Verbindung |

**Eingabe-Überlauf (a14):** Solange `gcodeHostService.inputOverflowLatched()` true ist, zeigt das Symbol unabhängig vom CNC-Zustand `error`, bis der Benutzer in `FirmwareStatusScreen` Restart drückt (was `gcodeHostService.resetAll()` aufruft). Der zuletzt empfangene Zustand bleibt in `current_state_` gespeichert.

**Design-Aktualisierung (a14):** `updateThemeColor()` wendet die Rahmenfarbe des Druckkreises (`ESP3D_ACCENT_SELECT_COLOR`) erneut an und zeichnet das Symbol aus `current_state_` neu. Der Einstellungsbildschirm ruft es bei einer Live-Vorschau des Designs und beim Anwenden eines Designs auf.

**Konstruktion (a14):** Der Konstruktor wirft nicht mehr (Aufrufer verwenden `new (std::nothrow)` und prüfen `isValid()`; eine Exception würde bei `std::terminate` enden). Bei einem Fehler kehrt er frühzeitig zurück, nachdem er bereits vorgenommene Schritte rückgängig gemacht hat (Wert-Registrierungen, Komponentenregistrierung), und der Destruktor überspringt dann `prepareForDestruction()`.

### Navigationsablauf

```mermaid
sequenceDiagram
    participant Operator
    participant FSC as FirmwareStatusComponent
    participant Timer as open_status_screen_cb (LVGL timer)
    participant FSScreen as FirmwareStatusScreen

    Operator->>FSC: Symbol antippen
    FSC->>FSC: on_click_event()
    FSC->>Timer: lv_timer_create (one-shot)
    Timer->>FSScreen: firmwareStatusScreen::create(config)
    FSScreen-->>Operator: Vollbildansicht wird angezeigt
```

Die Timer-Indirektion hält den LVGL-Event-Callback kurz und nicht blockierend (LVGL-Bedingung: keine aufwendige Arbeit innerhalb von Event-Callbacks; keine Zerstörung eines Bildschirms aus einem Event heraus). Sobald der Timer erstellt ist, ruft die Komponente `ui_manager.beginScreenTransition()` auf: das globale Transitionssignal teilt Code außerhalb des Bildschirmablaufs (der kritischen Meldung) mit, dass eine Transition aussteht (siehe [ui_core.md](ui_core.md)).

### Statische Positions-Helfer

```cpp
static int32_t    get_x_position(bool get_orientation = true);
static int32_t    get_y_position(bool get_orientation = true);
static lv_align_t get_alignment(bool get_orientation = true);
```

Diese Helfer erlauben es den Host-Bildschirmen, die Komponente in allen Anzeigeausrichtungen konsistent zu positionieren, ohne die Layout-Berechnung zu duplizieren.

---

## Komponente 2: FirmwareStatusScreen

### Zweck

`FirmwareStatusScreen` ist die Detailansicht über den gesamten Bildschirm. Sie bietet:
- Eine **Status-Kopfleiste**, deren Hintergrundfarbe die Dringlichkeit des Firmware-Zustands widerspiegelt.
- Eine **scrollbare Meldeliste**, die entweder entfernte CNC-Firmware-Meldungen (`MSG:ERR`, `MSG:INFO`) oder die lokalen Systemmeldungen des CNC-Handbediengeräts anzeigen kann.
- **Kontextabhängige Aktionsschaltflächen**, deren Symbole und Verhalten sich an den aktuellen Firmware-Zustand anpassen.
- **Encoder-Scrollen** für die Meldeliste (Hardware-Encoder oder Scroll-Modus über virtuelle Tasten).

### Konfiguration

```cpp
// firmware_status_screen.h
struct FirmwareStatusScreenConfig {
    ESP3DScreenType return_screen = ESP3DScreenType::main;
};
```

`return_screen` ist der Bildschirm, der neu erstellt wird, wenn der Bediener Back drückt. Es gibt keinen `prepare_parent_screen_destruction`-Callback, da der übergeordnete Bildschirm immer über `createScreen()` neu erstellt wird und nicht aus einem gespeicherten Zustand wiederhergestellt wird.

### Bildschirm-Layout

```
┌──────────────────────────────────────────────┐
│ [Icon]  [STATUS TEXT]           title_section │  ← color-coded by state
├──────────────────────────────────────────────┤
│     [RemoteName / LocalName  ⟳]              │  ← source_toggle_bar (clickable)
├──────────────────────────────────────────────┤
│                                              │
│  MSG: Latest message (newest first)          │  ← message_list
│  MSG: Older message                          │    (scrollable, flex-column)
│  MSG: Oldest visible                         │
│  ...                                         │
│                                              │
├──────────────────────────────────────────────┤
│  [Action]     [Secondary]       [Back]       │  ← VirtualButtonsComponent
└──────────────────────────────────────────────┘
```

### Zuordnung Zustand → visuelle Darstellung

| Firmware-Zustand | Header-Farb-Token | Primäre Schaltfläche | GCode gesendet | Sekundäre Schaltfläche | GCode gesendet |
|---|---|---|---|---|---|
| `ALARM` | `ESP3D_ACCENT_ALERT_COLOR` | `alarm_off_b` | `$X` (entsperren) | `soft_reset_b` | `0x18` (Soft-Reset) |
| `HOLD` | `ESP3D_ACCENT_ACTION_COLOR` | `play_b` | `~` (fortsetzen) | `status_query_b` | `?` (Statusabfrage) |
| `RUN` | `ESP3D_ACCENT_SELECT_COLOR` | `hold_feed_b` | `!` (Vorschub anhalten) | `status_query_b` | `?` (Statusabfrage) |
| `JOG` | `ESP3D_ACCENT_SELECT_COLOR` | `stop_jog_b` | `0x85` (Jog abbrechen) | `status_query_b` | `?` (Statusabfrage) |
| `IDLE` | `ESP3D_ACCENT_ACTIVE_COLOR` | `soft_reset_b` | `0x18` (Soft-Reset) | `status_query_b` | `?` (Statusabfrage) |
| `ERROR` | `ESP3D_ACCENT_ALERT_COLOR` | `soft_reset_b` | `0x18` (Soft-Reset) | `status_query_b` | `?` (Statusabfrage) |
| Andere | `ESP3D_ACCENT_SELECT_COLOR` | `soft_reset_b` | `0x18` (Soft-Reset) | `status_query_b` | `?` (Statusabfrage) |

Die Back-Schaltfläche (Taste 2) navigiert immer zu `return_screen`. Keine der kontextbezogenen Schaltflächen schließt den Bildschirm — der Bediener kann mehrere Befehle erteilen, ohne die Ansicht zu verlassen.

**Soft-Reset (a14):** Vor dem Senden von `0x18` ruft die Soft-Reset-Aktion `gcodeHostService.resetAll()` auf. Der Controller verwirft beim Reset seinen Puffer, die gerade laufende Zeile würde also nie bestätigt und der Host ewig warten; `resetAll()` verwirft die Host-Warteschlangen und löscht außerdem die Verriegelung des Eingangsüberlaufs. Auf den Reset folgt eine Statusabfrage `?`.

**Eingangsüberlauf (a14):** Solange `gcodeHostService.inputOverflowLatched()` true ist, zeigt der Header `ERROR` (und die ERROR-Schaltflächen, mit Restart) über dem CNC-Status, bis Restart die Verriegelung löscht. Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

Die sekundäre Schaltfläche verwendet das Symbol `status_query_b` (Aktualisierungspfeile mit einem `?`), sodass sie als "CNC-Status abfragen" und nicht als lokale Aktualisierung gelesen wird.

### Wert-Registrierungen

| Index | Quelle | Handler | Wirkung |
|---|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `esp3dGcodeHandler` | `onFirmwareStatusUpdate` | Aktualisiert Header-Farbe, Symbol, Titeltext und Schaltflächenmenge |
| `ESP3DValuesIndex::message_history` | `esp3dGcodeHandler` | `onMessageHistoryUpdate` | Baut die Nachrichtenliste neu auf, wenn die Quelle Remote aktiv ist |
| `ESP3DValuesIndex::local_message_history` | `esp3d_system_message_history` | `onMessageHistoryUpdate` | Baut die Nachrichtenliste neu auf, wenn die Quelle Local aktiv ist |

---

## Kritische Warnung (`criticalAlert`)

**Dateien:** `main/display/cnc/components/critical_alert.h/.cpp` (neu in a14). `criticalAlert::begin()` wird einmalig aus `UIManager::initialize()` aufgerufen (LVGL-Task).

Die kritische Warnung öffnet eine Fehlermeldung **über dem jeweils aktiven Bildschirm**, wenn ein außerhalb der UI auftretender Zustand eine Benutzeraktion erfordert. Arten (Wert `<kind>[:<details>]`):

- `overflow` — Bereinigung des Eingangsüberlaufs: Fehlerbox, OK = Recover (Ablauf siehe unten).
- `mpg_required` (nur grblHAL, 2026-12-03) — `error:78` am MPG-Port, wenn die MPG-Modus-Einstellung des CNC-Handbediengeräts deaktiviert ist (siehe [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5): InformationWithAction-Box "Enable MPG mode in the pendant settings.", Aktionsschaltfläche `take_token_b` = schreiben von `esp3d_mpg_enabled` = 1 + `requestMpgModeReload()`, OK = schließen; Rückkehr zum aktiven Bildschirm. Keine blockierende Warnung (`shown_` nicht gesetzt): wird bei jedem abgelehnten Versuch erneut ausgelöst (der Handler löscht den Wert und setzt ihn anschließend, da ESP3DValues nur bei einer Änderung benachrichtigt), verworfen, während eine Meldungbox angezeigt wird, und durch eine `overflow`-Warnung ersetzt, solange sie noch aussteht.

```mermaid
sequenceDiagram
    participant GH as Gcode-Host-Task
    participant XV as esp3dXValues
    participant CA as criticalAlert (LVGL-Task)
    participant UIM as UIManager
    participant MB as messageBoxScreen

    GH->>XV: set critical_alert "overflow:<details>"
    XV->>CA: onCriticalAlert()
    CA->>CA: Titel + Inhalt erstellen, Wiederholungs-Timer starten (100 ms)
    loop bis sicher
        CA->>UIM: isScreenTransitionPending()? getActiveScreen()? getActiveScreenDestructor()?
    end
    CA->>MB: create(Error, prepare = active screen destructor, OK = onRecover)
    MB-->>CA: OK gedrückt
    CA->>GH: resetAll(), dann 0x18 Soft-Reset + ?-Statusabfrage
```

- Der Gcode-Host-Task veröffentlicht `ESP3DValuesIndex::critical_alert` als `"<kind>[:<details>]"`; ein leerer Wert löscht ihn (und bricht eine ausstehende Öffnung ab). Die Value-Callbacks laufen im LVGL-Task.
- `overflow` verwendet die übersetzten Beschriftungen `input_overflow_title` / `input_overflow_msg` mit den Details in Klammern; jede andere Art zeigt den allgemeinen Fehlertitel mit dem rohen Wert.
- Das Öffnen folgt Muster 3 aus [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), mit dem Destruktor des aktiven Bildschirms, der in `UIManager::registerScreen()` registriert wurde. Der Timer wiederholt den Versuch alle `CRITICAL_ALERT_RETRY_MS` (100 ms), solange es nicht sicher ist: ein aufgeschobener Bildschirmwechsel steht aus, es gibt keinen aktiven Bildschirm, ein Firmware-Update läuft (es wird nie unterbrochen) oder ein Meldungsfenster bereits angezeigt wird (Single-Instanz, es kann sich selbst nicht ersetzen).
- OK (`onRecover`) ruft `gcodeHostService.resetAll()` auf, sendet einen Soft-Reset (hohe Priorität) und eine Statusabfrage, und das Meldungsfenster kehrt zum Hauptbildschirm zurück.

---

## Datenfluss

```mermaid
flowchart LR
    subgraph CNC_Transport["CNC-Transport (Anderes Modul)"]
        RX["Seriell / BT / USB RX\nesp3d_rendering_client"]
    end

    subgraph GCodeHandler["GCode-Handler (Anderes Modul)"]
        Parse["processCommand()\nStatus- und MSG:-Zeilen parsen"]
        MH["addMessageToHistory()\n_message_history deque\n[pthread_mutex-geschützt]"]
    end

    subgraph SystemLog["Systemprotokoll (Anderes Modul)"]
        SysMsg["esp3d_system_message_history\ndeque [Mutex-geschützt]"]
    end

    subgraph Values["esp3dXValues-Bus"]
        FV["firmware_status"]
        MHV["message_history"]
        LMV["local_message_history"]
    end

    subgraph FirmwareStatusScreen["FirmwareStatusScreen  (LVGL / Core 1)"]
        FSU["onFirmwareStatusUpdate()\n→ updateStatusDisplay()\n→ updateButtonsForStatus()"]
        MHU["onMessageHistoryUpdate()\n→ refreshMessageList()"]
        GL["getMessageHistory()-Momentaufnahme\noder get_history()-Momentaufnahme"]
    end

    RX --> Parse
    Parse -->|"set_value(firmware_status)"| FV
    Parse --> MH
    MH -->|"set_value(message_history)"| MHV
    SysMsg -->|"set_value(local_message_history)"| LMV

    FV --> FSU
    MHV --> MHU
    LMV --> MHU
    MHU --> GL
    MH -->|"getMessageHistory()"| GL
    SysMsg -->|"get_history()"| GL
```

### Sticky-Scroll gegen Positionsverlust

`refreshMessageList()` baut die LVGL-Kindliste nur dann neu auf, wenn die Ansicht bereits nach oben gescrollt ist (neueste Nachrichten). Hat der Bediener nach unten gescrollt, um ältere Nachrichten zu prüfen, werden eingehende Update-Benachrichtigungen stillschweigend übersprungen, bis der Bediener wieder nach oben scrollt. So wird verhindert, dass ein schneller Strom eingehender Firmware-Nachrichten die Scrollposition des Bedieners durcheinanderbringt.

---

## Umschalten der Nachrichtenquelle

Die Umschaltleiste für die Quelle ermöglicht es dem Bediener, die Nachrichtenliste zur Laufzeit zwischen zwei Quellen zu wechseln, ohne die Ansicht zu verlassen:

```
Remote  (default) → esp3dGcodeHandler.getMessageHistory()
                    Shows CNC firmware MSG:ERR and MSG:INFO lines
                    Error lines: ESP3D_INDICATOR_ERROR_COLOR
                    Info lines:  ESP3D_INDICATOR_INFO_COLOR

Local             → esp3d_system_message_get_history()
                    Shows pendant system messages (e.g. resource/theme warnings)
                    Error:   ESP3D_INDICATOR_ERROR_COLOR
                    Warning: ESP3D_INDICATOR_WARNING_COLOR
                    Info:    ESP3D_INDICATOR_INFO_COLOR
```

`onMessageHistoryUpdate()` vergleicht den Index der eingehenden Benachrichtigung mit der aktuell sichtbaren Quelle und zeichnet nur dann neu, wenn beide übereinstimmen, sodass unnötige LVGL-Arbeit für die versteckte Quelle vermieden wird.

---

## Interaktion zwischen Encoder und Scrollen

### Hardware-Encoder (`ESP3D_HARDWARE_ENCODER_FEATURE` definiert)

Die Ansicht registriert `onEncoderEvent()` auf `LV_EVENT_KEY`. Bei jedem Encoder-Schritt:
1. Prüft die Scroll-Grenzen (`lv_obj_get_scroll_top` / `lv_obj_get_scroll_bottom`).
2. Gibt einen Richtungs-Piepston aus (`ESP3D_MOVEMENT_FORWARD_BEEP` / `ESP3D_MOVEMENT_BACKWARD_BEEP`).
3. Scrollt um `ENCODER_SCROLL_STEP` (15 px) mit `lv_obj_scroll_by(..., LV_ANIM_ON)`.

### Virtuelle Tasten (ohne Hardware-Encoder)

```mermaid
stateDiagram-v2
    [*] --> Normal : Bildschirm erstellt
    Normal --> ScrollMode : Bediener tippt auf die Meldungsliste
    ScrollMode --> Normal : Bediener tippt auf Taste 0 (Scrollmodus beenden)
    ScrollMode --> ScrollMode : Taste 1 → nach oben scrollen\nTaste 2 → nach unten scrollen
    Normal --> Normal : Taste 0 = kontextabhängige Aktion\nTaste 1 = sekundäre Aktion\nTaste 2 = Zurück
```

Im Scroll-Modus senden die Buttons 1 und 2 synthetische Encoder-Schritte (`emitEncoderStep(±1)`), die von `onEncoderEvent()` verarbeitet werden; so bleibt die Scroll-Logik an einer Stelle und Code-Duplikate entfallen.

---

## Lebenszyklus der Ansicht

```mermaid
sequenceDiagram
    participant Caller as Caller (FirmwareStatusComponent\nor other screen)
    participant FSS as FirmwareStatusScreen
    participant XV as esp3dXValues
    participant UIManager

    Caller->>FSS: firmwareStatusScreen::create(config)
    FSS->>FSS: GenericScreen erstellen (Schaltflächen, Container)
    FSS->>FSS: Benutzeroberfläche erstellen (Titelbereich, Umschaltleiste, Meldungsliste)
    FSS->>XV: subscribe(firmware_status)
    FSS->>XV: subscribe(message_history)
    FSS->>XV: subscribe(local_message_history)
    FSS->>UIManager: registerScreen(firmware_status, prepareForDestruction)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_DELETE → onScreenDestroy)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_KEY   → onEncoderEvent)

    note over FSS: Bildschirm ist aktiv - empfängt Wertaktualisierungen

    Caller->>FSS: Bediener drückt auf Back
    FSS->>FSS: cleanup_timer_cb → prepareForDestruction()
    FSS->>XV: unsubscribe(firmware_status)
    FSS->>XV: unsubscribe(message_history)
    FSS->>XV: unsubscribe(local_message_history)
    FSS->>FSS: GenericScreen::prepareForDestruction()
    FSS->>FSS: transition_timer_cb → createScreen(return_screen)

    note over FSS: LVGL löscht das Bildschirmobjekt

    FSS->>UIManager: unregisterScreen(firmware_status)
    FSS->>FSS: delete screen_instance_
```

Wichtige Lebenszyklusregeln (einhellig mit dem projektweiten Muster für den Ansichtswechsel):

- **Kein direkter Abbau der Ansicht innerhalb von Event-Callbacks.** Alle Übergänge laufen über LVGL-Einmal-Timer (`cleanup_timer_cb` → `prepareForDestruction` → `transition_timer_cb`).
- `prepareForDestruction()` ist idempotent (geschützt durch `is_prepared_for_destruction_`). `LV_EVENT_DELETE` ruft sie sicher ein zweites Mal auf, falls der Timer-Pfad bereits gelaufen ist.
- Nach dem Aufheben der Registrierung werden alle statischen UI-Pointer (`title_label_`, `message_list_` usw.) auf `nullptr` gesetzt, damit veraltete Registrierungs-Callbacks nicht mehr auf freigegebene LVGL-Objekte zugreifen können.

---

## Abhängigkeiten

```mermaid
graph LR
    FM["firmware_status\n(dieses Modul)"]

    LVGL["LVGL\n(UI-Rendering)"]
    XV["esp3dXValues\n(observable-Bus)"]
    GH["esp3dGcodeHandler\n(CNC-Firmware-Integration)"]
    SH["esp3d_system_message_history\n(Systemprotokoll des Handbediengeräts)"]
    GS["GenericScreen\n(Basisklasse für Ansichten)"]
    VB["VirtualButtonsComponent\n(Schaltflächenleiste)"]
    UIM["UIManager\n(Ansichtsregister und Stile)"]
    FS["ESP3DFirmwareState\n(Zustands-Enum)"]
    ST["ESP3DScreenType\n(Ansichts-Router)"]

    FM --> LVGL
    FM --> XV
    FM --> GH
    FM --> SH
    FM --> GS
    FM --> VB
    FM --> UIM
    FM --> FS
    FM --> ST
```

| Abhängigkeit | Modul-Dokumentation | Aufgabe |
|---|---|---|
| LVGL | — | Erstellung aller UI-Objekte, Layout, Ereignisse und Rendering |
| `esp3dXValues` | [values](values.md) | Observabler Bus; das Modul registriert sich für drei Indizes |
| `esp3dGcodeHandler` | [CNC-Firmware-Integration](CNC_Firmware_Integration.md) | Provider für den Remote-Nachrichtenverlauf und Senke für GCode-Befehle |
| `esp3d_system_message_history` | [esp3d_core](esp3d_core.md) | Provider für den lokalen Nachrichtenverlauf (Handbediengerät) |
| `GenericScreen` | [UI-Framework und Bildschirme](UI_Framework_and_Screens.md) | Basisklasse für einen Bildschirm, die Container, Rotationsunterstützung und eine Schaltflächenleiste bereitstellt |
| `VirtualButtonsComponent` | [UI-Framework und Bildschirme](UI_Framework_and_Screens.md) | Schaltflächenleiste mit drei Tasten und Icon- und Farbaktualisierungen zur Laufzeit |
| `UIManager` | [UI-Framework und Bildschirme](UI_Framework_and_Screens.md) | Anwendung von Stilen, Registry der Bildschirme, Ausrichtungswinkel |
| `ESP3DFirmwareState` | — (`esp3d_firmware_states.h`) | Kanonische Status-Enum, geteilt mit dem Icon-Mapper von `FirmwareStatusComponent` |
| `ESP3DScreenType` | — | Typisierte Bildschirm-Bezeichner für den Router |

---

## Hinweise zu Threads und Sicherheit

| Problem | Gegenmaßnahme |
|---|---|
| `_message_history`-Deque wird aus der CNC-RX-Task geschrieben (Core 0) | `pthread_mutex_t` im Provider; Aufrufer erstellen immer eine Momentaufnahme über `getMessageHistory()` — das aktive Deque wird nie direkt durchlaufen |
| `esp3d_system_message_history`-Deque wird aus Logging-Hooks geschrieben | Mutex im Provider; Aufrufer verwenden `esp3d_system_message_get_history()`, das eine Kopie der Momentaufnahme zurückgibt |
| Wert-Registrierungs-Callbacks werden auf Core 1 aufgerufen (LVGL-Task) | Alle LVGL-Objektaktualisierungen bleiben innerhalb der Registrierungs-Callbacks — keine LVGL-Aufrufe über Core-Grenzen hinweg |
| Löschen eines Bildschirms innerhalb von LVGL-Ereignis-Callbacks | Verboten; alle Destruktionspfade verwenden LVGL-Timer, die nur einmal laufen, um die Arbeit aus dem Ereigniskontext heraus zu verzögern |
| Schneller Strom von Firmware-Nachrichten vs. Scrollposition des Benutzers | Sticky-Scroll-Prüfung in `refreshMessageList()` — baut die untergeordnete Liste nur neu auf, wenn die Ansicht oben angeheftet ist |

---

## Referenz der wichtigsten Funktionen

### FirmwareStatusComponent

| Funktion | Beschreibung |
|---|---|
| `FirmwareStatusComponent(parent, host_screen, config, angle)` | Erstellt das Icon-Widget und registriert sich für Wertaktualisierungen (keine Ausnahmen; `isValid()` prüfen) |
| `updateThemeColor()` | Wendet die designabhängigen Farben erneut an (Kreis beim Drücken, Icon) |
| `~FirmwareStatusComponent()` | Deregistriert sich von den Werten und zerstört die LVGL-Objekte |
| `updateOrientation(angle)` | Positioniert das Icon für eine neue Display-Rotation neu |
| `updatePosition(align, x, y)` | Verschiebt das Icon innerhalb seines Elternelements |
| `updateConfig(config)` | Aktualisiert den Rückkehrbildschirm und den Destruktions-Callback |
| `prepareForDestruction()` | Deregistriert die Werte, bevor der Host-Bildschirm zerstört wird |
| `get_x_position(orientation)` | Statisch: gibt den ausrichtungsabhängigen X-Versatz zurück |
| `get_y_position(orientation)` | Statisch: gibt den ausrichtungsabhängigen Y-Versatz zurück |
| `get_alignment(orientation)` | Statisch: gibt die ausrichtungsabhängige LVGL-Ausrichtung zurück |

### FirmwareStatusScreen (Namespace `firmwareStatusScreen`)

| Funktion | Beschreibung |
|---|---|
| `create(config)` | Erstellt den vollständigen Bildschirm und registriert ihn |
| `onFirmwareStatusUpdate(idx, value, action)` | Registrierungs-Callback: aktualisiert Kopfzeilenfarbe, Icon und Schaltflächensatz |
| `onMessageHistoryUpdate(idx, value, action)` | Registrierungs-Callback: baut die Nachrichtenliste für die aktive Quelle bedingt neu auf |
| `onSourceTogglePressed(e)` | Schaltet die Quelle der Nachrichtenliste zwischen Remote (Firmware) und Lokal (Handbediengerät) um |
| `onEncoderEvent(e)` | Behandelt Schritte des Hardware-Encoders, um die Nachrichtenliste zu scrollen |
| `on_action_press/release(idx, ...)` | Taste 0: sendet den kontextgerechten GCode-Befehl |
| `on_secondary_press/release(idx, ...)` | Taste 1: sendet den sekundären Befehl (Soft-Reset bei ALARM, sonst Statusabfrage) |
| `on_back_press/release(idx, ...)` | Taste 2: startet den timerbasierten Übergang zurück zu `return_screen` |
| `cleanup_timer_cb(timer)` | Führt `prepareForDestruction()` aus und startet anschließend den Übergangs-Timer |
| `transition_timer_cb(timer)` | Ruft `createScreen(next_screen_target_)` auf, um den Elternbildschirm neu zu erstellen |
| `onScreenDestroy(e)` | `LV_EVENT_DELETE`-Handler: deregistriert sich vom UIManager und löscht die Instanz |

---

## Verwandte Dokumentation

- [UI-Framework und Bildschirme](UI_Framework_and_Screens.md) — Basisklasse `GenericScreen`, Muster für den Bildschirmlebenszyklus, Übergangs-Makros
- [CNC-Firmware-Integration](CNC_Firmware_Integration.md) — GCode-Handler-Service, Provider für den Nachrichtenverlauf, Konstanten für Echtzeitbefehle
- [values](values.md) — observabler Bus `ESP3DValues`, Registrierungsmodell, Wertindizes (`critical_alert`)
- [ui_core](ui_core.md) — Destruktoren der Bildschirm-Registry und das globale Übergangssignal, das von der kritischen Warnung verwendet wird
- [esp3d_core](esp3d_core.md) — Systemnachrichtenverlauf (`ESP3DSystemMessage`, `ESP3DSystemMessageType`)
- [theme_palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — Semantische Farb-Tokens, die im Mapping von Status zu Farbe referenziert werden
- [development](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — Verwaltung von Icons und Schriftarten (Icon-Variablen wie `idle_s`, `alarm_s`)
