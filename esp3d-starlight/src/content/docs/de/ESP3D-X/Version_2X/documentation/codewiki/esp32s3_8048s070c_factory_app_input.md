---
title: "ESP32S3-8048S070C Factory-App — Eingabemodul"
---

# ESP32S3-8048S070C Factory-App — Eingabemodul

Das Modul `esp32s3_8048s070c_factory_app_input` stellt die gesamte Eingabeverarbeitung der Benutzerschnittstelle für die Factory-/Recovery-Anwendung des Boards ESP32-S3 8048S070C bereit. Es fasst vier unabhängige Eingabekanäle — physische Tasten, Drehgeber, kapazitives Touch und Summer-Feedback — in einer abgefragten, nicht blockierenden Schnittstelle zusammen, die von der Hauptschleife der Recovery-Anwendung verarbeitet wird.

> **Board-Kontext:** Das ESP32-S3 8048S070C ist ein 7-Zoll-Panelboard mit 800×480-RGB-Anzeige und kapazitivem GT911-Touchscreen. Bei dieser konkreten Hardware-Variante sind `BUTTON_n_PIN`, `ENCODER_A/B_PIN` und `BUZZER_PIN` alle als `GPIO_NUM_NC` definiert — die Tasten, der Drehgeber und die Summer sind **elektrisch nicht vorhanden**. Touch ist der einzige aktive Eingang. Alle Treiber enthalten `GPIO_NUM_NC`-Absicherungen, sodass sie sich kontrolliert zu No-ops herabstufen, anstatt zu fehlschlagen, und der Code bleibt über Board-Varianten hinweg portabel, die diese Peripheriegeräte tatsächlich mitführen.

---

## Inhaltsverzeichnis

1. [Modulstruktur](#1-modulstruktur)
2. [Architekturübersicht](#2-architekturübersicht)
3. [Komponentenreferenz](#3-komponentenreferenz)
   - 3.1 [Tasten (`buttons.c`)](#31-tasten-buttonsc)
   - 3.2 [Drehgeber (`encoder.c`)](#32-drehgeber-encoderc)
   - 3.3 [Kapazitives Touch (`touch.c` / `touch.h`)](#33-kapazitive-touch-bedienung-touchc--touchh)
   - 3.4 [Summer (`buzzer.c`)](#34-buzzer-buzzerc)
4. [Datenfluss](#4-datenfluss)
5. [Abläufe](#5-prozessabläufe)
   - 5.1 [Entprellen und Loslassen der Tasten](#51-entprellen-der-taste-und-loslassen)
   - 5.2 [Zuordnung von Touch zu virtuellen Tasten](#52-zuordnung-von-touch-zu-virtuellen-tasten)
   - 5.3 [Lesevorgang des Drehgebers](#53-ablauf-des-encoder-lesens)
6. [Boardübergreifende Kompatibilität (`GPIO_NUM_NC`-Absicherungen)](#6-boardübergreifende-kompatibilität-gpio_num_nc-absicherungen)
7. [Integration in die Factory-App](#7-integration-in-die-factory-app)
8. [Hardware-Konfigurationsreferenz](#8-referenz-zur-hardware-konfiguration)

---

## 1. Modulstruktur

```
boards/esp32s3_8048s070c/Factory/main/
├── buttons.c        # GPIO-based 3-button driver with debounce
├── encoder.c        # Hardware PCNT rotary encoder (quadrature)
├── touch.c          # GT911 I2C capacitive touch (polling, rescaled)
├── touch.h          # touch_point_t type + public API
└── buzzer.c         # Bit-bang square-wave buzzer feedback
```

Dieses Modul ist ein untergeordnetes Modul von [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Seine Ausgabe fließt ausschließlich in die Hauptschleife des Recovery-Menüs, die in [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) dokumentiert ist. Das entsprechende Modul auf dem PiBot-Handbediengerät-Board ist [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) — der Treibercode ist architektonisch identisch; nur die Pin-Zuweisungen in `hw_config.h` unterscheiden sich.

---

## 2. Architekturübersicht

```mermaid
graph TD
    subgraph INPUT["esp32s3_8048s070c_factory_app_input"]
        BTN["buttons.c<br/>GPIO-Abfrage + Entprellung<br/>(BTN_1 / BTN_2 / BTN_3)"]
        ENC["encoder.c<br/>PCNT-Quadraturredner<br/>(CW / CCW Klicks)"]
        TCH["touch.c<br/>GT911 I2C-Abfrage<br/>+ Skalierung der Koordinaten"]
        BUZ["buzzer.c<br/>Bit-Bang-Piepton<br/>2700 Hz / 40 ms"]
    end

    subgraph HW_DRIVERS["Treiber für Hardware-Peripherie"]
        GT911["touch_gt911-Komponente<br/>hardware/common/drivers/touch_gt911"]
        I2C["bus_i2c-Komponente<br/>hardware/common/drivers/bus_i2c"]
        PCNT["ESP-IDF-PCNT-Treiber<br/>driver/pulse_cnt.h"]
        GPIO["ESP-IDF-GPIO-Treiber<br/>driver/gpio.h"]
    end

    subgraph MAIN["esp32s3_8048s070c_factory_app_main"]
        LOOP["app_main()-Schleife<br/>100-ms-Abfragezyklus"]
        DISPATCH["dispatch_button()<br/>menu_move() / execute()"]
        HITTEST["touch_hint_hit_test()<br/>Zone zu button_id_t"]
    end

    subgraph DISPLAY["esp32s3_8048s070c_factory_app_display"]
        HINTS["draw_button_hints()<br/>draw_button_hint_pressed()"]
    end

    TCH --> GT911
    TCH --> I2C
    ENC --> PCNT
    BTN --> GPIO
    BUZ --> GPIO

    BTN -->|"button_id_t"| LOOP
    ENC -->|"int clicks"| LOOP
    TCH -->|"touch_point_t"| LOOP
    LOOP --> HITTEST
    HITTEST -->|"button_id_t"| DISPATCH
    DISPATCH -->|"visuelles Feedback"| HINTS
    DISPATCH -->|"akustisches Feedback"| BUZ
```

---

## 3. Komponentenreferenz

### 3.1 Tasten (`buttons.c`)

Ein leichtgewichtiger GPIO-Eingangstreiber für bis zu drei physische Tasten. Alle Tasten sind aktiv LOW, die internen Pull-ups sind aktiviert.

#### API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | Konfiguriert die GPIO-Pins als Eingänge mit Pull-ups. Keine Aktion, wenn alle Pins `GPIO_NUM_NC` sind. |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | Direkte, nicht blockierende Pegelabfrage. Gibt `true` zurück, wenn der GPIO den Pegel LOW meldet. |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | Blockierende Abfrage: wartet mit Debounce auf einen Druck- und Loslasszyklus. Gibt bei Timeout `BTN_NONE` zurück. `0` übergeben für unbegrenztes Warten. |
| `pin_bit` *(intern)* | `static uint64_t pin_bit(gpio_num_t pin)` | Sicherer Bitmasken-Helfer — gibt `0` für `GPIO_NUM_NC` zurück und vermeidet damit nicht definiertes Schichtverhalten bei negativen Pin-Nummern. |

#### Tasten-IDs

```c
typedef enum { BTN_NONE = -1, BTN_1 = 0, BTN_2 = 1, BTN_3 = 2 } button_id_t;
```

| Button | Aktion im Recovery-Menü |
|---|---|
| `BTN_1` | Nach **oben** navigieren (`menu_move(-1)`) |
| `BTN_2` | Nach **unten** navigieren (`menu_move(+1)`) |
| `BTN_3` | Ausgewählten Punkt **ausführen** |

#### Zeitkonstanten

| Konstante | Wert | Zweck |
|---|---|---|
| `DEBOUNCE_MS` | 50 ms | Zweimal angewendet: bei der Erkennung des Druckens und nach dem Loslassen |
| `poll_ms` | 20 ms | Abtastintervall innerhalb von `button_wait_press` |

#### GPIO-Konfiguration

```c
gpio_config_t io_conf = {
    .pin_bit_mask = /* union of valid pin bits */,
    .mode         = GPIO_MODE_INPUT,
    .pull_up_en   = GPIO_PULLUP_ENABLE,
    .pull_down_en = GPIO_PULLDOWN_DISABLE,
    .intr_type    = GPIO_INTR_DISABLE,   // polling, no ISR
};
```

---

### 3.2 Drehgeber (`encoder.c`)

Verwendet die Hardware-Peripherie **PCNT** (Pulse Counter) des ESP32-S3 für geräuschimmune Quadratur-Dekodierung. Es werden weder eine FreeRTOS-Warteschlange noch ein ISR-Callback verwendet — der Zähler wird aus der Hauptschleife abgefragt.

#### API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | Konfiguriert die PCNT-Einheit, zwei Quadraturkanäle, den Glitchfilter und die Pull-ups. Keine Aktion, wenn die Pins `GPIO_NUM_NC` sind. |
| `encoder_read` | `int encoder_read(void)` | Gibt die seit dem letzten Aufruf angesammelten Klicks zurück. Positiv = im Uhrzeigersinn, negativ = gegen den Uhrzeigersinn, 0 = keine Bewegung. Setzt den Zähler nach dem Auslesen zurück. |

#### PCNT-Konfiguration

| Parameter | Wert | Hinweise |
|---|---|---|
| Oberer Grenzwert | +1000 | Verhindert einen Überlauf zwischen den 100-ms-Abfragen |
| Unterer Grenzwert | −1000 | Symmetrisch |
| Glitchfilter | 1000 ns | Entspricht der Einstellung in `board_init.c` der Haupt-Firmware |
| Impulse pro Rastung | 4 | Standard-Quadratur-Encoder (4 Flanken pro physischem Klick) |

#### Verdrahtung der Quadraturkanäle

```
Channel A: edge_gpio = ENCODER_A_PIN,  level_gpio = ENCODER_B_PIN
Channel B: edge_gpio = ENCODER_B_PIN,  level_gpio = ENCODER_A_PIN

Edge actions   (Channel A): DECREASE on rising, INCREASE on falling
Level actions  (Channel A): KEEP on HIGH level, INVERSE on LOW level
Edge actions   (Channel B): INCREASE on rising, DECREASE on falling
Level actions  (Channel B): KEEP on HIGH level, INVERSE on LOW level
```

Diese Konfiguration erzeugt 4 PCNT-Impulse pro physischer Rastung, wodurch `clicks = raw_count / 4` gilt.

#### Verwendung in der Hauptschleife

```c
int enc = encoder_read();
if      (enc > 0) menu_move(-1);  // CW  → up
else if (enc < 0) menu_move(+1);  // CCW → down
```

---

### 3.3 Kapazitive Touch-Bedienung (`touch.c` / `touch.h`)

Ein dünner Polling-Wrapper über der gemeinsamen Hardware-Komponente `touch_gt911` — derselbe Treiber, den die Haupt-Firmware für dieses Board über `board_init.c` verwendet. Es ist kein eigener Zugriff auf GT911-Register implementiert; die Komponente wird unverändert wiederverwendet.

#### Öffentlicher Typ

```c
typedef struct {
    bool    pressed;  // true when screen is touched
    int16_t x;        // pixel X, scaled to [0, SCREEN_WIDTH)
    int16_t y;        // pixel Y, scaled to [0, SCREEN_HEIGHT)
} touch_point_t;
```

Wenn `pressed == false` ist, sind `x` und `y` `-1`.

#### API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `touch_init` | `void touch_init(void)` | Initialisiert den I2C-Bus und konfiguriert den GT911-Controller. |
| `touch_read` | `touch_point_t touch_read(void)` | Nicht blockierend: liest den GT911-Status und gibt eine reskalierte Koordinate zurück. Gibt `{false, -1, -1}` zurück, wenn nicht initialisiert. |

#### Reskalierung der Koordinaten

Der GT911 auf diesem Panel meldet interne Rohkoordinaten, die **nicht** der physischen Auflösung von 800×480 entsprechen (auf echter Hardware gemessen ~468×253). Der Treiber liest die tatsächlichen Maximalwerte des Chips aus und skaliert sie um:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Dies ist identisch damit, was die `board_init.c` der Haupt-Firmware tut.

#### Initialisierungsparameter des GT911

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,   // auto-detected from GT911 config registers
    .y_max         = 0,   // auto-detected from GT911 config registers
};
```

Alle `TOUCH_*`-Makros sind in `hw_config.h` definiert. Die gemeinsame Schnittstelle der GT911-Komponente finden Sie unter [`touch_drivers`](touch_drivers.md).

---

### 3.4 Buzzer (`buzzer.c`)

Ein minimaler Bit-Bang-Treiber, der einen kurzen Rechtecksignal-Piepton als akustische Bestätigung für das Drücken von Touch-Tasten erzeugt. Verwendet dieselbe Technik wie die `hooks.c` des benutzerdefinierten Bootloaders — keine PWM/LEDC-Peripherie erforderlich.

#### API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | Konfiguriert `BUZZER_PIN` als GPIO-Ausgang mit Low-Pegel. Keine Aktion, wenn der Pin `GPIO_NUM_NC` ist. |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | Erzeugt einen einzelnen 40-ms-Piepton mit 2700 Hz durch Umschalten des GPIO. Blockiert für die gesamte Dauer. |
| `pin_bit` *(intern)* | `static uint64_t pin_bit(gpio_num_t pin)` | Identischer sicherer Bitmasken-Helfer wie in `buttons.c`. |

#### Timing

| Konstante | Wert | Formel |
|---|---|---|
| `BEEP_FREQ_HZ` | 2700 Hz | Fest |
| `BEEP_DURATION_MS` | 40 ms | Fest |
| `half_period_us` | ~185 µs | `1 000 000 / (2 × 2700)` |
| `cycles` | 108 | `2700 × 40 / 1000` |

> **⚠ Blockierender Aufruf:** `buzzer_beep_short()` ruft `esp_rom_delay_us()` in einer engen Schleife auf und blockiert für ~40 ms. Er wird nur aus der Hauptaufgabe aufgerufen, nachdem ein Touch-Ereignis verarbeitet wurde. LVGL ist in der Factory-App nicht aktiv, daher ergibt sich daraus keine Beeinträchtigung der Reaktionsfähigkeit der Benutzeroberfläche.

---

## 4. Datenfluss

```mermaid
flowchart LR
    subgraph HARDWARE["Physische Hardware"]
        PB["Physische Tasten\n(GPIO_NUM_NC auf diesem Board)"]
        RE["Drehgeber\n(GPIO_NUM_NC auf diesem Board)"]
        TS["GT911-Touchscreen\n(aktiv auf diesem Board)"]
        BZ["Summer\n(GPIO_NUM_NC auf diesem Board)"]
    end

    subgraph DRIVERS["Eingabetreiber - dieses Modul"]
        BTN_DRV["button_wait_press(100)\ngibt button_id_t zurück"]
        ENC_DRV["encoder_read()\ngibt int Klicks zurück"]
        TCH_DRV["touch_read()\ngibt touch_point_t zurück"]
        BUZ_DRV["buzzer_beep_short()"]
    end

    subgraph MAIN_LOOP["Haupt-Wiederherstellungsschleife (app_main)"]
        ENC_CHECK{"enc ungleich 0?"}
        BTN_CHECK{"btn ungleich BTN_NONE?"}
        TCH_CHECK{"touch.pressed\nand not was_pressed?"}
        HITTEST["touch_hint_hit_test(x, y)"]
        DISPATCH["dispatch_button(btn)"]
        MENU["menu_move() or\nexecute_selected_action()"]
        FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short()"]
    end

    PB --> BTN_DRV
    RE --> ENC_DRV
    TS --> TCH_DRV
    BUZ_DRV --> BZ

    BTN_DRV --> BTN_CHECK
    ENC_DRV --> ENC_CHECK
    TCH_DRV --> TCH_CHECK

    ENC_CHECK -->|"ja"| MENU
    BTN_CHECK -->|"ja"| DISPATCH
    TCH_CHECK -->|"ja"| HITTEST
    HITTEST -->|"button_id_t"| FEEDBACK
    FEEDBACK --> BUZ_DRV
    FEEDBACK --> DISPATCH
    DISPATCH --> MENU
```

---

## 5. Prozessabläufe

### 5.1 Entprellen der Taste und Loslassen

```mermaid
flowchart TD
    A["button_wait_press(timeout_ms) aufgerufen"] --> B["Alle 3 Buttons alle 20 ms abfragen"]
    B --> C{"Irgendein Button LOW?"}
    C -->|Nein| D{"Timeout abgelaufen?"}
    D -->|Nein| B
    D -->|Ja| E["return BTN_NONE"]
    C -->|"Ja - BTN_n"| F["vTaskDelay 50 ms Entprellzeit"]
    F --> G{"BTN_n weiterhin LOW?"}
    G -->|"Nein - Glitch"| B
    G -->|"Ja - bestätigt"| H["Warten, bis BTN_n HIGH wird (Loslassen)"]
    H --> I["vTaskDelay 50 ms Entprellzeit nach dem Loslassen"]
    I --> J["return BTN_n"]
```

Das doppelte Entprellen (Drücken + Loslassen) stellt sicher:
- Kontaktprellspitzen während des Drückvorgangs werden verworfen.
- Die zurückgegebene Tasten-ID steht erst zur Verfügung, wenn der Benutzer die Taste vollständig losgelassen hat, wodurch mehrfache Auslöser bei einem einzigen Druckvorgang verhindert werden.

---

### 5.2 Zuordnung von Touch zu virtuellen Tasten

Das Anzeigemodul rendert drei virtuelle Tastensymbole (`UP`, `DOWN`, `OK`) am unteren Rand des 800×480-Bildschirms an festen horizontalen Mittelpunkten `BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`. Die Trefferprüfungsfunktion ordnet eine rohe Tap-Koordinate dem nächstgelegenen Symbol anhand von Mittelpunktgrenzen zu und nicht anhand gleicher Drittel, da die Symbole um die Bildschirmmitte gruppiert sind und nicht über die gesamte Breite verteilt sind.

```mermaid
flowchart TD
    A["touch_read() gibt touch_point_t zurück"] --> B{"touch.pressed\nand not touch_was_pressed?"}
    B -->|Nein| C["touch_was_pressed aktualisieren - Schleife fortsetzen"]
    B -->|Ja| D["touch_hint_hit_test(touch.x, touch.y)"]
    D --> E{"y kleiner als BTN_HINT_BASE_Y?"}
    E -->|"Ja - über der Fußzeile"| F["BTN_NONE zurückgeben"]
    E -->|"Nein - im Bereich der Fußzeile"| G{"x kleiner als (CX1+CX2)/2?"}
    G -->|Ja| H["BTN_1 zurückgeben (Up)"]
    G -->|Nein| I{"x kleiner als (CX2+CX3)/2?"}
    I -->|Ja| J["return BTN_2 (Runter)"]
    I -->|Nein| K["return BTN_3 (OK / Ausführen)"]
    H --> L["draw_button_hint_pressed(vbtn)"]
    J --> L
    K --> L
    L --> M["buzzer_beep_short()"]
    M --> N["vTaskDelay 80 ms - visuelles Halten"]
    N --> O["draw_button_hints() - normalen Zustand wiederherstellen"]
    O --> P["dispatch_button(vbtn)"]
```

Die Erkennung der steigenden Flanke (`touch.pressed && !touch_was_pressed`) stellt sicher, dass nur der initiale Touch-Frame eine Aktion auslöst, und verhindert ein kontinuierliches Wiederholen, während ein Finger auf dem Bildschirm ruht.

---

### 5.3 Ablauf des Encoder-Lesens

```mermaid
flowchart TD
    A["encoder_read() wird aufgerufen"] --> B{"s_initialized?"}
    B -->|Nein| C["return 0"]
    B -->|Ja| D["pcnt_unit_get_count() gibt den Rohwert zurück"]
    D --> E["clicks = raw_count / PULSES_PER_DETENT"]
    E --> F{"clicks nicht 0?"}
    F -->|Nein| G["return 0"]
    F -->|Ja| H["pcnt_unit_clear_count()"]
    H --> I["return clicks"]
    I --> J{"Hauptschleife: Klicks > 0?"}
    J -->|"Ja - CW"| K["menu_move(-1) - nach oben"]
    J -->|"Nein - CCW (Klicks < 0)"| L["menu_move(+1) - nach unten"]
```

> **Verlust des Restwerts:** Das Zurücksetzen des Counters verwirft Impulse, die noch nicht zu einem vollständigen Rastklick akkumuliert wurden. Bei einem Abfrageintervall von 100 ms ist dies für normale Benutzerinteraktionsgeschwindigkeiten unerheblich.

---

## 6. Boardübergreifende Kompatibilität (GPIO_NUM_NC-Absicherungen)

Jeder Treiber in diesem Modul enthält eine explizite Absicherung gegen `GPIO_NUM_NC` (−1). Dadurch ist derselbe Quellcode für alle Boards der BSP-Familie verwendbar, unabhängig davon, welche Peripheriegeräte physisch bestückt sind.

```mermaid
flowchart LR
    subgraph BOARDS["Board-Varianten mit identischem Treibercode"]
        B1["pibot_pendant_v1_0\nButtons: ja  Encoder: ja\nBuzzer: ja  Touch: ja"]
        B2["esp32s3_8048s070c\nButtons: nein  Encoder: nein\nBuzzer: nein  Touch: ja"]
        B3["Zukünftige Variante\n(partielle Bestückung)"]
    end

    subgraph GUARD["GPIO_NUM_NC-Absicherungsmuster"]
        G1["pin_bit(pin)\ngibt 0 für ungültigen Pin zurück"]
        G2["buttons_init\npin_mask == 0 → frühzeitige Rückkehr"]
        G3["encoder_init\nGPIO_IS_VALID false → frühzeitige Rückkehr"]
        G4["buzzer_init\nGPIO_IS_VALID false → frühzeitige Rückkehr"]
        G5["buzzer_beep_short\nGPIO_IS_VALID false → frühzeitige Rückkehr"]
    end

    B1 -->|"alle Pins gültig"| G1
    B2 -->|"NC-Pins ergeben 0 oder false"| G1
    B3 --> G1
    G1 --> G2
    G1 --> G3
    G1 --> G4
    G1 --> G5
```

**`pin_bit()` — gemeinsame sichere Bitmasken-Hilfsfunktion (dupliziert in `buttons.c` und `buzzer.c`):**

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Dies vermeidet ein nicht definiertes Verhalten durch das Linksverschieben um eine negative Zahl, wenn `pin` den Wert `GPIO_NUM_NC` (−1) hat.

---

## 7. Integration in die Factory-App

Dieses Modul liegt zwischen der rohen Hardware und der Logik des Recovery-Menüs. Es kennt den Menüzustand selbst nicht — es meldet nur Eingabeeignisse.

```mermaid
graph TB
    subgraph FACTORY_APP["esp32s3_8048s070c_factory_app"]
        subgraph INPUT_MOD["esp32s3_8048s070c_factory_app_input - dieses Modul"]
            BTN2["buttons.c"]
            ENC2["encoder.c"]
            TCH2["touch.c"]
            BUZ2["buzzer.c"]
        end

        subgraph MAIN_MOD["esp32s3_8048s070c_factory_app_main"]
            AM["app_main()"]
            DM["dispatch_button()"]
            MV["menu_move()"]
            EA["execute_selected_action()"]
        end

        subgraph DISP_MOD["esp32s3_8048s070c_factory_app_display"]
            DBH["draw_button_hints()"]
            DBHP["draw_button_hint_pressed()"]
        end

        subgraph STOR_MOD["esp32s3_8048s070c_factory_app_storage"]
            SD["sdcard_mount / sdcard_unmount"]
        end
    end

    AM -->|"Initialisierungssequenz"| INPUT_MOD
    BTN2 -->|"button_id_t"| AM
    ENC2 -->|"int Klicks"| AM
    TCH2 -->|"touch_point_t"| AM
    AM --> DM
    DM --> MV
    DM --> EA
    EA --> SD
    AM -->|"Normalzustand wiederherstellen"| DBH
    AM -->|"Feedback beim Drücken"| DBHP
    AM -->|"akustisches Feedback"| BUZ2
```

**Initialisierungsreihenfolge in `app_main()`:**

1. `restore_otadata_from_backup()` — Partitionverwaltung
2. Display-Initialisierung (`ek9716_init`, `gfx_init`)
3. `buttons_init()`
4. `encoder_init()`
5. `touch_init()`
6. `buzzer_init()`
7. Menüaufbau + `draw_menu()`
8. Eintreten in die Hauptschleife

**Abfragezyklus der Hauptschleife (~100 ms):**

| Schritt | Aufruf | Blockierend? | Hinweise |
|---|---|---|---|
| 1 | `encoder_read()` | Nein | Wird zuerst geprüft, damit der Encoder reaktionsschnell bleibt |
| 2 | `button_wait_press(100)` | Ja, bis zu 100 ms | Gibt die CPU fortlaufend über `vTaskDelay` frei |
| 3 | `touch_read()` | Nein | Erkennung der steigenden Flanke über `touch_was_pressed` |

---

## 8. Referenz zur Hardware-Konfiguration

Alle Pin-Zuweisungen sind in `hw_config.h` definiert (nicht Teil dieses Moduls). Die folgende Tabelle zeigt die für dieses Board geltenden Werte:

| Makro | Wert auf diesem Board | Treiber |
|---|---|---|
| `BUTTON_1_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_2_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_3_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `ENCODER_A_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `ENCODER_B_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `BUZZER_PIN` | `GPIO_NUM_NC` | `buzzer.c` |
| `TOUCH_I2C_PORT_IDX` | boarddefiniert | `touch.c` |
| `TOUCH_I2C_SDA_PIN` | boarddefiniert | `touch.c` |
| `TOUCH_I2C_SCL_PIN` | boarddefiniert | `touch.c` |
| `TOUCH_I2C_FREQ_HZ` | boarddefiniert | `touch.c` |
| `TOUCH_I2C_ADDR_LIST` | boarddefiniert | `touch.c` |
| `TOUCH_RST_PIN` | boarddefiniert | `touch.c` |
| `TOUCH_IRQ_PIN` | boarddefiniert | `touch.c` |
| `SCREEN_WIDTH` | 800 | `touch.c` — Ziel der Skalierung |
| `SCREEN_HEIGHT` | 480 | `touch.c` — Ziel der Skalierung |

**Verwandte Dokumentation:**

- Gemeinsame Schnittstellen der GT911- und I2C-Komponenten → [`touch_drivers`](touch_drivers.md), [`bus_drivers`](bus_drivers.md)
- Recovery-Menü, das die Ausgabe dieses Moduls verwendet → [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)
- Display-Primitive zum Rendern der eingeblendeten Button-Hinweise → [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)
- Übergeordnetes Modul der Factory-Anwendung → [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md)
- Corresponding Eingabemodul auf dem Board des PiBot-Handbediengeräts → [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)
