---
title: "BSP Control Events"
---

# BSP Control Events

## Übersicht

Das Modul **BSP Control Events** definiert den einheitlichen Event-Typ-Status, den alle Hardware-Eingangs-Treiber auf Board-Ebene verwenden, um mit der LVGL-UI-Schicht zu kommunizieren. Es stellt ein gemeinsames Vokabular bereit — Typen, Event-Strukturen und benutzerdefinierte Event-IDs —, das physische Hardware-Steuerelemente (Tasten, Encoder, Schalter, Potentiometer, Touch) mit den Event-Handlern der LVGL-Bildschirme verbindet. Jedes unterstützte Board mit physischen Eingängen enthält eine eigene, boardspezifische Kopie dieses Moduls innerhalb seiner BSP-Komponente.

Das Board `pibot_pendant_v1_0` enthält zusätzlich `esp3d_snapshot.h`, eine begleitende Header-Datei, die den Zustand der Frame-Aufzeichnung des Displays während von Bildschirm-Snapshots verfolgt.

---

## Modularchitektur

```mermaid
graph TD
    subgraph BSP["BSP-Ebene (pro Board)"]
        CT["control_types.h<br/><i>control_family_t enum</i><br/><i>eigene Event-Deklarationen</i>"]
        CTIMPL["control_types.c<br/><i>control_events_init()</i>"]
        CE["control_event.h<br/><i>control_event_t struct</i>"]
        SNAP["esp3d_snapshot.h<br/><i>snapshot_state_t</i><br/>(nur pibot_pendant_v1_0)"]
    end

    subgraph PHYS["Physische Eingabetreiber"]
        BTN["phy_buttons"]
        ENC["phy_encoder"]
        SW["phy_switch"]
        POT["phy_potentiometer"]
        TCH["touch_*"]
    end

    subgraph BINIT["Board-Initialisierung (board_init.c)"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TKCB["touch_read_cb()"]
        FLUSH["lvgl_flush_cb()"]
    end

    subgraph LVGL["LVGL-Ereignissystem"]
        REG["lv_event_register_id()"]
        SEND["lv_obj_send_event()"]
        SCR["Aktives Bildschirmobjekt"]
    end

    CT --> CE
    CT --> CTIMPL
    CTIMPL -->|"zur Laufzeit registriert"| REG
    REG -->|"weist IDs zu"| LV_EVT["LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]

    PHYS --> BINIT
    CE --> BCB
    CE --> ECB
    CE --> SCB
    CE --> PCB

    BCB -->|"LV_EVENT_PRESSED/RELEASED + control_event_t"| SEND
    ECB -->|"LV_EVENT_KEY + control_event_t"| SEND
    SCB -->|"LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t"| SEND
    PCB -->|"LV_EVENT_POTENTIOMETER_CHANGED + control_event_t"| SEND
    TKCB -->|"LV_INDEV_STATE_PRESSED/RELEASED"| LVGL

    SEND --> SCR

    SNAP -->|"verbraucht von"| FLUSH

    style SNAP fill:#ffe0b2,stroke:#e65100
    style LV_EVT fill:#e8f5e9,stroke:#2e7d32
```

## Dateien

| Datei | Board-Umfang | Zweck |
|---|---|---|
| `boards/*/components/bsp/control_types.h` | Alle Boards mit Eingaben | `control_family_t`-Enum + externe Deklarationen für benutzerdefinierte Events |
| `boards/*/components/bsp/control_types.c` | Alle Boards mit Eingaben | Implementierung von `control_events_init()` |
| `boards/*/components/bsp/control_event.h` | Alle Boards mit Eingaben | Strukturdefinition von `control_event_t` |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | Nur PiBot Pendant V1.0 | `snapshot_state_t` zum Erfassen von Anzeige-Frames |

Das Modul ist pro Board repliziert (nicht über mehrere Boards hinweg geteilt). Alle Boards enthalten identischen Inhalt; die Board-Identität ist nur in der Kommentarzeile des Dateikopfs eingebettet.

---

## Board-Abdeckung

| Board | control_event.h | control_types.c | esp3d_snapshot.h |
|---|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `dlc32_max_lcd` | ✓ | — | — |
| `fysetc_wifi_pro` | — | — | — |

---

## Typreferenz

### `control_family_t` — Klassifizierung der Eingabegerätefamilie

Definiert in `control_types.h`. Identifiziert die Hardwarefamilie, die ein Control-Event erzeugt hat.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Physical push buttons
    CONTROL_FAMILY_SWITCH,           // Multi-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved, future use)
    CONTROL_FAMILY_ENCODER,          // Incremental rotary encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer
} control_family_t;
```

| Wert | Numerisch | Beschreibung |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 0 | Physische Drucktasten (bis zu 3 am PiBot Pendant) |
| `CONTROL_FAMILY_SWITCH` | 1 | Dreh-/Kippschalter mit 4 Positionen |
| `CONTROL_FAMILY_TOUCH` | 2 | Touchscreen (für künftige Erweiterungen reserviert) |
| `CONTROL_FAMILY_ENCODER` | 3 | Inkrementeller Drehgeber mit Richtung und Schrittzahl |
| `CONTROL_FAMILY_POTENTIOMETER` | 4 | Analoges Potentiometer, abgebildet auf den Bereich 0–100 |

---

### `control_event_t` — Einheitliche Nutzlast für Steuerungseignisse

Definiert in `control_event.h`. Wird als `user_data`-Zeiger jedes LVGL-Ereignisses übertragen, das von einer Steuerung ausgeht. Die Ansichten erhalten diesen Struct in ihren Event-Callbacks, um zu bestimmen, welche Steuerung ausgelöst wurde, von welchem Typ sie ist und mit welchem Wert.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL input device handle
    uint32_t          btn_id;         // Index of the button/position within its family
    lv_indev_type_t   type;           // LVGL indev type (BUTTON, ENCODER, POINTER…)
    control_family_t  family_id;      // Hardware family (see control_family_t)
    int32_t           steps;          // Encoder: ±1 per click; 0 for non-encoder inputs
    uint32_t          press_duration; // Duration of press in milliseconds (0 if not applicable)
} control_event_t;
```

| Feld | Typ | Beschreibung |
|---|---|---|
| `indev` | `lv_indev_t *` | Handle auf das LVGL-Eingabegerät, das das Ereignis erzeugt hat. Wird beim Aufruf des Read-Callbacks gesetzt. |
| `btn_id` | `uint32_t` | Index mit Basis 0, der angibt, welcher Button bzw. welche Position innerhalb der Familie ausgelöst hat. |
| `type` | `lv_indev_type_t` | Nativer LVGL-Indev-Typ (`LV_INDEV_TYPE_BUTTON`, `LV_INDEV_TYPE_ENCODER`, `LV_INDEV_TYPE_POINTER`). |
| `family_id` | `control_family_t` | Semantische Familie; ermöglicht es Ansichten, nach dem Hardware-Typ zu verzweigen, ohne nur `type` zu prüfen. |
| `steps` | `int32_t` | Richtung und Größe des Encoder-Schritts (pro Ereignis auf ±1 normalisiert). `0` für alle anderen Eingabefamilien. |
| `press_duration` | `uint32_t` | Wie lange der Button vor dem Loslassen gehalten wurde (ms). Wird nur bei `RELEASED`-Ereignissen berechnet; `0` bei `PRESSED`. |

---

### Eigene LVGL-Ereigniscodes

In `control_types.h` als `extern` deklariert und in `control_types.c` definiert + registriert. Diese Ereigniscodes erweitern den in LVGL eingebauten Satz, damit Schalter- und Potentiometer-Ereignisse nicht mit der nativen Widget-Ereignisbehandlung von LVGL kollidieren.

| Globale Variable | Typ | Bedeutung |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `lv_event_code_t` | Ein 4-Positionsschalter wurde in eine neue Position bewegt |
| `LV_EVENT_SWITCH_RELEASED` | `lv_event_code_t` | Ein 4-Positionsschalter wurde von seiner Position gelöst |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `lv_event_code_t` | Der Potentiometerwert hat sich stärker als der konfigurierte Schwellwert geändert |

Alle drei werden im Dateibereich auf `LV_EVENT_ALL` (ungültiger Sentinel) initialisiert und erhalten erst nach dem Aufruf von `control_events_init()` eine gültige Laufzeit-ID.

---

### `control_events_init()` — Registrierung eigener Ereignisse

```c
void control_events_init(void);
```

Registriert die drei benutzerdefinierten Event-Codes beim Event-ID-Allokator von LVGL. **Muss nach `lv_init()` und vor dem Auslösen von beliebigen Input-Callbacks aufgerufen werden.** In der Praxis ruft `board_init()` dies während der LVGL-Setup-Phase auf, nachdem LVGL initialisiert wurde, aber bevor die Eingabegeräte registriert werden.

```c
void control_events_init(void)
{
    LV_EVENT_SWITCH_PRESSED        = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_SWITCH_RELEASED       = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_POTENTIOMETER_CHANGED = (lv_event_code_t)lv_event_register_id();
}
```

---

### `snapshot_state_t` — Zustand der Bildschirmaufnahme (PiBot Pendant V1.0)

Definiert in `esp3d_snapshot.h` und geschützt durch `#if ESP3D_SNAPSHOT_FEATURE`. Die globale Instanz `g_snapshot` wird innerhalb von `lvgl_flush_cb()` zugegriffen, um Pixeldaten während eines LVGL-Render-Zyklus abzufangen und in eine Datei zu schreiben.

```c
typedef struct {
    FILE                *file;              // Open output file
    volatile bool        error;             // Write error flag
    uint32_t             expected_pixels;   // Total pixels expected for one frame
    volatile uint32_t    captured_pixels;   // Pixels written so far (updated atomically)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Snapshot capture in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

| Feld | Zugriffsmuster | Zweck |
|---|---|---|
| `file` | Geschützt durch `mutex` | Ziel für Rohpixeldaten |
| `error` | `volatile` | Wird bei einem `fwrite`-Fehler gesetzt; stoppt weitere Schreibvorgänge |
| `expected_pixels` | Nur-Lesen während der Aufnahme | Schwellenwert für den Abschluss des Frames |
| `captured_pixels` | `volatile`, wird im Flush-Callback aktualisiert | Fortschrittszähler; die Aufnahme endet, wenn ≥ `expected_pixels` |
| `mutex` | `xSemaphoreTake(mutex, 0)` (nicht blockierend) | Verhindert Race Conditions zwischen dem Flush-Callback (LVGL-Task auf Core 1) und dem Snapshot-Controller |
| `initialized` | Einmal gesetzt | Schützt vor der Verwendung vor dem ersten Lesen |
| `ongoing` | `volatile` | Einzelnes Flag, das die Aufnahme aktiviert; wird bei Abschluss oder bei einem Fehler gelöscht |

> ⚠️ Das Mutex wird innerhalb von `lvgl_flush_cb()` mit **Timeout Null** (`xSemaphoreTake(mutex, 0)`) erworben, um das LVGL-Render-Pipeline nicht zu blockieren. Wenn das Mutex zum Zeitpunkt des Flush vom Snapshot-Controller gehalten wird, wird der Flush-Zyklus normal abgeschlossen, ohne Snapshot-Daten für diesen Bereich zu schreiben.

---

## Datenfluss

### Lebenszyklus der Control-Events

```mermaid
sequenceDiagram
    participant HW as Hardware-Treiber<br/>(phy_buttons / phy_switch / phy_encoder / phy_potentiometer)
    participant CB as LVGL-Lese-Callback<br/>(button_read_cb / switch_read_cb / …)
    participant LVGL as LVGL-Task (Core 1)
    participant SCR as Aktive Ansicht

    LVGL->>CB: indev abfragen (bei jedem LVGL-Tick)
    CB->>HW: Hardwarezustand lesen
    HW-->>CB: Zustand / Wert
    alt Zustand geändert
        CB->>CB: control_event_t ausfüllen
        CB->>LVGL: lv_obj_send_event(screen, event_code, &evt)
        LVGL->>SCR: Ereignis mit control_event_t-Nutzdaten weiterleiten
        SCR->>SCR: Verarbeiten (Verzweigung nach family_id / btn_id / steps)
    else Keine Änderung
        CB-->>LVGL: data->state = RELEASED (no-op)
    end
```

### Zuordnung der Event-Codes nach Eingabefamilie

| Hardware | Read-Callback | LVGL-Event-Code | `family_id` | Verwendete Schlüsselfelder |
|---|---|---|---|---|
| Taster | `button_read_cb` | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` | `CONTROL_FAMILY_BUTTONS` | `btn_id` (0–2), `press_duration` |
| Drehgeber | `encoder_read_cb` | `LV_EVENT_KEY` | `CONTROL_FAMILY_ENCODER` | `steps` (±1 pro Event) |
| 4-Stufen-Schalter | `switch_read_cb` | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` | `CONTROL_FAMILY_SWITCH` | `btn_id` (0–3) |
| Potentiometer | `potentiometer_read_cb` | `LV_EVENT_POTENTIOMETER_CHANGED` | `CONTROL_FAMILY_POTENTIOMETER` | `steps` (auf den Wert 0–100 abgebildet) |
| Touch | `touch_read_cb` | Native LVGL-Pointer-Events | — | Nur LVGL-Koordinaten; kein `control_event_t` |

---

### Ablauf der Snapshot-Frame-Aufnahme (PiBot Pendant V1.0)

```mermaid
sequenceDiagram
    participant CTRL as Snapshot-Controller
    participant FLUSH as lvgl_flush_cb()<br/>(Core 1)
    participant FILE as SD-Datei

    CTRL->>CTRL: g_snapshot.ongoing = true setzen
    CTRL->>CTRL: FILE öffnen, expected_pixels festlegen

    loop Jeder LVGL-Render-Flush
        FLUSH->>FLUSH: g_snapshot.ongoing prüfen
        FLUSH->>FLUSH: xSemaphoreTake(mutex, 0)
        alt Mutex erhalten
            FLUSH->>FILE: fwrite(px_map, chunk by chunk, 120 B max)
            FLUSH->>FLUSH: captured_pixels += area_pixels
            alt captured_pixels >= expected_pixels
                FLUSH->>FLUSH: ongoing = false (Aufnahme abgeschlossen)
            end
            FLUSH->>FLUSH: xSemaphoreGive(mutex)
        else Mutex belegt
            FLUSH->>FLUSH: Schreiben überspringen, Rendern fortsetzen
        end
        FLUSH->>FLUSH: Normaler Bitmap-Transfer an LCD-Panel
    end
```

---

## Initialisierungsablauf

```mermaid
flowchart TD
    A["board_init() aufgerufen"] --> B["lv_init()"]
    B --> C["control_events_init()"]
    C --> D["LV_EVENT_SWITCH_PRESSED zugewiesen\nLV_EVENT_SWITCH_RELEASED zugewiesen\nLV_EVENT_POTENTIOMETER_CHANGED zugewiesen"]
    D --> E["init_lvgl()\nAnzeige- und Eingabegeräte registrieren"]
    E --> F["LVGL-Task startet (Core 1)"]
    F --> G["Eingabecallbacks werden bei jedem Tick abgefragt"]
    G --> H["control_event_t wird gefüllt und an die aktive Ansicht übergeben"]

    style C fill:#e3f2fd,stroke:#1565c0
    style D fill:#e8f5e9,stroke:#2e7d32
```

> ⚠️ **Kritische Einschränkung:** `control_events_init()` muss **nach** `lv_init()` und **vor** der Registrierung eines beliebigen Eingabegeräts aufgerufen werden. Ein Aufruf vor `lv_init()` führt dazu, dass `lv_event_register_id()` ungültige Codes zurückgibt; ein Aufruf nach der Registrierung der Indev-Geräte birgt das Risiko, dass Ereignisse ausgelöst werden, bevor die Codes gültig sind.

---

## Muster zur Ereignisbehandlung auf der Bildschirmseite

Die Bildschirme erhalten `control_event_t *` über das LVGL-Ereignissystem. Das kanonische Muster für einen Ereignishandler auf dem aktiven Bildschirm:

```c
// Example: handling inputs on the active screen
static void my_screen_event_cb(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    control_event_t *ctrl = (control_event_t *)lv_event_get_param(e);

    if (code == LV_EVENT_PRESSED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            switch (ctrl->btn_id) {
                case 0: /* Button 0 pressed */ break;
                case 1: /* Button 1 pressed */ break;
                case 2: /* Button 2 pressed */ break;
            }
        }
    }

    if (code == LV_EVENT_RELEASED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            // ctrl->press_duration holds hold time in ms
        }
    }

    if (code == LV_EVENT_SWITCH_PRESSED && ctrl != NULL) {
        // ctrl->btn_id is the switch position (0–3)
    }

    if (code == LV_EVENT_KEY && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_ENCODER) {
            // ctrl->steps is +1 (CW) or -1 (CCW)
        }
    }
}
```

CNC-spezifische Bildschirmbeispiele, die diese Ereignismuster behandeln, finden Sie in den Bildschirmimplementierungen der Dokumentation [CNC Common Screens](cnc_shared.md).

---

## Abhängigkeiten

```mermaid
graph LR
    CE["control_event.h"] -->|enthält| CT["control_types.h"]
    CT -->|enthält| LV["lvgl.h"]
    CTIMPL["control_types.c"] -->|enthält| CT
    SNAP["esp3d_snapshot.h"] -->|enthält| LV
    SNAP -->|enthält| FREERTOS["freertos/semphr.h\nfreertos/task.h"]

    BI["board_init.c"] -->|enthält| CE
    BI -->|enthält| CT
    BI -->|enthält| SNAP
    BI -->|verwendet| PHYS["bsp_physical_inputs\n(phy_buttons / phy_encoder\n/ phy_switch / phy_potentiometer)"]
```

| Abhängigkeit | Typ | Hinweise |
|---|---|---|
| `lvgl.h` | Externe Bibliothek | Stellt `lv_indev_t`, `lv_indev_type_t`, `lv_event_code_t`, `lv_event_register_id()` bereit |
| FreeRTOS (`semphr.h`, `task.h`) | ESP-IDF-Komponente | Nur für `snapshot_state_t` erforderlich; geschützt durch `ESP3D_SNAPSHOT_FEATURE` |
| [bsp_physical_inputs](bsp_physical_inputs.md) | BSP-Modul auf derselben Ebene | Physische Treiber, die von den Lese-Callbacks in `board_init.c` verwendet werden |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | BSP-Modul auf derselben Ebene | `board_init()` besitzt die Lese-Callbacks, die `control_event_t` erzeugen, und ruft `control_events_init()` auf |

---

## Design-Hinweise

### Warum pro Board Kopien statt einer gemeinsamen Header-Datei?

Jedes Board wird als unabhängige ESP-IDF-Komponente mit eigenem CMake-Geltungsbereich gebaut. Eine gemeinsame Komponente würde explizite komponentenübergreifende Includes erfordern und die Board-BSPs miteinander koppeln. Die Strategie mit einer Kopie pro Board hält jedes Board eigenständig und erlaubt künftigen Boards, `control_family_t` unabhängig zu erweitern oder abweichend zu gestalten, ohne andere zu beeinflussen.

### Warum eigene Event-Codes für Schalter und Potentiometer?

Die nativen LVGL-Button-Event-Codes (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`) eignen sich für Taster, weil das LVGL-Widget-System sie nicht auf der Bildschirmebene abfängt. Änderungen der Schalterstellung und Änderungen des Potentiometerwerts haben jedoch kein LVGL-Äquivalent und benötigen eigene Codes, damit die Bildschirm-Handler sie eindeutig weiterleiten können. `lv_event_register_id()` stellt sicher, dass die zugewiesenen Codes niemals mit aktuellen oder zukünftigen LVGL-internen Codes kollidieren.

### Wahl der Event-Codes: Taster gegenüber Schaltern

Taster verwenden `LV_EVENT_PRESSED`/`LV_EVENT_RELEASED` (standardmäßige LVGL-Codes) anstelle eigener Codes. Das ist beabsichtigt: Taster passen natürlich zum Press-/Release-Modell von LVGL, und vorhandene LVGL-Widgets, die auf dem Bildschirmobjekt auf diese Events lauschen, reagieren korrekt. Die Nutzdaten von `control_event_t` (`family_id = CONTROL_FAMILY_BUTTONS`, `btn_id`) liefern genügend Kontext, damit die Bildschirme Taster-Events von anderen Press-/Release-Quellen unterscheiden können.

### Design der Snapshot-Aufnahme (PiBot Pendant V1.0)

Der Snapshot erfasst die Roh-Pixeldaten während des LVGL-Flush-Zyklus und nicht danach, wodurch ein zweiter Renderdurchlauf vermieden wird. Das nicht blockierende Mutex (`timeout = 0`) in `lvgl_flush_cb` ist entscheidend: Es stellt sicher, dass die Display-Pipeline nie blockiert, während sie auf den Snapshot-Controller wartet. Es ist akzeptabel, einen Flush-Zyklus während der Aufnahme zu verpassen — die Pixeldaten verpasster Flushes werden für diesen Renderbereich einfach nicht erfasst —, und die Fertigstellungsprüfung (`captured_pixels >= expected_pixels`) behandelt Frames mit teilweisem Flush korrekt.
