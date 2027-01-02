---
title: "Einstellungen-Modul"
---

# Einstellungen-Modul

## Einführung

Das Einstellungen-Modul stellt die vollständige, für den Benutzer bestimmte Konfigurationsoberfläche für das Pibot CNC Pendant bereit. Es besteht aus zwei ergänzenden Ansichten — einer radialen **Einstellungen-Ansicht** und einer scrollbaren **Einstellungen-Listenansicht** — die zusammen jeden konfigurierbaren Parameter bereitstellen, von der Darstellung der Benutzeroberfläche bis zu den CNC-Transportdetails und der Abstimmung der Jog-Bewegungen.

Beide Ansichten laufen ausschließlich auf LVGL Core 1 und folgen dem standardmäßigen Lebenszyklus der Ansichten des Handbediengeräts: `create()` → aktive Verwendung → `prepareForDestruction()` → automatische Bereinigung durch LVGL `LV_EVENT_DELETE`. Alle Änderungen werden über `ESP3DSettings` (`esp3dXsettings`) in NVS gespeichert und wirken sofort oder nach dem nächsten Neustart, wie jeweils pro Einstellung dokumentiert.

---

## Architekturübersicht

```mermaid
graph TD
    main_screen["Hauptansicht\n(main_screen.cpp)"]
    settings["Einstellungsansicht\n(settings_screen.cpp)\nCircularMenuScreen"]
    settings_list["Einstellungslisten-Ansicht\n(settings_list_screen.cpp)\nListMenuScreen"]

    %% Sub-screens launched FROM Settings Screen
    languages["Sprachansicht"]
    output_selection["Auswahlansicht für die Ausgabe"]
    baudrate["Baudraten-Ansicht"]
    wifi_scan["WiFi-Scan-Ansicht"]
    scan_bt["BT-Scan-Ansicht"]
    server_scan["Server-Scan-Ansicht"]
    message_box["MessageBox-Ansicht\n(Bestätigungsdialoge)"]

    %% Sub-screens launched FROM Settings List Screen
    polling["Polling-Ansicht"]
    screen_timeout["Bildschirm-Timeout-Ansicht"]
    input_screen["Eingabebildschirm\n(Text / numerisch / PIN)"]

    main_screen -->|"zu den Einstellungen navigieren"| settings
    settings -->|"zurück navigieren"| main_screen
    settings -->|"Abschnitt Settings Editor"| settings_list
    settings -->|"Abschnitt Language"| languages
    settings -->|"Abschnitt Output Selection"| output_selection
    settings -->|"Output Config (seriell/uart_ext)"| baudrate
    settings -->|"Output Config (WiFi-Socket/ws)"| wifi_scan
    settings -->|"Output Config (BT)"| scan_bt
    settings -->|"Abschnitt Server Scan"| server_scan
    settings -->|"Zurücksetzen / Bestätigung der Werkseinstellungen"| message_box

    settings_list -->|"zurück navigieren"| settings
    settings_list -->|"Abfrage"| polling
    settings_list -->|"Bildschirm-Timeout"| screen_timeout
    settings_list -->|"Dateiendung / WiFi-SSID / usw."| input_screen
    settings_list -->|"WiFi vergessen / BT vergessen bestätigen"| message_box
```

---

## Beziehungen zwischen den Komponenten

```mermaid
graph LR
    subgraph Einstellungsmodul
        SS["SettingsScreen\n(CircularMenuScreen)"]
        SLS["SettingsListScreen\n(ListMenuScreen)"]
    end

    subgraph UI-Framework
        CMScreen["CircularMenuScreen\n(Basisklasse)"]
        LMScreen["ListMenuScreen\n(Basisklasse)"]
        CMComp["CircularMenuComponent"]
        VBComp["VirtualButtonsComponent"]
    end

    subgraph Status-Overlays
        ConnStatus["ConnectionStatusComponent"]
        FwStatus["FirmwareStatusComponent"]
    end

    subgraph Kerndienste
        UIManager["UIManager\n(ui_manager)"]
        Settings["ESP3DSettings\n(esp3dXsettings)"]
        Trans["TranslationService"]
        Buzzer["esp3d_sound"]
    end

    SS --> CMScreen
    SS --> ConnStatus
    SS --> FwStatus
    SLS --> LMScreen
    CMScreen --> CMComp
    CMScreen --> VBComp
    SS --> UIManager
    SS --> Settings
    SS --> Trans
    SS --> Buzzer
    SLS --> UIManager
    SLS --> Settings
    SLS --> Trans
```

---

## Bildschirmlebenszyklus

Beide Bildschirme implementieren dasselbe sichere dreiphasige Lebenszyklus-Muster, das im gesamten UI-Framework verwendet wird:

```mermaid
sequenceDiagram
    participant Caller
    participant Screen
    participant LVGL

    Caller->>Screen: create()
    Screen->>LVGL: lv_obj_create() + Komponenten registrieren
    Screen->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    Screen->>UIManager: registerScreen()

    Note over Screen: Aktive Nutzung

    Caller->>Screen: navigateTo(target) über ESP3D_TRANSITION_START
    Screen->>Screen: cleanup_timer_cb() wird ausgelöst
    Screen->>Screen: prepareForDestruction()
    Screen->>LVGL: lv_scr_load_anim(next_screen)
    LVGL-->>Screen: LV_EVENT_DELETE wird ausgelöst
    Screen->>Screen: onScreenDestroy() - C++-Objekte löschen
    Screen->>UIManager: unregisterScreen()
```

---

## Untermodule

| Untermodul | Datei | Basisklasse | Zweck |
|---|---|---|---|
| [Einstellungen-Bildschirm](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | Radialer Menü-Hub — UI-Einstellungen, Design, Ausgabe-Routing |
| [Einstellungen-Liste-Bildschirm](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | Scrollbarer Listen-Editor — Jog-Abstimmung, Netzwerk-Zugangsdaten, Funktions-Schalter |

---

## Einstellungen-Bildschirm — Zusammenfassung auf hoher Ebene

Der **Einstellungen-Bildschirm** (`settingsScreen`-Namespace) ist der Haupteinstiegspunkt vom Hauptbildschirm aus. Er zeigt einen `CircularMenuScreen` (radialer Menü-Hub mit Symbolen), dessen Abschnitte bedingt kompiliert werden, je nach Build-Funktionen.

### Menüabschnitte (bedingt zur Kompilierzeit)

| Abschnitt | Feature-Guard | Aktion |
|---|---|---|
| Lock UI | — | Schaltet die Sichtbarkeit der Sperrtaste des CNC-Handbediengeräts um |
| Sound | `ESP3D_BUZZER_FEATURE` | Schaltet den Buzzer ein/aus |
| Rotation | `ESP3D_DYNAMIC_ROTATION_FEATURE` | Der Encoder passt die Bildschirmausrichtung an (0°/90°/180°/270°) |
| Backlight | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Der Encoder passt die Helligkeit von 0–100 % an |
| Language | — | Navigiert zum Sprachen-Bildschirm |
| Theme | — | Der Encoder durchläuft die verfügbaren UI-Designs (Live-Vorschau) |
| Reset Settings | — | Bestätigung → `esp3dXsettings.reset()` → Neustart |
| Factory Reboot | `ESP3D_FACTORY_FEATURE` | Bestätigung → Booten der Factory-Partition → Neustart |
| Settings Editor | — | Navigiert zum Einstellungen-Liste-Bildschirm |
| Output Selection | BT/WiFi/UART-Ext-Builds | Navigiert zum Auswahlbildschirm für die Ausgabe |
| Output Configuration | — | Kontextabhängig: Baudrate / WiFi-Scan / BT-Scan |
| Server Scan | `ESP3D_IP_CNC_CLIENT_FEATURE` | Navigiert zum Server-Scan-Bildschirm |

### Encoder-Modi

Das radiale Menü unterstützt drei spezielle Encoder-Untermenüs neben der normalen Abschnittsnavigation:

- `ESP3D_ENCODER_THEME` — durchläuft die Designs; zeigt die Farben in der Live-Vorschau an, bevor sie bestätigt werden
- `ESP3D_ENCODER_ROTATION` — rotiert `pending_orientation_` in ±90°-Schritten; wird mit Back/OK bestätigt oder abgebrochen
- `ESP3D_ENCODER_BACKLIGHT` — passt die Helligkeit in 5-%-Schritten an; wird beim Bestätigen in NVS gespeichert

Alle Details finden Sie unter [Einstellungen-Bildschirm](settings_settings_screen.md).

---

## Einstellungen-Liste-Bildschirm — Zusammenfassung auf hoher Ebene

Der **Einstellungen-Liste-Bildschirm** (`settingsListScreen`-Namespace) ist ein scrollbarer `ListMenuScreen`, der über den Abschnitt Settings Editor erreicht wird. Er stellt zwei Kategorien von Einstellungen bereit:

### Navigationseinstellungen (öffnen einen Unterbildschirm oder Dialog)

- Polling interval, Screen timeout, File extensions
- Netzwerk-Zugangsdaten: WiFi SSID / Password / Forget, BT PIN / BLE passkey / Forget BT Host
- IP/WebSocket-Transport: Server address, Server port, WebSocket path
- Jog-Schritte und Jog-Vorschübe pro Achse (X/Y/Z/A/B/C)

### Schaltereinstellungen (direkt ein-/auschaltbar)

- Macros enabled, Probe enabled, Tool Change enabled
- Bypass Safety Focus, MPG Mode (nur grblHAL), Swap RX/TX

Die Liste behält die Scrollposition über alle Navigationen hinweg über `last_selected_index` bei. Die Achsnamen berücksichtigen die grblHAL `$376` UVW-Namens-Observable (`axis_names`).

Alle Details finden Sie unter [Einstellungen-Liste-Bildschirm](settings_settings_list_screen.md).

---

## Datenfluss

```mermaid
flowchart TD
    NVS[("NVS\n(ESP3DSettings)")]
    User["Benutzereingabe\n(Touch / Drehgeber / Tasten)"]

    subgraph Einstellungsansicht
        SS_Read["Aktuelle Werte lesen\n(Pieper, Design, Hintergrundbeleuchtung…)"]
        SS_Write["Aktualisierte Werte schreiben\n(Umschalten / Encoder-Bestätigung)"]
    end

    subgraph Einstellungslisten-Ansicht
        SLS_Read["Einstellungswerte lesen\n(Jog-Schritte, WiFi-SSID…)"]
        SLS_Write["Einstellungswerte schreiben\n(beim OK-Callback)"]
    end

    NVS -->|"load on create"| SS_Read
    NVS -->|"load on create"| SLS_Read
    User --> SS_Read
    User --> SLS_Read
    SS_Write -->|"writeByte / writeString"| NVS
    SLS_Write -->|"writeByte / writeString\n/ writeUint32"| NVS
```

## Integrationsschnittpunkte

| System | Verwendet von | Wie |
|---|---|---|
| `ESP3DSettings` (`esp3dXsettings`) | Beide Ansichten | Alle persistenten Konfigurationswerte lesen/schreiben |
| `UIManager` (`ui_manager`) | Beide Ansichten | Design, Ausrichtung, Registrierung der Ansichten, Verankerung von Overlays |
| `ESP3DTranslationService` | Beide Ansichten | Alle Beschriftungen werden zur Render-Zeit übersetzt |
| `esp3d_sound` | Einstellungsansicht | Sound-Umschalter + akustisches Feedback |
| `ESP3DCommands` | Einstellungslisten-Ansicht | Aktiven Übertragungstyp für bedingte Elemente erkennen |
| `ConnectionStatusComponent` | Einstellungsansicht | Live-Overlay für den Übertragungsstatus |
| `FirmwareStatusComponent` | Einstellungsansicht | Live-Overlay für den CNC-Firmware-Status |
| `messageBoxScreen` | Beide Ansichten | Bestätigungsdialoge (Reset, Werkseinstellungen, WiFi/BT vergessen) |
| `inputScreen` | Einstellungslisten-Ansicht | Text-/Zahlen-/PIN-Editoren für Zugangsdaten und Jog-Werte |
| `macroManager` | Einstellungslisten-Ansicht | Makroliste laden/leeren, wenn der Makro-Umschalter wechselt |

---

## Verwandte Dokumentation

- [UI-Framework-Kern](ui_core.md) — Basisklassen für Ansichten (`CircularMenuScreen`, `ListMenuScreen`)
- [UI-Komponenten](ui_components.md) — `CircularMenuComponent`, `VirtualButtonsComponent`, `ListMenuComponent`
- [Gemeinsame Ansichten](common_screens.md) — `inputScreen`, `messageBoxScreen`, `languagesScreen`, `baudrateScreen`
- [Von CNC geteilte Ansichten](cnc_shared.md) — verwandte Ansichten: Hauptansicht, Jog, Status, Makros, Firmware-Status
- [Core-Plattform](esp3d_core.md) — `ESP3DSettings`, `ESP3DValues`, `UIManager`
- [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Architektur des Ansichtssystems
- [docs/architecture/screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Sicherheitsmuster für Ansichtsübergänge
