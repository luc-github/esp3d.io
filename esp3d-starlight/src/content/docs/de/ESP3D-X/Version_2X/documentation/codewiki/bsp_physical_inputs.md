---
title: "BSP Physical Inputs"
---

# BSP Physical Inputs

Das Modul `bsp_physical_inputs` stellt Treiber auf niedriger Ebene für die physischen Eingabegeräte des PiBot CNC Pendant (`pibot_pendant_v1_0`) bereit. Es kapselt vier verschiedene Hardware-Peripheriegeräte — Taster, einen Drehgeber, ein analoges Potentiometer und einen 4-stufigen Drehschalter — in einer einheitlichen Konfigurations-/Lese-API, die von der BSP-Schicht verwendet wird.

Diese Treiber liegen am unteren Ende des Eingabestapels: Sie verwalten den Lebenszyklus der Hardware-Peripheriegeräte (GPIO, PCNT, ADC) und stellen einfache Lesefunktionen bereit. Die Board-Init-Callbacks der BSP wandeln diese Lesevorgänge in LVGL-Ereignisse für Eingabegeräte um und leiten sie als typisierte `control_event_t`-Structs an die aktive Ansicht weiter.

---

## Position des Moduls in der HAL

```mermaid
graph TD
    subgraph Application["Anwendungsschicht"]
        CNC["CNC-Ansichten<br/>(Status, Jog, Makros…)"]
    end

    subgraph BSP["BSP-Schicht - pibot_pendant_v1_0"]
        BINIT["board_init.c<br/>button_read_cb / encoder_read_cb<br/>potentiometer_read_cb / switch_read_cb"]
        CE["control_event_t<br/>+ eigene LVGL-Events"]
        CTI["control_events_init()"]
    end

    subgraph PHY["bsp_physical_inputs - Treiber für physische Eingaben"]
        BTN["phy_buttons<br/>GPIO-Entprelltes Lesen"]
        ENC["phy_encoder<br/>PCNT-Quadraturdekodierung"]
        POT["phy_potentiometer<br/>ADC-Einzelmessung + Filter"]
        SW["phy_switch<br/>GPIO-Positionsdekodierung"]
    end

    subgraph HW["ESP32-Hardware-Peripherie"]
        GPIO["GPIO"]
        PCNT["PCNT-Einheit"]
        ADC["ADC Oneshot"]
    end

    CNC -- "LV_EVENT_PRESSED/KEY<br/>LV_EVENT_SWITCH_PRESSED/RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED" --> BINIT
    BINIT -- "phy_buttons_read()" --> BTN
    BINIT -- "phy_encoder_read()" --> ENC
    BINIT -- "phy_potentiometer_read()" --> POT
    BINIT -- "phy_switch_read()" --> SW
    BTN --> GPIO
    SW --> GPIO
    ENC --> PCNT
    POT --> ADC
    CTI --> CE
    CE --> BINIT
```

> **Geltungsbereich des Boards:** Diese Treiber werden ausschließlich von `pibot_pendant_v1_0` verwendet. Reine Touchscreen-Boards (z. B. `esp32s3_8048s043c`, `esp32_2432s028r`) instanziieren keinen `phy_*`-Treiber. Siehe [bsp_board_initialization.md](bsp_board_initialization.md) für den vollständigen Board-Init-Kontext und [bsp_bsp_control_events.md](bsp_bsp_control_events.md) für die Event-Routing-Schicht.

---

## Komponentenarchitektur

```mermaid
graph LR
    subgraph bsp_physical_inputs
        subgraph phy_buttons["phy_buttons"]
            BC["phy_buttons_config.h<br/>phy_buttons_config_t"]
            BH["phy_buttons.h<br/>konfigurieren / lesen"]
        end
        subgraph phy_encoder["phy_encoder"]
            EC["phy_encoder_config.h<br/>phy_encoder_config_t"]
            EH["phy_encoder.h<br/>konfigurieren / lesen / deinit"]
            EI["phy_encoder.c<br/>PCNT + ISR-Warteschlange"]
        end
        subgraph phy_potentiometer["phy_potentiometer"]
            PC["phy_potentiometer_config.h<br/>phy_potentiometer_config_t"]
            PH["phy_potentiometer.h<br/>konfigurieren / lesen"]
        end
        subgraph phy_switch["phy_switch"]
            SC["phy_switch_config.h<br/>phy_switch_config_t"]
            SH["phy_switch.h<br/>konfigurieren / lesen / get_state"]
        end
    end

    BC --> BH
    EC --> EH
    EH --> EI
    PC --> PH
    SC --> SH
```

Jeder Sub-Treiber folgt dem gleichen Muster:

| Datei | Rolle |
|---|---|
| `phy_<device>_config.h` | Konfigurationsstruktur (Pins, Timing, ADC-Parameter) |
| `phy_<device>.h` | Öffentliche API-Deklarationen |
| `phy_<device>.c` | Implementierung; enthält den statischen Hardware-Zustand |

---

## Treiberreferenz

### phy_buttons — Taster

**Dateien:** `hardware/common/drivers/phy_buttons/`

#### Konfiguration

```c
typedef struct {
    gpio_num_t button_pins[3];  // GPIO pins for the 3 buttons
    bool pullups_enabled;       // Enable internal pull-up resistors
    uint32_t debounce_ms;       // Debounce window (milliseconds)
    bool active_low;            // true → pressed = GPIO low
} phy_buttons_config_t;
```

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_buttons_configure(config)` | Initialisiert die GPIO-Pins gemäß Konfiguration |
| `phy_buttons_read(bool states[3])` | Liest alle 3 Tasten mit Debouncing; setzt `states[i] = true`, wenn eine Taste gedrückt ist |

#### Hinweise zum Verhalten
- Alle drei Tasten werden in einem einzigen Aufruf gelesen; das BSP verarbeitet gedrückte und gelöste Tasten in getrennten Durchläufen, um das Verpassen von Ereignissen mit mehreren Tasten zu vermeiden.
- `active_low = true` ist der Hardware-Standard am Handbediengerät (die Tasten ziehen den GPIO auf GND, wenn sie gedrückt werden, Pull-ups aktiviert).

---

### phy_encoder — Drehgeber

**Dateien:** `hardware/common/drivers/phy_encoder/`

#### Konfiguration

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool pullups_enabled;           // Enable internal pull-ups
    uint32_t debounce_us;           // (reserved — PCNT glitch filter used instead)
    uint32_t min_step_interval_us;  // (reserved — adaptive throttle in BSP)
    uint32_t steps_per_rev;         // Pulses per full revolution (informational)
    int32_t pcnt_high_limit;        // PCNT counter upper wrap limit
    int32_t pcnt_low_limit;         // PCNT counter lower wrap limit
    uint32_t pcnt_glitch_ns;        // Glitch filter threshold (nanoseconds)
} phy_encoder_config_t;
```

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_encoder_configure(config)` | Erstellt die PCNT-Einheit, zwei Quadraturkanäle, den Glitchfilter, Watchpoint-Callbacks und startet die Zählung |
| `phy_encoder_read(int32_t *steps)` | Gibt die Anzahl Klicks seit dem letzten Aufruf zurück; löscht den PCNT-Zähler |
| `phy_encoder_get_total_steps(int32_t *total)` | Gibt die absolut kumulierte Klickanzahl seit der Initialisierung zurück |
| `phy_encoder_reset_steps()` | Setzt den kumulierten Zähler auf null und löscht die PCNT-Einheit |
| `phy_encoder_get_config(config)` | Kopiert die aktive Konfiguration in die vom Aufrufer bereitgestellte Struktur |
| `phy_encoder_deinit()` | Stoppt, deaktiviert und löscht die PCNT-Einheit; gibt die Ereigniswarteschlange frei |

#### Intern: PCNT-Quadraturdekodierung

```mermaid
sequenceDiagram
    participant HW as "Encoder-Pins (A, B)"
    participant PCNT as "PCNT-Einheit (ESP-IDF)"
    participant ISR as "encoder_pcnt_on_reach (ISR)"
    participant Q as "FreeRTOS-Warteschlange"
    participant Read as "phy_encoder_read()"

    HW->>PCNT: Flankenwechsel an A/B
    PCNT->>PCNT: Quadraturdekodierung (±1 pro Klick, 4X-Modus)
    PCNT-->>ISR: Watchpoint erreicht (oberer/unterer Grenzwert)
    ISR->>Q: xQueueSendFromISR(watch_point_value)
    Read->>PCNT: pcnt_unit_get_count()
    Read->>Q: Watch-Ereignisse abarbeiten → Reset, wenn Grenzwert erreicht
    Read->>Read: accumulated += raw_count<br/>clicks = accumulated/4 − last_clicks
    Read->>PCNT: pcnt_unit_clear_count()
    Read-->>BSP: Klick-Differenz
```

- **4X-Modus** — beide Flanken von A und B werden gezählt, was 4 Impulse pro mechanischer Rastung ergibt.
- **Grenzüberwachungspunkte** (`pcnt_high_limit`, `pcnt_low_limit`) lösen einen ISR aus, wenn der Zähler überläuft; die ISR reiht das Ereignis in die Warteschlange ein, damit `phy_encoder_read()` den Akkumulator bei der nächsten Abfrage zurücksetzen kann.
- **Störfilter** — ein Hardwarefilter mit 500 ns (fest codiert, überschreibt `pcnt_glitch_ns`) unterdrückt Kontaktprellungen auf PCNT-Ebene.
- **Interrupt-Priorität 1** wird verwendet, um die IRQ-Latenz des Encoders niedrig zu halten, ohne mit Peripheriegeräten höherer Priorität in Konflikt zu geraten.

---

### phy_potentiometer — Analoges Potentiometer

**Dateien:** `hardware/common/drivers/phy_potentiometer/`

#### Konfiguration

```c
typedef struct {
    gpio_num_t pin;              // GPIO / ADC input pin
    adc_channel_t channel;       // ESP-IDF ADC channel
    adc_bitwidth_t width;        // ADC resolution (e.g. ADC_BITWIDTH_12)
    adc_atten_t atten;           // Input attenuation (e.g. ADC_ATTEN_DB_12)
    bool filter_enabled;         // Enable multi-sample averaging
    uint32_t filter_samples;     // Number of samples to average
} phy_potentiometer_config_t;
```

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_potentiometer_configure(config)` | Initialisiert den ADC-Oneshot-Handle mit dem angegebenen Kanal und der angegebenen Dämpfung |
| `phy_potentiometer_read(uint32_t *value)` | Gibt den rohen ADC-Wert zurück (0–4095 bei 12 Bit); wendet eine Mittelung über mehrere Samples an, wenn `filter_enabled = true` |

#### Verwendung im BSP

Im BSP ordnet `potentiometer_read_cb` den rohen Wert 0–4095 dem Bereich 0–100 zu und wendet **adaptive Rauschschwellwerte** an:

| Bedingung | Angewandter Schwellwert |
|---|---|
| Nach `POT_WAKE_THRESHOLD_MAPPED` ohne Änderung | `POT_WAKE_THRESHOLD_MAPPED` (hoch — verhindert ein Aufwachen durch ADC-Rauschen) |
| Richtungswechsel erkannt (aktive Verwendung) | 1 (ultrasensibel) |
| Absteigende Richtung (aktive Verwendung) | 2 |
| Aufsteigende Richtung (aktive Verwendung) | 3 |

Wenn ein Schwellwert überschritten wird, löst das BSP `LV_EVENT_POTENTIOMETER_CHANGED` aus, wobei `control_event_t.steps` auf den zugeordneten Wert 0–100 gesetzt wird.

Der Potentiometer wird auf dem CNC-Statusbildschirm (`status_screen.cpp`) als **Ansichtsauswahl** verwendet, um zwischen den Ansichten für Position / Override / Planner-Daten zu wechseln. Siehe [cnc_common_screens.md](cnc_shared.md) für die Verwendung auf Ebene der Ansicht.

---

### phy_switch — Drehschalter mit 4 Positionen

**Dateien:** `hardware/common/drivers/phy_switch/`

#### Konfiguration

```c
typedef struct {
    gpio_num_t pins[3];      // 3 GPIO pins encoding 4 positions (binary)
    bool pullups_enabled;    // Enable internal pull-up resistors
    uint32_t debounce_ms;    // Debounce window (milliseconds)
} phy_switch_config_t;
```

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_switch_configure(config)` | Initialisiert die GPIO-Pins gemäß der Konfiguration |
| `phy_switch_read(bool *states)` | Dekodiert die aktuelle Position; füllt `states[4]` als One-Hot (nur `states[pos] = true`); gibt `ESP_ERR_INVALID_RESPONSE` für unzulässige Pin-Kombinationen zurück (Übergangsrauschen) |
| `phy_switch_get_state(uint32_t *key_code)` | Gibt den Index der aktuellen Position zurück (0–3) |

#### Hinweise zum Verhalten
- **3 GPIO-Pins → 4 Positionen** mithilfe der binären Codierung. Ungültige Kombinationen (kein gültiges 3-Bit-Muster für die Positionen 0–3) geben `ESP_ERR_INVALID_RESPONSE` zurück.
- Das BSP ignoriert ungültige Rückgaben, ohne `activity_process_event()` aufzurufen, und verhindert so ungewolltes Aufwachen des Bildschirms während des Positionsübergangs.
- Schalterereignisse steuern die Auswahl von Achse und Schrittweite in der Jog-Ansicht und in den Makro-Ansichten. Siehe [cnc_common_screens.md](cnc_shared.md).

---

## Datenfluss: Von der physischen Eingabe zur LVGL-Ansicht

```mermaid
flowchart TD
    subgraph HW["Hardware"]
        BTN_HW["Taster<br/>GPIO x3"]
        ENC_HW["Encoder<br/>GPIO A/B → PCNT"]
        POT_HW["Potentiometer<br/>GPIO → ADC"]
        SW_HW["Wahlschalter<br/>GPIO x3"]
    end

    subgraph PHY["bsp_physical_inputs"]
        BTN_DRV["phy_buttons_read()"]
        ENC_DRV["phy_encoder_read()"]
        POT_DRV["phy_potentiometer_read()"]
        SW_DRV["phy_switch_read()"]
    end

    subgraph BSP["BSP board_init - LVGL-Indev-Callbacks"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        PCB["potentiometer_read_cb()"]
        SCB["switch_read_cb()"]
        ACT["activity_process_event()"]
    end

    subgraph LVGL_EVT["LVGL-Ereignis-Dispatch"]
        EVT_P["LV_EVENT_PRESSED / RELEASED<br/>(control_family: BUTTONS)"]
        EVT_K["LV_EVENT_KEY<br/>(control_family: ENCODER, steps: ±1)"]
        EVT_SW["LV_EVENT_SWITCH_PRESSED / RELEASED<br/>(control_family: SWITCH, btn_id: 0-3)"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED<br/>(control_family: POTENTIOMETER, steps: 0-100)"]
    end

    subgraph APP["Aktiver LVGL-Bildschirm"]
        SCREEN["on_button_event / switch_event_cb<br/>encoder_event_handler / potentiometer_event_cb"]
    end

    BTN_HW --> BTN_DRV --> BCB
    ENC_HW --> ENC_DRV --> ECB
    POT_HW --> POT_DRV --> PCB
    SW_HW --> SW_DRV --> SCB

    BCB -->|Aufwachprüfung| ACT
    ECB -->|Aufwachprüfung| ACT
    PCB -->|Aufwachprüfung| ACT
    SCB -->|nur gültiger Zustand| ACT

    BCB --> EVT_P
    ECB --> EVT_K
    PCB --> EVT_POT
    SCB --> EVT_SW

    EVT_P --> SCREEN
    EVT_K --> SCREEN
    EVT_POT --> SCREEN
    EVT_SW --> SCREEN
```

---

## Struktur des Steuerungsereignisses

Alle vier Treiber melden über den gemeinsamen Typ `control_event_t`, der im BSP definiert ist:

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input-device handle (set by BSP callback)
    uint32_t         btn_id;          // Button index (0–2) or switch position (0–3)
    lv_indev_type_t  type;            // LV_INDEV_TYPE_BUTTON / LV_INDEV_TYPE_ENCODER / LV_INDEV_TYPE_POINTER
    control_family_t family_id;       // CONTROL_FAMILY_BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;           // Encoder: ±1 per normalised click; Potentiometer: mapped 0–100
    uint32_t         press_duration;  // Buttons: ms held before release; others: 0
} control_event_t;
```

Eigene LVGL-Ereigniscodes werden beim Start durch `control_events_init()` registriert:

```c
LV_EVENT_SWITCH_PRESSED        = lv_event_register_id();
LV_EVENT_SWITCH_RELEASED       = lv_event_register_id();
LV_EVENT_POTENTIOMETER_CHANGED = lv_event_register_id();
```

Standard-LVGL-Ereignisse (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`, `LV_EVENT_KEY`) werden jeweils für die Tasten und den Encoder wiederverwendet.

Siehe [bsp_bsp_control_events.md](bsp_bsp_control_events.md) für die vollständige Taxonomie der Steuerungsereignisse und den Registrierungslebenszyklus.

---

## Adaptive Geschwindigkeitsbegrenzung des Encoders

Der Encoder-Callback des BSP begrenzt die Ausgaberate je nachdem, wie schnell der Benutzer dreht, und verhindert so eine Überfüllung der LVGL-Warteschlange, wobei die Reaktion bei schnellen Drehungen flüssig bleibt:

```mermaid
flowchart TD
    R["phy_encoder_read() → Klicks ≠ 0"]
    T["time_since_last messen (ms)"]
    S1{"≥ SLOW-Schwelle?"}
    S2{"≥ NORMAL-Schwelle?"}
    S3{"≥ FAST-Schwelle?"}

    R --> T --> S1
    S1 -- Ja --> I1["min_interval = 80 ms"]
    S1 -- Nein --> S2
    S2 -- Ja --> I2["min_interval = 40 ms"]
    S2 -- Nein --> S3
    S3 -- ja --> I3["min_interval = 20 ms"]
    S3 -- nein --> I4["min_interval = 10 ms"]

    I1 & I2 & I3 & I4 --> CHK{"time_since_last ≥ min_interval?"}
    CHK -- ja --> SEND["Bis zu 5 LV_EVENT_KEY-Ereignisse senden<br/>(Schritt = jeweils ±1, Richtung = LV_KEY_LEFT/RIGHT)"]
    CHK -- nein --> SKIP["Überspringen (data->state = RELEASED)"]
```

- Maximal 5 Ereignisse pro Callback-Aufruf verhindern einen kaskadierenden Aufbau der LVGL-Warteschlange bei schnellen Drehungen.
- Das Compile-Time-Flag `ENCODER_INVERT_ROTATION` negiert `clicks` vor der Richtungszuordnung, sodass eine physische Montage in beliebiger Ausrichtung ohne Treiberänderungen möglich ist.

---

## Integration des Aufweckens

Alle vier BSP-Callbacks sind am **Aktivitätsmanager** beteiligt, um die Dimm- und Ruhezustandsfunktion des Bildschirms zu unterstützen:

```mermaid
sequenceDiagram
    participant DRV as "phy_* driver"
    participant CB as "BSP-Lese-Callback"
    participant AM as "activity_process_event()"
    participant UI as "Aktiver LVGL-Bildschirm"

    CB->>DRV: Hardwarezustand lesen
    DRV-->>CB: Zustand geändert
    CB->>AM: activity_process_event()
    alt System schlief
        AM-->>CB: gibt false zurück (Weckereignis)
        CB->>CB: Eingabe verbrauchen - NICHT an die UI senden
        Note over CB: Verhindert versehentliches Joggen/Aktion beim Aufwachen
    else System war bereits wach
        AM-->>CB: gibt true zurück
        CB->>UI: lv_obj_send_event(active_screen, …, &control_event)
    end
```

**Wesentlicher Unterschied:** `phy_switch_read()` gibt `ESP_ERR_INVALID_RESPONSE` für ungültige GPIO-Kombinationen zurück (mechanisches Rauschen beim Übergang). Der BSP-`switch_read_cb` überspringt in diesem Fall `activity_process_event()` vollständig und verhindert so versehentliche Weckvorgänge durch Prellschalten des Schalters zwischen den Positionen.

---

## Lebenszyklus des Encoder-PCNT

```mermaid
stateDiagram-v2
    [*] --> Unconfigured
    Unconfigured --> Configured : phy_encoder_configure()
    note right of Configured
        PCNT-Einheit erstellt
        Zwei Quadraturkanäle installiert
        Glitchfilter gesetzt (500 ns)
        Watchpoints: obere + untere Grenzwerte
        ISR-Callback registriert
        Warteschlange erstellt (Tiefe 10)
        Zähler geleert und gestartet
    end note
    Configured --> Counting : pcnt_unit_start()
    Counting --> Counting : pcnt_unit_get_count() + clear [pro Lesung]
    Counting --> LimitHit : Watchpoint ausgelöst → ISR → Warteschlange
    LimitHit --> Counting : phy_encoder_read() liest Warteschlange leer → setzt Akkumulator zurück
    Counting --> Unconfigured : phy_encoder_deinit()
    note right of Unconfigured
        pcnt_unit_stop()
        pcnt_unit_disable()
        pcnt_del_unit()
        vQueueDelete()
        Zustandsvariablen auf null gesetzt
    end note
```

---

## Board-Unterstützungsmatrix

| Board | Tasten | Encoder | Potentiometer | Schalter | Touch |
|---|:---:|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — | ✅ |
| `esp32_3248s035c/r` | — | — | — | — | ✅ |
| `esp32s3_4827s043c` | — | — | — | — | ✅ |
| `esp32s3_8048s043c/050c/070c` | — | — | — | — | ✅ |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — | ✅ |
| `esp32s3_hmi43v3` | — | — | — | — | ✅ |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — | ✅ |
| `dlc32_max_lcd` | — | — | — | — | ✅ |
| `fysetc_wifi_pro` | — | — | — | — | — |

Die Treiber für die Touch-Controller aller Boards sind in [bsp_touch_controllers.md](bsp_touch_controllers.md) beschrieben.

---

## Zusammenfassung der ESP-IDF-Peripherieverwendung

| Treiber | ESP-IDF-Peripherie | Wesentliche API |
|---|---|---|
| `phy_buttons` | GPIO | `gpio_config()`, `gpio_get_level()` |
| `phy_encoder` | PCNT (Pulse Counter Unit) | `pcnt_new_unit()`, `pcnt_new_channel()`, `pcnt_unit_register_event_callbacks()`, `pcnt_unit_get_count()` |
| `phy_potentiometer` | ADC Oneshot | `adc_oneshot_new_unit()`, `adc_oneshot_config_channel()`, `adc_oneshot_read()` |
| `phy_switch` | GPIO | `gpio_config()`, `gpio_get_level()` |

> **Hinweis zum Speicher:** Der gesamte Treiberzustand wird in statischen Variablen gehalten. Nach `phy_encoder_configure()` findet keine Heap-Allokation mehr statt (diese Funktion allokiert eine FreeRTOS-Warteschlange der Tiefe 10 für PCNT-Ereignisse). Damit wird die Projektvorgabe erfüllt, dass kritische Pfade keine Heap-Allokation zur Laufzeit vornehmen. Die vollständige Allokationsrichtlinie finden Sie in `docs/guides/esp32_memory_constraints.md`.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Stellt das BSP-`board_init()` bereit, das `phy_*_configure()` aufruft und die LVGL-Indev-Callbacks registriert |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Definiert `control_event_t`, `control_family_t` und benutzerdefinierte LVGL-Ereignis-IDs, die von den Aufrufern dieses Moduls verwendet werden |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Paralleles Eingabesubsystem für kapazitive/widerstandsbasierte Touch-Bedienung; teilt denselben Lebenszyklus des BSP-`board_init` |
| [bsp_bus_drivers.md](bsp_bus_drivers.md) | I2C/SPI-Bustreiber, die von den Touch-Controllern verwendet werden; keine direkte Abhängigkeit von den `phy_*`-Treibern |
| [bsp_sensor_analog.md](bsp_sensor_analog.md) | ADC-Sensortreiber für allgemeine Zwecke; `phy_potentiometer` ist eine spezialisierte Instanz desselben ADC-Oneshot-Musters |
| [cnc_common_screens.md](cnc_shared.md) | CNC-UI-Ansichten, die `control_event_t`-Ereignisse von Tasten, Encoder, Potentiometer und Schalter verarbeiten |
