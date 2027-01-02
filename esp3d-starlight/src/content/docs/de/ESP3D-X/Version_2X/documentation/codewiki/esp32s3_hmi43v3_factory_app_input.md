---
title: "esp32s3_hmi43v3_factory_app_input"
---

# esp32s3_hmi43v3_factory_app_input

## Einführung

Das Modul `esp32s3_hmi43v3_factory_app_input` stellt die vollständige Schicht für die Benutzereingaben für die Factory-App des **ESP32-S3 HMI 4.3" V3** bereit. Es fasst vier unabhängige Hardware-Eingabetreiber — physische Tasten, einen Quadratur-Drehgeber, einen kapazitiven Touchscreen und einen Feedback-Buzzer — zu einem geschlossenen, abfragebasierten Subsystem zusammen, das von der Hauptschleife der Factory-App verwendet wird.

Dieses Modul ist ein Untermodul von [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md), der eigenständigen Diagnose- und Provisionierungs-Firmware, die neben der Haupt-Firmware des Handbediengeräts geflasht wird. Architektonisch ist es identisch mit den Modulen `_factory_app_input`, die sich in verwandten Boards befinden (z. B. [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md), [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)) — jedes Board trägt seine eigene Kopie, verdrahtet mit den board-spezifischen Konstanten aus `hw_config.h`.

---

## Position des Moduls in der Factory-App

```mermaid
graph TD
    FA["esp32s3_hmi43v3_factory_app"]
    MAIN["esp32s3_hmi43v3_factory_app_main\n(main.c - Menü, OTA, SD, Snapshots)"]
    DISP["esp32s3_hmi43v3_factory_app_display\n(gfx.c, rm68120.c)"]
    INPUT["esp32s3_hmi43v3_factory_app_input\n▶ buttons.c  encoder.c  touch.c  buzzer.c ◀"]
    STORE["esp32s3_hmi43v3_factory_app_storage\n(sdcard.c)"]
    TOOLS["esp32s3_hmi43v3_factory_app_tools\n(flash_all.py, generate_font.py …)"]

    FA --> MAIN
    FA --> DISP
    FA --> INPUT
    FA --> STORE
    FA --> TOOLS

    MAIN -->|"liest Buttons / Encoder / Touch\nlöst buzzer_beep_short() aus"| INPUT

    style INPUT fill:#d0e8ff,stroke:#3070b0,stroke-width:2px
```

Das Eingabemodul hat **keine internen Abhängigkeiten von anderen Sub-Modulen der Factory-App**. Es wird unidirektional von `main.c` im Sub-Modul [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) verwendet.

---

## Quelldateien

| Datei | Rolle |
|---|---|
| `boards/esp32s3_hmi43v3/Factory/main/buttons.c` | Treiber für physische Tasten (max. 3 Tasten, GPIO, Entprellung) |
| `boards/esp32s3_hmi43v3/Factory/main/encoder.c` | Treiber für Drehgeber mit Quadratureauswertung (ESP-IDF PCNT) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.c` | Kapazitiver Touch-Treiber (FT5x06, I2C, Skalierung der Koordinaten) |
| `boards/esp32s3_hmi43v3/Factory/main/touch.h` | Öffentliche API und Typ `touch_point_t` |
| `boards/esp32s3_hmi43v3/Factory/main/buzzer.c` | Buzzer mit per Bit-Banging erzeugter Rechteckwelle (nur haptisches Feedback) |

---

## Architektur

### Komponentenarchitektur

```mermaid
graph TB
    subgraph INPUT_MODULE["esp32s3_hmi43v3_factory_app_input"]
        BUTTONS["buttons.c\nGPIO-Abfrage + Entprellung\nBTN_1 / BTN_2 / BTN_3"]
        ENCODER["encoder.c\nPCNT-Quadraturdecoder\nKlicks seit letzter Auslesung"]
        TOUCH["touch.c / touch.h\nFT5x06 über I2C\nBildschirm-Pixelkoordinaten"]
        BUZZER["buzzer.c\nBit-Bang-Rechtecksignal\n2700 Hz / 40 ms Piepton"]
    end

    subgraph ESPIDF["ESP-IDF-Treiber"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c (gemeinsame Komponente)"]
    end

    subgraph SHARED_HW["Gemeinsame Hardware-Treiber"]
        FT5["touch_ft5x06\n(hardware/common/drivers)"]
    end

    subgraph CONFIG["Board-Konfiguration"]
        HWCFG["hw_config.h\nBUTTON_n_PIN, ENCODER_A/B_PIN\nBUZZER_PIN, TOUCH_*-Konstanten"]
    end

    BUTTONS -->|"gpio_config / gpio_get_level"| GPIO
    ENCODER -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    BUZZER  -->|"gpio_set_level / esp_rom_delay_us"| GPIO
    TOUCH   -->|"bus_i2c_init"| I2C
    TOUCH   -->|"touch_ft5x06_configure / read"| FT5

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER
```

### Zuordnung von Hardware zu Treibern

```mermaid
graph LR
    HW1["Physische Tasten 1 bis 3\n(GPIO, aktiv LOW)"]
    HW2["Drehgeber\n(Quadratur A+B)"]
    HW3["FT5x06 Touch-IC\n(I2C)"]
    HW4["Piezo-Buzzer\n(GPIO)"]

    DRV1["buttons.c"]
    DRV2["encoder.c"]
    DRV3["touch.c"]
    DRV4["buzzer.c"]

    HW1 -->|"BUTTON_n_PIN"| DRV1
    HW2 -->|"ENCODER_A/B_PIN"| DRV2
    HW3 -->|"TOUCH_I2C_* / TOUCH_RST_PIN"| DRV3
    HW4 -->|"BUZZER_PIN"| DRV4

    DRV1 --> MAIN["main.c\n(Schleife der Factory-App)"]
    DRV2 --> MAIN
    DRV3 --> MAIN
    DRV4 --> MAIN
```

---

## Details zu den Komponenten

### buttons.c — Treiber für physische Buttons

Stellt entprelltes Abfragen für bis zu drei physische Taster (BTN_1, BTN_2, BTN_3) bereit. Alle Buttons sind als GPIO-Eingänge mit **active-LOW** und internen Pull-ups konfiguriert.

#### Wichtige Designentscheidungen

| Entscheidung | Detail |
|---|---|
| **Abgefragt, nicht interruptgesteuert** | Vereinfacht die Factory-App: keine Warteschlangen, keine ISRs |
| **`GPIO_NUM_NC`-Absicherung über `pin_bit()`** | Boards ohne einen bestimmten Button definieren dessen Pin als `GPIO_NUM_NC`; die berechnete Bitmaske wird null und `gpio_config()` wird vollständig übersprungen |
| **50 ms Entprellung** | Druck wird nach 50 ms erneuter Prüfung bestätigt; auch das Loslassen wartet 50 ms, bevor zurückgegeben wird |
| **`button_wait_press()` blockiert** | Absichtlich — das Factory-Menü ist sequenziell, nicht parallel |

#### Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Konfiguriert den GPIO für alle gültigen Button-Pins als Pull-up-Eingänge. Tut nichts, wenn alle Pins `GPIO_NUM_NC` sind. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Gibt `true` zurück, wenn der GPIO des Buttons LOW liest. Schützt vor ungültigen `btn`-IDs und `GPIO_NUM_NC`-Pins. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Blockiert, bis ein Button gedrückt und wieder losgelassen wird oder der Timeout abläuft. `0` übergeben für unbegrenzte Wartezeit. Gibt bei Timeout `BTN_NONE` zurück. |
| `pin_bit` *(statisch)* | `uint64_t pin_bit(gpio_num_t pin)` | Gibt `(1ULL << pin)` für gültige GPIO-Nummern und `0ULL` für `GPIO_NUM_NC` zurück und vermeidet so Warnungen wegen negativer Shifts zur Compile-Zeit. |

#### Ablauf des Wartens auf einen Button-Druck

```mermaid
flowchart TD
    A([button_wait_press aufgerufen]) --> B{timeout_ms == 0\noder elapsed < timeout?}
    B -- Nein --> Z([return BTN_NONE])
    B -- Ja --> C{Irgendeine Taste LOW?}
    C -- Nein --> D[20 ms warten\nelapsed += 20]
    D --> B
    C -- Ja --> E[50 ms Entprellzeit warten]
    E --> F{Noch LOW?}
    F -- Nein --> D
    F -- Ja --> G[auf Loslassen der Taste warten\nAbfragen alle 20 ms]
    G --> H[50 ms warten, Entprellzeit beim Loslassen]
    H --> I([button_id_t zurückgeben])
```

---

### encoder.c — Treiber für Drehgeber

Implementiert einen **hardwarebasierten Quadraturdekodierer** mit der PCNT-Peripheriekomponente (Pulse Counter) des ESP32-S3. Der Zähler sammelt rohe Flankenzählungen; `encoder_read()` wandelt sie in **vorzeichenbehaftete Rastungsklicks** um und löscht den Zähler.

#### Wichtige Designentscheidungen

| Entscheidung | Detail |
|---|---|
| **PCNT, nicht GPIO-IRQ** | Zählt Quadraturenkanten in Hardware; keine CPU-Last während der Drehung |
| **4 Impulse pro Rastung** | Üblich bei Drehgebern mit 100 Rastungen; `PULSES_PER_DETENT` anpassen, falls die Schritte falsch wirken |
| **Grenzen von ±1000 Zählungen** | Verhindert einen Überlauf des Zählers zwischen den Abfrageintervallen |
| **Glitchfilter mit 1000 ns** | Entspricht der BSP-Einstellung der Hauptfirmware; unterdrückt Prellschwingen der Kontakte |
| **Interne Pull-up-Widerstände** | Keine externen Pull-up-Widerstände auf diesem Board |
| **Abgefragt, ohne Callbacks** | `encoder_read()` wird aus der Hauptschleife aufgerufen; Restimpulse unterhalb einer Rastung werden verworfen |
| **`GPIO_NUM_NC`-Prüfung** | Wenn ein Drehgeber-Pin ungültig ist, bleibt `s_initialized` auf `false` und `encoder_read()` gibt immer 0 zurück |

#### Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Erzeugt eine PCNT-Einheit mit zwei Quadraturkanälen (A-Flanke auf B, B-Flanke auf A). Gibt `ESP_OK` zurück, ohne PCNT zu konfigurieren, wenn die Drehgeber-Pins `GPIO_NUM_NC` sind. |
| `encoder_read` | `int encoder_read(void)` | Gibt die vorzeichenbehaftete Klickanzahl seit dem letzten Aufruf zurück (positiv = im Uhrzeigersinn, negativ = gegen den Uhrzeigersinn). Löscht den Zähler bei jeder Lesung ungleich null. Gibt 0 zurück, wenn die Einheit nicht initialisiert ist. |

#### PCNT-Quadratur-Dekodierungsmatrix

```mermaid
graph LR
    subgraph "Channel A (Flanke=A, Pegel=B)"
        A_UP["Steigende Flanke an A"] -->|"B=LOW: INKREMENTIEREN\nB=HIGH: DEKREMENTIEREN"| CA["PCNT-Zählstand"]
        A_DN["Fallende Flanke an A"] -->|"B=LOW: DEKREMENTIEREN\nB=HIGH: INKREMENTIEREN"| CA
    end
    subgraph "Channel B (Flanke=B, Pegel=A)"
        B_UP["Steigende Flanke an B"] -->|"A=LOW: INKREMENTIEREN\nA=HIGH: DEKREMENTIEREN"| CB["PCNT-Zählstand"]
        B_DN["Fallende Flanke an B"] -->|"A=LOW: DEKREMENTIEREN\nA=HIGH: INKREMENTIEREN"| CB
    end
    CA & CB --> TOT["Aufsummierte Zählung\n(beim Lesen zurückgesetzt)"]
    TOT -->|"Division durch PULSES_PER_DETENT (4)"| CLICKS["vorzeichenbehaftete Klicks"]
```

---

### touch.c / touch.h — Kapazitiver Touch-Treiber

Ein dünner Wrapper über der gemeinsamen Hardware-Treiberkomponente [`touch_ft5x06`](touch_drivers.md). Er übernimmt die Initialisierung des I2C-Busses (idempotent — auch dann sicher, wenn `main.c` den Bus für den TCA9554 I/O-Expander bereits gestartet hat), konfiguriert den FT5x06-Touch-Controller mit board-spezifischer Geometrie und skaliert rohe Touch-Koordinaten auf die Bildschirm-Pixelkoordinaten um.

#### Wichtige Designentscheidungen

| Entscheidung | Detail |
|---|---|
| **Feste `x_max` / `y_max`** | Die automatische Erkennung des FT5x06 liefert auf diesem Board unplausible Werte; stattdessen werden `TOUCH_X_MAX` / `TOUCH_Y_MAX` aus `hw_config.h` verwendet |
| **Umskalierung der Koordinaten** | `raw_x * SCREEN_WIDTH / x_max` — dieselbe Formel, die auch die Touch-Wrapper aller anderen Boards verwenden |
| **Idempotentes `bus_i2c_init`** | Gibt `ESP_OK` zurück, wenn der I2C-Port bereits installiert ist; kein Absturz durch doppelte Initialisierung |
| **Nur Polling** | Keine Verarbeitung des Interrupt-Pins; `touch_read()` wird aus der Hauptschleife aufgerufen |
| **`[[maybe_unused]]` TAG** | Das Log-Tag wird in Release-Builds unterdrückt, in denen `FACTORY_LOGD` zu nichts kompiliert wird |

#### Datentypen

```c
typedef struct {
    bool    pressed;   // true if the screen is currently being touched
    int16_t x;         // screen X coordinate in pixels, -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, -1 if not pressed
} touch_point_t;
```

#### Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Initialisiert den I2C-Bus (idempotent) und konfiguriert den FT5x06 mit board-spezifischer Geometrie. Setzt bei Erfolg die interne Flag `s_initialized`. |
| `touch_read` | `touch_point_t touch_read(void)` | Fragt den FT5x06 ab und gibt die Koordinaten auf Bildschirmpixel skaliert zurück. Gibt `{false, -1, -1}` zurück, wenn nicht berührt wird oder die Initialisierung nicht erfolgt ist. |

#### Pipeline der Touch-Koordinaten

```mermaid
flowchart LR
    HW["FT5x06-IC\nRohwerte X und Y\n(0 bis TOUCH_X/Y_MAX)"] -->|"I2C-Abfrage"| DRV["touch_ft5x06_read()"]
    DRV -->|"data.x / data.y"| SCALE["Neu skalieren\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> PT["touch_point_t\n{ pressed, x, y }"]
    PT --> MAIN["main.c\ntouch_hint_hit_test()"]
```

---

### buzzer.c — Feedback-Buzzer-Treiber

Ein minimaler **Quadratwellen-Generator per Bit-Bang**, der einen kurzen haptischen Feedback-Piepston erzeugt. Es wird weder PWM-Hardware noch ein LEDC-Timer verwendet — der GPIO wird in einer engen Schleife mithilfe von `esp_rom_delay_us()` umgeschaltet.

#### Wichtige Designentscheidungen

| Entscheidung | Detail |
|---|---|
| **Bit-Bang, nicht LEDC** | Die Factory-App ist nicht performancekritisch; vermeidet LEDC-Timer-Konflikte mit der Haupt-Firmware |
| **2700 Hz / 40 ms** | Hörbar, kurz und deutlich unterscheidbar — gleiche Frequenz/Dauer wie `beep_short()` im Bootloader in `hooks.c` |
| **`GPIO_NUM_NC`-Absicherung** | Boards ohne Buzzer definieren `BUZZER_PIN` als `GPIO_NUM_NC`; sowohl die Init- als auch die Beep-Funktion kehren sofort zurück |
| **`pin_bit()`-Hilfsfunktion** | Gleiches Muster wie in `buttons.c` — vermeidet Compile-Time-Warnungen wegen negativer Shifts bei ungültigen Pin-Werten |

#### Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Konfiguriert `BUZZER_PIN` als GPIO-Ausgang, initialisiert auf LOW. Keine Aktion, wenn der Pin `GPIO_NUM_NC` ist. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Erzeugt 40 ms lang eine 2700-Hz-Quadratwelle (108 Zyklen). Blockiert den Aufrufer für etwa 40 ms. Keine Aktion, wenn der Pin `GPIO_NUM_NC` ist. |
| `pin_bit` *(statisch)* | `uint64_t pin_bit(gpio_num_t pin)` | Sicherer GPIO-Bitmasken-Helfer — identisch mit dem in `buttons.c`. |

#### Aufschlüsselung des Beep-Timings

```
BEEP_FREQ_HZ    = 2700
BEEP_DURATION   = 40 ms
cycles          = 2700 x 40 / 1000  = 108 square-wave cycles
half_period_us  = 1 000 000 / (2 x 2700)  = 185 us (approx)

Per cycle:   GPIO HIGH  ->  delay 185 us  ->  GPIO LOW  ->  delay 185 us
Total time:  108 x 370 us  =  40 ms  (blocks the calling task)
```

---

## Abhängigkeitsdiagramm

```mermaid
graph TD
    subgraph input ["esp32s3_hmi43v3_factory_app_input"]
        B[buttons.c]
        E[encoder.c]
        T[touch.c]
        BZ[buzzer.c]
    end

    subgraph board ["Board-spezifisch"]
        HW["hw_config.h\nPinbelegungen und Anzeigengeometrie"]
        FLH["factory_log.h\nFACTORY_LOGD-Makro"]
    end

    subgraph idf ["ESP-IDF"]
        GPIO["driver/gpio.h"]
        PCNT["driver/pulse_cnt.h"]
        ROM["esp_rom_sys.h\nesp_rom_delay_us"]
        RTOS["freertos/task.h\nvTaskDelay"]
    end

    subgraph shared ["Gemeinsame Komponenten"]
        FT5["touch_ft5x06\nhardware/common/drivers/touch_ft5x06"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
    end

    B -->|"gpio_config / gpio_get_level"| GPIO
    B -->|"vTaskDelay (Entprellung)"| RTOS
    B -->|"BUTTON_n_PIN"| HW

    E -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    E -->|"ENCODER_A/B_PIN"| HW
    E -->|"FACTORY_LOGD"| FLH

    T -->|"bus_i2c_init"| I2C
    T -->|"touch_ft5x06_configure / read"| FT5
    T -->|"TOUCH_* constants"| HW
    T -->|"FACTORY_LOGD"| FLH

    BZ -->|"gpio_config / gpio_set_level"| GPIO
    BZ -->|"esp_rom_delay_us"| ROM
    BZ -->|"BUZZER_PIN"| HW
```

---

## Initialisierungsablauf

Alle vier Treiber werden einmalig aus `app_main()` in [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) initialisiert, bevor die MenÜschleife startet:

```mermaid
sequenceDiagram
    participant MAIN as main.c (app_main)
    participant BZ as buzzer.c
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant ESP as ESP-IDF / Hardware

    MAIN->>BZ: buzzer_init()
    BZ->>ESP: gpio_config(BUZZER_PIN, OUTPUT)

    MAIN->>B: buttons_init()
    B->>B: pin_bit() x3 -> pin_mask
    alt pin_mask != 0
        B->>ESP: gpio_config(pin_mask, INPUT, PULLUP)
    end

    MAIN->>E: encoder_init()
    alt ENCODER_A/B_PIN gültig
        E->>ESP: pcnt_new_unit() + Kanäle A+B
        E->>ESP: pcnt_unit_enable / clear / start
    end

    MAIN->>T: touch_init()
    T->>ESP: bus_i2c_init(TOUCH_I2C_PORT_IDX, ...)
    T->>ESP: touch_ft5x06_configure(&config)

    MAIN->>BZ: buzzer_beep_short()
    Note over MAIN,BZ: Bestätigungston beim Start
```

---

## Laufzeit-Abfrageschleife

Innerhalb der MenÜschleife der Factory-App fragt `main.c` alle Eingabetreiber ab und leitet die Aktionen weiter:

```mermaid
sequenceDiagram
    participant MAIN as main.c (Menüschleife)
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant BZ as buzzer.c

    loop Alle ~20 ms (gesteuert durch das Abfrageintervall von button_wait_press)
        MAIN->>B: button_wait_press(timeout_ms)
        alt Taste gedrückt und entprellt
            B-->>MAIN: button_id_t (BTN_1/2/3)
            MAIN->>BZ: buzzer_beep_short()
            MAIN->>MAIN: dispatch_button(btn)
        else Timeout
            B-->>MAIN: BTN_NONE
        end

        MAIN->>E: encoder_read()
        E-->>MAIN: int clicks (positiv im Uhrzeigersinn / negativ gegen den Uhrzeigersinn / 0)
        alt clicks != 0
            MAIN->>MAIN: menu_move(clicks)
        end

        MAIN->>T: touch_read()
        T-->>MAIN: touch_point_t
        alt gedrückt
            MAIN->>MAIN: touch_hint_hit_test(pt)
            MAIN->>BZ: buzzer_beep_short()
        end
    end
```

---

## Guard-Muster für `GPIO_NUM_NC`

Alle vier Treiber teilen ein **defensives Initialisierungsmuster**, das das Modul auf Boards ohne bestimmte Peripheriegeräte sicher macht. Dies ist eine boardübergreifende Konvention im gesamten Factory-App-Codebase:

```mermaid
flowchart LR
    subgraph "Build-time (hw_config.h)"
        HW["Pin defined as GPIO_NUM_NC\nwhen peripheral is absent"]
    end
    subgraph Laufzeit - Treiberinitialisierung
        CHECK{"GPIO_IS_VALID_GPIO?\nor pin_mask == 0?"}
        SKIP["Return immediately\nno ESP-IDF call made"]
        INIT["Configure GPIO / PCNT / I2C\nnormally"]
    end
    HW --> CHECK
    CHECK -- ungültig --> SKIP
    CHECK -- gültig --> INIT
```

Dies stellt sicher, dass dieselbe Factory-Binärdatei für jede Boardvariante kompiliert werden kann, indem nur `hw_config.h` geändert wird, ohne `#ifdef`-Guard-Bedingungen im Treibercode zu verstreuen.

---

## Konfigurationskonstanten (hw_config.h)

Die folgenden Konstanten aus `hw_config.h` steuern das gesamte Laufzeitverhalten dieses Moduls. Sie sind **nicht im Eingabemodul selbst definiert**:

| Konstante | Verwendet von | Zweck |
|---|---|---|
| `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` | buttons.c | GPIO-Nummern für physische Taster |
| `ENCODER_A_PIN`, `ENCODER_B_PIN` | encoder.c | GPIO-Nummern für die Quadratur-Encoder-Kanäle |
| `BUZZER_PIN` | buzzer.c | GPIO-Nummer für den Buzzer-Ausgang |
| `TOUCH_I2C_ADDR_LIST` | touch.c | I2C-Geräteadresse(n) des FT5x06 |
| `TOUCH_I2C_PORT_IDX` | touch.c | I2C-Portnummer von ESP-IDF |
| `TOUCH_I2C_SDA_PIN`, `TOUCH_I2C_SCL_PIN` | touch.c | GPIO-Pins des I2C-Busses |
| `TOUCH_I2C_FREQ_HZ` | touch.c | I2C-Taktfrequenz |
| `TOUCH_RST_PIN`, `TOUCH_IRQ_PIN` | touch.c | Reset- und Interrupt-Pins des FT5x06 |
| `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG`, `TOUCH_MIRROR_Y_FLAG` | touch.c | Flags zur Richtungskorrektur |
| `TOUCH_X_MAX`, `TOUCH_Y_MAX` | touch.c | Feste Touch-Auflösung (überschreibt die automatische Erkennung des FT5x06) |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT` | touch.c | Anzeigauflösung für die Skalierung der Koordinaten |

---

## Beziehung zu anderen Board-Eingabemodulen

Jedes Board im BSP, das eine Factory-App trägt, besitzt ein eigenes `_factory_app_input`-Modul. Sie teilen dieselbe API-Oberfläche (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `buzzer_init`, `buzzer_beep_short`) und unterscheiden sich nur im gewählten Touch-IC und den Pin-Zuweisungen in `hw_config.h`.

| Board-Eingabemodul | Touch-IC | Anzeigeschnittstelle | Hinweise |
|---|---|---|---|
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Resistiv (individuell) | SPI (ILI9341) | Anderer Touch-Wrapper |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | GT911 (I2C) | RGB parallel | 7-Zoll-Panel |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | 3,5-Zoll-Panel |
| **esp32s3_hmi43v3_factory_app_input** *(dieses Modul)* | **FT5x06 (I2C)** | **I80 (RM68120)** | **Feste x/y-Maximalwerte; gemeinsamer I2C-Bus** |

Details zu den gemeinsam genutzten Hardware-Treibern finden Sie in [`touch_drivers`](touch_drivers.md), [`physical_input`](physical_input.md) und [`buzzer`](buzzer.md) in der Dokumentation der Hardware-Peripherie-Treiber.
