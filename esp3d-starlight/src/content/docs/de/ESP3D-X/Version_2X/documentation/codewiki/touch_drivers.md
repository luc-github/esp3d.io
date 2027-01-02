---
title: "Touch-Controller"
---

# Touch-Controller

Das Modul `touch_controllers` stellt eine einheitliche Menge an Hardware-Treibern auf niedriger Ebene für alle Touchscreen-Controller bereit, die auf den unterstützten Board-SKUs verwendet werden. Jeder Treiber ist in sich geschlossen, statisch alloziert und bietet eine konsistente C-API, sodass das BSP auf Board-Ebene ihn unabhängig vom zugrunde liegenden Chip auf die gleiche Weise aufrufen kann.

Fünf Controller werden unterstützt:

| Treiber | Technologie | Bus | Boards |
|---|---|---|---|
| **AXS5106L** (a14) | Kapazitiv (I²C) | I²C, neue API `driver/i2c_master.h` | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **FT5x06** | Kapazitiv (I²C) | I²C | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | Kapazitiv (I²C) | I²C | `pibot_pendant_v1_0` |
| **GT911** | Kapazitiv (I²C) | I²C | `esp32_3248s035c`, `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_8048_touch_lcd_7` |
| **XPT2046** | Resistiv (SPI) | SPI (HW oder SW) | `esp32_2432s028r`, `esp32_3248s035r` |

---

## Architektur

```mermaid
graph TD
    subgraph BSP["Board Support Package (pro Board)"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - LVGL-Indev-Callback"]
    end

    subgraph BUS["Bustreiber"]
        I2C["bus_i2c\n(gemeinsames I²C)"]
        SWSPI["bus_sw_spi\n(Bit-Bang-SPI)"]
        HWSPI["ESP-IDF SPI\n(Hardware-SPI)"]
    end

    subgraph DRIVERS["Touch-Controller-Treiber (dieses Modul)"]
        FT5["touch_ft5x06\nKapazitives I²C"]
        FT6["touch_ft6336u\nKapazitives I²C"]
        GT9["touch_gt911\nKapazitives I²C"]
        XPT["touch_xpt2046\nResistives SPI"]
    end

    subgraph LVGL["LVGL (Core 1)"]
        INDEV["lv_indev_t\n(Zeigegerät)"]
    end

    ACT["activity_manager\n(Aufwachen / Bildschirm-Timeout)"]

    BSP_INIT -->|"Bus-Initialisierung, dann configure()"| I2C
    BSP_INIT -->|"Bus-Initialisierung, dann configure()"| SWSPI
    BSP_INIT -->|"Bus-Initialisierung, dann configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"read_reg12_fn-Callback"| XPT

    BSP_CB -->|"ruft *_read() auf"| FT5
    BSP_CB -->|"ruft *_read() auf"| FT6
    BSP_CB -->|"ruft *_read() auf"| GT9
    BSP_CB -->|"ruft *_read() auf"| XPT
    BSP_CB -->|"wird zugeordnet zu lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

Die Treiber liegen zwischen der rohen Busebene und LVGL. Das BSP übernimmt den Bus (I²C oder SPI) und die Registrierung des LVGL-Eingabegeräts; der Treiber übernimmt das Protokoll auf Chip-Ebene, die Anbindung der GPIO-Interrupts und die Koordinatentransformationen.

---

## Aufbau des Quellcodes

```
hardware/common/drivers/
├── touch_axs5106/               # a14, new I2C master API (see "AXS5106L" below)
│   ├── touch_axs5106.c
│   ├── touch_axs5106.h
│   └── touch_axs5106_config.h  # touch_axs5106_config_t / touch_axs5106_data_t
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## Einheitliche API

Alle Treiber implementieren dieselbe konzeptionelle API. Die Typen tragen ein treiberspezifisches Präfix, sind aber strukturell identisch (AXS5106L: die Konfiguration enthält einen `i2c_master_bus_handle_t`, der vom BSP erstellt wird, anstelle einer Portnummer, siehe unten).

### Konfiguration

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### Lesen (wird bei jedem LVGL-Tick aus `touch_read_cb` aufgerufen)

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

Alle geben dieselbe logische Struktur zurück:

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### Deinitialisierung

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

Entfernt den GPIO-ISR-Handler (sofern zutreffend) und löscht den initialisierten Zustand. Der Bus selbst wird nicht abgebaut — das bleibt Aufgabe des BSP.

### Zugriffsfunktionen

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

Gibt die effektiven Grenzen der Touch-Auflösung **nach** jeder `swap_xy`-Transformation zurück. Wird vom BSP verwendet, wenn Touch-Koordinaten in Anzeigepixelkoordinaten umgerechnet werden.

---

## Konfigurationsstrukturen

### Gemeinsame Felder (alle I²C-Treiber)

| Feld | Typ | Beschreibung |
|---|---|---|
| `i2c_port` | `i2c_port_t` | I²C-Portnummer von ESP-IDF |
| `i2c_clk_speed` | `int` | I²C-Taktfrequenz in Hz |
| `rst_pin` | `int8_t` | GPIO für Hardware-Reset, `-1` wenn nicht angeschlossen |
| `int_pin` | `int8_t` | GPIO für Interrupt, `-1` wenn nicht angeschlossen |
| `swap_xy` | `bool` | Tauscht X ↔ Y, bevor Daten zurückgegeben werden |
| `invert_x` | `bool` | Kehrt die X-Achse um (`x_max − x`) |
| `invert_y` | `bool` | Kehrt die Y-Achse um (`y_max − y`) |
| `x_max` | `uint16_t` | Breite der Touch-Auflösung; `0` = vom Gerät lesen |
| `y_max` | `uint16_t` | Höhe der Touch-Auflösung; `0` = vom Gerät lesen |

### Treiberspezifische Felder

#### `touch_ft5x06_config_t` und `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

Beide Controller können ab Werk auf unterschiedliche I²C-Adressen festgelegt werden. Der Treiber prüft jeden Kandidaten der Reihe nach und verwendet den ersten, der antwortet.

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`
Der XPT2046 ist resistiv und SPI-basiert, daher unterscheidet sich seine Konfiguration erheblich:

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

Der Callback `read_reg12_fn` entkoppelt den Treiber von der Kontrolle über den SPI-Bus: Auf den meisten Boards teilt sich der XPT2046 den SPI-Bus des Displays, daher muss die Transaktion durch Board-Code ausgelöst werden. Der Callback führt eine 16-Bit-SPI-Übertragung durch und gibt das 12-Bit-ADC-Ergebnis zurück.

---

## Details pro Treiber

### FT5x06 (kapazitiv, I²C, 8-Bit-Registeradressen)

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: INT-Pin → OUTPUT, LOW ausgeben
    FT5x06->>GPIO: RST-Pin-Zyklus (10 ms)
    FT5x06->>GPIO: INT-Pin → INPUT, ISR für fallende Flanke
    FT5x06->>I2C_Bus: Kandidatenadressen abfragen (Kalibrierungsregister schreiben, IDs lesen)
    FT5x06->>I2C_Bus: x/y-Max im TEST_STATE-Modus lesen (falls nicht in der Konfiguration)
    FT5x06-->>BSP: ESP_OK

    loop LVGL-Tick (Core 1)
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false (INT-Pin verdrahtet)
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: TOUCH_POINTS-Register lesen (0x02)
            FT5x06->>I2C_Bus: TOUCH1_XH..YL lesen (4 Bytes bei 0x03)
            FT5x06->>FT5x06: swap_xy / invert_x / invert_y anwenden
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**Interrupt-Strategie:** Der ISR setzt `_touch_active = true` (IRAM-sicher, volatil). `read()` überspringt die I²C-Transaktion, wenn das Flag gesetzt ist nicht und ein INT-Pin verdrahtet ist. Das Flag wird beim Start jedes Leszyklus gelöscht.

**Adresssondierung:** Es werden bis zu drei Kandidatenadressen der Reihe nach versucht. Der Treiber schreibt während der Sondierung die Schwellenwert-Register des Herstellers FT5x06; die erste Adresse, die alle Schreibvorgänge bestätigt, wird übernommen.

**Automatische Erkennung der Grenzwerte:** Wenn in der Konfiguration `x_max` oder `y_max` den Wert `0` hat, versetzt der Treiber den Chip in `TEST_STATE` (Register `0x00 = 0x40`), liest die Hardware-Grenzwerte aus den Registern `0x0C–0x0F` und kehrt anschließend zu `OP_STATE` zurück.

---

### FT6336U (kapazitiv, I²C, 8-Bit-Registeradressen)

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: RST-Pin-Zyklus (20 ms low, 300 ms Stabilisierung)
    FT6336U->>I2C_Bus: Ping (CHIP_ID-Register lesen)
    FT6336U->>I2C_Bus: DEVICE_MODE, THRESHHOLD, TOUCHRATE_ACTIVE schreiben
    FT6336U->>GPIO: INT-Pin → INPUT, ISR für fallende Flanke (falls verdrahtet)
    FT6336U->>I2C_Bus: INTERRUPT_MODE schreiben (Trigger vs. Polling)
    FT6336U->>I2C_Bus: VENDOR_ID, CHIP_ID lesen (nur Protokollierung)
    FT6336U-->>BSP: ESP_OK

    loop LVGL-Tick (Core 1)
        BSP->>FT6336U: touch_ft6336u_read()
        alt Kein Interrupt UND zuvor nicht gedrückt
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: Burst-Lesen von 5 Registern: TOUCH_POINTS, XH, XL, YH, YL (0x02-0x06)
            FT6336U->>FT6336U: swap_xy / invert_x / invert_y anwenden
            FT6336U->>FT6336U: Zustand von _was_pressed aktualisieren
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**Hybride Strategie aus Interrupt und Polling:** Der FT6336U löst keinen zuverlässigen Interrupt beim Loslassen aus. Ein Flag `_was_pressed` sorgt dafür, dass die Register in jedem Zyklus erneut gelesen werden, bis `touch_points == 0` bestätigt ist, und liefert so einen zuverlässigen Übergang beim Loslassen. Wenn kein INT-Pin angeschlossen ist, wird der Chip im Polling-Modus konfiguriert (`INTERRUPT_MODE = 0`) und alle Lesevorgänge werden bedingungslos ausgeführt.

---

### GT911 (kapazitiv, I²C, 16-Bit-Registeradressen)

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: INT-Pin → OUTPUT, LOW ausgeben (Adress-Strap)
    GT911->>GPIO: RST-Pin-Zyklus (10 ms)
    GT911->>GPIO: INT-Pin → INPUT, ISR für fallende Flanke
    GT911->>I2C_Bus: Kandidatenadressen abfragen (PRODUCT_ID @ 0x8140 lesen)
    GT911->>I2C_Bus: XY_MAX @ 0x8048 lesen (wenn x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop LVGL-Tick (Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false (INT-Pin verdrahtet)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: Statusbyte @ 0x814E lesen
            alt status & 0x80 == 0 ODER touch_points == 0
                GT911->>I2C_Bus: 0 nach 0x814E schreiben (Status löschen)
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: 4 Koordinatenbytes bei 0x8150 lesen
                GT911->>I2C_Bus: 0 nach 0x814E schreiben (Status zurücksetzen)
                GT911->>GT911: swap_xy / invert_x / invert_y anwenden
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**Adress-Strapping:** Der GT911 liest den Pegel des INT-Pins während seiner Reset-Sequenz, um zwischen den I²C-Adressen `0x5D` und `0x14` zu wählen. Wird INT vor dem Freigeben von RST auf LOW gezogen, ist die Adresse des Geräts auf `0x5D` festgelegt. Nach dem Reset wird der Pin als floatender Interrupt-Eingang neu konfiguriert. Der Treiber testet anschließend beide Kandidaten, um zu bestätigen, welche Adresse gewählt wurde.

**Handshake des Statusregisters:** Nach jedem Lesevorgang muss das Register `0x814E` mit `0x00` beschrieben werden, um die Daten zu quittieren und den Interrupt erneut scharf zu schalten. Wird dies übersprungen, bleibt der Controller bei den zuletzt gemeldeten Koordinaten stehen.

---

### XPT2046 (resistiv, SPI)

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: IRQ-Pin als Eingang konfigurieren (Level-Polling, kein ISR)
    XPT2046-->>BSP: ESP_OK

    loop LVGL-Tick (Core 1)
        BSP->>XPT2046: touch_xpt2046_read()
        alt IRQ-Pin HIGH (nicht berührt)
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: swap_xy / invert_x / invert_y anwenden
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**SPI-Zuordnung:** Der XPT2046 teilt sich auf allen bekannten Boards den SPI-Bus des Displays. Der Treiber kann den Bus nicht selbst besitzen, da der SPI-Host zeitlich multiplexed werden muss. Stattdessen definiert das Board eine Inline-Funktion `touch_xpt2046_spi_read_reg12` in `touch_xpt2046_def.h` und übergibt sie in der Konfiguration als `read_reg12_fn`.

**Zwei SPI-Strategien über die Boards hinweg:**
- `esp32_2432s028r`: Der XPT2046 liegt auf seinem eigenen bitbangten (softwarebasierten) SPI-Bus — der Callback delegiert an `bus_sw_spi_read_reg16`.
- `esp32_3248s035r`: Der XPT2046 teilt sich einen Hardware-SPI-Bus mit dem Display — der Callback führt ein direktes `spi_device_transmit` aus.

**Rohe ADC-Koordinaten:** Anders als die I²C-Treiber liefert der XPT2046 rohe 12-Bit-ADC-Werte (0–4095). Der `touch_read_cb` des BSP wendet eine lineare Kalibrierungszuordnung an (`TOUCH_CALIBRATION_X_MIN/MAX`), um diese in Display-Pixelkoordinaten umzurechnen.

---

### AXS5106L (kapazitiv, I²C, neue I²C-Master-API) — a14

Wird vom [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) verwendet. Die Registerbelegung stammt aus der Waveshare-1.47"-Demo (`esp_lcd_touch_axs5106`): keine Init-Sequenz und kein Firmware-Upload, nur ein Reset-Puls, danach Block-Lesevorgänge.

**Abweichend von den anderen I²C-Treibern:**

- Es verwendet die **neue** API `driver/i2c_master.h` (die Komponente erfordert `esp_driver_i2c`), nicht die veraltete API über `bus_i2c`. Das BSP erstellt den Bus mit `i2c_new_master_bus()` und übergibt den Handle in `touch_axs5106_config_t.i2c_bus`; der Treiber fügt nur sein Gerät hinzu (`i2c_master_bus_add_device()`, 7-Bit-Adresse, `i2c_clk_speed`). Die veraltete und die neue API können nicht im selben Firmware verlinkt werden (IDF bricht beim Booten ab), siehe [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md).
- **Kein Repeated Start**: Das Lesen eines Registers besteht aus dem Schreiben der Registeradresse, einem STOP und einem separaten Lesevorgang (`i2c_master_transmit()` + `i2c_master_receive()`). `i2c_master_transmit_receive()` funktionierte auf der Hardware nicht, wie in der Waveshare-Referenz.
- **Kein Interrupt**: Der INT-Pin wird nicht verwendet; jedes `touch_axs5106_read()` liest den Controller aus (I²C-Timeout 50 ms, damit das LVGL-Polling kurz bleibt).

`touch_axs5106_configure()`:

1. Bereits initialisiert → `ESP_OK`. `config == NULL` oder kein `i2c_bus` → `ESP_ERR_INVALID_ARG`.
2. Reset **vor jedem I²C-Zugriff** (das Gerät antwortet erst außerhalb des Resets): RST 10 ms low, high, dann 50 ms (die Referenz wartet 10 ms; 50 ms sind ein Sicherheitspuffer vor dem Probe-Zugriff).
3. `i2c_master_probe()` an der konfigurierten Adresse (Standard `TOUCH_AXS5106_I2C_ADDR_DEFAULT` = `0x63`), 100 ms.
4. Das Gerät auf dem Bus hinzufügen.

`touch_axs5106_read()` liest 14 Bytes aus Register `0x01` (Länge aus der Referenz übernommen, 2 Punkte; nur Punkt 1 wird verwendet):

| Byte | Inhalt |
|---|---|
| `buf[1]` unteres Nibble | Anzahl der Touchpunkte (1–2 = gedrückt) |
| `buf[2]` unteres Nibble, `buf[3]` | Punkt 1 X (12 Bit) |
| `buf[4]` unteres Nibble, `buf[5]` | Punkt 1 Y (12 Bit) |

Danach folgt die gemeinsame Transformationskette (Tausch, `x = x_max - x`, `y = y_max - y`). Ein Lesefehler gibt `{is_pressed = false, x = -1, y = -1}` zurück. `touch_axs5106_deinit()` entfernt das Gerät vom Bus (der Bus gehört zum BSP).

---

## Koordinaten-Transformations-Pipeline

Alle Treiber wenden intern dieselbe optionale Transformationskette an, in dieser Reihenfolge:

```mermaid
flowchart LR
    RAW["Rohwerte (x, y)\n aus der Hardware"] --> SWAP
    SWAP{"X und Y vertauschen?"} -->|Ja| SWAP_DO["x ↔ y"]
    SWAP -->|Nein| INV_X
    SWAP_DO --> INV_X
    INV_X{"X invertieren?"} -->|Ja| INV_X_DO["x = x_max − x"]
    INV_X -->|Nein| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"Y invertieren?"} -->|Ja| INV_Y_DO["y = y_max − y"]
    INV_Y -->|Nein| DONE["Transformierte (x, y)\nan BSP zurückgegeben"]
    INV_Y_DO --> DONE
```

Diese Transformationen behandeln die physische Einbaulage des Panels. Das BSP kann anschließend einen zweiten linearen Skalierungsschritt anwenden, wenn die native Auflösung des Touch-Controllers von der Pixelauflösung des Displays abweicht (z. B. skaliert `esp32s3_4827s043c` die nativen GT911-Touch-Koordinaten mit `get_x_max()` / `get_y_max()` auf die Display-Pixelkoordinaten).

---

## BSP-Integrationsmuster

Jedes Board folgt dem gleichen Muster mit zwei Funktionen, unabhängig davon, welcher Treiber ausgewählt ist.

### `init_touch_controller()` — einmalig aus `board_init()` aufgerufen

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **Hinweis:** `esp32s3_hmi43v3` ist eine Ausnahme — sein FT5x06 teilt sich einen I²C-Bus, der bereits anderswo in board_init initialisiert wird, daher ruft `init_touch_controller()` `touch_ft5x06_configure()` direkt auf, ohne `bus_i2c_init` aufzurufen.

### `touch_read_cb()` — registriert als Callback des LVGL-Zeigereingabegeräts

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**Verbrauch beim Aufwecken:** Der erste Touchdruck nach dem Ablaufen des Bildschirm-Timers wird von `activity_process_event()` abgefangen, weckt das Display und gibt `false` zurück. Das BSP verbirgt diesen Druck vor LVGL, damit ein Tippen, das nur den Bildschirm aufweckt, auch kein UI-Element unter dem Finger aktiviert.

Dieser Callback läuft im **LVGL-Task (Core 1)**. Die `read()`-Funktionen des Treibers werden daher immer von Core 1 aufgerufen und dürfen nicht länger als das I²C-Timeout blockieren (maximal 50 ms). Alle ISR-Handler liegen im IRAM (`IRAM_ATTR`) und setzen nur ein volatile Flag — sie greifen I²C oder SPI niemals direkt an.

---

## Zusammenfassung der Interrupt-Behandlung

```mermaid
flowchart TB
    subgraph ISR["ISR-Kontext (IRAM, beliebiger Kern)"]
        FLAG["_touch_active = true\n(volatile bool)"]
    end
    subgraph LVGL_TASK["LVGL-Task - Kern 1"]
        READ["touch_*_read()"]
        CHECK{"INT-Pin angeschlossen?\n+ Flag gesetzt?\noder _was_pressed?\n(nur FT6336U)"}
        I2C_READ["I²C / SPI-Bus auslesen"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["Fallende GPIO-Flanke (INT/IRQ-Pin)"] --> FLAG
    READ --> CHECK
    CHECK -->|"skip"| RETURN_EMPTY
    CHECK -->|"read"| I2C_READ
    I2C_READ --> RETURN_DATA
```

Der **XPT2046** hat keinen ISR: Der IRQ-Pin wird synchron mit `gpio_get_level()` innerhalb von `read()` abgefragt, da resistive Controller keinen Zustandsregister-Wert sperren — der rohe ADC-Wert muss immer gelesen werden, solange der Finger noch aufdrückt.

Der **AXS5106L** hat ebenfalls keinen ISR: Sein INT-Pin ist im Treiber nicht verdrahtet, jeder Aufruf von `read()` führt den I²C-Block-Read aus.

---

## Speicherplatzbedarf

Der gesamte Treiberstatus ist **statisch alloziert** — in diesem Modul wird weder `malloc` noch `new` verwendet. Jeder Treiber hält:

- eine Kopie seiner `config_t`-Struktur
- einige skalare Zustandsvariablen (`_is_initialized`, `_i2c_addr`, `_x_max`, `_y_max`, `_touch_active` und bei der FT6336U `_was_pressed`)

In einem Firmware-Image ist nur ein Treiber kompiliert (das BSP jedes Boards enthält genau eine Touch-Treiber-Komponente), daher entspricht der RAM-Verbrauch dem eines einzelnen Treibers — typischerweise weniger als 64 Bytes `.bss`.

---

## Board-Treiber-Matrix

| Board | Treiber | Bus | I²C-Adresse(n) |
|---|---|---|---|
| `ESP32_S3_TOUCH_LCD_1_47` | AXS5106L | I²C (neue Master-API) | `0x63` (fest, erkannt) |
| `esp32_2432s028r` | XPT2046 | Software-SPI | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32_3248s035r` | XPT2046 | Hardware-SPI | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`, `0x14` (erkannt) |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`, `0x3B` (erkannt) |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`, `0x3B` (erkannt) |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38` (fest) |

---

## Verwandte Dokumentation

- **Board-Initialisierung im BSP** (Bus-Initialisierung, LVGL-Registrierung, Display-Flush): [bsp_board_initialization.md](bsp_board_initialization.md)
- **Bustreiber** (I²C, Software-SPI): [bus_drivers.md](bus_drivers.md)
- **Displaytreiber** (SPI-Panel-Treiber, die sich den Bus mit dem XPT2046 teilen): [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **Architektur der Displaytreiber** (Panel-Typen, RGB/I80, Rotation): [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL-Benutzeroberflächensystem und Bildschirmarchitektur**: [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Eingabesystem** (Aktivitätsmanager, Bildschirm-Timeout, Aufwachen): [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
