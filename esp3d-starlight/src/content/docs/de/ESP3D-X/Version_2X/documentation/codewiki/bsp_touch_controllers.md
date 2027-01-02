---
title: "BSP-Touch-Controller"
---

# BSP-Touch-Controller

## Einführung

Das Modul `bsp_touch_controllers` stellt eine einheitliche Menge an Hardware-Treibern für
Touchscreen-Eingabe über alle unterstützten Board-Varianten bereit. Es ist die Touch-Schicht
mit der niedrigsten Ebene im BSP-Stack und liegt zwischen dem rohen Silizium des
Touch-Controllers und der Ebene
[BSP-Board-Initialisierung](bsp_bsp_board_initialization.md), die die Touch-Daten in das
LVGL-Input-Device-Framework überbrückt.

Vier unabhängige Treiber decken die gesamte Bandbreite der auf den unterstützten Boards
eingesetzten Touch-Controller ab:

| Treiber | Technologie | Bus | Typische Boards |
|--------|-----------|-----|----------------|
| `touch_ft5x06` | Kapazitiv — FocalTech FT5x06-Familie | I2C | `esp32_3248s035c`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| `touch_ft6336u` | Kapazitiv — FocalTech FT6336U | I2C | `esp32s3_4827s043c` |
| `touch_gt911` | Kapazitiv — Goodix GT911 | I2C | `esp32s3_bzm_tft35_gt911`, `esp32s3_8048*` Serie |
| `touch_xpt2046` | Resistiv — XPT2046 | SPI (geteilt mit dem Display) | `esp32_2432s028r`, `esp32_3248s035r`, `pibot_pendant_v1_0` |

Alle vier Treiber bieten eine **identische Form der öffentlichen API** (`configure` / `read` /
`get_x_max` / `get_y_max` / `deinit`), damit Board-Code die Controller austauschen kann, ohne die
LVGL-Integrationsschicht zu berühren.

---

## Architektur

### Position des Moduls im BSP-Stack

Das Modul `bsp_touch_controllers` hängt nur von den Peripherie-Treibern von ESP-IDF (I2C, SPI,
GPIO) und `esp3d_log` ab. Es wird ausschließlich von boardspezifischen `board_init.c`-Dateien
verwendet, die die Touch-Daten in das `lv_indev_t`-Pointer-Device von LVGL einbinden.

```mermaid
graph TD
    subgraph bsp_touch_controllers ["BSP-Touch-Controller (dieses Modul)"]
        FT5["touch_ft5x06\nFocalTech FT5x06\nI2C kapazitiv"]
        FT6["touch_ft6336u\nFocalTech FT6336U\nI2C kapazitiv"]
        GT9["touch_gt911\nGoodix GT911\nI2C kapazitiv"]
        XPT["touch_xpt2046\nXPT2046\nSPI resistiv"]
    end

    subgraph idf ["ESP-IDF-Peripherie-Treiber"]
        I2C["driver/i2c"]
        SPI["driver/spi_master"]
        GPIO["driver/gpio"]
    end

    subgraph bsp_board ["BSP-Board-Initialisierung"]
        BSP["board_init.c (pro Board)\ninit_touch_controller()\ntouch_read_cb()"]
    end

    subgraph lvgl_input ["LVGL-Eingabegerät (Core 1)"]
        INDEV["lv_indev_t\nLV_INDEV_TYPE_POINTER\n10 ms Lesetimer"]
    end

    ACT["activity_manager\nArbitration des Aufwachens"]

    FT5 --> I2C & GPIO
    FT6 --> I2C & GPIO
    GT9 --> I2C & GPIO
    XPT --> SPI & GPIO

    BSP --> FT5 & FT6 & GT9 & XPT
    BSP --> INDEV
    BSP --> ACT
```

### Position im BSP-Modulbaum

```mermaid
graph LR
    HAL["Hardware-Abstraktionsschicht"]
    BSP["bsp"]
    BBI["bsp_bsp_board_initialization"]
    BTC["bsp_touch_controllers\n(aktuelles Modul)"]
    BSD_SPI["bsp_display_drivers_spi"]
    BSD_I80["bsp_display_drivers_i80"]
    BSD_RGB["bsp_display_drivers_rgb"]
    BUS["bsp_bus_drivers"]
    IOX["bsp_io_expanders"]
    PHY["bsp_physical_inputs"]

    HAL --> BSP
    BSP --> BBI
    BSP --> BTC
    BSP --> BSD_SPI
    BSP --> BSD_I80
    BSP --> BSD_RGB
    BSP --> BUS
    BSP --> IOX
    BSP --> PHY

    BBI --> BTC
    BBI --> BUS
```

---

## Treiberbeschreibungen

### touch_ft5x06 — FocalTech FT5x06-Familie (I2C, kapazitiv)

**Quelle:** `hardware/common/drivers/touch_ft5x06/`

Der FT5x06-Treiber ist für die FocalTech FT5206/FT5306/FT5406 und kompatible ICs ausgelegt. Alle
Registeradressen sind 8-Bit.

**Wesentliche Merkmale:**
- Prüft bei der Initialisierung eine 0-terminierte Liste von bis zu zwei Kandidatenadressen für
  I2C — Boards können je nach Pull-Widerständen mit einer der beiden Adressen ausgeliefert werden.
- Schreibt in der Probeschleife die vom Hersteller empfohlenen Kalibrierungsschwellwerte
  (`THGROUP`, `THPEAK`, `THCAL`, `THWATER`, `THTEMP`, `THDIFF`, `PERIODACTIVE`, `PERIODMONITOR`)
  an jede Kandidatenadresse; die erste Adresse, die mit ACK antwortet, wird beibehalten.
- Kann die Bildschirmauflösung automatisch vom Gerät selbst ermitteln: wechselt in den Testmodus
  (`FT5X06_TEST_STATE`) und liest die Register `0x0C–0x0F`, wenn `x_max`/`y_max` in der
  Konfiguration 0 sind.
- Der Interrupt-Pin wird nur als **Hinweis** verwendet — die ISR setzt `volatile bool
  _touch_active`; das I2C-Register ist die maßgebliche Quelle.
- 50-ms-I2C-Timeout für alle Transaktionen, um das Blockieren des LVGL-Tasks zu vermeiden.

**Initialisierungsablauf:**
1. INT-Pin als Ausgang auf LOW ziehen, um vor dem Reset die Adresse festzulegen.
2. RST-Pin umschalten: LOW (10 ms) → HIGH (10 ms).
3. INT-Pin als floating Eingang mit ISR für die fallende Flanke neu konfigurieren.
4. `i2c_addr[]` durchlaufen: Kalibrierungsregister schreiben, Vendor-/Firmware-IDs lesen. Der
   erste Erfolg entscheidet.
5. Wenn `x_max`/`y_max` == 0: Auflösungsregister im Testmodus lesen und danach den Betriebsmodus
   wiederherstellen.
6. Falls konfiguriert, `swap_xy` auf die Achsgrenzen anwenden.

---

### touch_ft6336u — FocalTech FT6336U (I2C, kapazitiv)

**Quelle:** `hardware/common/drivers/touch_ft6336u/`

Der FT6336U ist ein kapazitiver Controller mit einer einzigen festen Adresse für kleinere Panels.

**Wesentliche Merkmale:**
- Eine einzige I2C-Adresse (keine Probeschleife). Verwendet ein **echtes Register-Lesen** der
  Chip-ID (`0xA3`) als Geräte-Ping, denn I2C-Schreibvorgänge mit Länge 0 sind mit dem veralteten
  I2C-Treiber von ESP-IDF unzuverlässig und geben `ESP_ERR_TIMEOUT` zurück, selbst wenn das Gerät
  vorhanden ist.
- **Hybrid aus Interrupt und Zustandsverfolgung:** Der FT6336U löst nicht immer einen Interrupt
  beim Loslassen des Fingers aus. Der Treiber behält eine Flag `_was_pressed` bei und liest
  weiter die Register ab, bis er `touch_points == 0` feststellt, sodass LVGL immer einen sauberen
  Übergang zu `LV_INDEV_STATE_RELEASED` erhält.
- Unterstützt den Interrupt-Modus (`FT6336U_INTERRUPT_MODE = 1`), wenn ein INT-Pin angeschlossen
  ist, oder fällt in den reinen Abfragemodus zurück (`FT6336U_INTERRUPT_MODE = 0`), wenn
  `int_pin == -1` ist.
- Vor dem Ping ist eine Hardware-Reset-Sequenz zwingend erforderlich — das Gerät antwortet auf
  I2C nicht, solange es im Reset gehalten wird.

**Logik zur Erkennung des Loslassens:**

```
ISR fires  → _touch_active = true
           → read registers → is_pressed = true → _was_pressed = true
Next tick  → _touch_active = false  BUT _was_pressed = true → still read registers
           → touch_points = 0 → is_pressed = false → _was_pressed = false → stop polling
```

---

### touch_gt911 — Goodix GT911 (I2C kapazitiv)

**Quelle:** `hardware/common/drivers/touch_gt911/`

Der GT911 ist ein kapazitiver Touch-Controller mit 5 Punkten, der auf größeren ESP32-S3-Panels
häufig verwendet wird. Alle Registeradressen sind 16 Bit.

**Wesentliche Merkmale:**
- **Adress-Strapping über den INT-Pin:** Der GT911 tastet den Pegel des INT-Pins während des
  Hardware-Reset ab, um seine I2C-Adresse zu wählen. Der Treiber hält INT während des RST-Toggels
  low (dadurch wird standardmäßig 0x5D gewählt) und konfiguriert INT anschließend als
  Interrupt-Eingang um.
- Testet eine 0-terminierte Liste von Kandidatenadressen, indem das Product-ID-Register (`0x8140`)
  gelesen wird.
- Ermittelt die Auflösung automatisch aus `GT911_XY_MAX_REG` (`0x8048`), wenn die
  Konfigurationswerte 0 sind. Das 4-Byte-Register enthält X-max (little-endian) in den Bytes 0–1
  und Y-max in den Bytes 2–3.
- Statusregister `0x814E`: Bit 7 = Puffer bereit, Bits 3:0 = Anzahl aktiver Touch-Punkte.
  Der Treiber **muss nach jedem Lesen 0 nach `0x814E` schreiben**, um den Puffer zu bestätigen;
  unterbleibt dies, blockiert die Interrupt-Leitung.
- Alle I2C-Transaktionen verwenden ein 16-Bit-Adresspräfix (zwei Bytes Registeradresse).

**Zusammenfassung des I2C-Adress-Strappings:**

| INT-Pegel während RST | I2C-Adresse |
|----------------------|------------|
| LOW (Treiber-Standard) | 0x5D |
| HIGH | 0x14 |

---

### touch_xpt2046 — XPT2046 (SPI resistiv)

**Quelle:** `hardware/common/drivers/touch_xpt2046/`

Der XPT2046 ist ein resistiver ADC-Touch-Controller. Er unterscheidet sich grundlegend von den
kapazitiven I2C-Treibern: Er hat keinen internen Event-Puffer, benötigt eine Druckvalidierung und
teilt den SPI-Bus des Displays.

**Wesentliche Merkmale:**
- **SPI-Bus gehört zum Board-Code.** Der Treiber erhält beim Konfigurieren einen Funktionszeiger
  `touch_xpt2046_read_reg12_fn_t`. Die `touch_xpt2046_def.h` des Boards stellt eine statische
  Inline-Implementierung mit `spi_device_transmit()` bereit. Der XPT2046 wird über
  `spi_bus_add_device()` als zweites Gerät auf dem Display-SPI-Bus hinzugefügt.
- **Kein ISR.** Der IRQ-Pin wird in jedem Leszyklus synchron mit `gpio_get_level()` abgetastet.
- **Druckvalidierung:** liest `CMD_Z1_READ` und `CMD_Z2_READ`; berechnet
  `z = z1 + 4095 − z2`. Ist `z < touch_threshold`, wird der Messwert verworfen.
- Roh-ADC-Werte sind 12 Bit (0–4095). `invert_x`/`invert_y` spiegeln von 4095 (dem ADC-Bereich)
  aus, nicht von `x_max` (der Panelauflösung).
- Keine automatische Ermittlung der Koordinaten — `x_max`/`y_max` müssen immer in der
  Konfiguration gesetzt werden.

**SPI-Transaktionsformat (Halbduplex):**
```
┌──────────────┬─────────────────────────────┐
│  CMD (8-bit) │  RX 16-bit → right-shift 3  │
└──────────────┴─────────────────────────────┘
```

---

## Öffentliche API

Alle vier Treiber stellen dieselbe Schnittstelle mit fünf Funktionen bereit:

```c
/* Initialize the controller.
 * Must be called after the underlying bus (I2C or SPI) is ready.
 * Safe to call only once — subsequent calls return ESP_OK immediately. */
esp_err_t touch_xxx_configure(const touch_xxx_config_t *config);

/* Read current touch state. Non-blocking.
 * Called from touch_read_cb() at ~10 ms intervals on Core 1.
 * Returns { is_pressed=false, x=-1, y=-1 } when idle. */
touch_xxx_data_t touch_xxx_read(void);

/* Return the configured or auto-discovered horizontal resolution. */
uint16_t touch_xxx_get_x_max(void);

/* Return the configured or auto-discovered vertical resolution. */
uint16_t touch_xxx_get_y_max(void);

/* Release GPIO ISR handler and reset internal driver state.
 * Subsequent calls to touch_xxx_read() return not-pressed. */
void touch_xxx_deinit(void);
```

### Rückgabedatenstruktur (identisch für alle vier Treiber)

```c
typedef struct {
    bool    is_pressed;   /* true while the panel is being touched */
    int16_t x;            /* logical X coordinate; -1 when not pressed */
    int16_t y;            /* logical Y coordinate; -1 when not pressed */
} touch_xxx_data_t;
```

---

## Konfigurationsstrukturen

### FT5x06 und GT911 — I2C, Test mehrerer Adressen

```c
typedef struct {
    uint8_t     i2c_addr[3];   /* 0-terminated list of candidate I2C addresses  */
    i2c_port_t  i2c_port;      /* ESP-IDF I2C port number                        */
    int         i2c_clk_speed; /* I2C bus clock in Hz                            */
    int8_t      rst_pin;       /* RST GPIO; -1 = not wired                       */
    int8_t      int_pin;       /* INT GPIO; -1 = pure polling mode               */
    bool        swap_xy;       /* swap logical X and Y axes                      */
    bool        invert_x;      /* mirror on X axis                               */
    bool        invert_y;      /* mirror on Y axis                               */
    uint16_t    x_max;         /* horizontal resolution; 0 = auto-discover       */
    uint16_t    y_max;         /* vertical resolution;   0 = auto-discover       */
} touch_ft5x06_config_t;
/* touch_gt911_config_t has the same field layout */
```

### FT6336U — I2C, einzelne Adresse

```c
typedef struct {
    uint8_t     i2c_addr;      /* fixed I2C address (not a probe list)  */
    i2c_port_t  i2c_port;
    int         i2c_clk_speed;
    int8_t      rst_pin;
    int8_t      int_pin;
    bool        swap_xy;
    bool        invert_x;
    bool        invert_y;
    uint16_t    x_max;
    uint16_t    y_max;
} touch_ft6336u_config_t;
```

### XPT2046 — SPI resistiv

```c
/* Board-supplied SPI read callback: sends one 8-bit command, returns 12-bit result */
typedef uint16_t (*touch_xpt2046_read_reg12_fn_t)(uint8_t reg);

typedef struct {
    int8_t                          irq_pin;          /* IRQ GPIO; -1 = not wired           */
    touch_xpt2046_read_reg12_fn_t   read_reg12_fn;    /* board-supplied SPI read callback    */
    uint16_t                        touch_threshold;  /* minimum pressure z to qualify touch */
    bool                            swap_xy;
    bool                            invert_x;
    bool                            invert_y;
    uint16_t                        x_max;            /* panel resolution (not ADC range)    */
    uint16_t                        y_max;
} touch_xpt2046_config_t;
```

## Zuordnung von Board zu Treiber

| Board | Touch-Treiber | Bus | Hinweise |
|-------|-------------|-----|-------|
| `esp32_2432s028r` | XPT2046 | SPI geteilt mit ILI9341 | Resistiv |
| `esp32_3248s035c` | FT5x06 | I2C | Kapazitiv |
| `esp32_3248s035r` | XPT2046 | SPI geteilt mit ST7796 | Resistiv; Board hat `touch_calibrate()` |
| `esp32s3_4827s043c` | FT6336U | I2C | Kapazitiv |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Kapazitiv; 5-Punkt |
| `esp32s3_8048s043c` | GT911 | I2C | Kapazitiv; 5-Punkt |
| `esp32s3_8048s050c` | GT911 | I2C | Kapazitiv; 5-Punkt |
| `esp32s3_8048s070c` | GT911 | I2C | Kapazitiv; 5-Punkt |
| `esp32s3_bzm_tft35_gt911` | GT911 | I2C | Kapazitiv; der Boardname kodiert das Chipmodell |
| `esp32s3_hmi43v3` | FT5x06 | I2C | Kapazitiv |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I2C | Kapazitiv |
| `pibot_pendant_v1_0` | XPT2046 | SPI geteilt mit ILI9341 | Resistiv; hat außerdem Encoder / Tasten / Potentiometer |
| `dlc32_max_lcd` | *(keine)* | — | Nur Anzeige; kein `init_touch_controller` vorhanden |
| `fysetc_wifi_pro` | *(keine)* | — | Keine Anzeige und kein Touch |

---

## Initialisierungsablauf

Der folgende Ablauf gilt für jedes Board, das mit `ESP3D_TOUCH_FEATURE=1` kompiliert wurde.
Er wird einmalig aus `board_init()` ausgeführt, bevor LVGL gestartet wird.

```mermaid
sequenceDiagram
    participant B as board_init
    participant BUS as Bustreiber
    participant DRV as touch_xxx_configure
    participant LVGL as LVGL

    B->>BUS: bus_i2c_init oder spi_bus_add_device
    BUS-->>B: ESP_OK

    B->>DRV: touch_xxx_configure mit Konfigurationsstruktur
    DRV->>DRV: Konfiguration und Pins überprüfen
    DRV->>DRV: RST- und INT-GPIO-Pins konfigurieren
    note over DRV: Nur I2C-Treiber
    DRV->>DRV: Hardware-Reset: RST 10ms LOW, dann 10ms HIGH
    DRV->>DRV: ISR-Dienst installieren und INT-Pin-Handler hinzufügen
    DRV->>BUS: I2C-Adressen abfragen, Kalibrierungsregister schreiben, Chip-ID lesen
    DRV->>DRV: x_max und y_max automatisch ermitteln, wenn die Konfigurationswerte 0 sind
    DRV->>DRV: swap_xy auf die gespeicherten Achsgrenzen anwenden
    DRV-->>B: ESP_OK

    B->>LVGL: lv_indev_create
    B->>LVGL: lv_indev_set_type POINTER
    B->>LVGL: lv_indev_set_read_cb touch_read_cb
    B->>LVGL: lv_timer_set_period 10ms
```

---

## Datenfluss beim Touch-Lesen

LVGL ruft `touch_read_cb()` alle 10 ms auf Core 1 auf. Der Callback fragt den Treiber ab und
übersetzt das Ergebnis in den Zustand des LVGL-Eingabegeräts, inklusive eines Schritts zur
Arbitrierung des Aufweckens:

```mermaid
flowchart TD
    T["LVGL read timer\n10 ms - Core 1"] --> CB["touch_read_cb(indev, data)"]
    CB --> DRV["touch_xxx_read()"]

    DRV --> GATE{INT / IRQ pin\nwired?}
    GATE -- Kein Pin --> RDBUS["Bus-Register lesen (immer)"]
    GATE -- "flag clear AND\nnot _was_pressed" --> IDLE["Return not-pressed\nNo bus transaction"]
    GATE -- "flag set OR\n_was_pressed" --> RDBUS

    RDBUS --> PARSE["Parse raw coordinates\nApply swap_xy, invert_x, invert_y"]
    PARSE --> DATA["touch_xxx_data_t\n{ is_pressed, x, y }"]

    DATA -- nicht gedrückt --> REL["data.state = RELEASED\nOn leading-edge release:\nactivity_process_event()"]

    DATA -- is_pressed --> FIRST{"First press?\nlast_pressed was false"}
    FIRST -- Ja --> ACT["activity_process_event()"]
    ACT -- Display war im Ruhezustand --> CONSUMED["data.state = RELEASED\ntouch_consumed_for_wakeup = true"]
    ACT -- Display war wach --> LVGLP["data.state = PRESSED\ndata.point = x, y"]

    FIRST -- "Nein: Druck wird fortgesetzt" --> CHK{touch_consumed\n_for_wakeup?}
    CHK -- Ja --> SUPPRESS["data.state = RELEASED"]
    CHK -- Nein --> LVGLP
```

---

## Interrupt-Strategien nach Treiber

Jeder Treiber optimiert die Busnutzung auf Grundlage der Hardware-Garantien unterschiedlich:

```mermaid
graph TD
    subgraph S1["FT5x06 / GT911 - Interrupt als strikter Hinweis"]
        A1["ISR: _touch_active = true"] --> B1{"_touch_active?"}
        B1 -- Nein --> C1["Buslesen überspringen (Leerlauf)"]
        B1 -- Ja --> D1["Flag löschen\nRegister lesen\nMaßgebliche Quelle"]
    end

    subgraph S2["FT6336U - Hybrider Hinweis + Release-Verfolgung"]
        A2["ISR: _touch_active = true"] --> B2{"_touch_active\nODER _was_pressed?"}
        B2 -- Nein --> C2["Buslesen überspringen"]
        B2 -- Ja --> D2["Clear flag\nRead registers\nUpdate _was_pressed"]
        D2 --> E2{"_was_pressed?"}
        E2 -- Ja --> B2
        E2 -- Nein --> C2
    end

    subgraph S3["XPT2046 - Synchroner IRQ + Druckbedingung"]
        A3["gpio_get_level(irq_pin)"] --> B3{"Level == 0?"}
        B3 -- Nein --> C3["SPI-Lesen überspringen"]
        B3 -- Ja --> D3["Read Z1, Z2\nz = Z1 + 4095 - Z2"]
        D3 --> E3{"z >= threshold?"}
        E3 -- Nein --> C3
        E3 -- Ja --> F3["Read X, Y ADC\n12-bit, 0-4095"]
    end
```

---

## Pipeline zur Koordinatentransformation

Alle Treiber wenden Transformationen in derselben festen Reihenfolge an, um eine konsistente
Semantik der logischen Achsen unabhängig von der physischen Ausrichtung des Displays zu
gewährleisten:

```mermaid
flowchart LR
    RAW["Roh x, y\n aus der Hardware"] --> SWAP{"swap_xy?"}
    SWAP -- Ja --> SWAPD["x, y = y, x"]
    SWAP -- Nein --> INVX
    SWAPD --> INVX{"invert_x?"}
    INVX -- "Ja (I2C)" --> INVXD_I2C["x = x_max - x"]
    INVX -- "Ja (SPI)" --> INVXD_SPI["x = 4095 - x"]
    INVX -- Nein --> INVY
    INVXD_I2C --> INVY{"invert_y?"}
    INVXD_SPI --> INVY
    INVY -- Ja --> INVYD["y = y_max - y\noder 4095 - y für XPT2046"]
    INVY -- Nein --> LOGICAL
    INVYD --> LOGICAL["Logische x, y\nan LVGL gemeldet"]
```

> **Die Reihenfolge ist entscheidend:** `swap_xy` muss vor `invert_x`/`invert_y` erfolgen, damit
> die Inversion immer nach einer beliebigen Rotation auf der logischen Achse und nicht auf der
> physischen arbeitet.

---

## Design-Entscheidungen und Einschränkungen

### Kurzes I2C-Timeout (50 ms)

Alle I2C-Treiber verwenden `pdMS_TO_TICKS(50)` für jede Transaktion. Der Callback zum Lesen der
Touch-Daten läuft innerhalb der LVGL-Task (Core 1). Eine hängengebliebene I2C-Transaktion würde
den gesamten UI-Renderer anhalten. Die Obergrenze von 50 ms stellt sicher, dass LVGL bei
Busfehlern kontrolliert degradiert, anstatt das Display zu blockieren.

### Interrupt als Hinweis, Register als Wahrheit

Kapazitive Controller ziehen INT bei jedem neuen Touch-Ereignis auf low. Der FT6336U löst jedoch
beim Loslassen des Fingers nicht zuverlässig einen Interrupt aus. Der Interrupt wird nur als
Aufweck-Hinweis verwendet — der Registerinhalt ist der maßgebliche Zustand —, wodurch verpasste
Loslass-Ereignisse vermieden werden. Wenn kein INT-Pin verdrahtet ist, wird reines Polling
verwendet, was für die darüberliegende BSP-Schicht funktional keinen Unterschied macht.

### Gemeinsamer SPI-Bus für XPT2046

Der XPT2046 hat auf keinem unterstützten Board einen eigenen SPI-Bus — er teilt immer den Bus des
Display-Controllers (hinzugefügt über `spi_bus_add_device()`) und verfügt über einen eigenen
CS-Pin. Die Einbindung des `read_reg12_fn`-Callbacks hält die Bus-Verwaltungslogik im
Board-Code (wo der SPI-Geräte-Handle liegt) und lässt den Treiber vollständig unabhängig vom
physischen Bus.

### Verbrauch des Touchs beim Aufwecken

`touch_read_cb()` ruft `activity_process_event()` an der steigenden Flanke jedes Drückens auf.
Meldet der Aktivitätsmanager, dass das Display im Ruhezustand war, wird der Touch mit
`touch_consumed_for_wakeup = true` markiert und für den gesamten Druckzyklus aus der
Event-Queue von LVGL entfernt. So wird eine versehentliche UI-Aktion vermieden, wenn der
Benutzer den Bildschirm nur berührt, um ihn aus dem Zustand des Display-Timeouts aufzuwecken.

### Build-Guard `ESP3D_TOUCH_FEATURE`

Der gesamte Touch-bezogene Code in `board_init.c` ist in `#if (ESP3D_TOUCH_FEATURE)` eingebettet.
Boards ohne Touchscreen (`dlc32_max_lcd`, `fysetc_wifi_pro`) kompilieren sauber, ohne
Touch-Treiber-Header oder GPIO-ISR-Registrierungen einzubinden.

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|-----------|------|
| `driver/i2c` (ESP-IDF) | I2C-Transaktionen für FT5x06, FT6336U, GT911 |
| `driver/spi_master` (ESP-IDF) | SPI-Bus-Geräteverwaltung für XPT2046 (Board-Ebene) |
| `driver/gpio` (ESP-IDF) | Konfiguration der Pins RST, INT, IRQ und Installation der ISR |
| `freertos/task.h` | `vTaskDelay()` für das Reset-Timing in I2C-Treibern |
| `esp3d_log` | Diagnose-Makros `esp3d_log()` / `esp3d_log_e()` |
| [bsp_bus_drivers](bsp_bus_drivers.md) | `bus_i2c_init()` initialisiert den gemeinsamen I2C-Bus, bevor ein I2C-Touch-Treiber konfiguriert wird |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Verwendet die Treiber über `init_touch_controller()` und `touch_read_cb()` |

---

## Verwandte Dokumentation

- [BSP-Board-Initialisierung](bsp_bsp_board_initialization.md) — wie `board_init()`
  `init_touch_controller()` aufruft und `touch_read_cb()` in LVGL einbindet
- [BSP-Bus-Treiber](bsp_bus_drivers.md) — `bus_i2c_init()` muss vor jedem I2C-Touch-Treiber
  aufgerufen werden
- [BSP-Display-Treiber SPI](bsp_display_drivers_spi.md) — Der XPT2046 teilt den SPI-Bus, der vom
  Display-Treiber initialisiert wird; `spi_bus_add_device()` bindet ihn als zweites Gerät an
- [BSP-Steuereignisse](bsp_bsp_control_events.md) — Board-spezifische Steuereignistypen,
  registriert in `board_init()` zusammen mit dem Touch-Setup
- [Architektur der Display-Treiber](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — physische vs. logische
  Auflösung, Rotationsmathematik und SPI/RGB-Panel-Architektur
