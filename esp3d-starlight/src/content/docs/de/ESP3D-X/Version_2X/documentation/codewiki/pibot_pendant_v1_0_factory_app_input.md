---
title: "pibot_pendant_v1_0_factory_app_input"
---

# pibot\_pendant\_v1\_0\_factory\_app\_input

Eingabesystem für die Factory-/Recovery-Anwendung des PiBot Pendant v1.0. Es stellt
pollingbasierte Treiber für alle physischen Peripheriegeräte bereit—drei Drucktasten,
einen Quadratur-Drehgeber, einen kapazitiven Touchscreen und einen Buzzer für haptische
Rückmeldung—die direkt auf ESP-IDF-Primitiven aufgebaut sind, ohne RTOS-Warteschlangen,
ISR oder die Abstraktionen, die das Produktions-BSP verwendet.

---

## Inhaltsverzeichnis

1. [Zweck und Umfang](#1-zweck-und-umfang)
2. [Kontext in der Factory-App](#2-kontext-in-der-factory-app)
3. [Modularchitektur](#3-modularchitektur)
4. [Komponentenreferenz](#4-komponentenreferenz)
   - 4.1 [Tasten](#41-tasten)
   - 4.2 [Drehgeber](#42-drehgeber)
   - 4.3 [Touch-Controller](#43-touch-controller)
   - 4.4 [Buzzer](#44-buzzer)
5. [Datentypen](#5-datentypen)
6. [Ablauf der Eingabeereignisse](#6-ablauf-der-eingabeeignisse)
7. [Hardware-Zuordnung](#7-hardware-zuordnung)
8. [Designentscheidungen](#8-designentscheidungen)
9. [Verwandte Module](#9-verwandte-module)

---

## 1. Zweck und Umfang

Die Factory-/Recovery-Anwendung läuft unabhängig von der Firmware des Haupt-Handbediengeräts.
Ihr Zweck ist die Hardware-Validierung, die Verwaltung der OTA-Partitionen und die
Firmware-Updates über die SD-Karte. Da sie auch dann arbeiten muss, wenn die Hauptfirmware
fehlt oder beschädigt ist, kann sie nicht von der hochrangigen BSP- oder Treiberschicht der
Hauptfirmware abhängen.

Dieses Eingabemodul stellt das absolute Minimum bereit, das nötig ist, um die physischen
Bedienelemente des Handbediengeräts während einer Factory-Sitzung zu steuern:

| Peripheriegerät | Datei | Zweck |
|---|---|---|
| Drucktasten (×3) | `buttons.c` | Menünavigation, Bestätigen von Aktionen |
| Drehgeber | `encoder.c` | Scrollen durch Listen, Anpassen von Werten |
| FT6336U-Touchpanel | `touch.c / touch.h` | Touch-basierte Menüinteraktion |
| Passiver Buzzer | `buzzer.c` | Akustische Rückmeldung auf Benutzeraktionen |

Alle vier Treiber arbeiten ausschließlich **pollingbasiert**. Es werden keine
Interrupt-Service-Routinen, keine FreeRTOS-Ereignisgruppen und keine Ringpuffer verwendet.
Die Hauptschleife der Anwendung in
[`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md)
ruft jeden Treiber direkt auf.

---

## 2. Kontext in der Factory-App

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app"]
        MAIN["main.c\n(app_main / Menüschleife)"]
        INPUT["**Eingabemodul** ← Sie sind hier\nTasten · Encoder · Touch · Summer"]
        DISPLAY["Anzeigemodul\ngfx · ili9341"]
        STORAGE["Speichermodul\nsdcard"]
        TOOLS["Werkzeuge\nflash_all · flash_factory\ngenerate_font · snap2png"]
    end

    MAIN -->|ruft auf| INPUT
    MAIN -->|ruft auf| DISPLAY
    MAIN -->|ruft auf| STORAGE

    subgraph Hardware
        BTN["Tasten\n(GPIO, aktiv low)"]
        ENC["Encoder\n(PCNT-Quadratur)"]
        TCH["Touch\n(FT6336U / I2C)"]
        BZR["Buzzer\n(GPIO bit-bang)"]
        LCD["ILI9341 LCD\n(SPI)"]
        SD["SD-Karte\n(SPI)"]
    end

    INPUT -->|GPIO-Abfrage| BTN
    INPUT -->|PCNT-Lesen| ENC
    INPUT -->|I2C-Lesen| TCH
    INPUT -->|GPIO-Umschalten| BZR
    DISPLAY --> LCD
    STORAGE --> SD

    subgraph BOOTLOADER["Custom-Bootloader\n(pibot_pendant_v1_0_bootloader)"]
        BL_HOOKS["hooks.c\nbeep_short / beep_confirm\nbackup_and_erase_otadata"]
    end

    BL_HOOKS -.->|gleiche Bit-Bang-Technik| BZR
```

Die Factory-App selbst befindet sich in `boards/pibot_pendant_v1_0/Factory/` und wird
als völlig eigenständiges ESP-IDF-Projekt getrennt von der Haupt-Firmware des
Handbediengeräts gebaut. Sie teilt die **Hardware-Pin-Definitionen** (`hw_config.h`)
mit den Bootloader-Hooks, hat aber keine Abhängigkeit zur Compile-Zeit vom
Quellcode-Baum der Haupt-Firmware.

---

## 3. Modularchitektur

### 3.1 Statische Struktur

```mermaid
classDiagram
    class buttons {
        -gpio_num_t btn_pins[3]
        +buttons_init() void
        +button_is_pressed(button_id_t) bool
        +button_wait_press(timeout_ms) button_id_t
    }

    class encoder {
        -pcnt_unit_handle_t s_pcnt_unit
        -bool s_initialized
        +encoder_init() esp_err_t
        +encoder_read() int
    }

    class touch {
        -bool s_initialized
        -touch_write_byte(reg, data) esp_err_t
        -touch_read_registers(reg, data, len) esp_err_t
        +touch_init() void
        +touch_read() touch_point_t
    }

    class touch_point_t {
        +bool pressed
        +int16_t x
        +int16_t y
    }

    class buzzer {
        +buzzer_init() void
        +buzzer_beep_short() void
    }

    touch --> touch_point_t : gibt zurück
    buttons --> button_id_t : verwendet Enum
```

### 3.2 Abhängigkeitskarte der Peripherie

```mermaid
graph LR
    subgraph "ESP-IDF-Peripherie"
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["driver/i2c"]
        ROM["esp_rom_sys"]
    end

    subgraph "FreeRTOS"
        TASK["freertos/task\n(vTaskDelay)"]
    end

    subgraph "Board-Konfiguration"
        HW["hw_config.h\n(Pinbelegungen)"]
        LOG["factory_log.h\n(Makro FACTORY_LOGD)"]
    end

    buttons --> GPIO
    buttons --> TASK
    buttons --> HW

    encoder --> PCNT
    encoder --> GPIO
    encoder --> HW
    encoder --> LOG

    touch --> I2C
    touch --> TASK
    touch --> HW
    touch --> LOG

    buzzer --> GPIO
    buzzer --> ROM
    buzzer --> HW
```

---

## 4. Komponentenreferenz

### 4.1 Tasten

**Datei:** `boards/pibot_pendant_v1_0/Factory/main/buttons.c`

#### Übersicht

Verwaltet drei Tastschalter (BTN_1, BTN_2, BTN_3). Die Tasten sind
**active-low** verschaltet: Der GPIO liest `0`, wenn die Taste gedrückt ist, und `1`,
wenn sie losgelassen wird. Interne Pull-ups sind aktiviert; externe Widerstände sind
nicht erforderlich.

#### Initialisierung

```c
void buttons_init(void);
```

Konfiguriert `BUTTON_1_PIN`, `BUTTON_2_PIN` und `BUTTON_3_PIN` (aus `hw_config.h`)
als Eingänge mit aktivierten Pull-ups, ohne Interrupts.

**Angewandte GPIO-Konfiguration:**

| Feld | Wert |
|---|---|
| mode | `GPIO_MODE_INPUT` |
| pull_up_en | `GPIO_PULLUP_ENABLE` |
| pull_down_en | `GPIO_PULLDOWN_DISABLE` |
| intr_type | `GPIO_INTR_DISABLE` |

#### API

```c
bool button_is_pressed(button_id_t btn);
```

Gibt `true` zurück, wenn der GPIO für `btn` den Wert `0` liest (active-low). Gibt sofort `false`
zurück, wenn `btn` außerhalb des gültigen Bereichs liegt (`BTN_1`–`BTN_3`).

---

```c
button_id_t button_wait_press(uint32_t timeout_ms);
```

Blockierender Aufruf. Fragt alle drei Tasten in 20-ms-Intervallen ab und wendet beim Erkennen einen
50-ms-Debounce an. Wartet, bis die Taste **gelöst** ist, bevor es zurückkehrt, und fügt danach einen
zweiten 50-ms-Debounce nach dem Lösen hinzu.

| `timeout_ms` | Verhalten |
|---|---|
| `0` | Wartet unbegrenzt |
| `> 0` | Gibt nach dieser Anzahl von Millisekunden `BTN_NONE` zurück, wenn kein Druck erfolgt |

#### Timing-Diagramm der Taste

```mermaid
sequenceDiagram
    participant Caller
    participant Poller as Abfrage-Task
    participant GPIO as GPIO-Pin

    Caller->>Poller: button_wait_press(timeout_ms)
    loop alle 20 ms abfragen
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: HIGH (nicht gedrückt)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (Druck erkannt)
    Poller->>Poller: vTaskDelay 50 ms Entprellung
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (bestätigt)
    loop auf Loslassen warten, alle 20 ms abfragen
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: LOW (weiterhin gedrückt)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: HIGH (losgelassen)
    Poller->>Poller: vTaskDelay 50 ms Entprellung nach dem Loslassen
    Poller-->>Caller: button_id_t BTN_1 / BTN_2 / BTN_3
```

### 4.2 Drehgeber

**Datei:** `boards/pibot_pendant_v1_0/Factory/main/encoder.c`

#### Übersicht

Implementiert die Quadratur-Dekodierung des Drehgebers des Handbediengeräts mithilfe der
ESP32-**PCNT**-Peripherie (Pulse Counter). Dies erfolgt vollständig per Abfrage: Die Hardware
sammelt die Zählwerte autonom, und die Anwendung liest die accumulated Klicks bei Bedarf aus.

#### Konfigurationskonstanten

| Konstante | Wert | Hinweise |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Anpassen, wenn sich die Drehung zu empfindlich oder zu träge anfühlt |
| Oberer Grenzwert | `1000` | PCNT-Sättigungsgrenze |
| Unterer Grenzwert | `-1000` | PCNT-Sättigungsgrenze |
| Glitchfilter | `1000 ns` | Entspricht der Einstellung der Hauptfirmware im Produktions-BSP |

#### Initialisierung

```c
esp_err_t encoder_init(void);
```

Richtet eine PCNT-Einheit mit zwei Kanälen für die vollständige Quadratur-Dekodierung ein:

- **Kanal A** — erkennt Flanken an `ENCODER_A_PIN`, verwendet `ENCODER_B_PIN` als Pegel
- **Kanal B** — erkennt Flanken an `ENCODER_B_PIN`, verwendet `ENCODER_A_PIN` als Pegel

Beide Kanäle sind für die Standard-Quadraturaktionen konfiguriert (Erhöhung in der einen Flankenrichtung, Verringerung in der anderen, invertiert durch den Pegel des gegenüberliegenden Pins). Interne GPIO-Pull-ups sind aktiviert; am Board befinden sich keine externen Pull-ups.

Gibt bei Erfolg `ESP_OK` zurück; ruft intern `ESP_ERROR_CHECK` auf, wenn die PCNT-API fehlschlägt.

#### Klicken lesen

```c
int encoder_read(void);
```

Liest den PCNT-Zählerstand, teilt ihn durch `PULSES_PER_DETENT`, um ganzzahlige **Rasterklicks** zu erzeugen, löscht den Zähler und gibt die Anzahl der Klicks zurück. Gibt `0` zurück, wenn er nicht initialisiert ist oder seit dem letzten Aufruf keine Bewegung stattgefunden hat.

> **Hinweis:** Restpulse (unterhalb eines vollständigen Rasters) werden bei jedem Lesen verworfen.
> Dies verhindert eine Ansammlung von Drift bei typischen Abfrageraten von 100 ms. Der Kompromiss ist angesichts der physikalischen Rasterauflösung des Encoders vernachlässigbar.

#### Diagramm zur Quadratur-Dekodierung

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Idle

    Idle --> CW_Step : Steigende Flanke an A, B ist HIGH
    CW_Step --> Idle : PCNT-Zähler wird erhöht

    Idle --> CCW_Step : Steigende Flanke an A, B ist LOW
    CCW_Step --> Idle : PCNT-Zähler wird verringert

    note right of CW_Step
        Volle Rastung = 4 PCNT-Flanken
        encoder_read() gibt zurück
        akkumulierte Zählung geteilt durch 4
        danach wird der Zähler gelöscht
    end note
```

---

### 4.3 Touch-Controller

**Dateien:** `boards/pibot_pendant_v1_0/Factory/main/touch.c`,  
`boards/pibot_pendant_v1_0/Factory/main/touch.h`

#### Übersicht

Stellt eine minimale Polling-Schnittstelle zum kapazitiven Touch-Controller
**FT6336U** über I2C bereit. Der Interrupt-Modus ist bewusst deaktiviert, um die
Factory-App eigenständig und interruptfrei zu halten. Die Koordinaten werden im
Bildschirm-Pixelraum zurückgegeben, ohne dass für dieses Board Swap- oder
Invert-Transformationen nötig sind.

#### Initialisierung

```c
void touch_init(void);
```

Konfiguriert den I2C-Master-Bus auf `TOUCH_I2C_PORT_IDX` mit `TOUCH_SDA_PIN` und
`TOUCH_SCL_PIN` bei `TOUCH_I2C_FREQ_HZ` (alle aus `hw_config.h`). Interne
Pull-up-Widerstände werden auf beiden Leitungen SDA und SCL aktiviert.

Nach der Installation des Busses werden vier Register des FT6336U konfiguriert:

| Register | Adresse | Geschriebener Wert | Wirkung |
|---|---|---|---|
| `FT6336U_DEVICE_MODE` | `0x00` | `0x00` | Normaler Betriebsmodus |
| `FT6336U_THRESHHOLD` | `0x80` | `40` | Schwellwert für die Touch-Erkennung |
| `FT6336U_TOUCHRATE_ACTIVE` | `0x88` | `0x0E` | Aktive Melderate |
| `FT6336U_INTERRUPT_MODE` | `0xA4` | `0` | **Polling-Modus** (Interrupts deaktiviert) |

#### Lesen des Touch-Status

```c
touch_point_t touch_read(void);
```

Liest 5 Bytes ab Register `0x02` (Anzahl der Touch-Punkte + Koordinaten des ersten
Touch-Punkts). Gibt ein `touch_point_t` mit `pressed = false` und `x = y = -1`
zurück, wenn:

- Der Treiber nicht initialisiert ist
- Die I2C-Transaktion fehlschlägt (Timeout von 50 ms)
- Kein Touch erkannt wird (`touch_points == 0`)
- Die Anzahl der Touch-Punkte ≥ 6 ist (weist auf einen Lesefehler oder Müllwerte hin)

Bei einem gültigen Touch werden die Koordinaten wie folgt extrahiert:

```
x = ((buf[1] & 0x0F) << 8) | buf[2]   // high nibble of byte 1 + full byte 2
y = ((buf[3] & 0x0F) << 8) | buf[4]   // high nibble of byte 3 + full byte 4
```

#### I2C-Kommunikationsablauf

```mermaid
sequenceDiagram
    participant APP as touch_read()
    participant I2C as I2C-Master
    participant FT as FT6336U

    APP->>I2C: Schreiben+Lesen ab Register 0x02
    I2C->>FT: START + Geräteadresse (W) + 0x02
    FT-->>I2C: ACK
    I2C->>FT: WIEDERHOLTER START + Geräteadresse (R)
    FT-->>I2C: buf[0] touch_count
    FT-->>I2C: buf[1] xH + event_flag
    FT-->>I2C: buf[2] xL
    FT-->>I2C: buf[3] yH + touch_id
    FT-->>I2C: buf[4] yL
    I2C-->>APP: 5 Bytes (Timeout 50 ms)
    APP->>APP: x, y dekodieren, wenn touch_count im Bereich [1..5] liegt
    APP-->>APP: touch_point_t zurückgeben
```

### 4.4 Buzzer

**Datei:** `boards/pibot_pendant_v1_0/Factory/main/buzzer.c`

#### Übersicht

Steuert einen passiven Piezo-Buzzer mittels **GPIO-Bit-Banging**. Es wird keine
PWM-Peripherie (LEDC) verwendet, wodurch die Implementierung minimal bleibt und mit
jedem freien GPIO kompatibel ist. Dieselbe Technik wird in den Hooks des
benutzerdefinierten Bootloaders verwendet
([`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md): `beep_short`
/ `beep_confirm`).

#### Konfiguration

| Konstante | Wert | Hinweise |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700 Hz` | Hörbare Frequenz im mittleren Bereich für kleine Piezo-Elemente |
| `BEEP_DURATION_MS` | `40 ms` | Kurz genug, um nicht störend zu sein |
| Halbe Periode | `~185 µs` | `1 000 000 / (2 × 2700)` |
| Gesamte Zyklen | `108` | `2700 Hz × 0.040 s` |

#### Initialisierung

```c
void buzzer_init(void);
```

Konfiguriert `BUZZER_PIN` (aus `hw_config.h`) als GPIO-Ausgang im Push-Pull-Modus und
zieht ihn auf Low (Ruhezustand).

#### Piepton

```c
void buzzer_beep_short(void);
```

Erzeugt eine Rechteckspannung von 40 ms bei 2700 Hz, indem der GPIO-Pin umgeschaltet
und zwischen jedem Umschalten `esp_rom_delay_us()` aufgerufen wird. Dies ist ein
**blockierender Aufruf mit Busy-Wait**.

Dies ist in der Factory-App akzeptabel, weil:
1. Die App ist single-threaded — während der Rückmeldung laufen keine parallelen
   LVGL- oder kritischen FreeRTOS-Tasks.
2. Eine Latenz von 40 ms bei der Tasten-/Encoder-Rückmeldung ist für den Benutzer
   nicht wahrnehmbar.

#### Diagramm des Buzzer-Signals

```mermaid
sequenceDiagram
    participant Caller
    participant GPIO as BUZZER_PIN

    Caller->>GPIO: buzzer_beep_short()
    loop 108 Zyklen (40ms insgesamt)
        GPIO->>GPIO: gpio_set_level HIGH
        Note over GPIO: esp_rom_delay_us(185µs)
        GPIO->>GPIO: gpio_set_level LOW
        Note over GPIO: esp_rom_delay_us(185µs)
    end
    GPIO-->>Caller: gibt zurück (Pin bleibt LOW / still)
```

---

## 5. Datentypen

### `touch_point_t`

Definiert in `touch.h`:

```c
typedef struct {
    bool    pressed;   // true if a touch is currently detected
    int16_t x;         // x-coordinate in screen pixels (-1 if not pressed)
    int16_t y;         // y-coordinate in screen pixels (-1 if not pressed)
} touch_point_t;
```

### `button_id_t` (Enum, definiert in `buttons.h`)

| Wert | Bedeutung |
|---|---|
| `BTN_NONE` | Keine Taste gedrückt / Timeout abgelaufen |
| `BTN_1` | Erste physische Taste |
| `BTN_2` | Zweite physische Taste |
| `BTN_3` | Dritte physische Taste |

---

## 6. Ablauf der Eingabeeignisse

Die Hauptschleife in `main.c` (`app_main`) fragt das Eingabemodul in jeder Iteration ab.
Das folgende Diagramm zeigt, wie alle vier Teilsysteme in das Menü und die
Aktionsweiterleitung der Factory-App fließen:

```mermaid
flowchart TD
    START([app_main Schleifendurchlauf])

    START --> RD_ENC[encoder_read\ngibt die Anzahl der Klicks zurück]
    START --> RD_TCH[touch_read\ngibt touch_point_t zurück]
    START --> BTN_CHK[button_is_pressed / button_wait_press]

    RD_ENC -->|clicks != 0| MENU_MOVE[menu_move\nAuswahl nach oben/unten scrollen]
    RD_TCH -->|pressed = true| HIT_TEST[touch_hint_hit_test\nBildschirmkoordinaten auf Buttonbereich abbilden]
    BTN_CHK -->|BTN_1/2/3| DISPATCH[dispatch_button\nButton-ID einer Aktion zuordnen]

    HIT_TEST -->|virtuelle Button-ID| DISPATCH
    MENU_MOVE --> DRAW[draw_menu\nAnzeige aktualisieren]
    DISPATCH --> EXECUTE[execute_selected_action\nSD-Update / OTA-Boot / usw.]

    EXECUTE --> BUZZ[buzzer_beep_short\nakustische Bestätigung]
    EXECUTE --> DRAW

    DRAW --> START
```

---

## 7. Hardware-Zuordnung

Alle Pin-Zuweisungen sind zentral in `hw_config.h` zusammengefasst. Die folgende Tabelle
listet die logischen Namen auf, auf die dieses Modul verweist:

| Treiber | Symbol in `hw_config.h` | Peripherie |
|---|---|---|
| `buttons.c` | `BUTTON_1_PIN` | GPIO-Eingang, interner Pull-up |
| `buttons.c` | `BUTTON_2_PIN` | GPIO-Eingang, interner Pull-up |
| `buttons.c` | `BUTTON_3_PIN` | GPIO-Eingang, interner Pull-up |
| `encoder.c` | `ENCODER_A_PIN` | PCNT-Flankeneingang + GPIO-Pull-up |
| `encoder.c` | `ENCODER_B_PIN` | PCNT-Pegeleingang + GPIO-Pull-up |
| `touch.c` | `TOUCH_SDA_PIN` | I2C-SDA, interner Pull-up |
| `touch.c` | `TOUCH_SCL_PIN` | I2C-SCL, interner Pull-up |
| `touch.c` | `TOUCH_I2C_PORT_IDX` | I2C-Busnummer (0 oder 1) |
| `touch.c` | `TOUCH_I2C_ADDR_HEX` | FT6336U 7-Bit-I2C-Adresse |
| `touch.c` | `TOUCH_I2C_FREQ_HZ` | I2C-Taktfrequenz |
| `buzzer.c` | `BUZZER_PIN` | GPIO-Ausgang mit Push-Pull |

> Maßgebliche Pin-Werte und den Schaltplan des Boards finden Sie in
> [`docs/hardware/pibot-cnc-pendant-hardware-documentation.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## 8. Designentscheidungen

### Polling vs. Interrupts

Alle Eingaben werden bewusst abgefragt. Die Factory-App verwendet eine einfache
kooperative Schleife; die interruptgesteuerte Architektur mit Ereigniswarteschlange,
die das Produktions-BSP ([`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md)) einsetzt,
ist nicht erforderlich. Polling vermeidet die Komplexität der ISR und verringert das
Risiko von Stack- oder Prioritätsproblemen, die die Wiederherstellungsumgebung
destabilisieren könnten.

### Kein LVGL, keine Treiber auf hoher Ebene

Das Produktions-BSP bindet Buttons, Encoder und Touch über die Callbacks
`button_read_cb`, `encoder_read_cb`, `potentiometer_read_cb`, `switch_read_cb` und
`touch_read_cb` in das `indev`-System von LVGL ein. Die Factory-App umgeht all das und
steuert die Rohperipherien direkt an, wodurch die LVGL-Abhängigkeit vollständig entfällt.

### PCNT für den Encoder — nicht reine Software

Obwohl Polling das Leitprinzip ist, wird für den Encoder weiterhin die
**PCNT-Peripherie** eingesetzt, denn ein softwarebasierter Quadraturzähler bei
Abfrageintervallen von 20–100 ms würde schnelle Drehungen verpassen. PCNT zählt
dauerhaft in der Hardware, und der Zählerstand wird einfach ausgelesen, wenn die
Anwendung ihn benötigt — das Beste aus beiden Welten für eine Polling-Architektur.
Der Glitch-Filter (1 µs) wurde bewusst identisch zur Einstellung des Produktions-BSPs
belassen.

### Software-gesteuerter Buzzer

Busy-Loops mit `esp_rom_delay_us` anstelle von LEDC/PWM vermeiden es, einen
PWM-Timerkanal zu verbraucht, und halten den Buzzer bei der Werksherstellung
vollständig unabhängig von der Verfügbarkeit von Timerressourcen. Die 40 ms
blockierende Dauer ist akzeptabel, da keine parallelen UI-Tasks existieren.  
Siehe auch den identischen Ansatz in
[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) (`beep_short`
/ `beep_confirm` / `buzzer_tone` in `hooks.c`).

### Durchreichen der Touch-Koordinaten

Der FT6336U auf diesem Board ist physisch so ausgerichtet, dass die rohen I2C-Koordinaten
direkt auf die Pixelkoordinaten des Bildschirms abgebildet werden, ohne Tausch oder
Invertierung. Dies ist in `touch.c` ausdrücklich vermerkt, damit künftige Wartende keine
unnötigen Transformationen hinzufügen. Die Produktionsdatei `touch_ft6336u_def.h` für
dieses Board verwendet aus demselben Grund dieselben Standardwerte.

### Minimales Debouncing

Das 50-ms-Debounce mit doppelter Abtastung in `button_wait_press` (Bestätigung des
Drückens + Abklingzeit nach dem Loslassen) wurde an den mechanischen Tasten des
Handbediengeräts verifiziert. Der Encoder benötigt kein softwarebasiertes Debouncing,
weil der 1-µs-Glitch-Filter des PCNT elektrisches Rauschen auf Hardware-Ebene
verarbeitet.

---

## 9. Verwandte Module

| Modul | Beziehung |
|---|---|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | **Verwender** — ruft alle vier Treiber aus der Ereignisschleife von `app_main` auf; leitet Ereignisse über `dispatch_button`, `touch_hint_hit_test` und `encoder_read` weiter |
| [`pibot_pendant_v1_0_factory_app_display`](pibot_pendant_v1_0_factory_app_display.md) | **Geschwistermodul** — die Anzeige wird aktualisiert (`draw_menu`, `show_status`), nachdem die Eingabeevents verarbeitet wurden |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | **Geschwistermodul** — Vorgänge zum Mounten/Unmounten der SD-Karte werden durch Tasten- und Touch-Ereignisse ausgelöst |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | **Parallele Implementierung** — die `hooks.c` des Bootloaders verwendet dieselbe Bit-Banging-Technik für den Buzzer und liest denselben Tasten-GPIO, um zu entscheiden, ob beim Booten OTA-Daten gelöscht werden |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | **Produktionsgegenstück** — bindet dieselben Hardware-Peripherien über `button_read_cb`, `encoder_read_cb`, `touch_read_cb`, `potentiometer_read_cb` und `switch_read_cb` in das LVGL-`indev` ein |
| [`physical_inputs`](physical_inputs.md) | **Zugrundeliegende Hardware-Abstraktion** — die Konfigurationen `phy_encoder`, `phy_buttons`, `phy_switch` und `phy_potentiometer`, die vom Produktions-BSP verwendet werden (von der Factory-App nicht verwendet) |
| [`buzzer`](buzzer.md) | **Buzzer-Stack der Produktion** — `hardware/common/drivers/buzzer/` + `esp3d_sound.h` (Soundmodul), verwendet von der Haupt-Firmware; die Factory-App verwendet eine eigene, einfachere, in sich geschlossene Implementierung |
