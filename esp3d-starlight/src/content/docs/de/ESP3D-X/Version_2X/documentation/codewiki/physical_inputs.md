---
title: "Modul für physische Eingaben"
---

# Modul für physische Eingaben

## Einführung

Das Modul **physical_inputs** stellt Hardwaretreiber auf niedriger Ebene für die diskreten, nicht-Touch-Eingabegeräte bereit, die auf Boards von CNC-Handbediengeräten verwendet werden. Es ist das einzige Sub-Modul in der BSP-Schicht, das ausschließlich mechanische Bedienelemente für den Menschen behandelt: Taster, einen Drehgeber mit Quadratsignal, einen mehrstufigen Wahlschalter und einen analogen Potentiometer.

Jeder Treiber ist in sich geschlossen: Er stellt einen Lebenszyklus **configure / read / deinit** bereit und bleibt boardunabhängig. Die boardspezifische Verdrahtung (GPIO-Nummern, ADC-Kanäle, Pull-up-Verfahren, Debounce-Zeiten usw.) wird zur Laufzeit über typisierte Konfigurationsstrukturen eingespielt, sodass der Treibercode für alle unterstützten Board-Varianten gemeinsam genutzt wird.

Das Modul befindet sich unter:

```
hardware/common/drivers/
├── phy_buttons/
│   ├── phy_buttons_config.h        ← configuration type
│   └── phy_buttons.h / .c          ← implementation
├── phy_encoder/
│   ├── phy_encoder_config.h        ← configuration type
│   └── phy_encoder.h / .c          ← implementation (PCNT-based)
├── phy_potentiometer/
│   ├── phy_potentiometer_config.h  ← configuration type
│   └── phy_potentiometer.h / .c    ← implementation (ADC oneshot)
└── phy_switch/
    ├── phy_switch_config.h         ← configuration type
    └── phy_switch.h / .c           ← implementation
```

---

## Architekturübersicht

```mermaid
graph TD
    subgraph physical_inputs["physical_inputs - hardware/common/drivers"]
        BTN["phy_buttons\nGPIO + debounce\n3 push-buttons"]
        ENC["phy_encoder\nESP-IDF PCNT\nquadrature decoding"]
        POT["phy_potentiometer\nADC oneshot\nwiper position"]
        SWT["phy_switch\nGPIO + debounce\n4-position selector"]
    end

    subgraph bsp["BSP-Ebene - boards/pibot_pendant_v1_0/components/bsp"]
        BI["board_init()\ninit_lvgl()"]
        BRC["button_read_cb()"]
        ERC["encoder_read_cb()"]
        PRC["potentiometer_read_cb()"]
        SRC["switch_read_cb()"]
    end

    subgraph lvgl_indev["LVGL-Ebene für Eingabegeräte"]
        BTN_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(buttons)"]
        ENC_INDEV["lv_indev\nLV_INDEV_TYPE_ENCODER"]
        POT_INDEV["lv_indev\nLV_INDEV_TYPE_POINTER\n(potentiometer)"]
        SWT_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(switch)"]
    end

    subgraph events["Steuerungs-Ereignissystem"]
        CE["control_event_t\nEinheitlicher Ereignisdeskriptor"]
        CEI["control_events_init()\nBenutzerdefinierte LVGL-Ereigniscodes"]
    end

    SCR["Aktiver Bildschirm\nlv_screen_active()"]

    BTN -->|"phy_buttons_read()"| BRC
    ENC -->|"phy_encoder_read()"| ERC
    POT -->|"phy_potentiometer_read()"| PRC
    SWT -->|"phy_switch_read()"| SRC

    BRC --> BTN_INDEV
    ERC --> ENC_INDEV
    PRC --> POT_INDEV
    SRC --> SWT_INDEV

    BTN_INDEV -->|"LV_EVENT_PRESSED / RELEASED\n+ control_event_t"| SCR
    ENC_INDEV -->|"LV_EVENT_KEY\n+ control_event_t"| SCR
    POT_INDEV -->|"LV_EVENT_POTENTIOMETER_CHANGED\n+ control_event_t"| SCR
    SWT_INDEV -->|"LV_EVENT_SWITCH_PRESSED / RELEASED\n+ control_event_t"| SCR

    BI -->|"phy_buttons_configure()"| BTN
    BI -->|"phy_encoder_configure()"| ENC
    BI -->|"phy_potentiometer_configure()"| POT
    BI -->|"phy_switch_configure()"| SWT
    BI --> CEI
    CEI --> CE
```

---

## Komponentenbeschreibungen

### 1. `phy_buttons` — Physische Taster

**Dateien:** `phy_buttons_config.h`, `phy_buttons.h`, `phy_buttons.c`

Verwaltet bis zu **3 unabhängige Taster**, die an GPIO-Pins angeschlossen sind. Der Treiber übernimmt intern das Entprellen und die Polarität der aktiven Flanke und stellt eine einfache Leseschnittstelle als Boolean-Array bereit.

#### Konfigurationsstruktur

```c
typedef struct {
    gpio_num_t button_pins[3]; // GPIO pins for the 3 buttons
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
    bool       active_low;      // true = pressed when GPIO reads 0
} phy_buttons_config_t;
```

| Feld              | Typ          | Beschreibung                                             |
|--------------------|--------------|----------------------------------------------------------|
| `button_pins[3]`   | `gpio_num_t` | GPIO-Nummern, eine pro Taster (Index 0–2)                |
| `pullups_enabled`  | `bool`       | Aktiviert die internen Pull-up-Widerstände von ESP-IDF   |
| `debounce_ms`      | `uint32_t`   | Prellfilter, typischerweise 20–50 ms                     |
| `active_low`       | `bool`       | `true` für Taster, die gegen GND verdrahtet sind; `false` für die VCC-Seite |

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_buttons_configure(const phy_buttons_config_t *)` | GPIO-Pins und Entprell-Zustand initialisieren |
| `phy_buttons_read(bool states[3])` | `states[]` mit dem aktuellen Status (gedrückt/entlassen) füllen |
| `phy_buttons_deinit(void)` | GPIO-Ressourcen freigeben |

---

### 2. `phy_encoder` — Quadratur-Drehgeber

**Dateien:** `phy_encoder_config.h`, `phy_encoder.h`, `phy_encoder.c`

Implementiert eine hardwarebeschleunigte Quadratur-Dekodierung mithilfe der ESP-IDF-Peripheriekomponente **PCNT (Pulse Counter)**. Zwei PCNT-Kanäle dekodieren beide Flanken beider Phasensignale (**4× Auflösung**). Watchpoints lösen ISR-Callbacks aus, sobald der Zähler die konfigurierten Grenzwerte erreicht, sodass eine schnelle Drehung niemals stillschweigend verworfen wird.

#### Konfigurationsstruktur

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool       pullups_enabled;     // Enable internal pull-ups
    uint32_t   debounce_us;         // Informational; hardware uses pcnt_glitch_ns
    uint32_t   min_step_interval_us;// Reserved — not used in PCNT mode
    uint32_t   steps_per_rev;       // Mechanical steps per revolution
    int32_t    pcnt_high_limit;     // PCNT upper bound before auto-reset
    int32_t    pcnt_low_limit;      // PCNT lower bound before auto-reset
    uint32_t   pcnt_glitch_ns;      // Hardware glitch filter threshold in nanoseconds
} phy_encoder_config_t;
```

| Feld | Beschreibung |
|---|---|
| `pin_a` / `pin_b` | GPIO-Anschlüsse von Phase A und B (Signalpaar der Quadraturencodierung) |
| `steps_per_rev` | Wird von höheren Schichten verwendet, um rohe Klicks → Umdrehungen umzurechnen |
| `pcnt_high_limit` / `pcnt_low_limit` | ISR-Überwachungspunkte; der PCNT-Zähler wird bei diesen Grenzen automatisch gelöscht, um einen Überlauf zu verhindern |
| `pcnt_glitch_ns` | Hardware-Entprellung; der Standardwert von 500 ns balanciert Störabwehr gegen Empfindlichkeit ab |

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_encoder_configure(const phy_encoder_config_t *)` | Initialisiert die PCNT-Einheit, beide Kanäle, die Überwachungspunkte und die ISR-Warteschlange |
| `phy_encoder_read(int32_t *steps)` | Gibt die Delta-Klicks seit dem letzten Lesen zurück; löscht den internen PCNT-Zähler |
| `phy_encoder_get_total_steps(int32_t *total_steps)` | Gibt die seit der Initialisierung insgesamt angesammelten Schritte zurück |
| `phy_encoder_reset_steps(void)` | Setzt den Gesamtschrittzähler auf null |
| `phy_encoder_get_config(phy_encoder_config_t *)` | Kopiert die aktuelle Konfiguration nach außen |
| `phy_encoder_deinit(void)` | Stoppt, deaktiviert und löscht die PCNT-Einheit; gibt die FreeRTOS-Warteschlange frei |

#### Interner PCNT-ISR-Callback

```c
// ISR context — sends the watch-point value to the FreeRTOS queue
static bool encoder_pcnt_on_reach(pcnt_unit_handle_t unit,
                                  const pcnt_watch_event_data_t *edata,
                                  void *user_ctx);
```

Läuft im **ISR-Kontext**. Übergibt den Watchpoint-Wert an `encoder_queue` über `xQueueSendFromISR`. Das Haupt-`phy_encoder_read()` liest die Warteschlange ab: Wird ein Limit-Ereignis gefunden, setzt es den PCNT-Zähler zurück und löscht `accumulated_pulses`.

#### 4× Quadratur-Dekodierung — Kanalkonfiguration

```mermaid
graph LR
    subgraph ChanA["PCNT-Kanal A  (Flanken an pin_a, Pegel an pin_b)"]
        A1["Steigende Flanke → +1\nwenn pin_b = LOW"]
        A2["Fallende Flanke → −1\nwenn pin_b = LOW"]
        A3["INVERSE-Aktion\nwenn pin_b = HIGH"]
    end
    subgraph ChanB["PCNT-Kanal B  (Flanken an pin_b, Pegel an pin_a)"]
        B1["Steigende Flanke → +1\nwenn pin_a = HIGH"]
        B2["Fallende Flanke → −1\nwenn pin_a = HIGH"]
        B3["INVERSE-Aktion\nwenn pin_a = LOW"]
    end
    formula["4 PCNT-Zählungen = 1 logischer Klick\nclicks = accumulated_pulses / 4"]
```

Jede Flanke auf einem der beiden Kanäle trägt zur Zählung bei. `phy_encoder_read()` rechnet rohe PCNT-Einheiten in logische Klicks um:

```c
int32_t new_clicks = accumulated_pulses / 4;
int32_t clicks     = new_clicks - encoder_steps; // delta since last read
```

---

### 3. `phy_potentiometer` — Analoges Potentiometer

**Dateien:** `phy_potentiometer_config.h`, `phy_potentiometer.h`, `phy_potentiometer.c`

Liest ein kontinuierliches Positionssignal von einem widerstandsbasierten Potentiometer über die ESP-IDF-API **ADC oneshot**. Der rohe 12-Bit-ADC-Wert wird optional über mehrere Messwerte gemittelt, um Rauschen zu reduzieren, bevor er an den Aufrufer zurückgegeben wird.

#### Konfigurationsstruktur

```c
typedef struct {
    gpio_num_t      pin;             // GPIO pin connected to wiper
    adc_channel_t   channel;         // ADC channel number
    adc_bitwidth_t  width;           // ADC resolution (typically ADC_BITWIDTH_12)
    adc_atten_t     atten;           // Input voltage range (attenuation)
    bool            filter_enabled;  // Enable sample averaging
    uint32_t        filter_samples;  // Number of samples to average
} phy_potentiometer_config_t;
```

| Feld | Beschreibung |
|---|---|
| `channel` | Wird mithilfe board-spezifischer ADC-Kanalzuweisungen aus `pin` abgeleitet |
| `width` | `ADC_BITWIDTH_12` → Rohbereich 0–4095 |
| `atten` | `ADC_ATTEN_DB_11` → Vollbereich ≈ 3,3 V (am häufigsten) |
| `filter_enabled` / `filter_samples` | Mittelung über mehrere Samples; reduziert das ADC-Rauschen auf Kosten der Latenz |

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_potentiometer_configure(const phy_potentiometer_config_t *)` | Initialisiert das ADC-Oneshot-Handle und die Kanalkalibrierung |
| `phy_potentiometer_read(uint32_t *value)` | Liest den rohen ADC-Wert (0–4095); gibt `ESP_ERR_INVALID_RESPONSE` zurück, wenn die Änderung unter dem Schwellwert des Treibers liegt |
| `phy_potentiometer_deinit(void)` | Löscht das ADC-Oneshot-Handle |

---

### 4. `phy_switch` — Wahlschalter mit 4 Positionen

**Dateien:** `phy_switch_config.h`, `phy_switch.h`, `phy_switch.c`

Decodiert einen **Drehwahlschalter mit 3 Adern und 4 Positionen**, bei dem jede Schalterposition eine eindeutige Kombination aus 3 GPIO-Eingängen aktiviert. Der Treiber prüft, ob das GPIO-Bitmuster ein bekannter gültiger Zustand ist, bevor eine Position gemeldet wird, und gibt `ESP_ERR_INVALID_RESPONSE` zurück, solange sich der Schalter mechanisch in einem Übergangszustand befindet.

#### Konfigurationsstruktur

```c
typedef struct {
    gpio_num_t pins[3];        // Three GPIO pins encoding the 4 positions
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
} phy_switch_config_t;
```

| Feld | Beschreibung |
|---|---|
| `pins[3]` | Jeder Pin kodiert ein Bit des 4-Positionszustands |
| `pullups_enabled` | Aktiviert die GPIO-Pull-ups (der Schieber zieht bei jeder Position einen Pin auf GND) |
| `debounce_ms` | Verhindert fehlerhafte Übergänge beim Schalten der mechanischen Kontakte |

#### API

| Funktion | Beschreibung |
|---|---|
| `phy_switch_configure(const phy_switch_config_t *)` | Initialisiert die GPIO-Pins |
| `phy_switch_read(bool states[4])` | Füllt `states[]` mit dem dekodierten 4-Positionszustand; gibt `ESP_ERR_INVALID_RESPONSE` für ungültige Pin-Muster zurück |
| `phy_switch_deinit(void)` | Gibt die GPIO-Ressourcen frei |

> **Wichtig:** Der BSP-`switch_read_cb` behandelt `ESP_ERR_INVALID_RESPONSE` als stillen No-op und ruft **nicht** `activity_process_event()` für ungültige Zustände auf. Dies verhindert Phantom-Aufweckungen des Displays durch Prellen der mechanischen Kontakte zwischen den Positionen.

---

## Datenfluss

```mermaid
sequenceDiagram
    participant HW as Hardware (GPIO / ADC / PCNT)
    participant DRV as phy_*-Treiber
    participant CB as *_read_cb (BSP)
    participant ACT as activity_manager
    participant LVGL as LVGL-indev-Timer (~10 ms)
    participant SCR as Aktive Ansicht

    LVGL->>CB: Abfragetakt
    CB->>DRV: phy_*_read()
    DRV->>HW: GPIO / PCNT-Zähler / ADC lesen
    HW-->>DRV: Rohwert
    DRV-->>CB: verarbeiteter Zustand / Delta

    alt Eingang geändert (Schwellwert überschritten)
        CB->>ACT: activity_process_event()
        ACT-->>CB: true = normal / false = Aufwachen
        alt Normalbetrieb
            CB->>SCR: lv_obj_send_event(active_screen, EVENT_CODE, &control_event_t)
            SCR-->>CB: LV_RES_OK
        else Aufwachzyklus (Bildschirm war im Ruhezustand)
            CB-->>LVGL: Ereignis still verarbeiten, keine UI-Weiterleitung
        end
    else Keine Änderung oder ungültiger Zustand
        CB-->>LVGL: LV_INDEV_STATE_RELEASED
    end
```

---

## System für Steuerungsereignisse

Alle vier physischen Eingabetypen verwenden einen einheitlichen Ereignisdeskriptor, der als `user_data` in LVGL-Ereignis-Callbacks übergeben wird:

```c
// boards/pibot_pendant_v1_0/components/bsp/control_event.h
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle (set per callback)
    uint32_t         btn_id;         // Button/switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type of the source
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS | CONTROL_FAMILY_ENCODER
                                     // | CONTROL_FAMILY_POTENTIOMETER | CONTROL_FAMILY_SWITCH
    int32_t          steps;          // Encoder: ±1 per click; Pot: mapped 0–100 value
    uint32_t         press_duration; // Buttons: ms held before release; others: 0
} control_event_t;
```

Statische `control_event_t`-Instanzen werden pro Callback deklariert (nicht pro Ereignis im Heap alloziert), wodurch jede dynamische Allokierung im heißen Pfad der Abfrage vermieden wird.

### Benutzerdefinierte LVGL-Ereigniscodes

Zwei zusätzliche LVGL-Ereigniscodes werden beim Start von `control_events_init()` registriert (aufgerufen am Ende von `board_init()`):

| Ereigniscode | Quellen-Callback | Bedeutung |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `switch_read_cb` | Schalter in eine neue gültige Position bewegt |
| `LV_EVENT_SWITCH_RELEASED` | `switch_read_cb` | Schalter verlässt eine Position (Übergang) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `potentiometer_read_cb` | Schleiferwert geändert, Änderung über dem adaptiven Schwellwert |

Standard-LVGL-Ereigniscodes, die für die restlichen Eingaben verwendet werden:

| Ereigniscode | Quellen-Callback | Bedeutung |
|---|---|---|
| `LV_EVENT_PRESSED` | `button_read_cb` | Taste gedrückt |
| `LV_EVENT_RELEASED` | `button_read_cb` | Taste losgelassen (enthält `press_duration`) |
| `LV_EVENT_KEY` | `encoder_read_cb` | Encoder gedreht: `LV_KEY_LEFT` oder `LV_KEY_RIGHT` |

---

## LVGL-Integration

Jede physische Eingabe wird innerhalb von `init_lvgl()` als **LVGL-Eingabegerät** (`lv_indev_t`) registriert, abgesichert durch ein Feature-Flag zur Compile-Zeit:

```mermaid
graph TD
    subgraph init_lvgl["init_lvgl() - bedingte Registrierung des indev"]
        T["ESP3D_TOUCH_FEATURE"]                 --> TI["lv_indev  TYPE_POINTER\ntouch_read_cb  (10 ms Abfrage)"]
        B["ESP3D_HARDWARE_BUTTONS_FEATURE"]       --> BI["lv_indev  TYPE_BUTTON\nbutton_read_cb  (3 virtuelle Punkte)"]
        E["ESP3D_HARDWARE_ENCODER_FEATURE"]       --> EI["lv_indev  TYPE_ENCODER\nencoder_read_cb"]
        S["ESP3D_HARDWARE_SWITCH_FEATURE"]        --> SI["lv_indev  TYPE_BUTTON\nswitch_read_cb  (4 virtuelle Punkte)"]
        P["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"] --> PI["lv_indev  TYPE_POINTER\npotentiometer_read_cb"]
    end
```

> ⚠️ **Thread-Sicherheit von LVGL:** Alle Funktionen `*_read_cb` laufen auf **Core 1** innerhalb der LVGL-Timer-Task. Sie dürfen niemals blockieren, niemals eine dynamische Speicherallokation im Hot Path ausführen und müssen schnell abgeschlossen werden. Die LVGL-Task muss jederzeit reaktionsfähig bleiben — siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für die globalen LVGL-Einschränkungen.

### Encoder: Adaptives Rate-Limiting

Der Encoder-Callback wendet ein geschwindigkeitsadaptives Drosseln an, bevor `LV_EVENT_KEY` gesendet wird, damit LVGL bei schneller Drehung nicht überlastet wird:

| Zeit seit dem letzten gesendeten Event | Minimales Sendeintervall |
|---|---|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms |
| < Schwellwert für schnelle Drehung | 10 ms |

Zusätzlich sind die Events pro Abtastzyklus auf `max_events_per_call = 5` begrenzt. Die Richtung kann mit dem Compile-Time-Flag `ENCODER_INVERT_ROTATION` optional umgekehrt werden.

### Potentiometer: Adaptiver Schwellwert

Der Potentiometer-Callback verwendet eine Hysterese-Strategie, um echte Benutzereingaben von ADC-Rauschen zu unterscheiden. Rohe ADC-Werte (0–4095) werden linear auf 0–100 abgebildet, bevor der Schwellwert angewendet wird:

| Bedingung | Abgebildeter Änderungsschwellwert |
|---|---|
| Nach `POT_INACTIVITY_THRESHOLD_MS` ohne Aktivität | `POT_WAKE_THRESHOLD_MAPPED` (hoch) |
| Richtungswechsel bei aktiver Verwendung | 1 Einheit |
| Fallender Wert bei aktiver Verwendung | 2 Einheiten |
| Steigender Wert bei aktiver Verwendung | 3 Einheiten |

### Taste: Verbrauch beim Aufwachen

Wenn ein Tastendruck das System aus dem Display-Sleep aufweckt, wird dieser gesamte Druck-und-Loslassen-Zyklus vollständig verbraucht (nicht an die aktive Ansicht weitergeleitet):

```c
if (activity_process_event()) {
    // System was already awake — dispatch LV_EVENT_PRESSED normally
    button_consumed_for_wakeup[i] = false;
} else {
    // System just woke up — suppress this press event
    button_consumed_for_wakeup[i] = true;
}
// The subsequent LV_EVENT_RELEASED for a consumed press is also suppressed.
```

---

## Initialisierungsablauf

```mermaid
flowchart TD
    A["board_init()"] --> B["activity_manager_init()"]
    B --> C["Display driver init\n(ILI9341 SPI + backlight)"]
    C --> D{"ESP3D_TOUCH_FEATURE?"}
    D -->|Ja| E["init_touch_controller()"]
    D -->|Nein| F
    E --> F{"ESP3D_HARDWARE_BUTTONS_FEATURE?"}
    F -->|Ja| G["phy_buttons_configure()"]
    F -->|Nein| H
    G --> H{"ESP3D_HARDWARE_ENCODER_FEATURE?"}
    H -->|Ja| I["phy_encoder_configure()\nPCNT unit + ISR queue"]
    H -->|Nein| J
    I --> J{"ESP3D_HARDWARE_SWITCH_FEATURE?"}
    J -->|Ja| K["phy_switch_configure()"]
    J -->|Nein| L
    K --> L{"ESP3D_HARDWARE_POTENTIOMETER_FEATURE?"}
    L -->|Ja| M["phy_potentiometer_configure()\nADC-Oneshot-Handle"]
    L -->|Nein| N
    M --> N["init_lvgl()\nEin lv_indev für jede aktivierte Funktion erstellen"]
    N --> O["control_events_init()\nEigene LVGL-Ereignis-IDs registrieren"]
    O --> P["Board bereit"]
```

---

## Board-Unterstützungsmatrix

Der Treibercode für die physischen Eingänge ist über `hardware/common/drivers/` für alle Boards gemeinsam. Nur `pibot_pendant_v1_0` aktiviert derzeit alle vier physischen Eingabetypen über seine Feature-Flags:

| Board | Tasten (3×) | Encoder | Schalter (4 Positionen) | Potentiometer |
|---|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — |
| `esp32_3248s035c` | — | — | — | — |
| `esp32_3248s035r` | — | — | — | — |
| `esp32s3_4827s043c` | — | — | — | — |
| `esp32s3_8048*` (Touchpanels) | — | — | — | — |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — |
| `esp32s3_hmi43v3` | — | — | — | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — |
| `dlc32_max_lcd` | — | — | — | — |
| `fysetc_wifi_pro` | — | — | — | — |

Boards ohne physische Eingänge folgen dem gleichen `board_init`-Muster; die Aufrufe von `phy_*_configure()` fehlen, weil die entsprechenden Feature-Flags in ihrer `CMakeLists.txt` auf `OFF` gesetzt sind.

---

## Speicher- und Echtzeitbeschränkungen

| Treiber | Heap-Allokierung | Interrupt-Nutzung |
|---|---|---|
| `phy_buttons` | Keine — nur statischer GPIO-Zustand | Keine |
| `phy_encoder` | `xQueueCreate(10)` einmalig zum Zeitpunkt von `configure` | `encoder_pcnt_on_reach` läuft im ISR; nur `xQueueSendFromISR` verwendet |
| `phy_potentiometer` | ADC-Oneshot-Handle einmalig zum Zeitpunkt von `configure` | Keine |
| `phy_switch` | Keine — nur statischer GPIO-Zustand | Keine |

**Keine dynamische Allokierung** erfolgt während des normalen Betriebs (nachdem `board_init` abgeschlossen ist). Die Encoder-ISR verwendet ausschließlich `xQueueSendFromISR` — der einzige sichere FreeRTOS-Aufruf aus dem ISR-Kontext. Alle BSP-Lesecallbacks verwenden nur lokal auf dem Stack allozierte Variablen und `static`-Variablen, um eine Fragmentierung des Heap zu vermeiden. Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die plattformweite Allokierungsrichtlinie.

---

## Abhängigkeitsübersicht

```mermaid
graph LR
    physical_inputs --> ESP_IDF_GPIO["ESP-IDF\ndriver/gpio.h\nbuttons + switch"]
    physical_inputs --> ESP_IDF_PCNT["ESP-IDF\ndriver/pulse_cnt.h\nencoder only"]
    physical_inputs --> ESP_IDF_ADC["ESP-IDF\nesp_adc/adc_oneshot.h\npotentiometer only"]
    physical_inputs --> FREERTOS["FreeRTOS Queue\nPCNT ISR → read task"]
    physical_inputs --> ESP3D_LOG["esp3d_log\nlogging macros"]

    BSP["BSP board_init\nboards/pibot_pendant_v1_0"] --> physical_inputs
    BSP --> LVGL_INDEV["LVGL lv_indev-API"]
    BSP --> ACT["activity_manager\ncomponents/esp3d_activity_manager"]
```

- **ESP-IDF-GPIO-Treiber** — wird von `phy_buttons` und `phy_switch` für digitales I/O verwendet.
- **ESP-IDF-PCNT-Treiber** — wird ausschließlich von `phy_encoder` für die hardwareseitige Quadraturdekodierung verwendet.
- **ESP-IDF ADC oneshot** — wird ausschließlich von `phy_potentiometer` verwendet.
- **FreeRTOS Queue** — verbindet die PCNT-ISR mit `phy_encoder_read()` im Task-Kontext.
- **`esp3d_log`** — siehe [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) für die Verwendung von Makros und die Log-Level.
- **`activity_manager`** — wird von BSP-Callbacks aufgerufen (nicht von den Treibern), um die Display-Aktivität aufrechtzuerhalten und Wake-up-Zyklen zu erkennen.
- **LVGL** — Die Eingabegeräte werden von der BSP-Schicht registriert, nicht von den Treibern selbst. Siehe [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) und [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), wie die Ansichten `control_event_t`-Payloads verarbeiten.

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Wie die LVGL-Eingabegeräte von den UI-Ansichten verarbeitet werden |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Muster für die Ereignisbehandlung in Ansichten und LVGL-Thread-Regeln |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Wie physische Eingaben Ansichtswechsel auslösen |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI/RGB/i80-Display-Treiber, die in `board_init` mitinitialisiert werden |
| [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | GPIO-Zuweisungen, Schaltpläne und Board-Layout |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32-Heap-Beschränkungen und Allokationsregeln |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Verwendung von Logging-Makros, Level und Debug-Workflow |
