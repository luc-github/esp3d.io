---
title: "grbl_module_screen_router"
---

# grbl_module_screen_router

## Übersicht

`grbl_module_screen_router` ist die zentrale Ansichts-Dispatch-Schicht für das **grbl-CNC-Firmware-Ziel**. Es besitzt genau eine öffentliche Funktion — `createScreen(ESP3DScreenType)` — die einen Ansichts-Typ-Token in einen konkreten LVGL-Aufruf zur Erstellung einer Ansicht übersetzt. Jeder Ansichtswechsel im grbl-Ziel läuft durch diesen einen Einstiegspunkt, wodurch der Rest des Systems eine stabile, firmwareunabhängige API für die Navigation erhält.

Das Modul befindet sich unter:

```
main/display/cnc/grbl/screens/esp3d_screen_type.cpp   (implementation)
main/display/cnc/grbl/screens/esp3d_screen_type.h     (enum + forward declaration)
```

Ein strukturell identisches Gegenstück (`grblhal_module_screen_router`) existiert unter `main/display/cnc/grblhal/screens/`. Beide teilen dieselbe Enum-Definition und dieselbe Routing-Logik; sie unterscheiden sich nur darin, welche firmware-spezifischen Ansichts-Implementierungen sie enthalten.

---

## Architektur

### Position in der UI-Hierarchie

```mermaid
graph TD
    UIManager["UIManager\n(esp3d_ui.h)"]
    Router["createScreen()\ngrbl_module_screen_router"]
    Common["Allgemeine Ansichten\n(common_screens)"]
    CNCShared["Gemeinsame CNC-Ansichten\n(cnc_shared)"]
    GrblSpecific["grbl-spezifische Ansichten\n(grbl_module_files / change_tool / probe)"]
    ConnStatus["ConnectionStatusComponent\n(grbl_module_connection_status)"]

    UIManager -->|"ruft createScreen(type) auf"| Router
    Router -->|"delegiert an namespace::create()"| Common
    Router -->|"delegiert an namespace::create()"| CNCShared
    Router -->|"delegiert an namespace::create()"| GrblSpecific
    Router -->|"instantiiert mit cfg"| ConnStatus
```

`UIManager` (siehe [ui_core.md](ui_core.md)) verwaltet die Registry der aktiven Ansichten und kontrolliert den Lebenszyklus der LVGL-Objekte. Wenn ein Übergang nötig ist, ruft es `createScreen()` mit einem typisierten Token auf; der Router löst dieses Token in die richtige `namespace::create()`-Funktion auf, ohne dass der Aufrufer wissen muss, welche Implementierungsdateien beteiligt sind.

---

## Kerntypen

### `ESP3DScreenType` Enum

Definiert in `esp3d_screen_type.h`. Jedes navigierbare Ziel hat einen Enumerator; mehrere werden abhängig von Hardware-/Feature-Flags nurbedingt kompiliert:

| Enumerator | Bedingung | Beschreibung |
|---|---|---|
| `none` | immer | Sentinel / keine Ansicht |
| `splash` | immer | Boot-Splashscreen |
| `main` | immer | Zentrales CNC-Navigationszentrum |
| `settings` | immer | Rundmenü der Einstellungen |
| `settings_list` | immer | Flache Liste der Einstellungen |
| `information` | immer | Firmware-/Geräteinformationen |
| `languages` | immer | Sprachauswahl |
| `baudrate` | immer | Auswahl der Baudrate |
| `polling` | immer | Auswahl des Abfrageintervalls |
| `status` | immer | CNC-Status in Echtzeit (Vorschub, Spindel, Overrides) |
| `gc_state` (a14) | immer | GC-Status-Unterseite der Statusansicht: Parserstatus, WCS G54–G59, Arbeitseinheit G20/G21 (`gcStateScreen::create()`) |
| `range_editor` (a14) | immer | Allgemeiner Editor für begrenzte Werte; im Enum enthalten, aber direkt vom Aufrufer geöffnet (`rangeEditorScreen::create(data)`), nicht über den Router |
| `jog` | immer | Jogging / Achsenbewegung |
| `files` | immer | Dateimanager (grbl-nativer Scan) |
| `macros` | immer | Makro-Manager |
| `change_tool` | immer | Ablauf für den Werkzeugwechsel |
| `probe` | immer | Probing-Ablauf |
| `firmware_status` | immer | Firmware-Meldungsprotokoll / -status |
| `connection_status` | immer | Verbindungsstatus von Transport + Server |
| `message_box` | immer | Modaler Meldungs-/Bestätigungsdialog |
| `input` | immer | Allgemeine Text-/Zahlen-/PIN-Eingabe |
| `output_selection` | BT oder WiFi oder UART ext | Auswahl des Transports für die Ausgabe |
| `screen_timeout` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Auswahl des Display-Timeouts |
| `scan_bt` | `ESP3D_BT_SERIAL_FEATURE` oder `ESP3D_BT_BLE_FEATURE` | Bluetooth-Gerätesuchlauf |
| `wifi_scan` | `ESP3D_WIFI_FEATURE` | WiFi-AP-Suchlauf |
| `server_scan` | `ESP3D_IP_CNC_CLIENT_FEATURE` | CNC-over-IP-Server-Suchlauf |
| `update` | `ESP3D_UPDATE_FEATURE` | OTA-/SD-Update |
| `empty` | immer | Sentinel (Ende der Enum) |

> **Hinweis:** `message_box`, `input` und `firmware_status` sind im Enum enthalten, werden aber nicht über `createScreen()` aufgerufen. Diese werden direkt von den Ansichten gestartet, die sie benötigen (z. B. über `messageBoxScreen::show_confirmation()` oder `inputScreen::show_numeric_input()`), als modale Overlays.

### `ComponentType` Enum

Ebenfalls in `esp3d_screen_type.h` definiert. Wird von `UIManager` als Teil des Schlüssels der Komponenten-Registry verwendet (`screenType_componentType`):

| Enumerator | LVGL-Komponente |
|---|---|
| `generic_screen` | `GenericScreen`-Basis |
| `circular_menu_screen` | `CircularMenuScreen` |
| `virtual_buttons` | `VirtualButtonsComponent` |
| `circular_menu` | `CircularMenuComponent` |
| `list_menu` | `ListMenuComponent` |
| `list_menu_screen` | `ListMenuScreen` |
| `connection_status` | `ConnectionStatusComponent` |
| `firmware_status` | `FirmwareStatusComponent` |
| `message_box` | Message-Box-Widget |
| `panel` | `PanelComponent` |

### Debug-String-Tabellen

Wenn `ESP3D_LOG` aktiviert ist, definiert der Header außerdem zwei String-Arrays und zwei Hilfsmakros:

```cpp
#define SCREEN_STR(index)    screen_type_names[static_cast<uint8_t>(index)]
#define COMPONENT_STR(index) component_type_names[static_cast<uint8_t>(index)]
```

Diese werden von `createScreen()` verwendet, um bei jedem Übergang eine für Menschen lesbare Log-Zeile auszugeben:

```
esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type));
```

---

## Öffentliche API

### `createScreen(ESP3DScreenType screen_type)`

```cpp
// main/display/cnc/grbl/screens/esp3d_screen_type.h
void createScreen(ESP3DScreenType screen_type);
```

**Thread-/LVGL-Sicherheit:** Muss ausschließlich aus dem LVGL-Task (Core 1) aufgerufen werden. Alle Bildschirmübergänge verwenden Timer-Callbacks (`lv_timer_*`), um Zerstörung und Erzeugung aus den Event-Handlern heraus zu verlagern; `createScreen` selbst ist der letzte Schritt dieser verzögerten Sequenz.

**Fehlerbehandlung:** Ein unbekannter Wert für `screen_type` protokolliert einen Fehler mit `esp3d_log_e` und greift auf `mainScreen::create()` zurück, wodurch ein leerer Bildschirm vermieden wird.

---

## Routing von Bildschirm zu Namespace

```mermaid
flowchart TD
    IN["createScreen(ESP3DScreenType)"]

    IN --> SPLASH["splash\n→ splashScreen::create()"]
    IN --> MAIN["main\n→ mainScreen::create()"]
    IN --> STATUS["status\n→ statusScreen::create()"]
    IN --> GCSTATE["gc_state\n→ gcStateScreen::create()"]
    IN --> JOG["jog\n→ jogScreen::create()"]
    IN --> FILES["files\n→ filesScreen::create()"]
    IN --> MACROS["macros\n→ macrosScreen::create()"]
    IN --> PROBE["probe\n→ probeScreen::create()"]
    IN --> CHANGE["change_tool\n→ changeToolScreen::create()"]
    IN --> SETTINGS["settings\n→ settingsScreen::create()"]
    IN --> SLIST["settings_list\n→ settingsListScreen::create()"]
    IN --> INFO["information\n→ informationScreen::create()"]
    IN --> LANG["languages\n→ languagesScreen::create()"]
    IN --> BAUD["baudrate\n→ baudrateScreen::create()"]
    IN --> POLL["polling\n→ pollingScreen::create()"]
    IN --> CONN["connection_status\n→ connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]

    IN -->|"#if BT_SERIAL or BT_BLE"| BTSC["scan_bt\n→ scanBTScreen::create()"]
    IN -->|"#if WIFI_FEATURE"| WIFI["wifi_scan\n→ wifiScanScreen::create()"]
    IN -->|"#if IP_CNC_CLIENT"| SRVSCAN["server_scan\n→ serverScanScreen::create()"]
    IN -->|"#if BT or WIFI or UART_EXT"| OUT["output_selection\n→ outputSelectionScreen::create()"]
    IN -->|"#if BRIGHTNESS_CONTROL"| TOUT["screen_timeout\n→ screenTimeoutScreen::create()"]
    IN -->|"#if UPDATE_FEATURE"| UPD["update\n→ updateScreen::create()"]

    IN -->|"Standard / unbekannt"| FALLBACK["⚠ esp3d_log_e + mainScreen::create()"]
```

---

## Abhängigkeiten der Komponenten

```mermaid
graph LR
    Router["esp3d_screen_type.cpp\ngrbl_module_screen_router"]

    subgraph "Gemeinsame CNC-Ansichten"
        S1["mainScreen"]
        S2["statusScreen"]
        S3["jogScreen"]
        S4["settingsScreen\nsettingsListScreen"]
        S5["firmwareStatusScreen"]
        S6["macrosScreen"]
        S7["informationScreen"]
    end

    subgraph "grbl-spezifische Ansichten"
        G1["filesScreen\ngrbl_module_files"]
        G2["changeToolScreen\ngrbl_module_change_tool"]
        G3["probeScreen\ngrbl_module_probe"]
    end

    subgraph "Gemeinsame Ansichten"
        C1["splashScreen"]
        C2["languagesScreen"]
        C3["baudrateScreen"]
        C4["pollingScreen"]
        C5["connectionStatusScreen"]
        C6["wifiScanScreen"]
        C7["scanBTScreen"]
        C8["serverScanScreen"]
        C9["outputSelectionScreen"]
        C10["screenTimeoutScreen"]
        C11["updateScreen"]
    end

    subgraph "Infrastructure"
        I1["esp3d_log"]
        I2["UIManager"]
        I3["GenericScreen"]
    end

    Router --> S1 & S2 & S3 & S4 & S5 & S6 & S7
    Router --> G1 & G2 & G3
    Router --> C1 & C2 & C3 & C4 & C5 & C6 & C7 & C8 & C9 & C10 & C11
    Router --> I1
    G1 & G2 & G3 & C5 --> I2
    S1 & S2 & S3 & S4 --> I3
```

---

## Funktionsabschaltung zur Compile-Zeit

Mehrere Bildschirmtypen werden vollständig aus der Binärdatei ausgeschlossen, wenn die Funktion, auf der sie beruhen, deaktiviert ist. Dieselben `#if`-Bedingungen finden sich sowohl im Enum (in der Headerdatei) als auch im `switch` (in der Implementierung), sodass der Compiler niemals einen nicht auflösbaren Enumerator oder ein fehlendes `namespace::create`-Symbol sieht.

```mermaid
graph LR
    BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"]
    WIFI["ESP3D_WIFI_FEATURE"]
    IP["ESP3D_IP_CNC_CLIENT_FEATURE"]
    BRT["ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    UPD["ESP3D_UPDATE_FEATURE"]
    UART["ESP3D_UART_EXT_FEATURE"]

    BT -->|"aktiviert"| SBT["scan_bt"]
    WIFI -->|"aktiviert"| SWIFI["wifi_scan"]
    IP -->|"aktiviert"| SIP["server_scan"]
    BRT -->|"aktiviert"| SBRT["screen_timeout"]
    UPD -->|"aktiviert"| SUPD["update"]
    BT & WIFI & UART -->|"aktiviert eine beliebige"| SOUT["output_selection"]
```

Funktionsflags werden in `CMakeLists.txt` als `OPTION()` deklariert und von `cmake/features.cmake` in Präprozessor-Definitionen umgewandelt. Bedingungen für den gegenseitigen Ausschluss (z. B. Bluetooth und WiFi können nicht beide aktiv sein) werden von `cmake/sanity_check.cmake` überprüft. Siehe [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) für die vollständige Kompatibilitätsmatrix.

---

## Ablauf der Bildschirmübergänge

Die gesamte Navigation folgt dem zeitbasierten, verzögerten Muster, das vom LVGL-Ein-Thread-Modell (Core 1) verlangt wird. `createScreen` ist immer der Schritt für das *Ziel* — er zerstört den vorherigen Bildschirm niemals direkt.

```mermaid
sequenceDiagram
    participant User as Benutzer-/System-Ereignis
    participant CB as Event-Callback<br/>(LVGL-Task, Core 1)
    participant TTmr as transition_timer_cb<br/>(lv_timer, nächster Tick)
    participant CTmr as cleanup_timer_cb<br/>(lv_timer, späterer Tick)
    participant Router as createScreen()
    participant NS as namespace::create()
    participant UI as UIManager

    User->>CB: Touch / Encoder / Wertaktualisierung
    CB->>TTmr: lv_timer_create(transition_timer_cb)
    Note over CB: Gibt sofort zurück - keine LVGL-Objekte werden geändert
    TTmr->>Router: createScreen(next_type)
    Router->>NS: namespace::create()
    NS->>UI: registerScreen(type, lv_obj)
    NS->>UI: registerComponent(type, comp_type, ptr)
    UI-->>NS: ok
    NS-->>Router: (neue Ansicht aktiv)
    Router-->>TTmr: (gibt zurück)
    TTmr->>CTmr: cleanup_timer_cb einplanen
    CTmr->>UI: unregisterScreen / unregisterComponent
    UI-->>CTmr: Vorherige Bildschirmobjekte zerstört
```

> **LVGL-Einschränkung (kritisch):** LVGL-Objekte dürfen niemals innerhalb des Event-Callbacks erstellt oder zerstört werden, der den Übergang ausgelöst hat. Das Zwei-Timer-Muster (Übergang und anschließend Aufräumen) stellt sicher, dass beide Vorgänge in getrennten LVGL-Ticks stattfinden, sicher außerhalb des Event-Stacks. Ein Verstoß führt zu Abstürzen durch use-after-free. Siehe [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) für die maßgebliche Referenz.

---

## Sonderfall `connection_status`

Der Fall `connection_status` ist der einzige, der eine Konfigurationsstruktur an `create()` übergibt. Der Router codiert `cfg.return_screen = ESP3DScreenType::settings` fest, was bedeutet, dass die Schaltfläche „Back“ in der Ansicht für den Verbindungsstatus immer zur Ansicht „Einstellungen“ zurückkehrt. Aufrufer, die ein anderes Rückkehrziel benötigen, müssen `connectionStatusScreen::create(cfg)` direkt aufrufen, anstatt über den Router zu gehen.

```cpp
case ESP3DScreenType::connection_status:
{
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

Die Struktur `ConnectionStatusScreenConfig` (definiert in `main/display/screens/connection_status_screen.h`) enthält das Feld `return_screen` (Standard `ESP3DScreenType::main`) und seit a14 `open_server_scan_when_connected` (Standard `false`, wird von der WiFi-Scan-Ansicht gesetzt, siehe [connection_status_screen.md](connection_status_screen.md)).

---

## Vergleich der grbl- und grblHAL-Router

Beide Firmware-Ziele verfügen über eine strukturell identische Router-Datei. Der einzige wesentliche Unterschied liegt in der `filesScreen`-Implementierung, die eingebunden wird:

| Aspekt | grbl | grblHAL |
|---|---|---|
| Dateipfad | `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| Enum / Header | `main/display/cnc/grbl/screens/esp3d_screen_type.h` | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| `filesScreen` | Natives SD-Scannen über `file_scan_task` + `scan_check_timer_cb` | Push-basierte Aktualisierungen über `onFileEntryUpdate` + `watchdog_timer_cb` |
| Alle anderen Ansichten | Identisches Routing und Implementierung | Identisches Routing und Implementierung |

Die beiden `switch`-Blöcke sind identisch. Die Zielauswahl erfolgt zur Build-Zeit über `CMakeLists.txt`; pro Build wird nur ein Firmware-Ziel kompiliert.

---

## Verwandte Dokumentation

| Thema | Referenz |
|---|---|
| Übersicht zur Architektur der Ansichten | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Muster für sichere Ansichtsübergänge | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| grbl-Dateien-Ansicht | [grbl_module_files.md](grbl_module_files.md) |
| grbl-Sonden-Ansicht | [grbl_module_probe.md](grbl_module_probe.md) |
| grbl-Werkzeugwechsel-Ansicht | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Komponente für den Verbindungsstatus von grbl | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Gemeinsame CNC-Ansichten (Status, Jog, Makros, …) | [cnc_shared.md](cnc_shared.md) |
| Gemeinsame Ansichten (Splash, Scan, Auswahlfelder für Einstellungen) | [common_screens.md](common_screens.md) |
| UIManager, Design- und Stilsystem | [ui_core.md](ui_core.md) |
| Kompatibilitätsmatrix der Feature-Flags | [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| UX-Flüsse Ansicht für Ansicht | [`docs/ux_flows/`](ux_flows/) |
