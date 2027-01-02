---
title: "Ansicht der Einstellungsliste"
---

# Ansicht der Einstellungsliste

## Übersicht

Die **Ansicht der Einstellungsliste** (`settings_settings_list_screen`) ist eine scrollbare, listenbasierte UI-Ansicht, die alle vom Benutzer konfigurierbaren Einstellungen des CNC-Handbediengeräts bereitstellt. Sie ist die zweite Ebene der Einstellungs-Hierarchie und wird über die Auswahl des Abschnitts **Settings Editor** in der übergeordneten [Ansicht der Einstellungen](settings_settings_screen.md) erreicht.

Die Ansicht baut auf [`ListMenuScreen`](ui_components.md) auf und stellt eine flache, scrollbare Liste heterogener Einstellungs-Einträge dar. Jeder Eintrag gehört zu einer von zwei Verhaltensarten:

| Art | Verhalten |
|---|---|
| **Navigation** | Tippen/OK öffnet eine untergeordnete Ansicht (Eingabe, Scan, Bestätigung) |
| **Umschalten** | Tippen/OK schaltet einen booleschen NVS-Wert direkt um; das Häkchen wird sofort aktualisiert |

Alle Einträge, ihre Beschriftungen sowie ihre Aktivierung und Sichtbarkeit werden zur **Laufzeit** aus dem aktiven Transport, den Build-Flags und den NVS-Werten aufgelöst, wodurch die Liste vollständig an die aktuelle Firmware-Variante und den Verbindungsmodus angepasst wird.

---

## Architektur

### Position in der Ansichten-Hierarchie

```mermaid
graph TD
    MAIN["Hauptansicht<br/>(main_screen)"]
    SETTINGS["Einstellungsansicht<br/>(settings_screen)<br/>CircularMenu"]
    LIST["Einstellungslisten-Ansicht<br/>(settings_list_screen)<br/>← aktuelles Modul →"]
    POLLING["Abfrageansicht"]
    TIMEOUT["Bildschirm-Timeout-Ansicht"]
    INPUT["Eingabeansicht<br/>(Text / numerisch / PIN / Liste)"]
    MSG["Meldungsbox-Ansicht<br/>(Bestätigung / Info)"]

    MAIN -->|"Abschnitt Einstellungen"| SETTINGS
    SETTINGS -->|"Abschnitt Einstellungseditor"| LIST
    LIST -->|"Abfrage"| POLLING
    LIST -->|"Bildschirm-Timeout"| TIMEOUT
    LIST -->|"Dateiendungen / SSID / Passwort<br/>Serveradresse / Port / WS-Pfad<br/>Auth-PIN / Passkey / Schritte / Vorschübe"| INPUT
    LIST -->|"WiFi vergessen / BT-Host vergessen"| MSG
    LIST -->|"Zurück-Schaltfläche"| SETTINGS

    style LIST fill:#2a4a7a,color:#fff,stroke:#5588cc
```

### Diagramm der Komponentenbeziehungen

```mermaid
classDiagram
    class settingsListScreen {
        +create()
        -initializeSettingItems()
        -displaySettingItem()
        -onSettingItemClick()
        -toggleSetting()
        -prepareForDestruction()
        -onScreenDestroy()
        -cleanup_timer_cb()
        -transition_timer_cb()
    }

    class ListMenuScreen {
        +ListMenuScreen(parent, host_screen, title, items, ...)
        +getListMenu() ListMenuComponent
        +prepareForDestruction()
        +isValid() bool
        +getScreen() lv_obj_t
        +rotateContainer(angle)
    }

    class SettingItem {
        +ESP3DLabel label
        +SettingType type
        +ESP3DSettingIndex setting_index
        +on_click() void
        +int8_t axis_index
    }

    class JogSettingAxisData {
        +char axis_letter
        +ESP3DSettingIndex steps_index
        +ESP3DSettingIndex feedrate_index
    }

    class UIManager {
        +registerScreen()
        +unregisterScreen()
        +getComponent()
        +getOrientationAngle()
        +applyLabelStyle()
        +tagListNodeStatusColor()
    }

    class ESP3DSettings {
        +readByte()
        +writeByte()
        +readString()
        +writeString()
        +readUint32()
        +writeUint32()
        +getSettingPtr()
    }

    class ESP3DValues {
        +get_value(axis_names)
    }

    class ESP3DTranslationService {
        +translate(ESP3DLabel)
        +translate(ESP3DLabel, char)
    }

    settingsListScreen --> ListMenuScreen : erstellt und besitzt
    settingsListScreen --> SettingItem : enthält Vektor von
    settingsListScreen --> JogSettingAxisData : verwendet statisches Array
    settingsListScreen --> UIManager : registriert Screen
    settingsListScreen --> ESP3DSettings : liest/schreibt NVS
    settingsListScreen --> ESP3DValues : liest axis_names
    settingsListScreen --> ESP3DTranslationService : übersetzt Labels
    ListMenuScreen --> UIManager : gestaltet über
```

---

## Kern-Datenstrukturen

### `SettingItem`

Beschreibt eine einzelne Zeile in der Liste der Einstellungen. Alle Zeilen werden in einem `std::vector<SettingItem>` gespeichert, der einmalig bei der Bildschirmerstellung durch `initializeSettingItems()` aufgebaut wird.

```cpp
struct SettingItem {
    ESP3DLabel        label;          // Translated display text key
    SettingType       type;           // Navigation | Toggle
    ESP3DSettingIndex setting_index;  // NVS key (toggles), or unknown_index for navigation
    void (*on_click)();               // Navigation handler; nullptr for pure toggles
    int8_t            axis_index;     // 0-5 for jog rows (X/Y/Z/A/B/C), -1 otherwise
};
```

### Aufzählung `SettingType`

```cpp
enum class SettingType : uint8_t {
    Navigation = 0,   // Opens another screen
    Toggle     = 1    // Reads/writes a boolean NVS byte in place
};
```

### `JogSettingAxisData`

Ein statisches Array zur Compile-Zeit, das Achsindizes (0–5) ihren NVS-Einstellungsschlüsseln zuordnet. Wird von `openJogStepsEditor()` und `openJogFeedrateEditor()` verwendet.

```cpp
// Static table — one entry per axis
static const JogSettingAxisData jog_axis_configs[] = {
    {'X', esp3d_x_jog_steps, esp3d_x_jog_feedrates},
    {'Y', esp3d_y_jog_steps, esp3d_y_jog_feedrates},
    {'Z', esp3d_z_jog_steps, esp3d_z_jog_feedrates},
    {'A', esp3d_a_jog_steps, esp3d_a_jog_feedrates},
    {'B', esp3d_b_jog_steps, esp3d_b_jog_feedrates},
    {'C', esp3d_c_jog_steps, esp3d_c_jog_feedrates},
};
```

Die Anzeigebuchstaben der Achsen werden zur Laufzeit über `ESP3DValuesIndex::axis_names` aufgelöst (um die Umbenennung von UVW durch `$376` bei grblHAL zu berücksichtigen); ist der Observable für diese Position nicht gesetzt oder leer, wird der statische Buchstabe verwendet.

---

## Katalog der Einstellungselemente

Alle Elemente werden von `initializeSettingItems()` in einem einzigen flachen `std::vector` aufgebaut und in der unten beschriebenen Reihenfolge angezeigt.

### 1 — Navigationseinstellungen (öffnen einen sekundären Bildschirm)

```mermaid
graph LR
    subgraph "Immer anzeigen"
        POLL[Abfrageintervall]
    end
    subgraph "Erstellung / Transport: bedingt"
        TO["Bildschirm-Timeout<br/>BRIGHTNESS_CONTROL"]
        EXT["Dateiendungen<br/>nicht grblHAL"]
        AUTH["BT-PIN / BLE-Passwort<br/>BT_SERIAL oder BT_BLE"]
        FBT["BT-Host vergessen<br/>BT_SERIAL oder BT_BLE"]
        SSID["WiFi-SSID<br/>WIFI_FEATURE"]
        PWD["WiFi-Passwort<br/>WIFI_FEATURE"]
        FW["WiFi vergessen<br/>WIFI_FEATURE"]
        SA["Serveradresse<br/>IP_CNC_CLIENT"]
        SP["Server-Port<br/>IP_CNC_CLIENT"]
        WS["WS-Pfad<br/>WS_CLIENT_SERVICE"]
        WHEEL["Empfindlichkeit des Rades<br/>HARDWARE_ENCODER"]
    end

    POLL --> POLLING_SCR[polling_screen]
    TO   --> TIMEOUT_SCR[screen_timeout_screen]
    EXT  --> INPUT_SCR["input_screen - Text"]
    AUTH --> INPUT_SCR
    FBT  --> MSG_SCR["message_box_screen - Bestätigung"]
    SSID --> INPUT_SCR
    PWD  --> INPUT_SCR
    FW   --> MSG_SCR
    SA   --> INPUT_SCR
    SP   --> INPUT_SCR
    WS   --> INPUT_SCR
    WHEEL --> RANGE_SCR["range_editor_screen - 0..100"]
```

**Radempfindlichkeit (a14, `ESP3D_HARDWARE_ENCODER_FEATURE`):** `onWheelSensitivityClick()` öffnet den [Bereichseditor](settings_selection_screens.md) auf `esp3d_jog_wheel_sensitivity` (0–100, Schritt 1) und kehrt zu `settings_list` zurück. Die Beschreibung unter dem Bogen ist Off (0), Low (1–33), Medium (34–66) oder High (67–100); `on_set` schreibt das Byte in NVS. Die Jog-Ansicht liest ihn beim Aufruf: 0 = klassischer Handrad-Jog, 1–100 = der Vorschub folgt der Radgeschwindigkeit, und oberhalb einer Geschwindigkeitsschwelle wird der nächste Schritt verwendet (siehe [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

### 2 — Toggle-Einstellungen (boolarisches Umschalten an Ort und Stelle)

| Bezeichnung | NVS-Schlüssel | Bedingung |
|---|---|---|
| Macros | `esp3d_macros_enabled` | Immer angezeigt |
| Probe | `esp3d_probe_enabled` | Immer angezeigt |
| Tool Change | `esp3d_change_tool_enabled` | Auf GRBL ausgeblendet |
| Bypass Safety Focus | `esp3d_bypass_safety_focus` | Immer angezeigt |
| Show All Axes | `esp3d_jog_show_all_axes` | Immer angezeigt, über den Jog-Achsenzeilen |
| Commands in position unit | `esp3d_jog_position_unit` | Toggle, immer angezeigt, direkt nach Show All Axes |
| MPG Mode | `esp3d_mpg_enabled` | Nur grblHAL; ausgeblendet bei Telnet-/WebSocket-Transport |
| Swap RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | Nur bei serieller Übertragung oder UART ext |

Wenn ein Toggle umgeschaltet wird, führt `toggleSetting()` sofort aus:
1. Liest das aktuelle NVS-Byte.
2. Invertiert es und schreibt es zurück.
3. Wendet elementspezifische Nebeneffekte an (siehe Tabelle unten).
4. Ruft `refresh_visible_items()` auf, um die sichtbaren Zeilen neu zu zeichnen (aktualisiert das ✓/✗-Zeichen ohne vollständiges Neuladen des Bildschirms).

Nebeneffekte pro Toggle:

| Toggle | Nebeneffekt |
|---|---|
| **Macros enabled** | `macroManager::loadFromFile()` |
| **Macros disabled** | `macroManager::clearAllMacros()` + `markClean()` |
| **MPG mode** (grblHAL) | `esp3dGcodeHandler.requestMpgModeReload()`: wird sofort von der Host-Task angewendet, ohne Neustart (seit 2026-12-03) |
| **Swap RX/TX** | Ruft `serialClient.swap_rx_tx()` oder `uartExtClient.swap_rx_tx()` im laufenden Betrieb auf |
| **Show All Axes** | Baut die Liste neu auf (`initializeSettingItems()` + `updateItemList()`) in einem 0-ms-One-shot-Timer — Zeilen werden niemals innerhalb ihres eigenen Event-Callbacks gelöscht — und behält die Ansicht bei: dieselbe erste sichtbare Zeile, dieselbe ausgewählte Zeile (`move_to_index()` auf der ehemaligen letzten sichtbaren Zeile, danach auf die Auswahl) |

### 3 — Jog-Einstellungen (Navigation pro Achse zur Eingabe)

Sechs Achsen × zwei Parameter = bis zu 12 Jog-Einträge. **Show All Axes** aus (Standard): nur die Zeilen der erkannten Achsen bleiben erhalten (`axis_count`, "3" vor der Verbindung, begrenzt auf 3..6); an: die 6 Achsen. Jeder öffnet einen `input_screen` mit einem spezialisierten Tastaturtyp:

| Eintrag | Tastaturtyp | NVS-Schlüssel |
|---|---|---|
| `<Axis>` Steps | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| `<Axis>` Feedrates | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**Einheitenabschnitte (a14):** Bei den linearen Achsen (X, Y, Z) enthalten die Listen einen Abschnitt pro Einheit (`mm;…;in;…`). Der Editor wird mit `unit_sections = true` und einer mm/in-Umschalttaste auf der Tastatur geöffnet; er öffnet sich auf dem Abschnitt der aktuellen Jog-Einheit (`isMachineInInches()`: die Meldeeinheit, wenn `esp3d_jog_position_unit` aktiv ist, sonst die Arbeitseinheit G20/G21). Die Einheitenbezeichnungen sind `mm` / `in` für Schritte und `mm/min` / `in/min` für Vorschübe. Titel und Bezeichnungen werden in lokale Puffer kopiert, weil `translate()` einen gemeinsamen Puffer zurückgibt. Rotationsachsen (A, B, C) sind in Grad, ohne Abschnitte. Siehe [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md).

```mermaid
graph TD
    subgraph "X-Achse (idx 0)"
        XS[X Schritte] --> I1["input_screen - NumericListFloat"]
        XF[X Vorschübe] --> I2["input_screen - NumericListInt"]
    end
    subgraph "Y (idx 1) bis C (idx 5)"
        DOT["(dasselbe Zwei-Eintrags-Muster für jede Achse)"]
    end
```

---

## Lebenszyklus des Bildschirms

```mermaid
sequenceDiagram
    participant Caller as settings_screen
    participant SLS as settingsListScreen::create()
    participant LMS as ListMenuScreen
    participant UM as UIManager
    participant LVGL as LVGL

    Caller->>SLS: create()
    SLS->>SLS: initializeSettingItems() - erstellt Vektor aus SettingItem
    SLS->>LMS: new ListMenuScreen(type, title, items, display_cb, click_cb, buttons)
    LMS->>LVGL: lv_obj_create, lv_list_create usw.
    SLS->>UM: registerScreen(settings_list, screen_obj, prepareForDestruction)
    SLS->>LVGL: lv_obj_add_event_cb(screen, onScreenDestroy, LV_EVENT_DELETE)
    SLS->>LMS: rotateContainer(orientation_angle)
    SLS->>LMS: move_to_index(last_selected_index)

    Note over SLS,LMS: Ansicht ist aktiv - Benutzer scrollt und interagiert

    Caller->>SLS: Zurück-Taste gedrückt - onBackButtonRelease()
    SLS->>SLS: ESP3D_TRANSITION_START - setzt next_screen_target = settings
    SLS->>LVGL: cleanup_timer starten
    LVGL-->>SLS: cleanup_timer_cb wird ausgelöst - ruft prepareForDestruction() auf
    LVGL-->>SLS: transition_timer_cb wird ausgelöst - ruft createScreen(settings) auf
    LVGL-->>SLS: LV_EVENT_DELETE wird ausgelöst - onScreenDestroy()
    SLS->>UM: unregisterScreen(settings_list)
    SLS->>SLS: settings_list_screen_obj_instance löschen
```

### Sicherheitsmuster beim Zerstören

Der Bildschirm verwendet eine Absicherung mit zwei Flags, um eine doppelte Bereinigung zu verhindern, unabhängig davon, welcher Pfad (Benutzernavigation vs. LVGL-veranlasste Löschung) die Zerstörung auslöst:

- `is_prepared_for_destruction_` — wird einmalig durch `prepareForDestruction()` gesetzt; spätere Aufrufe sind No-ops, die durch `ESP3D_PREPARE_DESTRUCTION_GUARD` abgesichert sind.
- `cleanup_executed_` — zusätzliche Idempotenz-Absicherung innerhalb des Makros.

`onScreenDestroy()` (der `LV_EVENT_DELETE`-Callback) ruft `prepareForDestruction()` selbst auf, falls der normale Übergangspfad dies noch nicht getan hat, sodass eine LVGL-veranlasste Zerstörung (z. B. durch einen Bildschirmwechsel des übergeordneten Bildschirms) stets sauber abläuft.

Der ausgewählte Index wird in der dateiweiten Variable `last_selected_index` gespeichert, damit die Liste in derselben Zeile wieder aufgenommen wird, wenn der Benutzer von einem Unterbildschirm zurückkehrt.

---

## Datenflussdiagramme

### Interaktion der Toggle-Einstellung

```mermaid
flowchart TD
    USER[Benutzer tippt auf die Zeile oder drückt OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Toggle| TOGGLE["toggleSetting(index, label)"]
    TOGGLE --> READ[readByte von NVS]
    READ --> INVERT[new_value = !current]
    INVERT --> WRITE[writeByte in NVS]
    WRITE --> SPECIAL{Sondereffekt\nnötig?}
    SPECIAL -->|Makros aktiviert| LOAD[macroManager::loadFromFile]
    SPECIAL -->|Makros deaktiviert| CLEAR[macroManager::clearAllMacros + markClean]
    SPECIAL -->|MPG-Modus bei grblHAL| INFO[requestMpgModeReload - kein Neustart]
    SPECIAL -->|RX/TX tauschen| SWAP["serialClient / uartExtClient .swap_rx_tx()"]
    SPECIAL -->|Keine| REFRESH[refresh_visible_items]
    LOAD --> REFRESH
    CLEAR --> REFRESH
    INFO --> REFRESH
    SWAP --> REFRESH
```

### Interaktion der Navigationseinstellung

```mermaid
flowchart TD
    USER[Benutzer tippt auf die Zeile oder drückt OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Navigation| HANDLER["on_click() - z. B. onWifiSSIDClick()"]
    HANDLER --> SAVE_IDX[last_selected_index speichern]
    HANDLER --> DEST{Zieltyp?}
    DEST -->|input_screen| INPUT["inputScreen::create(data)\noder show_text_input / show_pin_input"]
    DEST -->|message_box| MSG["messageBoxScreen::show_confirmation(...)"]
    DEST -->|Listenansicht| TRANS["ESP3D_TRANSITION_START\npolling oder screen_timeout-Ansicht"]
    INPUT -->|OK-Callback wird ausgelöst| WRITE_NVS[Wert in NVS speichern]
    WRITE_NVS -->|return_screen = settings_list| RETURN["settingsListScreen::create()\nstellt den gespeicherten Index wieder her"]
    MSG -->|Ja-Callback wird ausgelöst| ACTION[Vergessen-/Löschen-Aktion ausführen]
    ACTION --> RETURN
    TRANS --> RETURN
```

### NVS-Lese-/Schreibpfad

```mermaid
flowchart LR
    SLS[settings_list_screen] -->|readByte / readString / readUint32| SETTINGS["ESP3DSettings\nesp3dXsettings"]
    SLS -->|writeByte / writeString / writeUint32| SETTINGS
    SETTINGS -->|Unterstützt durch| NVS["ESP-IDF NVS\nFlash-Speicher"]
```

---

## Zusammenfassung der Bedingungen zur Build-Zeit

Die vollständige Elementliste wird durch Präprocessor-Flags, die zur Kompilierzeit ausgewertet werden, und durch Transportprüfungen, die bei der Erstellung der Ansicht ausgewertet werden, gesteuert.

| Einstellungselement | Bedingung |
|---|---|
| Screen Timeout | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| File Extensions | `!TARGET_IS_GRBLHAL` |
| BT PIN / BLE Passkey | `ESP3D_BT_SERIAL_FEATURE` oder `ESP3D_BT_BLE_FEATURE` + Übereinstimmung des aktiven Transports |
| Forget BT Host | `ESP3D_BT_SERIAL_FEATURE` oder `ESP3D_BT_BLE_FEATURE` + Übereinstimmung des aktiven Transports |
| WiFi SSID / Password / Forget | `ESP3D_WIFI_FEATURE` |
| Server Address / Port | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| WebSocket Path | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| Tool Change-Umschalter | `!TARGET_IS_GRBL` |
| MPG-Mode-Umschalter | `TARGET_IS_GRBLHAL` + serieller oder uart_ext-Transport (Laufzeitprüfung) |
| Swap RX/TX-Umschalter | serieller oder `ESP3D_UART_EXT_FEATURE`-Transport (Laufzeitprüfung) |

---

## Referenz der wichtigsten Funktionen

### `create()`
Einstiegspunkt, der von `settings_screen` aufgerufen wird, wenn der Benutzer den Abschnitt Settings Editor auswählt. Setzt alle Übergangsbedingungen zurück, ruft `initializeSettingItems()` auf, allokiert `ListMenuScreen` mit `std::nothrow`, registriert die Ansicht bei `UIManager`, hängt den Cleanup-Callback `LV_EVENT_DELETE` an, wendet die Rotation an und stellt den zuvor gespeicherten Auswahlindex wieder her. Schutz vor doppelter Instanziierung durch eine explizite Existenzprüfung, die `std::runtime_error` auslöst.

### `initializeSettingItems()`
Löscht den `setting_items_`-Vektor im Dateibereich und erstellt ihn in Abhängigkeitsreihenfolge neu. Alle bedingten Elemente werden hier anhand von Kompilierzeit-Flags und dem aktiven Transport zur Laufzeit ausgewertet. Der gesamte Rumpf ist in `try/catch(std::exception)` eingebettet, um `std::bad_alloc` bei einem fragmentierten Heap abzufangen — eine teilweise Liste ist einem Board-Reset vorzuziehen.

### `displaySettingItem(container, item, screen_instance, user_data)`
LVGL-Anzeige-Callback, der von `ListMenuComponent` für jede sichtbare Zeile während des Renderns oder nach `refresh_visible_items()` aufgerufen wird.

- **Umschalter-Zeilen**: rendert ein ✓ (`ESP3D_INDICATOR_SUCCESS_COLOR`) oder ✗ (`ESP3D_INDICATOR_ERROR_COLOR`)-Symbol, das live aus NVS gelesen wird, gefolgt von der übersetzten Beschriftung. Die Farbe wird mit `ui_manager.tagListNodeStatusColor()` markiert, damit `applyListNodeStyle()` sie korrekt wiederherstellt, wenn die Zeile die Auswahlhervorhebung verliert.
- **Navigationszeilen**: rendert die übersetzte Beschriftung; bei Jog-Einträgen wird der Platzhalter für den Achsbuchstaben `%c` von `getAxisLetter(axis_index)` ausgefüllt.

### `onSettingItemClick(item, screen_instance, user_data)`
Einheitlicher Klick-Handler, der sowohl über den Pfad des Loslassens der OK-Taste als auch über ein direktes Antippen der Liste aufgerufen wird:
1. Spielt den Piepton für das aktive Element.
2. Für **Umschalter**-Elemente: ruft `toggleSetting()` auf.
3. Für **Navigations**-Elemente: ruft `on_click()` auf.

### `toggleSetting(index, label)`
Liest das Byte an `index` aus NVS, invertiert es, schreibt es zurück, wendet elementspezifische Nebeneffekte an und ruft anschließend `refresh_visible_items()` auf dem aktiven `ListMenuComponent` auf, um nur die sichtbaren Zeilen neu zu zeichnen, ohne die Ansicht neu zu erstellen.

### `getAxisLetter(axis_idx)`
Ermittelt den Anzeigebuchstaben für eine Jog-Achsenzeile. Liest `ESP3DValuesIndex::axis_names` aus dem beobachtbaren System; greift auf `jog_axis_configs[axis_idx].axis_letter` zurück, wenn das Beobachtbare leer ist oder kürzer als `axis_idx` ist. Dadurch wird die UVW-Benennung von grblHAL in der gesamten Benutzeroberfläche der Einstellungen transparent.

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
Allgemeine Helfer, die von den sechs Klick-Callbacks pro Achse (`onXStepsClick`, …, `onCFeedrateClick`) verwendet werden. Sie speichern `last_selected_index`, lesen den aktuellen NVS-Wert in einen Stack-Puffer, erstellen dann eine `InputScreenData`-Struktur und übergeben sie an `inputScreen::create()`, wobei der Achsenindex als `user_data` (via `reinterpret_cast<intptr_t>`) für den Speicher-Callback kodiert wird.

### `cleanup_timer_cb` / `transition_timer_cb`
Standardmäßiger zweistufig verzögerter Übergang, der in der gesamten CNC-Benutzeroberflächenschicht verwendet wird. `cleanup_timer_cb` ruft `prepareForDestruction()` auf, um die Eingabe zu deaktivieren und die LVGL-Aktualisierungen auf der verlassenen Ansicht zu stoppen; `transition_timer_cb` ruft anschließend `createScreen(next_screen_target)` auf. Siehe [Architektur der Bildschirmübergänge](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für das vollständige Muster.

### `onScreenDestroy(e)`
`LV_EVENT_DELETE`-Handler, der am LVGL-Ansichtsobjekt angehängt ist. Ruft `prepareForDestruction()` als Sicherheitsnetz auf, falls der normale Übergangspfad dies nicht bereits getan hat, ruft dann `ui_manager.unregisterScreen()` auf und löscht das C++-Objekt `ListMenuScreen` mit `delete`.

---

## Teilablauf der Netzwerkauthentifizierung

Wenn der aktive Transport BT Serial oder BT BLE ist, liest `onNetworkAuthClick()` den aktiven Transport aus `esp3dCommands.getOutputClient()` und leitet an den entsprechenden Handler weiter:

```mermaid
flowchart TD
    AUTH[onNetworkAuthClick]
    AUTH --> DETECT{Aktiver Transport?}
    DETECT -->|BT Serial| BTPIN["handleBTSerialPIN()\nshow_pin_input - 4 Ziffern\nallow_empty = true"]
    DETECT -->|BT BLE| BTBLE["handleBTBLEPasskey()\nshow_pin_input - 6 Ziffern\nStandard 123456"]
    DETECT -->|Seriell / andere| NOOP[Keine Authentifizierung verfügbar - nur Warnung im Log]
    BTPIN -->|Bei OK| SAVE_PIN["writeString esp3d_btserial_pin\nbtSerialClient.clearBondedDevices()"]
    BTBLE -->|Bei OK| SAVE_PASS["writeString esp3d_btble_passkey\nbtBleClient.clearBondedDevices()"]
```

`onForgetBTHostClick()` zeigt eine Bestätigung über `message_box_screen`. Bei **Yes** ruft der Handler auf:
1. Ruft `disconnect()` am aktiven BT-Client auf.
2. Ruft `clearTargetDevice()` und `clearBondedDevices()` auf.
3. Schreibt einen leeren String in den NVS-Schlüssel für PIN/Passkey.

---

## Einschränkungen beim LVGL-Threading

Diese Ansicht läuft vollständig auf **Core 1** (der LVGL-Task). Alle Callbacks (`displaySettingItem`, `onSettingItemClick`, `toggleSetting`, `onScreenDestroy`, Timer-Callbacks) werden aus dem Kontext des LVGL-Tasks aufgerufen und dürfen nicht blockieren.

Wichtige Einschränkungen, die dieses Modul beachtet:

- NVS-Lesen/-Schreiben in Callbacks sind synchron, aber kurz — im Anzeige-Pfad pro Frame treten keine heap-lastigen Operationen auf.
- Die `std::vector`-Allokierung in `initializeSettingItems()` erfolgt einmal bei der Erstellung der Ansicht, nicht pro Render-Frame.
- `refresh_visible_items()` zeichnet nur die sichtbaren LVGL-Objekte neu, wodurch ein vollständiger Neuaufbau der Liste vermieden und die GPU-Last minimiert wird.
- Übergangs-Timer verlagern den Ansichtswechsel aus dem LVGL-Event-Callback-Stack mithilfe von `lv_timer_create` und vermeiden so eine Löschung bei wiedereintrittsfähigem Aufruf.

Zum allgemeinen LVGL-Threading-Modell und zu den Sicherheitsregeln siehe [CLAUDE.md — LVGL Constraints](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md).

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [settings_settings_screen](settings_settings_screen.md) | Übergeordnete Ansicht; navigiert hierher über den Abschnitt "Settings Editor" im Kreis-Menü |
| [ui_components — ListMenuScreen](ui_components.md) | Basisklasse, die die scrollbare Listen-Benutzeroberfläche und die virtuelle Button-Leiste bereitstellt |
| [modal_dialog_screens — input_screen](modal_dialog_screens.md) | Wird für alle Text-/Zahlen-/PIN-/Listen-Eingabedialoge verwendet, die von dieser Ansicht gestartet werden |
| [modal_dialog_screens — message_box_screen](modal_dialog_screens.md) | Wird für die Bestätigungsdialoge "Forget WiFi" und "Forget BT Host" verwendet |
| [settings_selection_screens — polling_screen](settings_selection_screens.md) | Unterseite zur Auswahl des Polling-Intervalls |
| [settings_selection_screens — screen_timeout_screen](settings_selection_screens.md) | Unterseite zur Auswahl des Zeitlimits für das Bildschirm-Hintergrundlicht |
| [macro_system](macro_system.md) | `macroManager::loadFromFile()` und `clearAllMacros()` werden beim Umschalten von Macros aufgerufen |
| [esp3d_core — ESP3DSettings](esp3d_core.md) | NVS-Lese-/Schreib-Backend für alle dauerhaft gespeicherten Einstellungen |
| [values — ESP3DValues](values.md) | `axis_names`-Observable, das von `getAxisLetter()` zur dynamischen Auflösung des Achsbuchstabens gelesen wird |
| [translations](translations.md) | `esp3dTranslationService.translate()` für alle angezeigten Beschriftungen und formatierten Jog-Titel |
| [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Allgemeiner Bildschirm-Lebenszyklus, sichere Übergangsmuster und das zweistufige Timer-Modell |


## Design-Dokumente (Repository)

- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/settings_list_screen.md)
- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md)
