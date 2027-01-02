---
title: "BSP Control Events"
---

# BSP Control Events

## Einführung

Das Modul `bsp_control_events` ist die Schicht der **Hardware-zu-UI-Event-Brücke** des Board Support Package (BSP). Es definiert die einheitliche Struktur der Event-Nutzlast (`control_event_t`) und das benutzerdefinierte LVGL-Event-Registrierungssystem (`control_events_init`), das physische Hardware-Eingaben — Tasten, Drehgeber, Schalter mit 4 Positionen, Potentiometer und Touchscreens — in LVGL-Events übersetzt, die von den UI-Ansichten verarbeitet werden können.

Jedes unterstützte Board enthält eine eigene Kopie dieser Dateien, aber die Struktur und die API sind über alle Boards hinweg identisch. Diese Einheitlichkeit ermöglicht es, dass der Code der Ansichten in höheren Schichten Steuereignisse unabhängig davon verarbeitet, welche physische Hardware oder welches Board vorhanden ist.

Dieses Modul ist ein direktes Untermodul von [bsp_board_initialization](bsp_board_initialization.md) (das `control_events_init()` aufruft) und ein Geschwistermodul von [bsp_physical_inputs](bsp.md) (das die rohen Hardware-Lesefunktionen bereitstellt). Die von ihm erzeugten Events werden von den [UI Framework-Ansichten](UI_Framework_and_Screens.md) und den [CNC-UI-Ansichten](cnc_shared.md) verwendet.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph BSP["Board Support Package (BSP)"]
        direction TB
        HW["Treiber für die physische Hardware<br/>(bsp_physical_inputs)"]
        CB["LVGL-Lese-Callbacks<br/>button_read_cb / encoder_read_cb<br/>switch_read_cb / potentiometer_read_cb<br/>touch_read_cb"]
        CE["bsp_control_events<br/>control_event_t · control_family_t<br/>control_events_init()"]
    end

    subgraph LVGL["LVGL-Event-System"]
        STD["Standard-Events<br/>LV_EVENT_PRESSED<br/>LV_EVENT_RELEASED<br/>LV_EVENT_KEY"]
        CUSTOM["Benutzerdefinierte Events (zur Laufzeit registriert)<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]
    end

    subgraph UI["UI-Schicht"]
        SCREEN["Aktive Ansicht<br/>(lv_screen_active())"]
        CNC["CNC-Ansichten<br/>jog_screen · status_screen<br/>macro_screen…"]
    end

    HW -->|Rohe Lesevorgänge| CB
    CB -->|erstellt control_event_t| CE
    CE -->|lv_obj_send_event| STD
    CE -->|lv_obj_send_event| CUSTOM
    STD --> SCREEN
    CUSTOM --> SCREEN
    SCREEN --> CNC
```

---

## Moduldateien

Das Modul ist pro Board unter `boards/<board>/components/bsp/` repliziert. Alle Boards teilen sich **eine identische Struktur** für `control_event_t` und `control_family_t`.

| Datei | Rolle |
|------|------|
| `control_types.h` | Typpdefinitionen: `control_family_t`-Enum, `extern`-Deklarationen benutzerdefinierter Events, Prototyp von `control_events_init()` |
| `control_types.c` | Implementierung von `control_events_init()` — registriert benutzerdefinierte Event-IDs bei LVGL |
| `control_event.h` | Definiert die einheitliche Payload-Struktur `control_event_t` (inklusive `control_types.h`) |
| `esp3d_snapshot.h` | *(nur `pibot_pendant_v1_0`)* threadssicherer `snapshot_state_t` für Bildschirmaufnahmen |

### Board-Abdeckung

| Board | `control_event.h` | `control_types.c` | `esp3d_snapshot.h` |
|-------|:-----------------:|:-----------------:|:------------------:|
| `dlc32_max_lcd` | ✓ | — | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |

---

## Datenstrukturen

### `control_family_t` — Hardware-Eingabefamilie

Definiert in `control_types.h`. Klassifiziert die physikalische Quelle eines Control-Events.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Momentary push buttons (up to 3)
    CONTROL_FAMILY_SWITCH,           // 4-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved for future use)
    CONTROL_FAMILY_ENCODER,          // Rotary quadrature encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer (ADC)
} control_family_t;
```

### `control_event_t` — Einheitliche Event-Nutzlast

Definiert in `control_event.h`. Diese Struct wird als `user_data`-Zeiger in jedem `lv_obj_send_event()`-Aufruf übergeben, den die BSP-Lesecallbacks ausführen. Der empfangende Bildschirm wandelt die Event-Daten zurück in `control_event_t *` um.

```c
typedef struct {
    lv_indev_t        *indev;          // LVGL input device handle for this control
    uint32_t           btn_id;         // 0-based index: which button/switch position fired
    lv_indev_type_t    type;           // LVGL device type (BUTTON, ENCODER, POINTER…)
    control_family_t   family_id;      // Which hardware family fired this event
    int32_t            steps;          // Encoder: ±1 per detent; Potentiometer: 0–100 mapped
    uint32_t           press_duration; // Time button was held (ms); 0 for non-buttons
} control_event_t;
```

**Feldbedeutung nach Familie:**

| `family_id` | `btn_id` | `steps` | `press_duration` | Gesendeter LVGL-Event-Code |
|-------------|----------|---------|------------------|----------------------|
| `CONTROL_FAMILY_BUTTONS` | 0, 1, 2 | 0 | gehaltene ms | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` |
| `CONTROL_FAMILY_SWITCH` | 0–3 (Position) | 0 | 0 | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` |
| `CONTROL_FAMILY_ENCODER` | 0 | +1 (CW) / -1 (CCW) | 0 | `LV_EVENT_KEY` |
| `CONTROL_FAMILY_POTENTIOMETER` | 0 | 0–100 (gemappter ADC) | 0 | `LV_EVENT_POTENTIOMETER_CHANGED` |
| `CONTROL_FAMILY_TOUCH` | — | — | — | Native LVGL-Touch-Events (kein `control_event_t`) |

### `snapshot_state_t` — Zustand der Bildschirmaufnahme *(nur pibot_pendant_v1_0)*

Definiert in `esp3d_snapshot.h`, bedingt kompiliert unter `#if ESP3D_SNAPSHOT_FEATURE`.

```c
typedef struct {
    FILE                *file;              // Open output file handle
    volatile bool        error;             // Error flag (set on I/O failure)
    uint32_t             expected_pixels;   // Total pixel count for the full capture
    volatile uint32_t    captured_pixels;   // Pixels written so far (volatile, atomic access)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Capture in progress (replaces .active)
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Auf diese Struktur wird sowohl vom LVGL-Render-Task (Core 1) als auch vom Snapshot-Verwaltungscode zugegriffen. Die Marker `mutex` und `volatile` sorgen für einen sicheren gleichzeitigen Zugriff. See the [Factory App Snapshot documentation](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) für die Verwaltung des Lebenszyklus der Snapshots.

---

## Benutzerdefinierte LVGL-Ereignisse

Das Modul registriert drei Ereignisse, die den integrierten Ereignissatz von LVGL erweitern. Da sie zur Laufzeit über `lv_event_register_id()` registriert werden, erhalten sie IDs außerhalb des von LVGL reservierten Bereichs und werden **niemals vom nativen Widget-Ereignis-Routing von LVGL abgefangen**.

| Globale Variable | Registriert von | Ausgelöst, wenn |
|-----------------|---------------|------------|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` | Ein 4-Stufen-Schalter wechselt in eine neue Position |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` | Die vorherige Schalterposition wird freigegeben |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` | Der ADC-Wert des Potentiometers die adaptive Änderungsschwelle überschreitet |

Alle drei werden in `control_types.h` als `extern` deklariert und im Modulbereich in `control_types.c` mit `LV_EVENT_ALL` (Sentinele) initialisiert. Gültige IDs werden erst zugewiesen, nachdem `control_events_init()` ausgeführt wurde.

> ⚠️ **LVGL-Einschränkung:** Verwenden Sie diese Variablen für Ereigniscodes nicht, bevor `control_events_init()` aufgerufen wurde. Ihr Anfangswert `LV_EVENT_ALL` passt auf jedes Ereignis und führt zu einer falschen Weiterleitung.

---

## API-Referenz

### `control_events_init()`

```c
void control_events_init(void);
// Declared in: control_types.h
// Implemented in: control_types.c
```

**Registriert die drei benutzerdefinierten LVGL-Ereigniscodes.** Muss **nach** `lv_init()` und **vor** dem Auslösen eines beliebigen Lese-Callbacks aufgerufen werden.

- Wird bedingungslos aus `board_init()` auf jedem Board mit Display aufgerufen (`#if ESP3D_DISPLAY_FEATURE`).
- Ruft intern dreimal `lv_event_register_id()` auf und speichert die zurückgegebenen Codes in den globalen Variablen vom Typ `lv_event_code_t`.
- Darf nur einmal pro Boot-Vorgang aufgerufen werden; ein erneuter Aufruf würde eine doppelte Registrierung verursachen und Ereignis-IDs verschwenden.

---

## Ablauf der Initialisierung

```mermaid
sequenceDiagram
    participant App as Anwendung (main.cpp)
    participant BI as board_init()
    participant HW as Initialisierung der physischen Hardware
    participant LVGL as init_lvgl()
    participant CEI as control_events_init()

    App->>BI: board_init()
    BI->>HW: phy_buttons_configure() [wenn BUTTONS-Funktion]
    BI->>HW: phy_encoder_configure() [wenn ENCODER-Funktion]
    BI->>HW: phy_switch_configure() [wenn SWITCH-Funktion]
    BI->>HW: phy_potentiometer_configure() [wenn POTENTIOMETER-Funktion]
    BI->>LVGL: init_lvgl() → lv_init() + Registrierung der indev-Callbacks
    BI->>CEI: control_events_init()
    Note over CEI: lv_event_register_id() × 3<br/>weist LV_EVENT_SWITCH_PRESSED zu<br/>weist LV_EVENT_SWITCH_RELEASED zu<br/>weist LV_EVENT_POTENTIOMETER_CHANGED zu
    CEI-->>BI: gibt zurück
    BI-->>App: ESP_OK
```

> ⚠️ **Kritische Reihenfolgebedingung:** `control_events_init()` muss nach `lv_init()` ausgeführt werden. Dies wird durch die Aufrufreihenfolge in `board_init()` sichergestellt. Ein Aufruf vor `lv_init()` führt zu nicht definierten Ereignis-IDs.

---

## Datenfluss: Hardwareeingabe → LVGL-Bildschirm

```mermaid
flowchart LR
    subgraph HW["Hardware-Schicht"]
        PHY["Physische Eingabe<br/>(GPIO / ADC / PCNT)"]
    end

    subgraph BSP_CB["BSP-Callbacks (Core 1 - LVGL-Task)"]
        direction TB
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TCB["touch_read_cb()"]
    end

    subgraph EVT["Ereigniserstellung"]
        CET["control_event_t<br/>{indev, btn_id, type,<br/>family_id, steps,<br/>press_duration}"]
    end

    subgraph LVGL_E["Senden an LVGL"]
        SEND["lv_obj_send_event(<br/>active_screen,<br/>event_code,<br/>&control_event)"]
    end

    subgraph UI_S["UI-Bildschirm-Handler"]
        SCR["on_xxx_press() / on_xxx_release()<br/>encoder_event_handler()<br/>switch_event_cb()<br/>potentiometer_event_cb()"]
    end

    PHY -->|phy_buttons_read| BCB
    PHY -->|phy_encoder_read| ECB
    PHY -->|phy_switch_read| SCB
    PHY -->|phy_potentiometer_read| PCB
    PHY -->|Touch-Treiber| TCB

    BCB -->|GEDRÜCKT / FREIGEGEBEN| CET
    ECB -->|TASTE + Schritte| CET
    SCB -->|SWITCH_PRESSED / RELEASED| CET
    PCB -->|POTENTIOMETER_CHANGED| CET
    CET --> SEND
    SEND --> SCR
```

### Zuordnung der Ereigniscodes

| Lese-Callback | Ereignisauslöser | Gesendeter LVGL-Ereigniscode |
|---------------|--------------|----------------------|
| `button_read_cb` | Drücken erkannt (steigende Flanke) | `LV_EVENT_PRESSED` |
| `button_read_cb` | Loslassen erkannt (fallende Flanke) | `LV_EVENT_RELEASED` (mit `press_duration`) |
| `encoder_read_cb` | Drehung erkannt (adaptiven Drosselung) | `LV_EVENT_KEY` (ein Ereignis pro Rasterstellung, max. 5 pro Aufruf) |
| `switch_read_cb` | Vorherige Position losgelassen | `LV_EVENT_SWITCH_RELEASED` |
| `switch_read_cb` | Neue Position gedrückt | `LV_EVENT_SWITCH_PRESSED` |
| `potentiometer_read_cb` | ADC-Änderung überschreitet adaptiven Schwellwert | `LV_EVENT_POTENTIOMETER_CHANGED` |

---

## Integration in den Activity Manager

Alle Lese-Callbacks interagieren mit dem Activity Manager (siehe [Kernplattform- und Anwendungsdienste](Core_Platform_and_Infrastructure.md)) über `activity_process_event()`, bevor Ereignisse weitergeleitet werden. Dies setzt die **Logik zum Aufwecken des Bildschirms** um:

- Wenn `activity_process_event()` `false` zurückgibt, wurde die Eingabe als **Aufweckereignis** verbraucht — für dieses Drücken bzw. diese Drehung wird kein LVGL-Ereignis weitergeleitet.
- Wenn `true`, wird die normale LVGL-Ereignisweiterleitung fortgesetzt.
- Der Encoder-Callback wendet eine **Drosselung von 100 ms** auf `activity_process_event()`-Aufrufe an, um übermäßige Aufweck-Prüfungen bei anhaltender Drehung zu verhindern.

```mermaid
flowchart TD
    A["Eingabe erkannt"] --> B{"activity_process_event()"}
    B -->|"gibt false zurück\n(Aufwecksignal verbraucht)"| C["LVGL-Ereignis unterdrücken\nSchaltfläche als verbraucht markieren"]
    B -->|"gibt true zurück\n(System bereits aktiv)"| D["control_event_t erstellen\nlv_obj_send_event()"]
```

Der Button-Callback verfolgt zusätzlich eine `button_consumed_for_wakeup[]`-Flag pro Button-Index, um das zugehörige **Release**-Ereignis zu unterdrücken, wenn der Druck zum Aufwecken verwendet wurde.

---

## PiBot Pendant: Vollständige Steuermatrix

Das Board `pibot_pendant_v1_0` ist die eingabereichsten Konfiguration und nutzt alle `control_family_t`-Werte gleichzeitig aus:

```mermaid
graph LR
    subgraph Inputs["Physische Eingänge (pibot_pendant_v1_0)"]
        B0["Taste 0"] & B1["Taste 1"] & B2["Taste 2"]
        ENC["Drehgeber"]
        SW0["Schalterposition 0"] & SW1["Schalterposition 1"] & SW2["Schalterposition 2"] & SW3["Schalterposition 3"]
        POT["Potentiometer (ADC)"]
        TS["Touchscreen (XPT2046)"]
    end

    subgraph LVGL_I["LVGL-Indev-Handles"]
        ID_B["Taste indev\n(CONTROL_FAMILY_BUTTONS)"]
        ID_E["Encoder indev\n(CONTROL_FAMILY_ENCODER)"]
        ID_S["Schalter indev\n(CONTROL_FAMILY_SWITCH)"]
        ID_P["Zeiger indev\n(CONTROL_FAMILY_POTENTIOMETER)"]
        ID_T["Touch indev\n(CONTROL_FAMILY_TOUCH)"]
    end

    B0 & B1 & B2 --> ID_B
    ENC --> ID_E
    SW0 & SW1 & SW2 & SW3 --> ID_S
    POT --> ID_P
    TS --> ID_T
```

### Adaptive Encoder-Geschwindigkeit

Der Encoder-Callback implementiert eine **adaptive Drosselung mit 4 Stufen**, um Reaktionsfähigkeit und CPU-Last auf Core 1 auszugleichen:

| Zeit seit dem letzten Ereignis | Erzwingtes Mindestintervall | Anwendungsfall |
|----------------------|-----------------------|----------|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Langsame, absichtsvolle Drehung |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Normale Drehung |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Schnelle Drehung |
| < Schwellwert für schnell | 10 ms | Sehr schnelles Drehen |

Eine harte Obergrenze von **5 Ereignissen pro Callback-Aufruf** verhindert eine Überlastung des LVGL-Tasks bei schnellen Drehungen.

### Adaptiver Schwellwert für das Potentiometer

Der Potentiometer-Callback verwendet einen **richtungsabhängigen adaptiven Schwellwert** (ADC-Wert, gemappt auf 0–100), um beabsichtigte Änderungen von ADC-Rauschen zu unterscheiden:

| Bedingung | Schwellwert | Begründung |
|-----------|-----------|--------|
| Nach `POT_INACTIVITY_THRESHOLD_MS` ohne Aktivität | `POT_WAKE_THRESHOLD_MAPPED` | Filtert ADC-Rauschen im Leerlauf, um falsches Aufwecken zu verhindern |
| Richtungswechsel erkannt | 1 | Ultrasensibel bei Richtungswechsel (aktive Nutzung) |
| Fallender Wert (100→0) | 2 | Reaktionsfreudiger bei der Verringerung des CNC-Vorschub-Overrides |
| Steigender Wert (0→100) | 3 | Normale Empfindlichkeit |

---

## Diagramm der Komponenteninteraktion

```mermaid
graph TD
    subgraph BSP_CE["bsp_control_events (dieses Modul)"]
        CTH["control_types.h\ncontrol_family_t enum\nLV_EVENT_xxx extern-Deklarationen\ncontrol_events_init() Prototyp"]
        CTC["control_types.c\ncontrol_events_init() Implementierung\nlv_event_register_id() × 3"]
        CEH["control_event.h\ncontrol_event_t Struct"]
        SSH["esp3d_snapshot.h\nsnapshot_state_t\n(nur pibot_pendant_v1_0)"]
    end

    subgraph BSP_BOARD["bsp_board_initialization"]
        BI["board_init()\nruf control_events_init() auf\nnach lv_init()"]
        CB["Lese-Callbacks\nbutton_read_cb()\nencoder_read_cb()\nswitch_read_cb()\npotentiometer_read_cb()"]
    end

    subgraph PHY["bsp_physical_inputs"]
        PHY_DRV["phy_buttons\nphy_encoder\nphy_switch\nphy_potentiometer"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LVGL_INIT["lv_init()"]
        LVGL_REG["lv_event_register_id()"]
        LVGL_SEND["lv_obj_send_event()"]
    end

    subgraph UI["UI-Ansichten"]
        GENERIC["Allgemeine Ansichten\n(UI-Framework)"]
        CNC_SCR["CNC-Ansichten\n(CNC-Firmware-Benutzeroberfläche)"]
    end

    CTH --> CEH
    CTH --> CTC
    LVGL_INIT -->|muss vorangehen| CTC
    CTC -->|registriert benutzerdefinierte IDs| LVGL_REG

    BI -->|wird nach lv_init aufgerufen| CTC
    CB -->|liest Hardware über| PHY_DRV
    CB -->|erstellt| CEH
    CB -->|sendet Ereignis über| LVGL_SEND

    LVGL_SEND --> GENERIC
    LVGL_SEND --> CNC_SCR
```

---

## Zentrale Designentscheidungen

### Warum ein einheitliches `control_event_t`?

Statt getrennter Strukturen pro Eingabetyp ermöglicht eine einzige Payload, dass Bildschirme **einen LVGL-Event-Handler** registrieren und nach `family_id` weiterverteilen. Dies entkoppelt die UI-Schicht von hardwareseitigen Besonderheiten und verhindert, dass sich der Bildschirmcode der einzelnen Boards auseinanderentwickelt.

### Warum eigene LVGL-Events für Switch und Potentiometer?

`LV_EVENT_PRESSED` und `LV_EVENT_RELEASED` werden vom Widget-System von LVGL (Schaltflächen, Listen usw.) abgefangen und verbraucht, bevor sie an das Bildschirmobjekt weitergegeben werden. Über `lv_event_register_id()` registrierte eigene Event-Codes umgehen das Abfangen durch Widgets — sie erreichen das Bildschirmobjekt direkt, sodass Switch- und Potentiometer-Events die Logik auf Bildschirmebene ohne Störungen steuern können.

### Warum pro Board duplizieren statt eine gemeinsame Komponente verwenden?

Die BSP-Komponente jedes Boards ist bewusst in sich geschlossen. Das Paar `control_types.h` / `control_event.h` ist klein (keine board-spezifische Logik), wodurch Duplizierung kostengünstig ist. Das Bauen bleibt einfach — die `CMakeLists.txt` jedes Boards konfiguriert nur die eigene BSP-Komponente ohne Board-übergreifende Abhängigkeiten.

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|----------|-------------|
| [bsp_board_initialization](bsp_board_initialization.md) | Ruft `control_events_init()` aus `board_init()` nach der LVGL-Init auf; implementiert die Lese-Callbacks |
| [bsp (bsp_physical_inputs)](bsp.md) | Stellt die `phy_xxx_read()`-Funktionen bereit, die von den Lese-Callbacks verwendet werden |
| [UI-Framework und allgemeine Bildschirme](UI_Framework_and_Screens.md) | Bildschirme empfangen und verarbeiten `control_event_t` über LVGL-Event-Handler |
| [CNC-Firmware-UI-Bildschirme](cnc_shared.md) | `switch_event_cb`, `encoder_event_handler`, `potentiometer_event_cb` verarbeiten Control-Events |
| [Kernplattform und Anwendungsdienste](Core_Platform_and_Infrastructure.md) | `activity_manager` / `activity_process_event()` in allen Lese-Callbacks integriert |
| [Architektur des Eingabesystems](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Übergeordnete Beschreibung der Strategie zur Verarbeitung von Eingaben |
| [Factory-App — Snapshot-System](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Lebenszyklus und Verwendung von `snapshot_state_t` im Detail |
