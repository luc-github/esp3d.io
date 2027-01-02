---
title: "esp32s3_zx3d50ce02s_usrc_4832 Factory-App — Eingabesystem"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832 Factory-App — Eingabesystem

Das **Eingabesystem** der Factory-Anwendung `esp32s3_zx3d50ce02s_usrc_4832` bündelt alle Gerätetreiber der Benutzerschnittstelle, die bei der Fertigungstests und der Wiederherstellung vor Ort verwendet werden: drei physische GPIO-Tasten, ein Quadratur-Drehgeber, ein kapazitiver FT5x06-Touch-Controller und ein bit-manipulierter Buzzer für akustische Rückmeldung. Jeder Treiber ist bewusst minimal gehalten—keine RTOS-Warteschlangen, keine Interrupts, keine dynamische Speicherallokierung—damit die Factory-App deterministisch und leicht überprüfbar bleibt.

---

## Inhaltsverzeichnis

1. [Modulkontext](#1-modulkontext)
2. [Architekturübersicht](#2-architekturübersicht)
3. [Komponentenreferenz](#3-komponentenreferenz)
   - 3.1 [Tasten (`buttons.c`)](#31-buttons-buttonsc)
   - 3.2 [Drehgeber (`encoder.c`)](#32-drehgeber-encoderc)
   - 3.3 [Touchscreen (`touch.c` / `touch.h`)](#33-touchscreen-touchc--touchh)
   - 3.4 [Buzzer (`buzzer.c`)](#34-buzzer-buzzerc)
4. [Hardwarekonfiguration](#4-hardware-konfiguration)
5. [Datenfluss- und Interaktionsdiagramme](#5-datenfluss--und-interaktionsdiagramme)
6. [Prozessabläufe](#6-prozessabläufe)
7. [Designbeschränkungen und Invarianten](#7-design-vorgaben-und-invarianten)
8. [Boardübergreifendes Muster](#8-boardübergreifendes-muster)
9. [Verwandte Module](#9-verwandte-module)

---

## 1. Modulkontext

Dieses Modul ist ein Kindmodul von [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md), der eigenständigen Factory-/Wiederherstellungsanwendung, die vor der Haupt-Firmware des CNC-Handbediengeräts auf das Board ESP32-S3 ZX3D50CE02S-USRC-4832 geflasht wird.

```
esp32s3_zx3d50ce02s_usrc_4832_factory_app
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_main     ← orchestration
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_display  ← gfx + ST7796 I80
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_input    ◄ THIS MODULE
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage  ← SD card
└── esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools    ← flash helpers
```

Die Hauptschleife der Anwendung (siehe [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)) pollt jede Eingabequelle ab; dieses Modul stellt die vier Poll-APIs bereit, die sie aufruft.

---

## 2. Architekturübersicht

```mermaid
graph TD
    subgraph Factory_App_Input["Factory App - Eingabesystem"]
        direction TB
        BTN["buttons.c\nGPIO-Abfrage + Entprellung"]
        ENC["encoder.c\nPCNT-Quadratur"]
        TCH["touch.c\nFT5x06 über I2C"]
        BUZ["buzzer.c\nBit-Bang-Quadratwelle"]
    end

    subgraph ESP_IDF["ESP-IDF-Treiber"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c\n(gemeinsame Komponente)"]
        FT5["touch_ft5x06\n(gemeinsame Komponente)"]
        ROM["esp_rom_sys\n(Verzögerung)"]
    end

    subgraph Hardware["Physische Hardware"]
        HW_BTN["3x Push Buttons\n(active-LOW)"]
        HW_ENC["Rotary Encoder\n(quadrature A/B)"]
        HW_TCH["FT5x06 Touch IC\n(I2C)"]
        HW_BUZ["Buzzer\n(passive)"]
    end

    subgraph Config["hw_config.h"]
        PINS["Pin assignments\nBUTTON_n_PIN\nENCODER_A/B_PIN\nTOUCH_*\nBUZZER_PIN"]
    end

    MAIN["main.c\n(factory app loop)"]

    Config --> BTN & ENC & TCH & BUZ

    BTN  --> GPIO --> HW_BTN
    ENC  --> PCNT --> HW_ENC
    TCH  --> I2C  --> FT5 --> HW_TCH
    BUZ  --> GPIO & ROM --> HW_BUZ

    MAIN -->|"buttons_init / button_is_pressed\nbutton_wait_press"| BTN
    MAIN -->|"encoder_init / encoder_read"| ENC
    MAIN -->|"touch_init / touch_read"| TCH
    MAIN -->|"buzzer_init / buzzer_beep_short"| BUZ
```

Alle Treiber folgen demselben zweiphasigen Lebenszyklus: einmal **init** beim Start, danach **poll** aus der Hauptschleife. Keine Callbacks, keine ISRs, keine Warteschlangen.

---

## 3. Komponentenreferenz

### 3.1 Buttons (`buttons.c`)

**Zweck:** Stellt einen blockierenden und nicht blockierenden Zugriff auf drei physische Taster mit integrierter 50-ms-Software-Entprellung bereit.

#### Typen

| Bezeichner | Beschreibung |
|---|---|
| `button_id_t` | Enum: `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` (definiert in `buttons.h`) |

#### Funktionen

---

##### `pin_bit` *(lokaler Helfer)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Interner Helper. Gibt `1ULL << pin` zurück, wenn `pin` ein gültiger GPIO ist, sonst `0`. Vermeidet eine Compile-Zeit-Warnung wegen einer negativen Shift-Operation, die auftreten würde, wenn `GPIO_NUM_NC` (negativ) direkt in einem Bitmasken-Ausdruck geshiftet würde.

---

##### `buttons_init`

```c
void buttons_init(void)
```

Konfiguriert alle drei Button-GPIOs als Eingänge mit aktivierten internen Pull-ups. Die Button-Pins werden aus `hw_config.h` entnommen (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`).

**Schutzbedingung:** Wenn alle drei Pins auf `GPIO_NUM_NC` aufgelöst werden (keine physischen Buttons auf dieser Board-Variante), erzeugt die Funktion eine Nullmaske und kehrt sofort zurück, ohne den GPIO-Treiber anzufassen.

**Angewandte GPIO-Konfiguration:**

| Feld | Wert |
|---|---|
| Modus | `GPIO_MODE_INPUT` |
| Pull-up | `GPIO_PULLUP_ENABLE` |
| Pull-down | `GPIO_PULLDOWN_DISABLE` |
| Interrupt | `GPIO_INTR_DISABLE` |

---

##### `button_is_pressed`

```c
bool button_is_pressed(button_id_t btn)
```

Gibt `true` zurück, wenn die angegebene Taste derzeit gedrückt gehalten wird (active-LOW-Logik — ein Pegel `0` bedeutet gedrückt). Gibt sofort `false` zurück, wenn die Tasten-ID außerhalb des Gültigkeitsbereichs liegt oder der Pin ungültig ist (`GPIO_NUM_NC`).

---

##### `button_wait_press`

```c
button_id_t button_wait_press(uint32_t timeout_ms)
```

Blockierende Abfrage. Scannt alle Tasten in einer Schleife mit 20 ms, bis ein Druck erkannt wird oder `timeout_ms` Millisekunden vergangen sind. Die Übergabe von `0` für `timeout_ms` wartet unbegrenzt.

**Entprellsequenz:**
1. Flanke erfassen (GPIO-Pegel → 0).
2. 50 ms warten (`DEBOUNCE_MS`).
3. Bestätigen, dass weiterhin gedrückt wird.
4. Auf das Loslassen warten (Pegel → 1).
5. Weitere 50 ms Entprellzeit nach dem Loslassen warten.
6. Die `button_id_t` zurückgeben.

Gibt bei Timeout `BTN_NONE` zurück.

---

#### Zustandsmaschine der Taste

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Detected : GPIO-Pegel = 0
    Detected --> Debounce_Wait : 50 ms warten
    Debounce_Wait --> Confirmed : weiterhin gedrückt
    Debounce_Wait --> Idle : losgelassen (Glitch)
    Confirmed --> Wait_Release : Taste aufzeichnen
    Wait_Release --> Release_Debounce : GPIO-Pegel = 1
    Release_Debounce --> Return_ID : 50 ms warten
    Return_ID --> [*]
    Idle --> Timeout : vergangene Zeit >= timeout_ms UND timeout_ms != 0
    Timeout --> [*] : BTN_NONE zurückgeben
```

---

### 3.2 Drehgeber (`encoder.c`)

**Zweck:** Dekodiert einen Quadratur-Drehgeber mithilfe der Hardware-Peripheriekomponente Pulse Counter (PCNT) des ESP32-S3. Gibt die Anzahl der Rastklicks seit dem letzten Aufruf zurück; es wird weder eine Warteschlange noch ein Interrupt verwendet.

#### Konstanten

| Makro | Wert | Beschreibung |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Rohe PCNT-Flanken pro physischer Rastung. Anpassen, wenn sich die Drehung zu empfindlich oder zu träge anfühlt. |

#### Funktionen

---

##### `encoder_init`

```c
esp_err_t encoder_init(void)
```

Konfiguriert zwei PCNT-Kanäle für die vollständige Quadratur-Dekodierung (`ENCODER_A_PIN`, `ENCODER_B_PIN` aus `hw_config.h`).

**Absicherung:** Gibt sofort `ESP_OK` zurück, wenn ein Pin `GPIO_NUM_NC` ist. `encoder_read()` gibt in diesem Fall sicher `0` zurück.

**Angewandte Konfiguration:**

| Einstellung | Wert |
|---|---|
| PCNT-Obergrenze | `+1000` |
| PCNT-Untergrenze | `-1000` |
| Glitchfilter | `max_glitch_ns = 1000` (entspricht der Haupt-Firmware) |
| Pull-ups | Interne Pull-ups an beiden Pins A und B |
| Flanke Kanal A | ENCODER_A_PIN: `DECREASE` bei steigender, `INCREASE` bei fallender Flanke |
| Pegel Kanal A | ENCODER_B_PIN: HIGH → KEEP, LOW → INVERSE |
| Flanke Kanal B | ENCODER_B_PIN: `INCREASE` bei steigender, `DECREASE` bei fallender Flanke |
| Pegel Kanal B | ENCODER_A_PIN: HIGH → KEEP, LOW → INVERSE |

---

##### `encoder_read`

```c
int encoder_read(void)
```

Liest die akkumulierte PCNT-Zählung, rechnet sie in Rastklicks um (`count / PULSES_PER_DETENT`), löscht den Zähler und gibt die Anzahl der Klicks zurück. Gibt `0` zurück, wenn der Encoder nicht initialisiert ist oder seit dem letzten Aufruf keine vollständige Rastung abgeschlossen wurde.

**Hinweis:** Der Zähler wird nach jedem Lesen gelöscht. Restpulse (weniger als eine vollständige Rastung) werden verworfen. Dies vermeidet eine Drift bei der Akkumulation, kostet jedoch die Präzision unterhalb einer Rastung, was für die Navigation im Werksmenü akzeptabel ist.

Rückgabewert: positiv = im Uhrzeigersinn, negativ = gegen den Uhrzeigersinn (das Vorzeichen hängt von der physischen Verdrahtung ab; `PCNT_CHANNEL_EDGE_ACTION_INCREASE` / `DECREASE` vertauschen, falls es verkehrt herum ist).

---

#### Verdrahtung des PCNT-Kanals

```mermaid
graph LR
    subgraph Channel_A["Kanal A"]
        A_EDGE["Flanke: ENCODER_A_PIN\nRising=DECREASE / Falling=INCREASE"]
        B_LEVEL["Pegel: ENCODER_B_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    subgraph Channel_B["Kanal B"]
        B_EDGE["Flanke: ENCODER_B_PIN\nRising=INCREASE / Falling=DECREASE"]
        A_LEVEL["Pegel: ENCODER_A_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    A_EDGE --> PCNT_UNIT["PCNT-Zähler\nGrenzen: -1000..+1000\nGlitchfilter: 1000 ns"]
    B_LEVEL --> PCNT_UNIT
    B_EDGE --> PCNT_UNIT
    A_LEVEL --> PCNT_UNIT
    PCNT_UNIT --> encoder_read["encoder_read()\nZählerstand / 4 = Klicks"]
```

### 3.3 Touchscreen (`touch.c` / `touch.h`)

**Zweck:** Dünner Wrapper über der gemeinsamen Hardware-Treiber-Komponente `touch_ft5x06`. Initialisiert den kapazitiven Touch-IC FT5x06 über I2C und gibt die Touch-Koordinaten bereits auf Bildschirm-Pixel umgerechnet zurück.

#### Typen

```c
/* touch.h */
typedef struct {
    bool    pressed;   /* true if a finger is detected */
    int16_t x;         /* screen X pixel [0 .. SCREEN_WIDTH-1], or -1 if not pressed */
    int16_t y;         /* screen Y pixel [0 .. SCREEN_HEIGHT-1], or -1 if not pressed */
} touch_point_t;
```

#### Funktionen

---

##### `touch_init`

```c
void touch_init(void)
```

Initialisiert den I2C-Bus (`bus_i2c_init`) und konfiguriert den FT5x06-Controller (`touch_ft5x06_configure`) mit Konstanten zur Compile-Zeit aus `hw_config.h`.

**Wichtige Designentscheidungen (im Dateiheader dokumentiert):**

- **Feste Werte für `x_max` / `y_max`:** Die automatische Erkennung ist absichtlich deaktiviert. Der FT5x06 auf einem anderen Board (esp32s3_hmi43v3) lieferte beim Test unsinnige, automatisch erkannte Werte; daher werden proaktiv feste Werte aus `hw_config.h` verwendet, um diesen Fehler nicht erneut zu erhalten.
- **Kein eigener Touch-Reset:** `TOUCH_RST_PIN` ist `GPIO_NUM_NC`. Der Touch-IC teilt sich die physische Reset-Leitung des Displays (`TFT_RST_PIN`). Der Display-Treiber (`st7796_i80_init()`, der in `main.c` vor `touch_init()` aufgerufen wird) erzeugt bereits einen Reset-Impuls, wodurch der FT5x06 als Nebeneffekt den Reset-Zustand verlässt. `touch_init()` muss daher **nach** der Display-Initialisierung aufgerufen werden.
- Bei einem Initialisierungsfehler bleibt `s_initialized` auf `false`, und nachfolgende Aufrufe von `touch_read()` geben ohne Absturz einen sicheren Wert "nicht gedrückt" zurück.

**Angewendete Konfigurationsfelder des FT5x06:**

| Feld | Quelle in `hw_config.h` |
|---|---|
| `i2c_addr` | `TOUCH_I2C_ADDR_LIST` |
| `i2c_port` | `TOUCH_I2C_PORT_IDX` |
| `i2c_clk_speed` | `TOUCH_I2C_FREQ_HZ` |
| `rst_pin` | `TOUCH_RST_PIN` (`GPIO_NUM_NC`) |
| `int_pin` | `TOUCH_IRQ_PIN` |
| `swap_xy` | `TOUCH_SWAP_XY_FLAG` |
| `invert_x` | `TOUCH_MIRROR_X_FLAG` |
| `invert_y` | `TOUCH_MIRROR_Y_FLAG` |
| `x_max` | `TOUCH_X_MAX` (fest, nicht automatisch erkannt) |
| `y_max` | `TOUCH_Y_MAX` (fest, nicht automatisch erkannt) |

---

##### `touch_read`

```c
touch_point_t touch_read(void)
```

Ruft `touch_ft5x06_read()` auf und bildet die Rohkoordinaten des Controllers auf Bildschirmpixel ab:

```
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

Gibt `{ .pressed = false, .x = -1, .y = -1 }` zurück, wenn der Treiber nicht initialisiert ist oder kein Finger erkannt wird.

---

#### Touch-Koordinaten-Pipeline

```mermaid
flowchart LR
    HW["FT5x06 IC\n(rohe I2C-Daten)"]
    DRV["touch_ft5x06_read()\ngemeinsamer Hardware-Treiber"]
    SCALE["Neuskalierung der Koordinaten\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    APP["touch_point_t\n{pressed, x, y}\nin Bildschirmpixeln"]

    HW -->|"I2C-Abfrage"| DRV --> SCALE --> APP
```

### 3.4 Buzzer (`buzzer.c`)

**Zweck:** Erzeugt einen kurzen akustischen Bestätigungston (40 ms bei ca. 2700 Hz) durch Software-Bit-Banging auf einem GPIO. Es wird kein PWM- und kein LEDC-Peripheral benötigt.

#### Konstanten

| Makro | Wert | Beschreibung |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700` | Toggelfrequenz der Rechteckwelle in Hz |
| `BEEP_DURATION_MS` | `40` | Gesamtdauer des Pieptons in Millisekunden |

#### Funktionen

---

##### `pin_bit` *(lokaler Hilfsfunktion)*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

Gleicher Guard-Helfer wie in `buttons.c`. Gibt eine gültige GPIO-Bitmaske oder `0` für `GPIO_NUM_NC` zurück. Verhindert eine Compile-Warnung wegen negativer Shift-Vorgabe beim Erstellen von `gpio_config.pin_bit_mask`.

---

##### `buzzer_init`

```c
void buzzer_init(void)
```

Konfiguriert `BUZZER_PIN` als Push-Pull-Ausgang und setzt es auf LOW. Wenn `BUZZER_PIN` `GPIO_NUM_NC` ist (kein Buzzer in dieser Board-Variante), wird sofort zurückgekehrt.

---

##### `buzzer_beep_short`

```c
void buzzer_beep_short(void)
```

Erzeugt einen einzelnen kurzen Piepton, indem der GPIO mit Busy-Wait-Verzögerungen (`esp_rom_delay_us`) mit der Zielumschaltfrequenz geschaltet wird.

**Zeitberechnung:**

```
half_period_us = 1 000 000 / (2 x 2700) = ~185 us
cycles         = (2700 x 40) / 1000     = 108 full square-wave cycles
```

Die Funktion blockiert den aufrufenden Task für etwa 40 ms. Dies ist im Factory-Kontext beabsichtigt — die Hauptschleife ist nicht zeitkritisch, und das akustische Feedback muss synchron zu den Benutzeraktionen erfolgen (Tastenbestätigung, Menüauswahl). Diese Funktion darf **nicht** aus dem ISR-Kontext aufgerufen werden.

---

## 4. Hardware-Konfiguration

Alle Pin-Zuweisungen und Abstimmkonstanten für dieses Board sind zentral in `hw_config.h` (board-spezifisch) zusammengefasst. Die folgende Tabelle fasst die logischen Konstanten zusammen, die von diesem Modul verwendet werden.

| Konstante | Treiber | Beschreibung |
|---|---|---|
| `BUTTON_1_PIN` | buttons.c | GPIO für physische Taste 1 |
| `BUTTON_2_PIN` | buttons.c | GPIO für physische Taste 2 |
| `BUTTON_3_PIN` | buttons.c | GPIO für physische Taste 3 |
| `ENCODER_A_PIN` | encoder.c | GPIO des PCNT-Quadraturkanals A |
| `ENCODER_B_PIN` | encoder.c | GPIO des PCNT-Quadraturkanals B |
| `TOUCH_I2C_PORT_IDX` | touch.c | Nummer des I2C-Peripherieports |
| `TOUCH_I2C_SDA_PIN` | touch.c | GPIO für I2C SDA |
| `TOUCH_I2C_SCL_PIN` | touch.c | GPIO für I2C SCL |
| `TOUCH_I2C_FREQ_HZ` | touch.c | I2C-Taktfrequenz |
| `TOUCH_I2C_ADDR_LIST` | touch.c | FT5x06 I2C-Adresse(n) |
| `TOUCH_IRQ_PIN` | touch.c | GPIO des Touch-Interrupts (optional, Polling nicht verwendet) |
| `TOUCH_RST_PIN` | touch.c | `GPIO_NUM_NC` — gemeinsam genutzt mit `TFT_RST_PIN` |
| `TOUCH_SWAP_XY_FLAG` | touch.c | Flag zum Vertauschen der Achsen |
| `TOUCH_MIRROR_X_FLAG` | touch.c | Flag zum Spiegeln der X-Achse |
| `TOUCH_MIRROR_Y_FLAG` | touch.c | Flag zum Spiegeln der Y-Achse |
| `TOUCH_X_MAX` | touch.c | Feste Rohwert-Endskala X (nicht automatisch erkannt) |
| `TOUCH_Y_MAX` | touch.c | Feste Rohwert-Endskala Y (nicht automatisch erkannt) |
| `SCREEN_WIDTH` | touch.c | Pixelbreite des Ziel-Displays |
| `SCREEN_HEIGHT` | touch.c | Pixelhöhe des Ziel-Displays |
| `BUZZER_PIN` | buzzer.c | GPIO, der den passiven Buzzer ansteuert |

Ein Pin, der als `GPIO_NUM_NC` definiert ist, führt dazu, dass der entsprechende Treiber die Initialisierung stillschweigend überspringt. Dadurch können dieselben Quelldateien für alle Board-Varianten kompiliert und verwendet werden, die bestimmte Peripheriegeräte weglassen.

---

## 5. Datenfluss- und Interaktionsdiagramme

### 5.1 Abhängigkeitsgraph der Module

```mermaid
graph TD
    subgraph This_Module["Eingabesystem (dieses Modul)"]
        BTN["buttons.c"]
        ENC["encoder.c"]
        TCH["touch.c / touch.h"]
        BUZ["buzzer.c"]
    end

    subgraph Shared_HW["Gemeinsame Hardware-Treiber"]
        FT5X06["touch_ft5x06\nhardware/common/drivers/touch_ft5x06/"]
        BUS_I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
    end

    subgraph ESPIDF["ESP-IDF"]
        GPIO_DRV["driver/gpio"]
        PCNT_DRV["driver/pulse_cnt"]
        ROM_DRV["esp_rom_sys"]
    end

    HW_CONFIG["hw_config.h\n(Pin-Belegung des Boards)"]
    MAIN_APP["Hauptprogramm der Factory-App\n(factory_app_main)"]

    HW_CONFIG --> BTN & ENC & TCH & BUZ

    BTN --> GPIO_DRV
    ENC --> PCNT_DRV
    TCH --> BUS_I2C --> FT5X06
    BUZ --> GPIO_DRV
    BUZ --> ROM_DRV

    MAIN_APP --> BTN & ENC & TCH & BUZ
```

### 5.2 Initialisierungsablauf

Der Display-Treiber muss vor `touch_init()` laufen, da der FT5x06 die TFT-Reset-Leitung teilt.

```mermaid
sequenceDiagram
    participant main  as main.c (app_main)
    participant disp  as gfx / Display-Treiber
    participant btn   as buttons.c
    participant enc   as encoder.c
    participant tch   as touch.c
    participant buz   as buzzer.c
    participant idf   as ESP-IDF-Treiber

    Note over main: Board-Einschalten / app_main()

    main ->> disp: st7796_i80_init()
    Note over disp: Display-Reset-Puls führt FT5x06 ebenfalls aus dem Reset heraus

    main ->> btn: buttons_init()
    btn  ->> idf: gpio_config(BTN_1..3, INPUT + PULLUP)

    main ->> enc: encoder_init()
    enc  ->> idf: pcnt_new_unit() + 2x pcnt_new_channel()
    enc  ->> idf: pcnt_unit_start()

    main ->> tch: touch_init()
    tch  ->> idf: bus_i2c_init(port, SDA, SCL)
    tch  ->> idf: touch_ft5x06_configure(config)

    main ->> buz: buzzer_init()
    buz  ->> idf: gpio_config(BUZZER_PIN, OUTPUT)

    Note over main: Alle Eingaben bereit, Wechsel in die Schleife des Werksmenüs
```

### 5.3 Poll-Zyklus zur Laufzeit

```mermaid
sequenceDiagram
    participant poll as Main Loop (~20 ms)
    participant btn  as button_is_pressed()
    participant enc  as encoder_read()
    participant tch  as touch_read()
    participant buz  as buzzer_beep_short()

    loop Alle ~20 ms
        poll  ->> btn: BTN_1, BTN_2, BTN_3 abfragen
        btn  -->> poll: gedrückt / nicht gedrückt

        poll  ->> enc: Klicks seit der letzten Abfrage ermitteln
        enc  -->> poll: int (positiv=CW, negativ=CCW, 0=keine Änderung)

        poll  ->> tch: Touch-Zustand lesen
        tch  -->> poll: touch_point_t {pressed, x, y}

        alt Benutzeraktion bestätigt (z. B. Menüauswahl)
            poll ->> buz: buzzer_beep_short()
            Note over buz: Blockiert ~40 ms (Bit-Bang-Busy-Wait)
        end
    end
```

---

## 6. Prozessabläufe

### 6.1 Tastenerkennung und Entprellung (`button_wait_press`)

```mermaid
flowchart TD
    START([Einstieg in button_wait_press]) --> POLL_LOOP

    POLL_LOOP["Scan BTN_1 to BTN_3\nevery 20 ms"]
    POLL_LOOP --> TIMEOUT_CHK{"elapsed >= timeout_ms\nAND timeout_ms != 0?"}
    TIMEOUT_CHK -->|Ja| RETURN_NONE([BTN_NONE zurückgeben])
    TIMEOUT_CHK -->|Nein| LEVEL_CHK{"GPIO level = 0\n(button pressed)?"}
    LEVEL_CHK -->|Nein| DELAY["vTaskDelay(20 ms)\nelapsed += 20"]
    DELAY --> POLL_LOOP

    LEVEL_CHK -->|Ja| DEBOUNCE1["vTaskDelay(50 ms)"]
    DEBOUNCE1 --> CONFIRM{"Weiterhin gedrückt?"}
    CONFIRM -->|Nein - Glitch| POLL_LOOP
    CONFIRM -->|Ja| WAIT_REL["Abfragen, bis GPIO = 1\n(Taste losgelassen)"]
    WAIT_REL --> DEBOUNCE2["vTaskDelay(50 ms)"]
    DEBOUNCE2 --> RETURN_ID([button_id_t zurückgeben])
```

### 6.2 Encoder-Lesen und Klick-Umwandlung

```mermaid
flowchart TD
    START([encoder_read aufgerufen]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|Nein| RET0([0 zurückgeben])
    INIT_CHK -->|Ja| GET_COUNT["pcnt_unit_get_count()\ncount = Rohwert des PCNT"]
    GET_COUNT --> DIVIDE["clicks = count / PULSES_PER_DETENT\n(Ganzzahldivision, Rest wird verworfen)"]
    DIVIDE --> ANY{"clicks != 0?"}
    ANY -->|Nein| RET0B([0 zurückgeben])
    ANY -->|Ja| CLEAR["pcnt_unit_clear_count()\n(vermeidet Drift durch Aufsummierung)"]
    CLEAR --> RETCLICKS([Klicks zurücksenden])
```

### 6.3 Touch-Lesen und Koordinatenskalierung

```mermaid
flowchart TD
    START([touch_read aufgerufen]) --> INIT_CHK{"s_initialized?"}
    INIT_CHK -->|Nein| SAFE([Rückgabe pressed=false, x=-1, y=-1])
    INIT_CHK -->|Ja| READ["touch_ft5x06_read()\nroh x, y, is_pressed"]
    READ --> PRESSED{"is_pressed?"}
    PRESSED -->|Nein| SAFE2([Rückgabe pressed=false, x=-1, y=-1])
    PRESSED -->|Ja| SCALE["x = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> RETPT([Rückgabe touch_point_t])
```

---

## 7. Design-Vorgaben und Invarianten

| Vorgabe | Details |
|---|---|
| **Keine dynamische Speicherallokierung** | Der gesamte Zustand wird in `static` Variablen gehalten (`s_pcnt_unit`, `s_initialized`). Kein `malloc` in diesem Modul. |
| **Keine ISR und keine Warteschlangen** | Tasten und Touch werden ausschließlich vom Aufrufer abgefragt. Der Encoder nutzt die hardwareseitige PCNT-Zählung (die Hardware akkumuliert den Zählerstand); das Ergebnis wird abgefragt und nicht per Callback übergeben. |
| **Blockierender Piepton** | `buzzer_beep_short()` verwendet `esp_rom_delay_us` als Busy-Wait und blockiert den Aufrufer für ~40 ms. Darf **nicht** aus dem ISR-Kontext aufgerufen werden. Im Kontext des Werksmenüs akzeptabel, da die Schleife dort nicht zeitkritisch ist. |
| **GPIO_NUM_NC-Prüfung in jedem Treiber** | Jede Init-Funktion prüft die Gültigkeit des Pins zur Laufzeit. Ungültige Pins ergeben eine Null-Bitmaske oder ein frühes `return`. Der Build bleibt auch für Board-Varianten gültig, die ein Peripherieelement weglassen. |
| **Touch-Reset mit dem Display geteilt** | `TOUCH_RST_PIN = GPIO_NUM_NC`. Der FT5x06 muss **nach** dem Reset-Impuls des Display-Treibers initialisiert werden. Wird diese Reihenfolge verletzt, bleibt der Touch-IC im Reset-Zustand und `touch_ft5x06_configure` schlägt fehl. |
| **Feste Touch-Skalierung** | Die automatische Erkennung von `x_max`/`y_max` ist deaktiviert. Meldet der IC einen anderen Bereich, als `hw_config.h` vorgibt, ist die Koordinatenzuordnung falsch. `hw_config.h` manuell aktualisieren, wenn sich der IC ändert. |
| **PCNT-Zähler bei jedem Poll geleert** | Sub-Detent-Impulse werden bei jedem Aufruf von `encoder_read()` verworfen. Bei Abfrageintervallen von 100 ms oder weniger und 4 Impulsen pro Rastung ist das für den Benutzer nicht wahrnehmbar. |
| **Geschweifte Klammern bei allen Bedingungen** | Laut den Projektregeln: `FACTORY_LOGD`-Makros können zu leeren Anweisungen kompiliert werden; jedes `if`/`else`/`for`/`while` verwendet `{}`, damit es korrekt bleibt, wenn die Makrorumpfungen verschwinden. |

---

## 8. Boardübergreifendes Muster

Dieses Eingabesubsystem ist ein Beispiel für ein Muster, das sich auf jedem Board mit einer Werksanwendung wiederholt. Verwandte Implementierungen folgen derselben öffentlichen API und derselben Dateistruktur; nur die Hardware-Details unterscheiden sich:

| Board | Touch-IC | Display-Bus | Bemerkenswerter Unterschied zu diesem Board |
|---|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832` (dieses) | FT5x06 (I2C) | Intel 8080 (ST7796) | RST geteilt mit dem TFT; feste x/y-Maximalwerte |
| [`esp32s3_hmi43v3`](esp32s3_hmi43v3_factory_app_input.md) | FT5x06 (I2C) | Intel 8080 (RM68120) | Eigener RST-Pin |
| [`esp32s3_bzm_tft35_gt911`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | Anderer Touch-Treiber |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_input.md) | Keiner | RGB parallel | Kein Touch in der Werksanwendung |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_input.md) | XPT2046 (SPI) | SPI (ILI9341) | Resistiver Touch mit Kalibrierung |

Die öffentliche API (`buttons_init`, `button_is_pressed`, `button_wait_press`, `encoder_init`, `encoder_read`, `touch_init`, `touch_read`, `touch_point_t`, `buzzer_init`, `buzzer_beep_short`) ist über alle Boards identisch, sodass `main.c` für jedes Ziel unverändert kompiliert werden kann.

---

## 9. Verwandte Module

| Modul | Beziehung |
|---|---|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Elternmodul: vollständige Werksanwendung für dieses Board |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) | Direkter Aufrufer: fragt alle vier Eingabe-APIs aus der Schleife des Werksmenüs ab |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | Verwandtes Display-Modul: muss zuerst initialisiert werden — sein Reset-Impuls weckt den FT5x06-Touch-IC |
| [`touch_drivers`](touch_drivers.md) | Gemeinsame `touch_ft5x06`-Treiberkomponente, die von `touch.c` verwendet wird |
| [`bus_drivers`](bus_drivers.md) | Gemeinsame `bus_i2c`-Komponente zur Initialisierung des I2C-Bus für den FT5x06 |
| [`physical_input`](physical_input.md) | Gemeinsame Treiberkomponenten `phy_encoder` und `phy_buttons`, die von der BSP-Schicht der Hauptfirmware verwendet werden |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP für die Hauptfirmware auf diesem Board; verwendet denselben `touch_ft5x06`-Treiber und das gleiche PCNT-Encoder-Muster |
| [`buzzer`](buzzer.md) | Sound-Modul der Hauptfirmware (`esp3d_sound.h`); die Werksanwendung verwendet stattdessen diese einfachere eigenständige Bit-Bang-Implementierung |
