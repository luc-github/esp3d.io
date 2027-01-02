---
title: "esp32s3_bzm_tft35_gt911_factory_app_input"
---

# esp32s3_bzm_tft35_gt911_factory_app_input

## Einführung

Das Modul `esp32s3_bzm_tft35_gt911_factory_app_input` ist das **Eingabesubsystem** der Factory-/Recovery-Anwendung für ESP32-S3 BZM TFT3.5 GT911. Es stellt alle Mechanismen der Benutzerinteraktion bereit, die vom Recovery-Menü der Factory-App verwendet werden, das ohne LVGL und ohne ein beliebiges GUI-Framework läuft.

Das Modul fasst vier unterschiedliche Eingabequellen — physische Taster, einen Drehgeber, einen kapazitiven Touchscreen (GT911, I2C) und einen Summer für akustisches Feedback — hinter einer einheitlichen `button_id_t`-Abstraktion zusammen. Alle Treiber teilen ein **GPIO_NUM_NC-Absicherungsprinzip**: Wenn eine Board-Variante ein Peripheriegerät weglässt (Pin definiert als `GPIO_NUM_NC`), wird der entsprechende Treiber still zu einer No-op-Funktion, sodass derselbe Quellbaum Boards mit oder ohne physische Bedienelemente ansprechen kann.

Dieses Modul ist ein Geschwistermodul der Anzeige- und Speicher-Submodule innerhalb der Factory-Anwendung. Zur Factory-App als Ganzes und zu ihrem Bootloader-Kontext siehe [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md). Zur BSP- und LVGL-Eingabeschicht, die von der Haupt-Firmware (nicht von der Factory-App) verwendet wird, siehe [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md). Zu den gemeinsamen Hardware-Peripherie-Treibern, die dieses Modul kapselt, siehe [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md).

---

## Modularchitektur

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app_input["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nPhysischer Tastentreiber"]
        ENCODER["encoder.c\nDrehgeber-Treiber"]
        TOUCH["touch.c / touch.h\nGT911-Touch-Treiber"]
        BUZZER["buzzer.c\nBuzzer-Feedback-Treiber"]
    end

    MAIN["main.c\n(Hauptschleife der Factory-App)"]

    BUTTONS --> |"button_id_t"| MAIN
    ENCODER --> |"int (Klicks)"| MAIN
    TOUCH   --> |"touch_point_t"| MAIN
    MAIN    --> |"buzzer_beep_short()"| BUZZER

    subgraph SharedHW["Gemeinsame Hardware-Treiber"]
        GT911["touch_gt911\n(hardware/common/drivers)"]
        I2C["bus_i2c\n(hardware/common/drivers)"]
        PCNT["ESP-IDF PCNT\n(pulse_cnt driver)"]
        GPIO["ESP-IDF GPIO\n(gpio driver)"]
    end

    TOUCH   --> I2C
    TOUCH   --> GT911
    ENCODER --> PCNT
    BUTTONS --> GPIO
    BUZZER  --> GPIO
```

---

## Komponentenübersicht

### 1. Tastentreiber (`buttons.c`)

Verwaltet drei physische Taster (BTN_1, BTN_2, BTN_3), die als GPIO-Eingänge mit aktivem Pegel LOW und internen Pull-up-Widerständen konfiguriert sind. Bietet sowohl ein nichtblockierendes Abfragen als auch ein blockierendes Warten auf einen Tastendruck mit einem konfigurierbaren Timeout.

**Wichtige Designentscheidungen:**
- Das Debouncing beträgt 50 ms und wird über `vTaskDelay` nach der ersten Flankenerkennung angewendet.
- `button_wait_press()` fragt in 20-ms-Intervallen ab und wartet vor der Rückgabe auf die Freigabe, wodurch ungewollte Wiederholungsereignisse verhindert werden.
- `pin_bit()` ist eine Hilfsfunktion, die zur Laufzeit `GPIO_IS_VALID_GPIO()` aufruft, um die Pin-Bitmaske sicher aufzubauen — erforderlich, weil `GPIO_NUM_NC` negativ ist und einen Verschiebungsfehler zur Compile-Zeit verursachen würde, wenn er als Literal verwendet wird.

| Symbol | Zweck |
|---|---|
| `buttons_init()` | Konfiguriert die GPIO-Pins als INPUT mit Pull-up; hat keine Wirkung, wenn alle Pins `GPIO_NUM_NC` sind |
| `button_is_pressed(btn)` | Gibt `true` zurück, wenn der GPIO des angegebenen Tasters LOW liest (aktiv LOW) |
| `button_wait_press(timeout_ms)` | Blockierendes Abfragen; gibt `button_id_t` oder `BTN_NONE` bei Timeout zurück |
| `pin_bit(pin)` | Interne Hilfsfunktion; gibt `1ULL << pin` oder `0` für ungültige Pins zurück |

```c
// Active-LOW detection: pressed = level 0
return gpio_get_level(btn_pins[btn]) == 0;
```

### 2. Drehgeber-Treiber (`encoder.c`)

Implementiert die Quadraturdekodierung mithilfe der Hardware-Peripherieeinheit **PCNT (Pulse Counter)** des ESP32-S3. Zwei Kanäle (A und B) werden so konfiguriert, dass sie steigende und fallende Flanken an beiden Phasen zählen, was eine präzise Richtungserkennung ohne Software-Interrupts ermöglicht.

**Wichtige Designentscheidungen:**
- Die Zählergrenzen des PCNT sind auf ±1000 gesetzt, um einen Überlauf innerhalb eines einzelnen Abfrageintervalls zu vermeiden.
- Ein Glitchfilter von 1000 ns wird angewendet (wie die BSP-Einstellung der Hauptfirmware).
- `encoder_read()` wandelt rohe PCNT-Zählwerte mithilfe von `PULSES_PER_DETENT = 4` in "Rastklicks" um, löscht den Zähler nach dem Lesen und gibt eine vorzeichenbehaftete Ganzzahl zurück (positiv = CW, negativ = CCW).
- Der Treiber wird vollständig abgefragt — keine FreeRTOS-Warteschlangen und keine ISR-Callbacks.

| Symbol | Zweck |
|---|---|
| `encoder_init()` | Erstellt die PCNT-Einheit und zwei Kanäle; keine Aktion, wenn die Encoder-Pins `GPIO_NUM_NC` sind |
| `encoder_read()` | Gibt die seit dem letzten Aufruf akkumulierte vorzeichenbehaftete Klickanzahl zurück; immer `0`, wenn der Treiber nicht initialisiert ist |

```c
// Quadrature: edge on A, level on B (and vice versa for channel B)
pcnt_channel_set_edge_action(chan_a,
    PCNT_CHANNEL_EDGE_ACTION_DECREASE, PCNT_CHANNEL_EDGE_ACTION_INCREASE);
pcnt_channel_set_level_action(chan_a,
    PCNT_CHANNEL_LEVEL_ACTION_KEEP, PCNT_CHANNEL_LEVEL_ACTION_INVERSE);
```

### 3. Touch-Treiber (`touch.c` / `touch.h`)

Ein dünner Polling-Wrapper über dem gemeinsamen Hardware-Treiber `touch_gt911` (aus `hardware/common/drivers/touch_gt911`). Der GT911 ist ein kapazitive Touch-Controller, der über I2C angeschlossen ist; er kalibriert die Koordinaten intern auf die native Auflösung des Panels anhand von Swap-/Invert-Flags, die in seiner eigenen Konfiguration gespeichert sind, sodass in diesem Factory-App-Wrapper keine zusätzliche Skalierung erforderlich ist.

**Wichtige Designentscheidungen:**
- Verwendet genau dieselbe `touch_gt911`-Komponente wie das BSP der Haupt-Firmware und reduziert damit den Wartungsaufwand.
- Der gemeinsame Treiber `bus_i2c` übernimmt die Initialisierung des I2C-Busses.
- Die Transformations-Flags für Koordinaten (`swap_xy`, `invert_x`, `invert_y`) stammen aus den Makros in `hw_config.h`, wodurch diese Datei boardunabhängig bleibt.
- Gibt `pressed=false, x=-1, y=-1` zurück, wenn nicht initialisiert oder nicht berührt wird.

| Symbol | Zweck |
|---|---|
| `touch_point_t` | Struct: `bool pressed`, `int16_t x`, `int16_t y` |
| `touch_init()` | Initialisiert den I2C-Bus und den GT911; degriert bei einem Fehler stillschweigend |
| `touch_read()` | Pollt den GT911 ab und gibt ein `touch_point_t` zurück; nicht blockierend |

```c
typedef struct {
    bool    pressed;
    int16_t x;
    int16_t y;
} touch_point_t;
```

---

### 4. Buzzer-Treiber (`buzzer.c`)

Erzeugt eine kurze akustische Rückmeldung durch Bit-Banging einer Rechteckwelle auf dem Buzzer-GPIO. Es wird kein LEDC- oder PWM-Peripherie verwendet — der Treiber toggelt den GPIO einfach in einer engen Schleife mit `esp_rom_delay_us()`.

**Wichtige Designentscheidungen:**
- Frequenz: 2700 Hz, Dauer: 40 ms (108 Zyklen).
- Dieselbe Bit-Bang-Technik wird aus Konsistenzgründen in der `hooks.c` des benutzerdefinierten Bootloaders verwendet.
- `buzzer_beep_short()` ist ein blockierender Aufruf für die Dauer von ~40 ms; das ist in der Hauptschleife der Factory-App akzeptabel, da er nur bei expliziter Benutzereingabe ausgelöst wird.
- `pin_bit()` ist lokal definiert (gleiches Muster wie in `buttons.c`) für die Prüfabgrenzung der Pin-Maske.

| Symbol | Zweck |
|---|---|
| `buzzer_init()` | Konfiguriert den Buzzer-GPIO als OUTPUT und setzt ihn auf LOW; keine Wirkung, wenn `BUZZER_PIN = GPIO_NUM_NC` |
| `buzzer_beep_short()` | Erzeugt eine Rechteckwelle mit 40 ms / 2700 Hz; keine Wirkung, wenn der Pin ungültig ist |
| `pin_bit(pin)` | Interner Helfer für die sichere Erstellung der GPIO-Maske |

---

## Datenfluss

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN["Physische Tasten\n(GPIO, aktiv low)"]
        HW_ENC["Drehgeber\n(PCNT, Quadratur)"]
        HW_TCH["GT911 Touch-IC\n(I2C)"]
        HW_BUZ["Buzzer\n(GPIO, Bit-Banging)"]
    end

    subgraph Input_Module["Factory-App-Eingabemodul"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c"]
        BUZZER["buzzer.c"]
    end

    subgraph Main_Loop["main.c - Schleife des Recovery-Menüs"]
        DISPATCH["dispatch_button()\nbtn_id → Menüaktion"]
        HIT_TEST["touch_hint_hit_test()\n(x,y) → btn_id"]
        MENU_MOVE["menu_move()\nMenü scrollen"]
    end

    HW_BTN --> |"gpio_get_level()"| BUTTONS
    HW_ENC --> |"pcnt_unit_get_count()"| ENCODER
    HW_TCH --> |"touch_gt911_read()"| TOUCH
    BUTTONS --> |"button_id_t"| DISPATCH
    ENCODER --> |"±Klicks"| MENU_MOVE
    TOUCH   --> |"touch_point_t"| HIT_TEST
    HIT_TEST --> |"button_id_t"| DISPATCH
    DISPATCH --> |"Menüaktion"| MENU_MOVE
    DISPATCH --> |"execute_selected_action()"| MENU_MOVE
    DISPATCH -.-> |"buzzer_beep_short()"| BUZZER
    BUZZER  --> |"GPIO-Umschaltung"| HW_BUZ
```

---

## Einheitliche `button_id_t`-Abstraktion

Alle drei physischen Eingabemechanismen (Tasten, Encoder, Touch) werden vor dem Erreichen von `dispatch_button()` in dasselbe `button_id_t`-Enum normalisiert:

```mermaid
graph LR
    subgraph Sources
        B1["BTN_1-Pin\n(Physisch)"]
        B2["BTN_2-Pin\n(Physisch)"]
        B3["BTN_3-Pin\n(Physisch)"]
        ENC_CW["Encoder CW"]
        ENC_CCW["Encoder CCW"]
        TCH_LEFT["Touch: linke Zone"]
        TCH_MID["Touch: mittlere Zone"]
        TCH_RIGHT["Touch: rechte Zone"]
    end

    subgraph Abstraction["button_id_t"]
        ID1["BTN_1 → Menu Up"]
        ID2["BTN_2 → Menu Down"]
        ID3["BTN_3 → Confirm/Select"]
        NONE["BTN_NONE → Keine Aktion"]
    end

    B1        --> ID1
    ENC_CW    --> ID1
    TCH_LEFT  --> ID1
    B2        --> ID2
    ENC_CCW   --> ID2
    TCH_MID   --> ID2
    B3        --> ID3
    TCH_RIGHT --> ID3
```

Die Funktion `touch_hint_hit_test()` teilt den unteren Bereich des Bildschirms in drei Spalten mit gleicher Breite, die jeweils einem virtuellen Button zugeordnet sind:

```c
// Columns: screen width / 3 each
if      (x < col_w)     // → BTN_1 (Up)
else if (x < 2 * col_w) // → BTN_2 (Down)
else                    // → BTN_3 (Select/OK)
```

---

## Initialisierungsablauf

```mermaid
sequenceDiagram
    participant AppMain as app_main()
    participant BTN as buttons.c
    participant ENC as encoder.c
    participant TCH as touch.c
    participant BUZ as buzzer.c
    participant I2C as bus_i2c
    participant GT911 as touch_gt911-Treiber
    participant PCNT as ESP-IDF PCNT
    participant GPIO as ESP-IDF GPIO

    AppMain->>BTN: buttons_init()
    BTN->>GPIO: gpio_config(btn_mask, INPUT, PULLUP)
    Note over BTN: Völlig überspringen, wenn alle Pins = GPIO_NUM_NC sind

    AppMain->>ENC: encoder_init()
    ENC->>PCNT: pcnt_new_unit(±1000 limits)
    ENC->>PCNT: pcnt_unit_set_glitch_filter(1000 ns)
    ENC->>PCNT: pcnt_new_channel(chan_a: edge=A, level=B)
    ENC->>PCNT: pcnt_new_channel(chan_b: edge=B, level=A)
    ENC->>PCNT: set_edge_action / set_level_action (Quadratur-Dekodierung)
    ENC->>GPIO: gpio_set_pull_mode(A, B → PULLUP_ONLY)
    ENC->>PCNT: pcnt_unit_enable / clear / start
    Note over ENC: Völlig überspringen, wenn Pins = GPIO_NUM_NC sind

    AppMain->>TCH: touch_init()
    TCH->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    TCH->>GT911: touch_gt911_configure(config)
    Note over TCH: Gibt bei I2C- oder GT911-Fehler still zurück

    AppMain->>BUZ: buzzer_init()
    BUZ->>GPIO: gpio_config(BUZZER_PIN, OUTPUT)
    BUZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
    Note over BUZ: Völlig überspringen, wenn BUZZER_PIN = GPIO_NUM_NC ist
```

---

## Abfrageablauf der Hauptschleife

```mermaid
flowchart TD
    START([Hauptschleifen-Durchlauf])
    SNAP{Snapshot\nenabled?}
    SNAP_CHK["snapshot_check()"]
    ENC_READ["encoder_read()"]
    ENC_ACT{clicks != 0?}
    MENU_UP["menu_move(-1) - Hoch"]
    MENU_DOWN["menu_move(+1) - Runter"]
    BTN_WAIT["button_wait_press(100 ms)"]
    DISPATCH["dispatch_button(btn_id)"]
    TCH_READ["touch_read()"]
    TCH_NEW{pressed AND\nnot prev?}
    HIT_TEST["touch_hint_hit_test(x, y)"]
    VBTN{vbtn !=\nBTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    DISPATCH2["dispatch_button(vbtn)"]
    UPDATE_PREV["touch_was_pressed = touch.pressed"]

    START --> SNAP
    SNAP -- ja --> SNAP_CHK --> ENC_READ
    SNAP -- nein  --> ENC_READ
    ENC_READ --> ENC_ACT
    ENC_ACT -- CW / positiv --> MENU_UP --> BTN_WAIT
    ENC_ACT -- CCW / negativ --> MENU_DOWN --> BTN_WAIT
    ENC_ACT -- null --> BTN_WAIT
    BTN_WAIT --> DISPATCH --> TCH_READ
    TCH_READ --> TCH_NEW
    TCH_NEW -- ja --> HIT_TEST --> VBTN
    VBTN -- ja --> FEEDBACK --> DISPATCH2 --> UPDATE_PREV
    VBTN -- nein  --> UPDATE_PREV
    TCH_NEW -- nein --> UPDATE_PREV
    UPDATE_PREV --> START
```

---

## GPIO-Schutz-Muster

Alle vier Treiber verwenden dasselbe Sicherheitsidiom, um Boards zu behandeln, auf denen eine Peripheriekomponente nicht bestückt ist. Wenn ein Pin in `hw_config.h` als `GPIO_NUM_NC` (−1) definiert ist, verhindert der Schutz, dass eine ungültige GPIO-Maske an die ESP-IDF-Treiber übergeben wird.

```c
// Safe pin-to-bitmask conversion (avoids negative shift count at compile time)
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}

// Usage in buttons_init():
uint64_t pin_mask = pin_bit(BUTTON_1_PIN) | pin_bit(BUTTON_2_PIN) | pin_bit(BUTTON_3_PIN);
if (pin_mask == 0) { return; }  // no buttons on this board — skip entirely
```

Dieses Muster stellt sicher, dass `app_main()` der Factory-App alle vier `*_init()`-Funktionen bedingungslos aufrufen kann, während jeder Treiber in den Ruhezustand übergeht, wenn seine Hardware nicht vorhanden ist.

---

## Abhängigkeiten

```mermaid
graph TD
    subgraph ThisModule["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c / touch.h"]
        BUZZER["buzzer.c"]
    end

    subgraph BoardConfig["Board-Konfiguration"]
        HWCFG["hw_config.h\nPin-Zuweisungen, I2C-Parameter,\nTouch-Ausrichtungsflags"]
    end

    subgraph SharedDrivers["hardware/common/drivers"]
        GT911_DRV["touch_gt911\nGT911-I2C-Treiber"]
        I2C_DRV["bus_i2c\nI2C-Bus-Abstraktion"]
    end

    subgraph ESPIDF["ESP-IDF"]
        PCNT_DRV["pulse_cnt\nPCNT-Hardwarezähler"]
        GPIO_DRV["driver/gpio\nGPIO-Treiber"]
        ROM["esp_rom_sys\nesp_rom_delay_us"]
        RTOS["FreeRTOS\nvTaskDelay"]
    end

    subgraph SiblingModules["Geschwister-Module der Factory-App"]
        MAIN_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_main"]
        DISP_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_display"]
        STOR_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_storage"]
    end

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER

    BUTTONS --> GPIO_DRV
    BUTTONS --> RTOS
    ENCODER --> PCNT_DRV
    ENCODER --> GPIO_DRV
    TOUCH   --> GT911_DRV
    TOUCH   --> I2C_DRV
    BUZZER  --> GPIO_DRV
    BUZZER  --> ROM

    MAIN_MOD --> BUTTONS
    MAIN_MOD --> ENCODER
    MAIN_MOD --> TOUCH
    MAIN_MOD --> BUZZER
    MAIN_MOD --> DISP_MOD
    MAIN_MOD --> STOR_MOD
```

---

## Referenz der Komponenten-API

### buttons.c

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Konfiguriert die Tasten-GPIOs als INPUT mit Pull-ups. Tut nichts, wenn alle Pins `GPIO_NUM_NC` sind. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Gibt `true` zurück, wenn der GPIO der Taste LOW liest (active-LOW-Logik). |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Fragt die Tasten mit Debouncing ab. Gibt den gedrückten `button_id_t` zurück oder `BTN_NONE` bei Timeout. `0` übergeben für unbegrenztes Warten. |

**Konstanten:**
- `DEBOUNCE_MS = 50` — Debouncing-Fenster nach dem Drücken in Millisekunden
- `BTN_1`, `BTN_2`, `BTN_3` — Gültige Tasten-IDs (gemappt auf `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` aus `hw_config.h`)
- `BTN_NONE` — Sentinel-Wert, der bei Timeout oder ohne Tastendruck zurückgegeben wird

---

### encoder.c

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Erzeugt PCNT-Einheit und Kanäle für die Quadratur-Dekodierung. Tut nichts (gibt `ESP_OK` zurück), wenn die Pins `GPIO_NUM_NC` sind. |
| `encoder_read` | `int encoder_read(void)` | Gibt die vorzeichenbehaftete Klickanzahl seit dem letzten Aufruf zurück (positiv = CW, negativ = CCW). Setzt den PCNT-Zähler nach dem Lesen zurück. Gibt `0` zurück, wenn die Einheit nicht initialisiert ist. |

**Konstanten:**
- `PULSES_PER_DETENT = 4` — Quadraturimpulse pro mechanischem Rastklick

---

### touch.c / touch.h

| Symbol | Typ | Beschreibung |
|---|---|---|
| `touch_point_t` | `struct` | `bool pressed`, `int16_t x`, `int16_t y` — aktueller Touch-Zustand |
| `touch_init` | `void touch_init(void)` | Initialisiert den I2C-Bus und den GT911-Controller. Kehrt bei jedem Fehler still zurück (kontrollierte Degradation). |
| `touch_read` | `touch_point_t touch_read(void)` | Gibt den aktuellen Touch-Zustand zurück. Nicht blockierend. Gibt `{false, -1, -1}` zurück, wenn nicht initialisiert oder nicht berührt. |

---

### buzzer.c

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Konfiguriert den Buzzer-GPIO als OUTPUT und setzt ihn auf LOW. Tut nichts, wenn `BUZZER_PIN = GPIO_NUM_NC` ist. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Blockierend: erzeugt eine 40-ms-Rechteckwelle mit 2700 Hz per Bit-Banging. Tut nichts, wenn der Pin ungültig ist. |

**Konstanten:**
- `BEEP_FREQ_HZ = 2700` — Rechteckwellenfrequenz des Buzzers
- `BEEP_DURATION_MS = 40` — Dauer des Tons in Millisekunden

---

## Zusammenhang mit anderen Board-Varianten

Die Struktur dieses Moduls ist (mit geringen Unterschieden bei der Peripherie) über alle Factory-App-Boards im BSP-Repository hinweg konsistent:

| Board | Touch-Controller | Encoder | Tasten | Buzzer |
|---|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** | GT911 (I2C, kapazitiv) | PCNT-Quadratur | 3× GPIO + `pin_bit`-Schutz | Bit-Bang-GPIO |
| pibot_pendant_v1_0 | Resistiv (eigenständig) | PCNT-Quadratur | 3× GPIO (ohne `pin_bit`-Schutz) | Bit-Bang-GPIO |
| esp32s3_8048s070c | GT911 (I2C, kapazitiv) | PCNT-Quadratur | 3× GPIO + `pin_bit`-Schutz | Bit-Bang-GPIO |
| esp32_3248s035r | XPT2046 (SPI, resistiv) | PCNT-Quadratur | 3× GPIO + `pin_bit`-Schutz | Bit-Bang-GPIO |
| esp32_3248s035c | FT5x06 (I2C, kapazitiv) | PCNT-Quadratur | 3× GPIO + `pin_bit`-Schutz | Bit-Bang-GPIO |

Das entscheidende Unterscheidungsmerkmal des Boards `bzm_tft35_gt911` ist der **kapazitive GT911-Touch-Controller**, den `touch.c` kapselt und der an dieselbe Komponente `hardware/common/drivers/touch_gt911` weiterleitet, die auch das BSP der Haupt-Firmware verwendet. Dadurch ist `touch.c` ein Shim ohne Overhead — es ist kein Remapping der Koordinaten nötig, weil der GT911-Treiber alle Orientierungstransformationen intern behandelt.

Für das entsprechende Eingabemodul auf dem Referenz-Board pibot pendant siehe [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md).

---

## Verwandte Dokumentation

- [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) — Übergeordnete Factory-App (Bootloader, main, alle Sub-Module)
- [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md) — Logik des Haupt-Wiederherstellungsmenüs und Aktions-Handler
- [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) — Anzeigesubsystem (ST7796 SPI, gfx-Ebene)
- [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Subsystem zum Ein-/Aushängen der SD-Karte
- [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) — BSP für die Haupt-Firmware (LVGL, Touch-Pfad für den Produktivbetrieb über `touch_read_cb`)
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Gemeinsame Hardware-Treiber: `touch_gt911`, `bus_i2c`, `phy_encoder`, `phy_buttons`, `buzzer`
- [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) — Corresponding Eingabemodul für das Referenz-Board pibot pendant
