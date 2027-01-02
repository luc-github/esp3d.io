---
title: "grblHAL-Modul — Komponente für den Verbindungsstatus"
---

# grblHAL-Modul — Komponente für den Verbindungsstatus

## Einführung

Das Modul `grblhal_module_connection_status` stellt das **Widget zur Anzeige des Verbindungsstatus** bereit, das in allen Ansichten der grblHAL-Firmware verwendet wird. Es handelt sich um eine kompakte, anklickbare LVGL-Komponente, die dauerhaft in der Ecke des Host-Bildschirms platziert ist und dem Bediener einen live aktualisierten Überblick über den Zustand der CNC-Verbindung gibt. Ein einmaliges Antippen des Symbols führt zur vollständigen [Verbindungsstatus-Ansicht](connection_status_screen.md).

Architektonisch entspricht die Komponente ihren Gegenstücken in den Modulen [fluidnc](fluidnc_module_connection_status.md) und [grbl](grbl_module_connection_status.md), mit einer grblHAL-spezifischen Erweiterung: dem Verbindungsstatus `"R"` (schreibgeschützt / PASSIVE-Token), der in den anderen Firmware-Zielen kein Pendant hat.

**Quelldateien**

| Datei | Rolle |
|------|------|
| `main/display/cnc/grblhal/components/connection_status.h` | Klassendeklaration — `ConnectionStatusComponent`, `ConnectionStatusConfig` |

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "LVGL Core 1 Thread"
        HOST["Host-Bildschirm\n(Status / Jog / Sonden / change_tool)"]
        CSC["ConnectionStatusComponent\n(grblHAL-Variante)"]
        LVGL_OBJ["LVGL-Objekte\nclick_container · press_circle\nimg · spinner"]
    end

    subgraph "Wertsystem"
        VALUES["ESP3DValues\n(Observable-Store)"]
        TRANSPORT["connection_status\n(Transport-Char)"]
        SERVER["server_status\n(Server-Char)"]
    end

    subgraph "Navigation"
        TIMER["lv_timer (verzögert)\nopen_status_screen_cb"]
        DEST["connectionStatusScreen"]
    end

    HOST -->|"erstellt / besitzt"| CSC
    CSC -->|"registriert"| TRANSPORT
    CSC -->|"registriert"| SERVER
    VALUES --> TRANSPORT
    VALUES --> SERVER
    CSC -->|"rendert"| LVGL_OBJ
    LVGL_OBJ -->|"LV_EVENT_CLICKED"| TIMER
    TIMER -->|"createScreen()"| DEST
```

---

## Modell des Verbindungsstatus

Die Komponente verfolgt zwei unabhängige Statuszeichen, die aus `ESP3DValues` stammen, und kombiniert sie über `compute_display_state()` zu einem einzigen `display_state`-Byte.

| Quellindex | Mitgliedsfeld | Bedeutung |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | Physische/Funk-Verbindungsschicht (UART, BT, WiFi…) |
| `ESP3DValuesIndex::server_status` | `_server_status_` | CNC-Sitzung auf Anwendungsebene |

### Referenz der Statuszeichen

| Zeichen | Name | Beschreibung | Nur grblHAL |
|------|------|-------------|:---:|
| `?` | Unbekannt / Getrennt | Standard; Übertragung oder Sitzung noch nicht hergestellt | |
| `.` | Funk aus | Übertragung deaktiviert (WiFi/BT ausgeschaltet) | |
| `T` | Verbindungsaufbau | Übertragung verbindet oder Server-Handshake läuft | |
| `A` | Authentifizierung fehlgeschlagen | Server hat die Authentifizierung abgelehnt | |
| `C` | Verbunden (voll) | Sitzung mit voller Steuerung hergestellt | |
| `R` | Verbunden (nur lesend) | Verbunden, aber das grblHAL-PASSIVE-Token wird nicht gehalten — Nur-Anzeige-Modus | ✓ |

> **Hinweis zu grblHAL PASSIVE:** Der Zustand `"R"` ist einzigartig für grblHAL. Er zeigt, dass das CNC-Handbediengerät über eine aktive Verbindung verfügt, das Token für die Bewegungssteuerung derzeit aber nicht hält, sodass CNC-Befehle blockiert sind. Das Symbol spiegelt dies durch einen eigenen visuellen Zustand wider. Die grbl- und fluidnc-Varianten geben `"R"` niemals aus.

---

## Komponentenstruktur

### `ConnectionStatusConfig`

Einfache Konfigurationsstruktur; Aufrufer übergeben sie beim Konstruieren und können sie später über `updateConfig()` aktualisieren.

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;                    // Corner placement
    int32_t x_offset = 0;                                     // Pixel offset X
    int32_t y_offset = 0;                                     // Pixel offset Y
    ESP3DScreenType return_screen = ESP3DScreenType::main;    // Where to go on Back
    void (*prepare_parent_screen_destruction)(void) = nullptr;// Pre-destroy hook
};
```

| Feld | Zweck |
|-------|---------|
| `align` | LVGL-Ausrichtungsanker — Standardwert: obere rechte Ecke |
| `x_offset` / `y_offset` | Feiner Versatz innerhalb des Ankers |
| `return_screen` | Die Ansicht, zu der `connection_status_screen` zurücknavigiert, wenn sie geschlossen wird |
| `prepare_parent_screen_destruction` | Optionaler Callback, der aufgerufen wird, bevor die übergeordnete Ansicht zerstört wird (z. B. um die Registrierung von Geschwisterkomponenten aufzuheben) |

---

### `ConnectionStatusComponent`

Die Haupt-Widget-Klasse. Eine Instanz existiert pro Host-Ansicht, die einen Verbindungsindikator einbettet.

#### LVGL-Objekthierarchie

```mermaid
graph TD
    PARENT["parent (Container des Host-Bildschirms)"]
    CC["click_container_\n(transparent, Klick-Erkennung möglich)"]
    PC["press_circle_\n(Ring als visuelle Rückmeldung)"]
    IMG["img_\n(Bild des Zustandssymbols)"]
    SP["spinner_\n(animierter Bogen - nur Zustand T)"]

    PARENT --> CC
    CC --> PC
    CC --> IMG
    CC --> SP
```

| Objekt | LVGL-Typ | Rolle |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | Transparente Trefferfläche; empfängt `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | Kreisförmige Hervorhebung, die bei Druck als haptisches Feedback angezeigt wird |
| `img_` | `lv_obj_t` (Bild) | Zeigt das Symbol, das dem aktuellen Verbindungsstatus entspricht |
| `spinner_` | `lv_obj_t` (Spinner) | Rotierender Bogen; sichtbar nur, solange `_transport_status_ == 'T'` |

#### Öffentliche API

| Methode | Beschreibung |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Konstruktor — erstellt die LVGL-Objekte, registriert sich für Wertaktualisierungen |
| `~ConnectionStatusComponent()` | Destruktor — hebt die Registrierung der Werte auf, löscht die LVGL-Objekte auf sichere Weise |
| `updateOrientation(angle)` | Positioniert das Widget für einen neuen Drehwinkel des Bildschirms neu |
| `updatePosition(align, x, y)` | Verschiebt das Widget zu einem neuen Anker/Versatz, ohne es vollständig neu zu erstellen |
| `updateConfig(config)` | Aktualisiert die gesamte Konfiguration zur Laufzeit (nützlich, wenn Ansichtswechsel das Rückkehrziel ändern) |
| `prepareForDestruction()` | Wird von der Host-Ansicht vor ihrer eigenen Zerstörung aufgerufen; deaktiviert die Callbacks, um Use-after-free zu verhindern |
| `isValid() → bool` | Schutzbedingung — gibt `false` zurück, wenn die Konstruktion fehlgeschlagen ist (Allokationsfehler) |

#### Statische Helfer (orientierungsabhängige Platzierung)

Diese statischen Helfer ermöglichen es Geschwisterkomponenten, ihre eigenen Positionen relativ zu dem Ort zu berechnen, an dem das Symbol für den Verbindungsstatus erscheinen wird, noch bevor eine Instanz existiert.

| Methode | Beschreibung |
|--------|-------------|
| `get_x_position(get_orientation)` | Gibt den X-Pixelversatz zurück, angepasst an die aktuelle Bildschirmausrichtung |
| `get_y_position(get_orientation)` | Gibt den Y-Pixelversatz zurück, angepasst an die aktuelle Bildschirmausrichtung |
| `get_alignment(get_orientation)` | Gibt den `lv_align_t`-Anker zurück, angepasst an die aktuelle Bildschirmausrichtung |
| `getHostScreen() → ESP3DScreenType` | Gibt den Ansichtstyp des aktuellen Hosts zurück — wird von `connection_status_screen` verwendet, um das Rückkehrziel festzulegen |

---

## Daten- und Event-Fluss

```mermaid
sequenceDiagram
    participant Values as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Note over Values,CSC: Normaler Ablauf der Statusaktualisierung
    Values->>CSC: static_on_status_update(idx, value, action)
    CSC->>CSC: on_status_update() - speichert in _transport_status_ oder _server_status_
    CSC->>CSC: compute_display_state() → uint8_t
    CSC->>LVGL: update_connection_status(state)\n• img_-Quelle tauschen\n• spinner_ ein-/ausblenden\n• press_circle_ aktualisieren

    Note over LVGL,Screen: Ablauf bei Benutzer-Tipp
    LVGL->>CSC: on_click_event(LV_EVENT_CLICKED)
    CSC->>CSC: prepareForDestruction()
    CSC->>LVGL: lv_timer_create(open_status_screen_cb, ...)
    Note right of CSC: pending_config_ speichert cfg\nfür den Timer-Callback
    LVGL->>Screen: open_status_screen_cb(timer)\n→ connectionStatusScreen::create(cfg)
```

### Callback-Brücken-Muster

LVGL-Ereignis-Callbacks sind einfache C-Funktionszeiger und können keinen C++-`this`-Zeiger mitführen. Die Komponente überbrückt dies mit statischen Mitgliedern:

```
static bool static_on_status_update(idx, value, action)
    └─► delegates to instance → on_status_update(idx, value, action)

static void on_click_event(lv_event_t *e)
    └─► reads host_screen_static_ and pending_config_
        schedules open_status_screen_cb timer

static void open_status_screen_cb(lv_timer_t *timer)
    └─► calls createScreen(ESP3DScreenType::connection_status)
```

Das Muster der timer-verzögerten Navigation ist gemäß den in [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) dokumentierten LVGL-Thread-Regeln **zwingend vorgeschrieben**: UI-Objekte dürfen niemals synchron innerhalb eines Event-Callbacks zerstört werden.

---

## Lebenszyklus & Sicherheit

```mermaid
stateDiagram-v2
    [*] --> Constructing : new ConnectionStatusComponent(...)
    Constructing --> Valid : LVGL-Objekte erstellt\nWert-Registrierungen aktiv\nis_valid_ = true
    Constructing --> Invalid : Speicherallokierung fehlgeschlagen\nis_valid_ = false

    Valid --> Updating : ESP3DValues-Callback wird ausgelöst
    Updating --> Valid : Symbol / Spinner aktualisiert

    Valid --> PendingDestroy : Host-Ansicht ruft prepareForDestruction() auf
    PendingDestroy --> PendingDestroy : eingehende Callbacks werden stillschweigend verworfen\nis_prepared_for_destruction_ = true

    Valid --> Destroyed : ~ConnectionStatusComponent()
    PendingDestroy --> Destroyed : ~ConnectionStatusComponent()
    Invalid --> Destroyed : ~ConnectionStatusComponent()
    Destroyed --> [*]
```

**Wichtige Sicherheitsinvarianten:**

1. `is_valid_` wird am Anfang von `static_on_status_update` geprüft — veraltete Callbacks nach einem fehlgeschlagenen Konstruktionsaufruf werden stillschweigend verworfen.
2. `is_prepared_for_destruction_` beendet alle eingehenden Callbacks vorzeitig, nachdem `prepareForDestruction()` aufgerufen wurde, und verhindert so den Zugriff auf veraltete LVGL-Objekte während des Abbaus.
3. Die Bildschirmnavigation wird **immer verzögert** an einen `lv_timer` übergeben — niemals synchron innerhalb eines LVGL-Ereignis-Callbacks ausgelöst.
4. `pending_config_` (statisches Mitglied) speichert die Konfiguration für den Timer-Callback und vermeidet damit eine schwebende Referenz auf eine auf dem Stack allozierte Struktur.

---

## Abhängigkeiten

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(grblHAL)"]

    subgraph "Kernplattform"
        VALUES["ESP3DValues\nvalues.md"]
    end

    subgraph "UI-Framework"
        LVGL["LVGL-Bibliothek"]
        UIMGR["UIManager\nui_core.md"]
        SCREEN_TYPE["ESP3DScreenType\ngrblhal_module_screen_router.md"]
    end

    subgraph "Navigationsziel"
        CSS["connectionStatusScreen\nconnection_status_screen.md"]
    end

    subgraph "Host Screens (Verwender)"
        STATUS["statusScreen"]
        JOG["jogScreen"]
        PROBE["probeScreen"]
        TOOL["changeToolScreen"]
    end

    CSC -->|"registriert / liest"| VALUES
    CSC -->|"lv_obj_*-Aufrufe"| LVGL
    CSC -->|"getOrientationAngle()"| UIMGR
    CSC -->|"createScreen()"| SCREEN_TYPE
    SCREEN_TYPE -->|"instantiiert"| CSS
    STATUS -->|"bettet ein"| CSC
    JOG -->|"bettet ein"| CSC
    PROBE -->|"bettet ein"| CSC
    TOOL -->|"bettet ein"| CSC
```

| Abhängigkeit | Typ | Hinweise |
|------------|------|-------|
| `ESP3DValues` → [`values`](values.md) | Runtime | Observable-Store, der Änderungsereignisse für `connection_status` und `server_status` bereitstellt |
| LVGL | Externe Bibliothek | Gesamtes Widget-Rendering; strikt auf Core 1 beschränkt |
| `UIManager` | Singleton | Stellt den aktuellen Ausrichtungswinkel für die Positionierung bereit |
| `ESP3DScreenType` | Enum | Identifiziert den Host-Bildschirm und das Navigationsziel |
| `connectionStatusScreen` → [`connection_status_screen`](connection_status_screen.md) | Navigationsziel | Ansicht mit vollständigen Details, die beim Antippen geöffnet wird |

---

## Firmwareübergreifende Varianten

Alle drei Firmware-Module stellen eine **identische öffentliche API** für `ConnectionStatusComponent` und `ConnectionStatusConfig` bereit. Der einzige Verhaltensunterschied liegt in `compute_display_state()`, das die beiden rohen Statuszeichen auf einen Anzeige-Status-Byte abbildet:

| Variante | Zusätzlicher Zustand | Pfad zur Headerdatei |
|---------|-------------|-------------|
| **grblHAL** (dieses Modul) | `"R"` schreibgeschützt / PASSIVE-Token | `main/display/cnc/grblhal/components/connection_status.h` |
| grbl → [`grbl_module_connection_status`](grbl_module_connection_status.md) | — | `main/display/cnc/grbl/components/connection_status.h` |
| fluidnc → [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | — | `main/display/cnc/fluidnc/components/connection_status.h` |

Dieses Design stellt sicher, dass alle Host-Ansichten über die Firmware-Ziele hinweg identisch aktualisiert werden können — nur die grblHAL-Variante erzeugt eine eigene Darstellung für den PASSIVEN (`"R"`) Zustand.

---

## Verwendungsmuster

Typisches Einbetten in eine grblHAL-Host-Ansicht:

```cpp
#include "cnc/grblhal/components/connection_status.h"

static ConnectionStatusComponent* cs_component = nullptr;

// --- Screen creation ---
static void onScreenAboutToDestroy();

ConnectionStatusConfig cs_config;
cs_config.align               = ConnectionStatusComponent::get_alignment();
cs_config.x_offset            = ConnectionStatusComponent::get_x_position();
cs_config.y_offset            = ConnectionStatusComponent::get_y_position();
cs_config.return_screen       = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = onScreenAboutToDestroy;

cs_component = new (std::nothrow) ConnectionStatusComponent(
    container,
    ESP3DScreenType::status,   // host_screen identity
    cs_config,
    ui_manager.getOrientationAngle()
);

if (!cs_component || !cs_component->isValid()) {
    // Handle allocation failure — do NOT throw in LVGL context
    delete cs_component;
    cs_component = nullptr;
}

// --- Orientation change ---
if (cs_component) {
    cs_component->updateOrientation(new_angle);
}

// --- Pre-destroy hook (called from ConnectionStatusConfig callback) ---
static void onScreenAboutToDestroy() {
    if (cs_component) {
        cs_component->prepareForDestruction();
    }
}

// --- LV_EVENT_DELETE handler ---
static void onScreenDestroy(lv_event_t *e) {
    delete cs_component;
    cs_component = nullptr;
}
```

> **Hinweis zum Speicher:** Verwenden Sie `new (std::nothrow)` und prüfen Sie immer `isValid()`. Der eingebettete Heap kann sehr klein sein (unter Last ist der größte freie Block < 1 KB). Werfen Sie niemals innerhalb eines LVGL-Ereignisses oder eines Ansichts-Callbacks — eine nicht abgefangene Exception setzt das Board zurück. Siehe [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Änderungen in a14

- **Keine Exceptions aus dem Konstruktor.** Aufrufer verwenden `new (std::nothrow)` und prüfen `isValid()`; eine Exception würde bei `std::terminate` enden. Bei einem Fehler kehrt der Konstruktor frühzeitig zurück und macht rückgängig, was er bereits getan hat (Registrierung der Komponente in `ui_manager`, Wert-Registrierungen), und `is_valid_` wird erst gesetzt, wenn die Konstruktion vollständig erfolgreich war. Der Destruktor überspringt dann `prepareForDestruction()` für eine teilweise konstruierte Komponente.
- **`updateThemeColor()`** wendet alle designabhängigen Farben erneut an: den Rahmen des Press-Kreises (`ESP3D_ACCENT_SELECT_COLOR`), den Bogen des Spinners (`ESP3D_ACCENT_ACTIVE_COLOR`) und die Zustandsumfärbung, die aus den gecachten Transport-/Server-Zeichen neu berechnet wird (`compute_display_state()`). Die Einstellungsansicht ruft sie bei einer Live-Vorschau des Designs und beim Anwenden eines Designs auf.
- Die Radio-Ebenen schreiben `connection_status` / `server_status` nur, wenn das Radio der CNC-Link ist (`ESP3DNetwork::radioIsCncLink()`, siehe [network.md](network.md)); bei einem seriellen CNC-Link und WiFi für den Fernzugriff folgt das Symbol also nur dem CNC-Transport.

---

## Verwandte Dokumentation

| Dokument | Relevanz |
|----------|-----------|
| [`connection_status_screen`](connection_status_screen.md) | Die vollständige Detailansicht, zu der diese Komponente bei einem Tippen navigiert |
| [`grblhal_module_screen_router`](grblhal_module_screen_router.md) | `createScreen()`-Dispatcher; leitet `ESP3DScreenType::connection_status` zu `connectionStatusScreen` weiter |
| [`grblhal_module_change_tool`](grblhal_module_change_tool.md) | Host-Ansicht, die diese Komponente einbettet |
| [`grblhal_module_probe`](grblhal_module_probe.md) | Host-Ansicht, die diese Komponente einbettet und auf `"C"` reagiert, um die Systemsperrung aufzuheben |
| [`grbl_module_connection_status`](grbl_module_connection_status.md) | grbl-Gegenstück (identische API, kein `"R"`-Zustand) |
| [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | fluidnc-Gegenstück (identische API, kein `"R"`-Zustand) |
| [`values`](values.md) | `ESP3DValues`, der beobachtbare Store, der die Statusaktualisierungen antreibt |
| [`connection_management`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Gesamter Verbindungslebenszyklus und Semantik der Statuszeichen |
| [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL-Ansichtssystem und zwingende timerbasierte Übergangsregeln |
| [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-Fragmentierung und sichere Allokationsmuster für ESP32 |
