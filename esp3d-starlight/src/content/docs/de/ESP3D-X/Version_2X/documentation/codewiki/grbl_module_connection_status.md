---
title: "grbl_module_connection_status"
---

# grbl_module_connection_status

## Einführung

`grbl_module_connection_status` ist das firmware-spezifische **Anzeigeelement für den Verbindungsstatus** von grbl. Es handelt sich um eine kompakte, anklickbare LVGL-Komponente, die in der oberen rechten Ecke der CNC-Bildschirme angezeigt wird. Das Element spiegelt den Live-Verbindungsstatus zwischen dem CNC-Handbediengerät und einem grbl-CNC-Controller wider, indem es zwei unabhängige Statussignale (Transportschicht + Server-/Anwendungsschicht) in einem einzigen Symbol zusammenfasst, und öffnet die vollständige [connection_status_screen](connection_status_screen.md), wenn der Benutzer darauf tippt.

**Quelldatei:** `main/display/cnc/grbl/components/connection_status.h`

---

## Architekturübersicht

Die Komponente liegt an der Schnittstelle zwischen der UI-Schicht und dem reaktiven Wertesystem. Sie besitzt eigene LVGL-Objekte, registriert sich direkt bei `ESP3DValues` für Live-Aktualisierungen und delegiert die detaillierte Verbindungsverwaltung an eine eigene Vollbild-Ansicht.

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Ansichten)"]
        CSS[ConnectionStatusComponent\ngrbl/components/connection_status.h]
        CFG[ConnectionStatusConfig]
    end

    subgraph host_screens["Host-Ansichten (grbl)"]
        JS[jog_screen]
        SS[status_screen]
        PS[probe_screen]
        CTS[change_tool_screen]
        FS[files_screen]
    end

    subgraph common_screens["Gemeinsame Ansichten"]
        CSScreen[connection_status_screen\ncommon/screens/]
    end

    subgraph values["Core - ESP3DValues"]
        CV[connection_status\nESP3DValuesIndex]
        SV[server_status\nESP3DValuesIndex]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    host_screens -->|"bettet ein (parent lv_obj_t*)"| CSS
    CSS -->|registriert| CV
    CSS -->|registriert| SV
    CSS -->|Klick → Timer → createScreen| SR
    SR -->|erstellt| CSScreen
    CFG -->|"konfiguriert"| CSS
    CSScreen -->|liest dieselben Werte| CV
    CSScreen -->|liest dieselben Werte| SV
```

---

## Diagramm der Komponentenbeziehung

```mermaid
classDiagram
    class ConnectionStatusConfig {
        +lv_align_t align = LV_ALIGN_TOP_RIGHT
        +int32_t x_offset = 0
        +int32_t y_offset = 0
        +ESP3DScreenType return_screen = main
        +void (*prepare_parent_screen_destruction)()
    }

    class ConnectionStatusComponent {
        +ConnectionStatusComponent(parent, host_screen, config, angle)
        +~ConnectionStatusComponent()
        +updateOrientation(angle) void
        +updatePosition(align, x, y) void
        +updateConfig(config) void
        +prepareForDestruction() void
        +isValid() bool
        +get_x_position(use_orientation) int32_t$
        +get_y_position(use_orientation) int32_t$
        +get_alignment(use_orientation) lv_align_t$
        +getHostScreen() ESP3DScreenType$
        -img_ lv_obj_t*
        -spinner_ lv_obj_t*
        -click_container_ lv_obj_t*
        -press_circle_ lv_obj_t*
        -is_valid_ bool
        -is_connection_ok_ bool
        -orientation_ int32_t
        -config_ ConnectionStatusConfig
        -_transport_status_ char
        -_server_status_ char
        -compute_display_state() uint8_t
        -update_connection_status(state) void
        -on_status_update(idx, value, action) bool
        -static_on_status_update(idx, value, action) bool$
        -on_click_event(e) void$
        -open_status_screen_cb(timer) void$
        -host_screen_static_ ESP3DScreenType$
        -screen_timer_ lv_timer_t*$
        -pending_config_ ConnectionStatusConfig$
    }

    class ESP3DValues {
        +subscribe(index, callback) bool
        +unsubscribe(index, callback) bool
        +get_value(index) const char*
    }

    ConnectionStatusConfig "1" --> "1" ConnectionStatusComponent : konfiguriert
    ConnectionStatusComponent --> ESP3DValues : abonniert\nconnection_status\nserver_status
```

---

## Referenz zum Verbindungsstatus

Die Komponente verfolgt zwei unabhängige Statuszeichen, die jeweils über `ESP3DValues` übermittelt werden:

| `ESP3DValuesIndex`   | Zeichen | Bedeutung                                     |
|----------------------|---------|-----------------------------------------------|
| `connection_status`  | `U`     | Unbekannt / wird initialisiert                |
| `connection_status`  | `T`     | Transport verbindet (WiFi-Assoc, BT-Pairing…) |
| `connection_status`  | `C`     | Transport verbunden                           |
| `connection_status`  | `?`     | Transport getrennt / nicht konfiguriert       |
| `connection_status`  | `.`     | Funk aus                                      |
| `server_status`      | `T`     | Handshake zwischen Server/Anwendung läuft     |
| `server_status`      | `C`     | Server verbunden — volle CNC-Steuerung        |
| `server_status`      | `A`     | Authentifizierung fehlgeschlagen              |
| `server_status`      | `?`     | Server getrennt                               |

Die private Methode `compute_display_state()` fasst beide Zeichen zu einem einzigen `uint8_t`-Symbol-Selektor zusammen, der an `update_connection_status()` übergeben wird. Der angezeigte Zustand folgt einer **Priorität im ungünstigsten Fall**: Jede Bedingung, die nicht `C` entspricht, führt in einer der beiden Ebenen den Indikator in einen eingeschränkten Zustand. Erst wenn **beide**, Transport und Server, `C` sind, zeigt die Komponente ein vollständig verbundenes Symbol an.

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Unknown : init (_transport='?', _server='?')
    Unknown --> Connecting : Transport oder Server = 'T'
    Connecting --> Connected : beide = 'C'
    Connecting --> Disconnected : Timeout / Fehler
    Connected --> Disconnected : Transport oder Server ≠ 'C'
    Disconnected --> Connecting : Wiederverbindungsversuch
    Connected --> AuthFailed : Server = 'A'
    AuthFailed --> Connecting : Erneut versuchen
```

**Visuelles Feedback während `Connecting` (`T`):** Das LVGL-Objekt `spinner_` wird eingeblendet; in allen anderen Zuständen ist es ausgeblendet.

---

## LVGL-Objekthierarchie

```mermaid
graph TD
    P["parent lv_obj_t*\n(Container für den Bildschirm)"]
    CC["click_container_\n(transparenter, klickbarer Bereich)"]
    IMG["img_\n(Statussymbol - variiert je nach Zustand)"]
    SP["spinner_\n(animierter Bogen - sichtbar bei 'T')"]
    PC["press_circle_\n(visueller Ripple-Effekt beim Drücken)"]

    P --> CC
    CC --> IMG
    CC --> SP
    CC --> PC
```

- `click_container_` ist an den Symbolbereich angepasst und empfängt `LV_EVENT_CLICKED` → wird an `on_click_event` weitergeleitet.
- `img_` zeigt das zusammengesetzte Zustands-Symbol (connected / disconnected / auth-failed / radio-off).
- `spinner_` ersetzt das Symbol während des Zustands `T` (connecting) durch einen animierten Bogen.
- `press_circle_` liefert ein Druckfeedback im haptischen Stil.

---

## Datenfluss

```mermaid
sequenceDiagram
    participant FW as Firmware / Transportschicht
    participant EV as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant User as Benutzer

    FW->>EV: set_value(connection_status, "T")
    EV->>CSC: static_on_status_update(connection_status, "T")
    CSC->>CSC: on_status_update() → _transport_status_='T'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ spinner_ anzeigen, img_ ausblenden

    FW->>EV: set_value(server_status, "C")
    EV->>CSC: static_on_status_update(server_status, "C")
    CSC->>CSC: on_status_update() → _server_status_='C'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ img_ anzeigen (Symbol für verbunden), spinner_ ausblenden

    User->>LVGL: Symbol antippen
    LVGL->>CSC: on_click_event(e)
    CSC->>LVGL: lv_timer_create(open_status_screen_cb)
    LVGL->>CSC: open_status_screen_cb(timer)
    CSC->>CSC: prepareForDestruction() auf dem Host-Bildschirm
    CSC->>LVGL: createScreen(connection_status)
```

**Hinweis zur Thread-Sicherheit:** `static_on_status_update` wird aus `ESP3DValues::handle()` aufgerufen, das im LVGL-Task (Core 1) läuft. Alle weiteren LVGL-Aufrufe innerhalb des Callbacks sind daher ohne zusätzliche Sperren sicher. Der timerbasierte Bildschirmwechsel (`open_status_screen_cb`) verschiebt die Erstellung des Bildschirms in den nächsten LVGL-Tick — das entspricht dem sicheren Muster für Bildschirmwechsel, das in [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) vorgeschrieben ist.

---

## Lebenszyklus der Registrierung

```mermaid
flowchart TD
    A["ConnectionStatusComponent()\nKonstruktor"] --> B["esp3dXValues.subscribe\n(connection_status, static_on_status_update)"]
    B --> C["esp3dXValues.subscribe\n(server_status, static_on_status_update)"]
    C --> D["Widget live – Aktualisierungen werden an Ort und Stelle gerendert"]
    D --> E{"Benutzer tippt ODER\nBildschirm wird geschlossen"}
    E -- "tippt" --> F["on_click_event()\n→ lv_timer_create(open_status_screen_cb)"]
    F --> G["prepareForDestruction()\nbeim Callback des Host-Bildschirms"]
    G --> H["open_status_screen_cb()\n→ createScreen(connection_status)"]
    E -- "Bildschirm wird zerstört" --> I["prepareForDestruction()\n→ is_prepared_for_destruction_=true"]
    I --> J["~ConnectionStatusComponent()\n→ esp3dXValues.unsubscribe × 2"]
```

Der statische Callback (`static_on_status_update`) delegiert an die Instanzmethode `on_status_update` über den statischen Pointer `host_screen_static_`. Da `static_on_status_update` als Registrierungs-Callback registriert ist, bleibt er auch nach Übergängen zu einem Zwischenbildschirm gültig — die Prüfung `is_prepared_for_destruction_` verhindert, dass auf einem zerstörten Widget reagiert wird.

---

## Referenz der öffentlichen API

### `ConnectionStatusConfig`

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL anchor point
    int32_t    x_offset = 0;                         // Horizontal offset from anchor
    int32_t    y_offset = 0;                         // Vertical offset from anchor
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Screen to return to from detail view
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Called before navigating away
};
```

| Feld | Standard | Zweck |
|-------|---------|---------|
| `align` | `LV_ALIGN_TOP_RIGHT` | LVGL-Alignments-Anker für die Komponente |
| `x_offset` | `0` | Horizontaler Pixelversatz vom Anker |
| `y_offset` | `0` | Vertikaler Pixelversatz vom Anker |
| `return_screen` | `ESP3DScreenType::main` | Ziel nach dem Schließen von `connection_status_screen` |
| `prepare_parent_screen_destruction` | `nullptr` | Optionale Hook-Funktion, die aufgerufen wird, bevor der Host-Bildschirm bei der Navigation abgebaut wird |

### `ConnectionStatusComponent`

#### Konstruktor

```cpp
ConnectionStatusComponent(lv_obj_t *parent,
                          ESP3DScreenType host_screen,
                          const ConnectionStatusConfig& config,
                          int32_t angle = 0);
```

| Parameter | Beschreibung |
|-----------|-------------|
| `parent` | LVGL-Objekt, zu dem das Widget als übergeordnetes Objekt hinzugefügt wird (typischerweise `screen_instance_->getContainer()`) |
| `host_screen` | Identifiziert den aufrufenden Bildschirm; wird in `host_screen_static_` für Screen-Router-Callbacks gespeichert |
| `config` | Konfiguration für Positionierung und Navigation |
| `angle` | Anfänglicher Ausrichtungswinkel (0°, 90°, 180°, 270°) aus `ui_manager.getOrientationAngle()` |

#### Instanzmethoden

| Methode | Beschreibung |
|--------|-------------|
| `updateOrientation(angle)` | Positioniert das Widget für eine neue Displayrotation neu |
| `updatePosition(align, x, y)` | Verschiebt das Widget zu einem neuen LVGL-Anker/Offset, ohne Objekte neu zu erstellen |
| `updateConfig(config)` | Ersetzt die gespeicherte Konfiguration (wirkt sich auf die nächste Klick-Navigation aus) |
| `prepareForDestruction()` | Legt die Löschsicherung fest; muss aufgerufen werden, bevor die LVGL-Objekte des Host-Bildschirms gelöscht werden |
| `isValid()` | Gibt `true` zurück, wenn die Komponente erfolgreich konstruiert wurde |

#### Statische Hilfsfunktionen

| Methode | Beschreibung |
|--------|-------------|
| `get_x_position(use_orientation)` | Gibt den kanonischen x-Offset, angepasst an die Ausrichtung, zurück |
| `get_y_position(use_orientation)` | Gibt den kanonischen y-Offset, angepasst an die Ausrichtung, zurück |
| `get_alignment(use_orientation)` | Gibt das kanonische LVGL-Alignment für die Ausrichtung zurück |
| `getHostScreen()` | Gibt den `ESP3DScreenType` des aktuell aktiven Host-Bildschirms zurück |

---

## Integrationsmuster

Host-Ansichten im grbl-Modul binden diese Komponente als Member ein. Das typische Verwendungsmuster ist:

```cpp
// In screen creation (e.g., jog_screen, status_screen, probe_screen)
ConnectionStatusConfig css_cfg;
css_cfg.align         = ConnectionStatusComponent::get_alignment();
css_cfg.x_offset      = ConnectionStatusComponent::get_x_position();
css_cfg.y_offset      = ConnectionStatusComponent::get_y_position();
css_cfg.return_screen = ESP3DScreenType::jog;           // this screen
css_cfg.prepare_parent_screen_destruction = prepareForDestruction;  // host screen cleanup

connection_status_ = new ConnectionStatusComponent(
    container,
    ESP3DScreenType::jog,
    css_cfg,
    ui_manager.getOrientationAngle()
);

// In screen destruction
if (connection_status_) {
    connection_status_->prepareForDestruction();
    delete connection_status_;
    connection_status_ = nullptr;
}
```

Das Widget ist in den folgenden grbl-Ansichten eingebunden:

| Ansicht | Auswirkung des Verbindungsstatus auf diese Ansicht |
|--------|-------------------------------------------|
| `jog_screen` | `systemSetLockState` wird umgeschaltet; Achsenanzeige bei der Wiederverbindung um 1 s verzögert |
| `status_screen` | `systemSetLockState` wird umgeschaltet; Zustand des Aktionsbereichs wird aktualisiert |
| `probe_screen` | `systemSetLockState` wird umgeschaltet; Aktualisierung der Achsenanzahl wird ausgelöst |
| `change_tool_screen` | Nur Logausgabe (keine Sperrwirkung) |
| `files_screen` | Wird für die Freigabe des Jobstarts verwendet |
| `main_screen` | Sichtbarkeit und Zustand der Sperr-Taste werden von `server_status` gesteuert |

---

## Ansichtennavigation bei Klick

Wenn der Benutzer auf die Anzeige tippt, führt die Komponente aus:

1. Gibt einen Auswahlton (`ESP3D_SELECTION_BEEP`) aus.
2. Erstellt einen einmaligen `lv_timer_t` (`screen_timer_`), um den Übergang auf den nächsten LVGL-Tick zu verschieben.
3. Ruft in `open_status_screen_cb` `prepare_parent_screen_destruction` auf (falls gesetzt) und ruft anschließend `createScreen(ESP3DScreenType::connection_status)` auf.
4. Der grbl-Ansichten-Router (`esp3d_screen_type.cpp::createScreen`) instanziiert `connectionStatusScreen` mit `return_screen = ESP3DScreenType::settings`.

```mermaid
flowchart LR
    AnyGrblScreen["Beliebiger grbl-CNC-Bildschirm\n(Jog / Status / Sonde / …)"] -->|"Tipp-Indikator"| DetailScreen["connection_status_screen\n(Transport + Server-Details)"]
    DetailScreen -->|"Back-Schaltfläche"| SettingsScreen["settings_screen\n(grbl-Router-Standard)"]
```

> **Hinweis:** `return_screen` in `ConnectionStatusScreenConfig` wird durch den grbl-Bildschirm-Router auf `ESP3DScreenType::settings` gesetzt und überschreibt damit jeden Wert, der für `return_screen` in der `ConnectionStatusConfig` des Hosts festgelegt wurde. Dies ist für die Router von grbl, grblHAL und FluidNC konsistent.

---

## Berücksichtigung der Ausrichtung

Die Komponente passt ihre Position für alle vier Bildschirm-Drehungen an. Die drei statischen Helfer (`get_alignment`, `get_x_position`, `get_y_position`) fragen intern `ui_manager.getOrientationAngle()` ab, wenn `use_orientation = true` ist (Standard), sodass Aufrufer sie direkt bei der Bildschirm-Erstellung verwenden können, ohne den Winkel separat zu speichern. Das Übergeben von `false` gibt den kanonischen Wert ohne Drehung zurück (nützlich für das Zurücksetzen auf die Standardwerte).

---

## Änderungen in a14

- **Keine Ausnahmen aus dem Konstruktor.** Aufrufer verwenden `new (std::nothrow)` und prüfen `isValid()`; eine Ausnahme würde bei `std::terminate` landen. Bei einem Fehler kehrt der Konstruktor frühzeitig zurück und macht rückgängig, was er bereits getan hat (Registrierung der Komponente in `ui_manager`, Wert-Registrierungen), und `is_valid_` wird erst gesetzt, wenn die Konstruktion vollständig erfolgreich war. Der Destruktor überspringt `prepareForDestruction()` dann für eine teilweise konstruierte Komponente.
- **`updateThemeColor()`** wendet alle designabhängigen Farben erneut an: den Rahmen des Druckkreises (`ESP3D_ACCENT_SELECT_COLOR`), den Bogen des Spinners (`ESP3D_ACCENT_ACTIVE_COLOR`) und die Zustandsumfärbung, die aus den gecachten Transport-/Server-Zeichen neu berechnet wird (`compute_display_state()`). Die Einstellungsansicht ruft sie bei einer Live-Vorschau des Designs auf und wenn ein Design angewendet wird.
- Die Radioschichten schreiben `connection_status` / `server_status` nur, wenn das Funkmodul die CNC-Verbindung ist (`ESP3DNetwork::radioIsCncLink()`, siehe [network.md](network.md)); bei einer seriellen CNC-Verbindung und WiFi für den Fernzugriff folgt das Symbol daher nur dem CNC-Transport.

---

## Entsprechende Module

Diese Komponente hat strukturell **identische** Gegenstücke für die anderen unterstützten Firmware-Ziele. Schnittstelle, Lebenszyklus und Zustandsmaschine sind bei allen drei gleich:

| Modul | Datei | Firmware |
|--------|------|----------|
| `grbl_module_connection_status` *(dieses Modul)* | `main/display/cnc/grbl/components/connection_status.h` | grbl |
| `fluidnc_module_connection_status` | `main/display/cnc/fluidnc/components/connection_status.h` | FluidNC |
| grblHAL (eingebettet in `grblhal_module`) | `main/display/cnc/grblhal/components/connection_status.h` | grblHAL |

Firmware-spezifische Unterschiede, falls vorhanden, sind auf die `.cpp`-Implementierungsdatei beschränkt (nicht auf die Header-Datei), insbesondere in `compute_display_state()` und dabei, wie `update_connection_status()` Zustände auf Symbole abbildet.

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|------------|------|
| `lvgl` | LVGL-UI-Rendering und Ereignissystem |
| [ESP3DValues](values.md) | Observable-Wertsystem — liefert `connection_status`- und `server_status`-Aktualisierungen |
| `screens/esp3d_screen_type.h` | `ESP3DScreenType`-Enum für Navigationsziele |
| [connection_status_screen](connection_status_screen.md) | Detailansicht über den ganzen Bildschirm, die bei einem Tippen geöffnet wird |
| [UIManager](ui_core.md) | Ausrichtungswinkel, Stil-Anwendung, Bildschirm-Registrierung |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — erzeugt eine Instanz von `connection_status_screen` |

---

## Wichtige Einschränkungen

- **Nur im LVGL-Thread.** Alle Methoden müssen aus der LVGL-Aufgabe (Core 1) aufgerufen werden. Der Registrierungs-Callback `static_on_status_update` läuft über `ESP3DValues::handle()` bereits garantiert auf Core 1.
- **Kein Blockieren.** Bildschirmübergänge verwenden `lv_timer_create` — `createScreen` niemals direkt innerhalb eines Event-Callbacks aufrufen.
- **`prepareForDestruction()` ist verpflichtend**, bevor die Komponente gelöscht wird oder bevor die LVGL-Objekte des übergeordneten Bildschirms freigegeben werden, um zu verhindern, dass der Registrierungs-Callback auf nicht mehr gültige Zeiger zugreift.
- **Statische Member sind global pro Firmware-Ziel.** Da `host_screen_static_`, `screen_timer_` und `pending_config_` `static` sind, darf pro Firmware-Modul zu einem Zeitpunkt nur eine Instanz von `ConnectionStatusComponent` aktiv sein. Dies wird durch die Bildschirmarchitektur erzwungen — jedes Firmware-Modul hat zu jedem Zeitpunkt genau einen aktiven Bildschirm.
