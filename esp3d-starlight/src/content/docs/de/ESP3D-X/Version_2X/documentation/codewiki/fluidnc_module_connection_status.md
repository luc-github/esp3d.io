---
title: "FluidNC-Modul — Komponente Connection Status"
---

# FluidNC-Modul — Komponente Connection Status

## Einführung

Das Modul `fluidnc_module_connection_status` definiert ein kompaktes, **klickbares LVGL-UI-Widget**, das durchgehend den aktuellen Verbindungsstatus zwischen dem CNC-Handbediengerät und der FluidNC-CNC-Steuerung widerspiegelt. Es zeigt ein Symbol (oder einen animierten Spinner) in einer Ecke eines beliebigen Host-Bildschirms an und navigiert zu [`connection_status_screen`](connection_status_screen.md), wenn der Benutzer darauf tippt.

**Quelldatei:** `main/display/cnc/fluidnc/components/connection_status.h`

> **Verwandte Komponenten:** Für die anderen unterstützten CNC-Firmwares existieren strukturell identische Varianten:
> - Grbl — `main/display/cnc/grbl/components/connection_status.h`
> - GrblHAL — `main/display/cnc/grblhal/components/connection_status.h`
>
> Alle drei teilen dieselbe öffentliche API und dasselbe Verhalten; nur die firmwareabhängige Statusanalyse unterscheidet sich in ihren `.cpp`-Implementierungen.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph FluidNC_Module["fluidnc_module (FluidNC-spezifische Weboberfläche)"]
        CSC["ConnectionStatusComponent\n(connection_status.h)"]
        CTC["change_tool_screen.cpp"]
        FS["files_screen.cpp"]
        PS["probe_screen.cpp"]
    end

    subgraph CommonScreens["Gemeinsame Ansichten"]
        CSS["connection_status_screen\n(connection_status_screen.h/.cpp)"]
    end

    subgraph CorePlatform["Kernplattform"]
        V["ESP3DValues\n(esp3d_values.h)"]
        ST["ESP3DScreenType\n(esp3d_screen_type.h)"]
    end

    subgraph LVGL["LVGL (Core 1 - UI-Thread)"]
        LObj["lv_obj_t-Objekte\n(img, spinner, click_container,\npress_circle)"]
        LTimer["lv_timer_t\n(Timer für den Ansichtswechsel)"]
    end

    CSC -->|"registriert für Transport- & Serverstatus"| V
    V -->|"Callback: static_on_status_update"| CSC
    CSC -->|"wird bei Klick erzeugt"| LTimer
    LTimer -->|"open_status_screen_cb"| CSS
    CSC -->|"erzeugt / verwaltet"| LObj
    CSS -.->|"return_screen"| ST
    CTC & FS & PS -->|"einbetten"| CSC
```

Die Komponente ist ein **eingebettetes Sub-Widget** — Host-Ansichten (change_tool, files, probe) instanziieren sie direkt und übergeben ihre eigene `lv_obj_t*` als Elternelement. Es ist keine vollständige Ansicht; sie liegt über der Ansicht, die gerade den Fokus hat.

---

## Komponententypen

### `ConnectionStatusConfig`

Eine reine Datenstruktur für die Konfiguration, die der Komponente bei der Konstruktion übergeben wird (und zur Laufzeit über `updateConfig()` aktualisiert werden kann).

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL alignment anchor
    int32_t    x_offset = 0;                         // Pixel offset from anchor (X)
    int32_t    y_offset = 0;                         // Pixel offset from anchor (Y)
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Where to go after connection_status_screen closes
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Optional teardown hook
};
```

| Feld | Zweck |
|---|---|
| `align` | LVGL-Ausrichtungskonstante — Standard ist die obere rechte Ecke |
| `x_offset` / `y_offset` | Feineinstellung der Pixelposition relativ zum Ankerpunkt |
| `return_screen` | Die Ansicht, die wiederhergestellt wird, wenn der Benutzer die Ansicht für den Verbindungsstatus schließt |
| `prepare_parent_screen_destruction` | Callback, der aufgerufen wird, kurz bevor die Host-Ansicht bei einem Navigationsübergang zerstört wird |

---

### `ConnectionStatusComponent`

Die Widget-Klasse. Sie besitzt den LVGL-Objektbaum für die Anzeige und verwaltet den vollständigen Lebenszyklus der Registrierungen und Timer.

#### Öffentliche API

| Methode | Beschreibung |
|---|---|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Konstruktor — erstellt die LVGL-Objekte, registriert sich bei den Wert-Callbacks, setzt den anfänglichen visuellen Zustand |
| `~ConnectionStatusComponent()` | Destruktor — deregistriert die Callbacks (falls noch nicht erfolgt), löscht die LVGL-Objekte |
| `updateOrientation(angle)` | Verschiebt die Anzeige neu, wenn sich der Bildschirm dreht (0°, 90°, 180°, 270°) |
| `updatePosition(align, x, y)` | Verschiebt die Anzeige zu einem neuen Ankerpunkt, ohne sie neu zu erstellen |
| `updateConfig(config)` | Ersetzt die vollständige Konfiguration zur Laufzeit |
| `prepareForDestruction()` | Deregistriert von `ESP3DValues` und setzt ein Flag; kann innerhalb eines LVGL-Event-Callbacks aufgerufen werden |
| `isValid()` | Gibt `true` zurück, wenn die Konstruktion erfolgreich war und die Komponente einsatzbereit ist |
| `get_x_position(get_orientation)` | Statischer Helfer — gibt den richtigen X-Versatz für die aktuelle oder eine Standardausrichtung zurück |
| `get_y_position(get_orientation)` | Statischer Helfer — Y-Versatz |
| `get_alignment(get_orientation)` | Statischer Helfer — `lv_align_t` für die aktuelle Ausrichtung |
| `getHostScreen()` | Statisch — gibt zurück, welcher Ansichtstyp die Komponente derzeit besitzt |

---

## LVGL-Objekthierarchie

```mermaid
graph TD
    parent["parent lv_obj_t\n(Wurzel des Host-Bildschirms)"]
    cc["click_container_\n(lv_obj_t - transparent, Größe für Touch-Ziel)"]
    img["img_\n(lv_img - Statussymbol)"]
    spinner["spinner_\n(lv_spinner - wird im Zustand 'T' angezeigt)"]
    pc["press_circle_\n(lv_obj - visuelles Feedback bei Druck)"]

    parent --> cc
    cc --> img
    cc --> spinner
    cc --> pc
```

- **`click_container_`** — ein unsichtbarer, touchgroßer Container, der über den Callback `LV_EVENT_CLICKED` registriert ist. Eine Größe größer als die des Icons sorgt für eine komfortable Touch-Zielfläche auf kleinen Bildschirmen.
- **`img_`** — gibt das Symbolbild des Status aus der Partition `ui_resources` wieder.
- **`spinner_`** — ein animierter LVGL-Spinner, der nur sichtbar wird, wenn der Zustand **connecting** (`T`) ist.
- **`press_circle_`** — ein durchscheinender Kreis, der kurz aufblinkt, wenn der Benutzer tippt, und so haptisches Feedback liefert.

---

## Modell des Verbindungsstatus

Die Komponente überwacht **zwei unabhängige Statuszeichen** — eines für die Transportschicht, eines für den CNC-Server — und führt sie zu einem einzigen Anzeigestatus zusammen.

```mermaid
stateDiagram-v2
    [*] --> Unknown : Anfangs (beide = '?')

    Unknown --> RadioOff       : transport = '.'
    Unknown --> Connecting     : transport = 'T' oder server = 'T'
    Unknown --> AuthFailed     : server = 'A'
    Unknown --> Connected      : server = 'C'

    RadioOff --> Connecting    : transport wechselt zu 'T'
    Connecting --> Connected   : server = 'C'
    Connecting --> AuthFailed  : server = 'A'
    Connecting --> Unknown     : transport oder server wird auf '?' zurückgesetzt
    Connected --> Unknown      : server != 'C'
    Connected --> Connecting   : server = 'T'
    AuthFailed --> Connecting  : Erneuter Versuch

    Connected : C - Vollständige Steuerung\nSymbol: connected\nSpinner: ausgeblendet
    Connecting : T - Verbindung wird hergestellt\nSymbol: hidden\nSpinner: eingeblendet
    AuthFailed : A - Authentifizierung fehlgeschlagen\nSymbol: warning\nSpinner: ausgeblendet
    RadioOff : dot - Funkmodul aus\nSymbol: radio-off\nSpinner: ausgeblendet
    Unknown : ? - Keine Verbindung\nSymbol: disconnected\nSpinner: ausgeblendet
```

### Referenz der Statuszeichen

| Zeichen | Bedeutung | Anzeige |
|------|----------|--------|
| `?` | Nicht verbunden / kein Signal | Symbol für „Nicht verbunden" |
| `.` | Funk aus (WiFi/BT deaktiviert) | Symbol für „Funk aus" |
| `T` | Verbindung zu Transport oder Server wird aufgebaut | Animierter Spinner |
| `A` | Authentifizierung fehlgeschlagen | Warnsymbol |
| `C` | Verbunden — volle CNC-Steuerung | Symbol für „Verbunden" |

Die private Methode `compute_display_state()` bildet die Kombination aus `_transport_status_` und `_server_status_` auf einen einzelnen Statuscode vom Typ `uint8_t` ab, den `update_connection_status()` anschließend verwendet, um die richtige LVGL-Darstellung auszuwählen.

---

## Datenfluss — Statusaktualisierung

```mermaid
sequenceDiagram
    participant Transport as Kommunikationstransport<br/>(seriell / BLE / Socket / USB)
    participant Values as ESP3DValues
    participant Static as static_on_status_update()
    participant Instance as on_status_update() [Instanz]
    participant LVGL as LVGL-UI-Thread (Core 1)

    Transport->>Values: set_value(transport_status_index, "T")
    Values->>Static: registrierten Callback aufrufen
    Static->>Instance: delegiert an die aktuelle Instanz
    Instance->>Instance: _transport_status_\noder _server_status_ aktualisieren
    Instance->>Instance: compute_display_state()
    Instance->>LVGL: update_connection_status(state)\nimg_, spinner_, press_circle_ ein-/ausblenden
```

**Warum statische Callbacks?** `ESP3DValues::subscribe()` akzeptiert einen einfachen Funktionszeiger (`callbackFunctionPtr_t`). Nicht-statische Member-Funktionszeiger in C++ sind nicht mit einfachen Funktionszeigern kompatibel. Der statische Wrapper `static_on_status_update` hält eine Referenz auf die aktuelle Instanz über `host_screen_static_` und überbrückt damit die beiden Welten, wobei der Instanzstatus privat bleibt.

---

## Ablauf des Klick → Bildschirmübergangs

```mermaid
sequenceDiagram
    actor User
    participant CC as click_container_ (LVGL)
    participant on_click as on_click_event() [static]
    participant Timer as lv_timer (einmalig)
    participant OpenCB as open_status_screen_cb() [static]
    participant CSS as connection_status_screen::create()

    User->>CC: Tippen
    CC->>on_click: LV_EVENT_CLICKED
    on_click->>on_click: Konfiguration in pending_config_ speichern\nprepare_parent_screen_destruction aufrufen (falls gesetzt)
    on_click->>Timer: lv_timer_create(open_status_screen_cb, 0ms, 1-shot)
    Note over Timer: auf den nächsten LVGL-Tick verschoben\nsicher: vermeidet, dass Objekte innerhalb des Callbacks zerstört werden
    Timer->>OpenCB: wird im nächsten Tick ausgelöst
    OpenCB->>CSS: connection_status_screen::create(config)
    CSS-->>User: Die Ansicht für den Verbindungsstatus wird angezeigt
```

> **LVGL-Sicherheitsregel:** Bildschirmobjekte dürfen niemals *innerhalb* eines Event-Callbacks zerstört werden — dies birgt die Gefahr eines Use-after-Free innerhalb desselben LVGL-Dispatch-Zyklus. Der Einmal-Timer verschiebt den Bildschirmwechsel auf den nächsten Tick, was das etablierte sichere Muster in dieser Codebasis ist. Siehe [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) für die vollständige Begründung.

---

## Unterstützung der Ausrichtung

Das Handbediengerät kann in einer von vier Ausrichtungen montiert werden. Die Komponente unterstützt dies durch:

- **`updateOrientation(angle)`** — wird vom Host-Bildschirm aufgerufen, wenn der Encoder oder die Einstellungen den Anzeigewinkel ändern.
- **Statische Helfer** (`get_x_position`, `get_y_position`, `get_alignment`) — erlauben es Host-Bildschirmen, die korrekte Position *vor* der Konstruktion der Komponente abzufragen, sodass die initiale `ConnectionStatusConfig` bereits ausrichtungskorrekt ist.

```mermaid
flowchart LR
    OS["Ausrichtungseinstellung\n(0° / 90° / 180° / 270°)"]
    GH["get_alignment()\nget_x_position()\nget_y_position()"]
    Config["ConnectionStatusConfig\n.align / .x_offset / .y_offset"]
    CSC["ConnectionStatusComponent\nKonstruktor oder updatePosition()"]

    OS --> GH --> Config --> CSC
```

---

## Lebenszyklus

```mermaid
flowchart TD
    A([Host-Bildschirm erstellt Komponente]) --> B[Constructor\nLVGL-Objekte erstellen\nESP3DValues abonnieren]
    B --> C{isValid?}
    C -- Nein --> ERR([Komponente inaktiv\nis_valid_ = false])
    C -- Ja --> D[Aktiv\nStatus-Callbacks erhalten\nTap-Ereignisse verarbeiten]
    D --> E[prepareForDestruction\nCallbacks abmelden\nFlag setzen]
    E --> F[Destructor\nLVGL-Objekte löschen]
    F --> G([Zerstört])
```

`prepareForDestruction()` ist bewusst vom Destruktor getrennt, damit Host-Bildschirme es sicher innerhalb von LVGL-Event-Callbacks aufrufen können, bevor der C++-Destruktor ausgeführt wird. Diese zweistufige Zerlegung vermeidet veraltete Callback-Aufrufe, nachdem der enthaltene Bildschirm mit der Zerstörung begonnen hat.

---

## Statische Mitglieder — Design-Begründung

Drei Mitglieder sind in der Klasse `static`:

| Statisches Mitglied | Rolle |
|---|---|
| `host_screen_static_` | Erfasst, welches `ESP3DScreenType` die Komponente derzeit besitzt; wird vom statischen Callback verwendet, um Updates an die richtige Instanz weiterzuleiten |
| `screen_timer_` | Hält den ausstehenden Timer-Handle für den Einmal-Timer; verhindert eine doppelte Erstellung, wenn der Benutzer schnell tippt |
| `pending_config_` | Speichert die beim Klick erfasste Konfiguration, damit `open_status_screen_cb` sie lesen kann, nachdem die Instanz möglicherweise bereits zerstört wurde |

Pro Bildschirm ist zeitweise nur **eine** `ConnectionStatusComponent` aktiv, weshalb diese sicher statisch sein können.

---

## Abhängigkeiten

| Abhängigkeit | Was sie bereitstellt |
|---|---|
| `esp3d_values.h` ([ESP3DValues-Modul](values.md)) | Observierbarer Wertebus — `subscribe()` / `unsubscribe()`, liefert Transport- und Serverstatus-Updates |
| `screens/esp3d_screen_type.h` | `ESP3DScreenType`-Enum, das alle navigierbaren Bildschirme identifiziert |
| `connection_status_screen.h/.cpp` ([Gemeinsame Bildschirme](connection_status_screen.md)) | Der beim Tippen geöffnete Overlay über den gesamten Bildschirm; akzeptiert `ConnectionStatusScreenConfig` mit `return_screen` |
| LVGL (`lvgl.h`) | Widget-Toolkit — `lv_obj_t`, `lv_img`, `lv_spinner`, `lv_timer`, Event-System |

---

## Integrationsbeispiel

```cpp
// Inside a FluidNC host screen's create() function:

ConnectionStatusConfig cs_config;
cs_config.align          = ConnectionStatusComponent::get_alignment();
cs_config.x_offset       = ConnectionStatusComponent::get_x_position();
cs_config.y_offset       = ConnectionStatusComponent::get_y_position();
cs_config.return_screen  = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = myScreen::prepareForDestruction;

auto* cs_component = new ConnectionStatusComponent(
    screen_obj,                 // parent lv_obj_t*
    ESP3DScreenType::main,      // host screen identity
    cs_config,
    current_orientation_angle   // int32_t degrees
);

if (!cs_component->isValid()) {
    delete cs_component;
    // handle error
}
```

Beim Abbauen des Bildschirms:

```cpp
// Safe to call from inside an LVGL event callback:
cs_component->prepareForDestruction();
// Destructor runs when the object goes out of scope or is deleted.
```

---

## Änderungen a14

- **Keine Ausnahmen aus dem Konstruktor.** Aufrufer verwenden `new (std::nothrow)` und prüfen `isValid()`; eine Ausnahme würde bei `std::terminate` landen. Bei einem Fehler kehrt der Konstruktor frühzeitig zurück und macht rückgängig, was er bereits getan hat (Komponentenregistrierung in `ui_manager`, Wert-Registrierungen), und `is_valid_` wird erst gesetzt, wenn die Konstruktion vollständig erfolgreich war. Der Destruktor überspringt `prepareForDestruction()` dann für eine teilweise konstruierte Komponente.
- **`updateThemeColor()`** wendet jede designabhängige Farbe erneut an: den Rahmen des Presskreises (`ESP3D_ACCENT_SELECT_COLOR`), den Spinner-Bogen (`ESP3D_ACCENT_ACTIVE_COLOR`) und die Zustandsumfärbung, neu berechnet aus den gecachten Transport-/Server-Zeichen (`compute_display_state()`). Die Einstellungsansicht ruft es bei einer Live-Vorschau des Designs auf und wenn ein Design angewendet wird.
- Die Radio-Schichten schreiben `connection_status` / `server_status` nur, wenn das Radio der CNC-Link ist (`ESP3DNetwork::radioIsCncLink()`, siehe [network.md](network.md)), sodass bei einem seriellen CNC-Link und WiFi für den Fernzugriff das Symbol nur dem CNC-Transport folgt.

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [`connection_status_screen.md`](connection_status_screen.md) | Das Vollbild-Overlay, das diese Komponente bei einem Tippen öffnet |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Sichere Übergangsmuster für Bildschirmwechsel (timerbasiertes Destroyen) |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Gesamte Bildschirm-/Komponentenarchitektur |
| [`values.md`](values.md) | Observablesystem `ESP3DValues` — wie Status-Registrierungen funktionieren |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Transportlebenszyklus und das Statusmodell `?` / `T` / `C` / `A` / `.` |
| [`fluidnc_module_change_tool.md`](fluidnc_module_change_tool.md) | Benachbarte FluidNC-Ansicht, die diese Komponente einbettet |
| [`fluidnc_module_files.md`](fluidnc_module_files.md) | Benachbarte FluidNC-Ansicht, die diese Komponente einbettet |
| [`fluidnc_module_probe.md`](fluidnc_module_probe.md) | Benachbarte FluidNC-Ansicht, die diese Komponente einbettet |
