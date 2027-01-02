---
title: "BSP-Board-Initialisierung — Physische Eingänge"
---

# BSP-Board-Initialisierung — Physische Eingänge

## Übersicht

Das Modul `bsp_board_initialization_inputs` enthält die vier Lese-Callbacks für die LVGL-Eingabegeräte (indev), die den rohen Zustand der physischen Hardware in das Ereignissystem von LVGL auf dem Board **PiBot CNC Pendant v1.0** überbrücken. Es ist das einzige Board in der Multi-Board-Firmware, das dieses Modul enthält, denn es ist das einzige Ziel, das zusätzlich zu einem Touchscreen über ein vollständiges physisches Bedienpanel verfügt.

Die hier definierten vier Callbacks sind:

| Callback | Guard | Physisches Gerät | LVGL-Indev-Typ |
|---|---|---|---|
| `button_read_cb` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 3 Taster | `LV_INDEV_TYPE_BUTTON` |
| `encoder_read_cb` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Quadratur-Drehgeber | `LV_INDEV_TYPE_ENCODER` |
| `switch_read_cb` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Wahlschalter mit 4 Positionen | `LV_INDEV_TYPE_BUTTON` |
| `potentiometer_read_cb` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Analoges Potentiometer (ADC) | `LV_INDEV_TYPE_POINTER` |

Alle vier Callbacks folgen demselben Designvertrag:

1. **Lesen** des rohen Hardwarezustands aus dem zugrunde liegenden physischen Treiber (siehe [bsp_physical_inputs.md](bsp_physical_inputs.md)).
2. **Validieren** von Zustandsänderungen mit Flankenerkennung — nur Übergänge lösen Ereignisse aus, nicht dauerhaft anliegende Pegel.
3. **Steuern** der Ereignisse über den `activity_manager`, damit die erste Eingabe nach einem Display-Timeout den Bildschirm aufweckt, ohne eine funktionale Aktion auszulösen.
4. **Senden** einer typisierten `control_event_t`-Nutzlast an die aktive LVGL-Ansicht über `lv_obj_send_event()`.

Die Callbacks werden in `init_lvgl()` *registriert* (siehe [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)), und die benutzerdefinierten LVGL-Ereigniscodes, die sie verwenden, werden von `control_events_init()` registriert (siehe [bsp_bsp_control_events.md](bsp_bsp_control_events.md)).

---

## Modulstandort

| Attribut | Wert |
|---|---|
| **Quelldatei** | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` |
| **Board** | nur `pibot_pendant_v1_0` |
| **Übergeordnetes Modul** | [bsp_board_initialization.md](bsp_board_initialization.md) |
| **Geschwistermodule** | [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md), [bsp_board_initialization_display.md](bsp_board_initialization_display.md), [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) |
| **Physische Treiber** | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Ereignistypen** | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |

---

## Architekturübersicht

```mermaid
graph TD
    subgraph BSP_Layer["BSP - pibot_pendant_v1_0"]
        BI["board_init()"]
        IL["init_lvgl()"]
        CE["control_events_init()"]

        subgraph Callbacks["Eingabe-Callbacks (dieses Modul)"]
            BRC["button_read_cb()"]
            ERC["encoder_read_cb()"]
            SRC["switch_read_cb()"]
            PRC["potentiometer_read_cb()"]
        end
    end

    subgraph Physical_Drivers["Physische Eingabetreiber\nbsp_physical_inputs"]
        PB["phy_buttons_read()"]
        PE["phy_encoder_read()"]
        PS["phy_switch_read()"]
        PP["phy_potentiometer_read()"]
    end

    subgraph LVGL_Layer["LVGL-Indev-Framework"]
        BINDEV["button_indev\nLV_INDEV_TYPE_BUTTON"]
        EINDEV["encoder_indev\nLV_INDEV_TYPE_ENCODER"]
        SINDEV["switch_indev\nLV_INDEV_TYPE_BUTTON"]
        PINDEV["potentiometer_indev\nLV_INDEV_TYPE_POINTER"]
    end

    subgraph Application["Anwendungsschicht"]
        AM["activity_manager\nactivity_process_event()"]
        AS["Aktiver LVGL-Bildschirm\nlv_screen_active()"]
    end

    BI --> IL
    BI --> CE
    IL --> BINDEV & EINDEV & SINDEV & PINDEV

    BINDEV -- "read_cb-Abfrage" --> BRC
    EINDEV -- "read_cb-Abfrage" --> ERC
    SINDEV -- "read_cb-Abfrage" --> SRC
    PINDEV -- "read_cb-Abfrage" --> PRC

    BRC --> PB
    ERC --> PE
    SRC --> PS
    PRC --> PP

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC -- "control_event_t\nLV_EVENT_PRESSED / RELEASED" --> AS
    ERC -- "control_event_t\nLV_EVENT_KEY" --> AS
    SRC -- "control_event_t\nLV_EVENT_SWITCH_PRESSED / RELEASED" --> AS
    PRC -- "control_event_t\nLV_EVENT_POTENTIOMETER_CHANGED" --> AS
```

---

## Datenfluss

```mermaid
flowchart LR
    HW["Physische Hardware\nGPIO / PCNT / ADC"]

    subgraph PHY["phy_*-Treiber"]
        PB["phy_buttons_read(states[3])"]
        PE["phy_encoder_read(&clicks)"]
        PS["phy_switch_read(states[4])"]
        PP["phy_potentiometer_read(&adc_value)"]
    end

    subgraph CBACKS["BSP-Callbacks (dieses Modul)"]
        BRC["button_read_cb\nFlankenerkennung x3\nWake-up-Gating\npress_duration-Verfolgung"]
        ERC["encoder_read_cb\nadaptive Geschwindigkeitsdrosselung\nOption zum Umkehren der Drehrichtung\nmax. 5 Ereignisse / Abfrage"]
        SRC["switch_read_cb\nFlankenerkennung x4\nAblehnung ungültiger Zustände"]
        PRC["potentiometer_read_cb\nADC-Zuordnung auf 0..100\nadaptiver Schwellwert\nRichtungsverfolgung"]
    end

    subgraph EVENTS["LVGL-Ereignisse, die an die aktive Ansicht weitergeleitet werden"]
        E1["LV_EVENT_PRESSED\nLV_EVENT_RELEASED\n(CONTROL_FAMILY_BUTTONS)"]
        E2["LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"]
        E3["LV_EVENT_SWITCH_PRESSED\nLV_EVENT_SWITCH_RELEASED\n(CONTROL_FAMILY_SWITCH)"]
        E4["LV_EVENT_POTENTIOMETER_CHANGED\n(CONTROL_FAMILY_POTENTIOMETER)"]
    end

    AM["activity_manager\nwake-up-Arbitrierung"]

    HW --> PB & PE & PS & PP
    PB --> BRC
    PE --> ERC
    PS --> SRC
    PP --> PRC

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC --> E1
    ERC --> E2
    SRC --> E3
    PRC --> E4
```

---

## Payload von `control_event_t`

Alle vier Callbacks füllen eine `control_event_t`-Struktur und übergeben sie als User-Data-Pointer des LVGL-Events. Der empfangende Bildschirm prüft `family_id`, um die Eingabequelle zu unterscheiden, wenn mehrere indev-Typen gleichzeitig aktiv sind.

```c
typedef struct {
    lv_indev_t      *indev;          // Handle of the LVGL indev that fired
    uint32_t         btn_id;         // Button / switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type
    control_family_t family_id;      // BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;          // Encoder: +/-1 per click  |  Potentiometer: 0-100
    uint32_t         press_duration; // Buttons: hold time ms    |  others: 0
} control_event_t;
```

| Callback | `btn_id` | `family_id` | `steps` | `press_duration` |
|---|---|---|---|---|
| `button_read_cb` | 0 / 1 / 2 | `CONTROL_FAMILY_BUTTONS` | 0 | ms seit dem Druck |
| `encoder_read_cb` | 0 | `CONTROL_FAMILY_ENCODER` | +1 oder -1 | 0 |
| `switch_read_cb` | 0 / 1 / 2 / 3 | `CONTROL_FAMILY_SWITCH` | 0 | 0 |
| `potentiometer_read_cb` | 0 | `CONTROL_FAMILY_POTENTIOMETER` | 0-100 | 0 |

---

## Details zu den Callbacks

### `button_read_cb`

**Guard:** `ESP3D_HARDWARE_BUTTONS_FEATURE`  
**Verwaltet:** 3 Tasten (Indizes 0, 1, 2)  
**LVGL-indev-Typ:** `LV_INDEV_TYPE_BUTTON`

Der Callback verwendet eine vollständige Flankenerkennung über alle drei Tasten innerhalb eines einzelnen LVGL-Polls. Er verarbeitet absichtlich **alle Losflanken vor allen Druckflanken**, um zu vermeiden, dass Übergänge verloren gehen, wenn beide im selben Poll-Fenster auftreten.

#### Zustandsvariablen

| Variable | Zweck |
|---|---|
| `last_states[3]` | Bisheriger Tastenstatus pro Taste (Flankenerkennung) |
| `button_consumed_for_wakeup[3]` | Markiert einen Druck, der ein Aufwachen verursacht hat — die zugehörige Losflanke wird ebenfalls unterdrückt |
| `press_start_time[3]` | Zeitstempel (ms) des jeweiligen Druckbeginns, wird zur Berechnung von `press_duration` beim Loslassen verwendet |
| `button_events[3]` | Vorab allozierte `control_event_t` pro Taste; `btn_id` = 0/1/2, `family_id` = `CONTROL_FAMILY_BUTTONS` |

#### Ablauf

```mermaid
flowchart TD
    A["button_read_cb wird aufgerufen"] --> B["phy_buttons_read(states[3])"]
    B -- "ESP_ERR" --> Z["return - keine Ereignisse"]
    B -- "ESP_OK" --> C

    C["Durchlauf 1: alle Buttons auf RELEASE prüfen\nlast=pressed AND current=released"] --> D{{"Übergang für Button i\ngefunden?"}}
    D -- "ja" --> E{"consumed_for_wakeup[i]?"}
    E -- "ja" --> F["Flag löschen\nRelease-Ereignis überspringen"]
    E -- "nein" --> G["activity_process_event()\npress_duration berechnen\nLV_EVENT_RELEASED mit control_event_t senden"]
    D -- "nein" --> H["Weiter zu Durchlauf 2"]
    F --> H
    G --> H

    H["Durchlauf 2: alle Buttons auf PRESS prüfen\nlast=released AND current=pressed"] --> I{{"Übergang für Button i\ngefunden?"}}
    I -- "ja" --> J{"activity_process_event()\ngibt true zurück?"}
    J -- "true (aktiv)" --> K["press_start_time speichern\nLV_EVENT_PRESSED mit control_event_t senden"]
    J -- "false (Wake-up)" --> L["consumed_for_wakeup[i]=true setzen\nEreignis unterdrücken"]
    I -- "nein" --> M["Ende"]
    K --> M
    L --> M
```

#### Versendete Ereignisse

| LVGL-Ereignis | Bedingung |
|---|---|
| `LV_EVENT_PRESSED` | Steigende Flanke, System war bereits aktiv |
| `LV_EVENT_RELEASED` | Fallende Flanke, das Drücken war kein Aufwecken |

---

### `encoder_read_cb`

**Guard:** `ESP3D_HARDWARE_ENCODER_FEATURE`  
**Verwaltet:** Einzelnen Quadratur-Drehgeber (auf ESP32 PCNT basierend)  
**LVGL-Indev-Typ:** `LV_INDEV_TYPE_ENCODER`

Der Encoder-Treiber sammelt die Impulse zwischen den Abfragen. Dieser Callback wandelt die akkumulierte Zählung in gedrosselte `LV_EVENT_KEY`-Ereignisse um und verwendet dafür ein adaptives Geschwindigkeitssystem, das die Latenz bei schnellen Drehungen verringert, während Rauschen bei langsamen Drehungen weiterhin gefiltert wird.

#### Adaptive Schwellenwerte für die Geschwindigkeit

| `time_since_last` | Angewendetes `min_interval` | Wirkung |
|---|---|---|
| >= `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Langsame Drehung — gelockertes Gating |
| >= `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Normale Drehung |
| >= `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Schnelle Drehung |
| < `ENCODER_SPEED_THRESHOLD_FAST_MS` | 10 ms | Sehr schnell — minimale Unterdrückung |

Pro Abfragezyklus werden höchstens **5 Ereignisse** erzeugt, um eine Sättigung der LVGL-Warteschlange bei schnellen Drehungen zu verhindern.

#### Ablauf

```mermaid
flowchart TD
    A["encoder_read_cb aufgerufen"] --> B["phy_encoder_read(&clicks)"]
    B -- "clicks == 0" --> Z["data->RELEASED, return"]
    B -- "clicks != 0" --> C

    C["Aktivitäts-Drosselung: 100-ms-Fenster"] --> D{"activity_process_event()\nAufwachen?"}
    D -- "Aufwachen (false)" --> Z2["Alle Encoder-Ereignisse ignorieren\ndata->RELEASED, return"]
    D -- "aktiv (true)" --> E

    E["time_since_last = now - last_output_time"] --> F{"< 10 ms?"}
    F -- "ja" --> Z3["Überspringen: zu schnell\ndata->RELEASED, return"]
    F -- "nein" --> G

    G["min_interval auswählen\nbasierend auf time_since_last"] --> H{"time_since_last\n>= min_interval?"}
    H -- "nein" --> Z4["Überspringen\ndata->RELEASED, return"]
    H -- "ja" --> I

    I["ENCODER_INVERT_ROTATION-Flag anwenden\nstep = +/-1, key = LV_KEY_RIGHT/LEFT\nevents_to_send = min(abs_clicks, 5)"] --> J["Schleife: N x LV_EVENT_KEY senden\nmit control_event_t.steps = step"]
    J --> K["last_output_time nach jedem Ereignis aktualisieren"]
```

#### Ausgelöste Events

| LVGL-Event | `data->key` | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_KEY` (im Uhrzeigersinn) | `LV_KEY_RIGHT` | +1 |
| `LV_EVENT_KEY` (gegen den Uhrzeigersinn) | `LV_KEY_LEFT` | -1 |

---

### `switch_read_cb`

**Bedingung:** `ESP3D_HARDWARE_SWITCH_FEATURE`  
**Verwaltet:** Wahlschalter mit 4 Positionen (Indizes 0, 1, 2, 3)  
**LVGL-Indev-Typ:** `LV_INDEV_TYPE_BUTTON`

Der Wahlschalter kodiert eine physische Position durch genau einen aktiven GPIO von vier. Der Callback prüft den eingelesenen Wert, verwirft ungültige Zustände (z. B. mehrere gleichzeitig aktive Positionen während des mechanischen Prellens) und löst bei einem Positionswechsel ein Press-Event aus sowie ein Release-Event, wenn die alte Position nicht mehr aktiv ist.

> **Wichtig:** Ungültige Zustände (`ESP_ERR_INVALID_RESPONSE`) werden *ohne* Aufruf von `activity_process_event()` verworfen. Auf diese Weise werden ungewollte Display-Aktivierungen während mechanischer Schalterübergänge verhindert.

#### Ablauf

```mermaid
flowchart TD
    A["switch_read_cb aufgerufen"] --> B["phy_switch_read(states[4])"]
    B -- "ESP_ERR_INVALID_RESPONSE" --> W["Warnung protokollieren\nKEINE Aktivität auslösen\nreturn"]
    B -- "Anderes ESP_ERR" --> E2["Fehler protokollieren, return"]
    B -- "ESP_OK" --> C

    C["Nach RELEASE scannen\nlast=true AND current=false"] --> D{{"Position i losgelassen?"}}
    D -- "ja" --> F["LV_EVENT_SWITCH_RELEASED senden\nlast_states[i]=false\nreturn"]
    D -- "kein Treffer" --> G

    G["Nach PRESS scannen\nlast=false AND current=true"] --> H{{"Position i gedrückt?"}}
    H -- "Ja" --> I["activity_process_event()\nLV_EVENT_SWITCH_PRESSED senden\nlast_states[i]=true\nreturn"]
    H -- "Keine Übereinstimmung" --> Z["Keine Änderung"]
```

#### Weitergeleitete Events (zur Laufzeit registrierte benutzerdefinierte Codes)

| LVGL-Event | Registriert durch |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` via `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` via `lv_event_register_id()` |

---

### `potentiometer_read_cb`

**Guard:** `ESP3D_HARDWARE_POTENTIOMETER_FEATURE`  
**Verwaltet:** Einen einzelnen analogen Potentiometer an einem ADC-Kanal des ESP32  
**LVGL-Indev-Typ:** `LV_INDEV_TYPE_POINTER`

Der Potentiometer liefert eine kontinuierliche 12-Bit-ADC-Messung (0–4095), die auf einen Wertebereich von 0–100 als Ganzzahl abgebildet wird. ADC-Messungen enthalten thermisches und elektrisches Rauschen, das um eine stabile mechanische Position schwanken kann. Der Callback verwendet einen adaptiven Schwellwert, der sich bei aktiver Verwendung verengt und bei Inaktivität wieder lockert, um echte Bewegung vom Rauschen zu trennen.

#### Logik des adaptiven Schwellwerts

| Bedingung | Schwellwert | Begründung |
|---|---|---|
| Nach `POT_INACTIVITY_THRESHOLD_MS` ohne Aktivität | `POT_WAKE_THRESHOLD_MAPPED` (hoch) | Rauschen im Ruhezustand darf das Display nicht aufwecken |
| Richtungswechsel (aktive Verwendung) | 1 | Wechsel sofort erfassen, damit die Benutzeroberfläche reaktionsschnell bleibt |
| Abwärtsbewegung (100 bis 0) während der aktiven Verwendung | 2 | Etwas empfindlicher bei Abwärtsbewegung |
| Aufwärtsbewegung (0 bis 100) während der aktiven Verwendung | 3 | Standard-Schwellwert bei Aufwärtsbewegung |

#### Ablauf

```mermaid
flowchart TD
    A["potentiometer_read_cb aufgerufen"] --> B["phy_potentiometer_read(&adc_value)"]
    B -- "ESP_ERR_INVALID_RESPONSE\nkeine Änderung auf Treiberebene" --> Z["data->RELEASED, zurückkehren"]
    B -- "Anderer ESP_ERR" --> E2["Fehler protokollieren\ndata->RELEASED, zurückkehren"]
    B -- "ESP_OK" --> C

    C["mapped = adc_value x 100 / 4095"] --> D{"Erster Lesevorgang\nInitialisierung?"}
    D -- "ja" --> INIT["last_mapped_value = mapped speichern\nlast_activity_time = now speichern\nRELEASED zurückgeben"]
    D -- "nein" --> E

    E["delta = mapped - last_mapped_value\nRichtungswechsel erkennen"] --> F

    F{"Inaktiv > POT_INACTIVITY_THRESHOLD_MS?"}
    F -- "ja" --> G["threshold = POT_WAKE_THRESHOLD_MAPPED"]
    F -- "nein" --> H{"Richtung geändert?"}
    H -- "ja" --> I["threshold = 1"]
    H -- "nein, delta < 0" --> J["threshold = 2"]
    H -- "nein, delta >= 0" --> K["threshold = 3"]

    G & I & J & K --> L{"abs(delta) >= threshold?"}
    L -- "nein" --> Z2["data->RELEASED"]
    L -- "ja" --> M["last_activity_time aktualisieren\nactivity_process_event()\ncontrol_event_t.steps = mapped\nLV_EVENT_POTENTIOMETER_CHANGED senden\nlast_mapped_value + Richtung aktualisieren"]
```

#### Ausgelöste Events (zur Laufzeit registrierte benutzerdefinierte Codes)

| LVGL Event | Registriert durch | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` über `lv_event_register_id()` | Zugeordneter Wert 0–100 |

---

## Integration in den Activity Manager

Jeder Callback arbeitet mit `activity_process_event()` aus der Komponente `esp3d_activity_manager` zusammen. Die Funktion setzt gleichzeitig den Inaktivitäts-Timer zurück **und** gibt einen Boolean-Wert zurück, der angibt, ob das System bereits aktiv war:

- `true` — das System war aktiv; das Event normal verarbeiten und an die Benutzeroberfläche weiterleiten.
- `false` — dieses Event *verursachte* das Aufwachen; das Event ohne Ausgabe verarbeiten und nicht an die Benutzeroberfläche weiterleiten.

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Tick
    participant CB as Eingabe-Callback
    participant AM as activity_manager
    participant SCR as Aktive Ansicht

    Note over LVGL,SCR: Display-Timeout - Ansicht im Schlafmodus
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: false (schlief, jetzt wach)
    CB->>CB: Ereignis als consumed_for_wakeup markieren
    CB-->>LVGL: data->RELEASED (Ereignis unterdrückt)

    Note over LVGL,SCR: Normaler aktiver Betrieb
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: true (bereits aktiv)
    CB->>SCR: lv_obj_send_event(screen, LV_EVENT_*, &control_event_t)
    SCR-->>CB: LV_RES_OK
```

Der Switch-Callback ruft `activity_process_event()` bei ungültigen Zuständen **nicht** auf, wodurch störgeräuscbedingte Wake-ups beim mechanischen Prellen verhindert werden.

---

## Zusammenfassung der LVGL-Indev-Registrierung

Die folgende Tabelle zeigt, wie jeder Indev in `init_lvgl()` konfiguriert ist. Die Indevs für Buttons und Switches verwenden Dummy-Punktkoordinaten `{-1, -1}`, da das Event-Routing manuell über `lv_obj_send_event()` erfolgt und so die interne Hit-Testung von LVGL (Button-zu-Punkt) umgangen wird.

| Indev-Handle | `lv_indev_type_t` | `read_cb` | Zusätzliche Konfiguration |
|---|---|---|---|
| `button_indev` | `LV_INDEV_TYPE_BUTTON` | `button_read_cb` | `button_points[3]` alle auf `{-1, -1}` gesetzt |
| `encoder_indev` | `LV_INDEV_TYPE_ENCODER` | `encoder_read_cb` | — |
| `switch_indev` | `LV_INDEV_TYPE_BUTTON` | `switch_read_cb` | `switch_points[4]` alle auf `{-1, -1}` gesetzt |
| `potentiometer_indev` | `LV_INDEV_TYPE_POINTER` | `potentiometer_read_cb` | — |

---

## Feature-Guards zur Compile-Zeit

Jeder Callback und die zugehörige Indev-Registrierung sind einzeln in Feature-Guards eingebettet, sodass das Ziel `pibot_pendant_v1_0` mit einer beliebigen Auswahl aktivierter physischer Eingänge gebaut werden kann.

```mermaid
graph LR
    subgraph Guards["Feature-Guards - CMakeLists.txt"]
        F1["ESP3D_HARDWARE_BUTTONS_FEATURE"]
        F2["ESP3D_HARDWARE_ENCODER_FEATURE"]
        F3["ESP3D_HARDWARE_SWITCH_FEATURE"]
        F4["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"]
    end

    F1 --> BRC["button_read_cb\n+ Registrierung von button_indev"]
    F2 --> ERC["encoder_read_cb\n+ Registrierung von encoder_indev"]
    F3 --> SRC["switch_read_cb\n+ Registrierung von switch_indev"]
    F4 --> PRC["potentiometer_read_cb\n+ Registrierung von potentiometer_indev"]
```

---

## Kontext der Initialisierungssequenz

Diese Callbacks werden als letzter Hardware-Schritt innerhalb von `init_lvgl()` registriert, das selbst nahe am Ende von `board_init()` aufgerufen wird. `control_events_init()` muss *nach* `init_lvgl()` ausgeführt werden, weil `lv_event_register_id()` voraussetzt, dass LVGL zuerst initialisiert wurde.

```mermaid
sequenceDiagram
    participant APP as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant DISP as Display-Treiber
    participant PHY as phy_*-Treiber
    participant IL as init_lvgl()
    participant CE as control_events_init()

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>DISP: backlight_configure() + ili9341_spi_configure()
    BI->>BI: init_touch_controller()         [wenn TOUCH_FEATURE]
    BI->>PHY: phy_buttons_configure()        [wenn BUTTONS]
    BI->>PHY: phy_encoder_configure()        [wenn ENCODER]
    BI->>PHY: phy_switch_configure()         [wenn SWITCH]
    BI->>PHY: phy_potentiometer_configure()  [wenn POTENTIOMETER]
    BI->>PHY: buzzer_configure()             [wenn BUZZER]
    BI->>IL: init_lvgl()
    Note over IL: Registriert button_read_cb,<br/>encoder_read_cb,<br/>switch_read_cb,<br/>potentiometer_read_cb<br/>als LVGL-Indev-Lese-Callbacks
    IL-->>BI: ESP_OK
    BI->>CE: control_events_init()
    Note over CE: lv_event_register_id() für<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED
    CE-->>BI: fertig
    BI-->>APP: ESP_OK
```

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Übergeordnetes Modul — Orchestrierung von `board_init()`, Übersicht über alle Boards |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Geschwisterdokumentation — Implementierung von `init_lvgl()`; hier werden diese Callbacks registriert |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | Geschwisterdokumentation — `lvgl_flush_cb`, `notify_lvgl_flush_ready`, Display-Pipeline |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Geschwisterdokumentation — `touch_read_cb`, `init_touch_controller()` |
| [bsp_physical_inputs.md](bsp_physical_inputs.md) | Physische Treiberebene: `phy_buttons`, `phy_encoder`, `phy_potentiometer`, `phy_switch` |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Typ `control_event_t`, `control_events_init()`, benutzerdefinierte LVGL-Event-IDs |
