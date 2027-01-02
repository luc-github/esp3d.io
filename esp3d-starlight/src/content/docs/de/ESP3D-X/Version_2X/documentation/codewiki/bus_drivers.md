---
title: "Bustreiber"
---

# Bustreiber

## Einführung

Das Modul **bus_drivers** stellt gemeinsame, wiederverwendbare Abstraktionen für Kommunikationsbusse der Hardware Abstraction Layer (HAL) bereit. Es implementiert zwei sich ergänzende Busse, die das physische Kommunikations-Backbone für alle Peripherie-Treiber auf dem Board bilden:

- **`bus_i2c`** — Hardware-I2C-Master-Treiber für ESP-IDF mit sicherer Initialisierung für mehrere Clients (verhindert eine doppelte Installation, wenn mehrere Peripheriegeräte denselben I2C-Port nutzen).
- **`bus_sw_spi`** — Software-SPI-Bus (Bit-Banging) für Touch-Controller, die das Hardware-SPI-Peripherie des Displays nicht teilen können.

Dieses Modul liegt auf der untersten Ebene des HAL-Stacks. Treiber für Peripherie auf höherer Ebene — Touch-Controller, I/O-Expander — rufen dieses Modul auf, anstatt direkt die Bus-APIs von ESP-IDF aufzurufen. So ist auch dann ein einziger, sicherer Initialisierungspfad gewährleistet, wenn mehrere Treiber an denselben physischen Bus angeschlossen sind.

---

## Architektur

```mermaid
graph TD
    subgraph HAL["Hardware-Abstraktionsschicht"]
        subgraph bus_drivers["bus_drivers (dieses Modul)"]
            I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
            SWSPI["bus_sw_spi\nhardware/common/drivers/bus_sw_spi/"]
        end

        subgraph touch["Touch-Controller"]
            FT5["touch_ft5x06 (I2C)"]
            FT6["touch_ft6336u (I2C)"]
            GT9["touch_gt911 (I2C)"]
            XPT["touch_xpt2046 (SW SPI)"]
        end

        subgraph ioexp["I/O-Expander"]
            TCA["io_tca9554 (I2C)"]
            CH4["io_ch422g (I2C)"]
        end
    end

    subgraph ESP_IDF["ESP-IDF-Treiber"]
        HW_I2C["i2c_driver_install()\ni2c_param_config()\ni2c_driver_delete()"]
        HW_GPIO["GPIO-Bit-Banging\n(cs/clk/mosi/miso)"]
    end

    subgraph BSP["Board Support Package"]
        BOARD["board_init.c\n(pro Board BSP)"]
    end

    FT5 --> I2C
    FT6 --> I2C
    GT9 --> I2C
    TCA --> I2C
    CH4 --> I2C
    XPT --> SWSPI

    I2C --> HW_I2C
    SWSPI --> HW_GPIO

    BOARD --> touch
    BOARD --> ioexp

    style bus_drivers fill:#2a4a6b,color:#fff,stroke:#4a8abf
    style touch fill:#1a3a2a,color:#fff,stroke:#3a7a5a
    style ioexp fill:#3a2a1a,color:#fff,stroke:#7a5a3a
    style ESP_IDF fill:#1a1a3a,color:#fff,stroke:#4a4abf
    style BSP fill:#2a1a3a,color:#fff,stroke:#7a4abf
```

---

## Komponenten

### `bus_i2c` — Hardware-I2C-Bus-Treiber

**Quelle:** `hardware/common/drivers/bus_i2c/bus_i2c.c`  
**Header:** `hardware/common/drivers/bus_i2c/bus_i2c.h`

Kapselt den I2C-Master-Treiber von ESP-IDF mit einer **sicheren Absicherung für die Initialisierung mehrerer Clients**. Diese Absicherung ist auf Boards entscheidend, auf denen zwei voneinander unabhängige Peripherie-Treiber (z. B. ein TCA9554 I/O-Expander und ein GT911 Touch-Controller) denselben I2C-Port ansprechen. Ohne die Absicherung kann der zweite Aufruf von `i2c_driver_install()` `ESP_FAIL` zurückgeben anstatt des erwarteten `ESP_ERR_INVALID_STATE`, wodurch die Initialisierungssequenz des Boards abstürzt.

#### Design — Deduplizierung bei gemeinsamem Port

```c
// Module-level tracking array — one entry per I2C port
static bool s_installed[I2C_NUM_MAX] = {false};
```

Das statische Array `s_installed[]` verfolgt, welche I2C-Ports bereits initialisiert wurden. Bei einem späteren Aufruf von `bus_i2c_init()` für einen bereits installierten Port gibt die Funktion sofort `ESP_OK` zurück, ohne den Treiber anzufassen. Das erste Board, das dies benötigte, war `esp32s3_hmi43v3`, bei dem der TCA9554-Expander und der GT911-Touch-Controller beide den I2C-Port 0 teilen.

#### API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda_pin, gpio_num_t scl_pin, int clk_speed)` | Installiert den I2C-Master-Treiber auf `port`. Idempotent: gibt sofort `ESP_OK` zurück, wenn der Treiber bereits installiert ist. Aktiviert die internen Pull-up-Widerstände für SDA/SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Entfernt den I2C-Treiber und setzt die Verfolgungsflagge zurück, sodass `bus_i2c_init()` bei Bedarf erneut installiert werden kann. |

#### Initialisierungsablauf

```mermaid
flowchart TD
    A["Peripherie-Treiberaufrufe\nbus_i2c_init(port, sda, scl, speed)"] --> B{s_installed\nPort bereits festgelegt?}
    B -- Ja --> C["ESP_OK sofort zurückgeben\n(keine Aktion - Treiber läuft bereits)"]
    B -- Nein --> D["i2c_param_config()\nModus, Pins, Pull-ups und Geschwindigkeit festlegen"]
    D --> E["i2c_driver_install()\nMaster-Treiber installieren"]
    E --> F{ret == ESP_OK oder\nESP_ERR_INVALID_STATE?}
    F -- "Nein (echter Fehler)er)" --> G["Fehlercode an den Aufrufer\nzurückgeben"]
    F -- Ja --> H["s_installed[port] = true"]
    H --> I["ESP_OK zurückgeben"]

    style C fill:#1a3a1a,color:#fff
    style G fill:#3a1a1a,color:#fff
    style I fill:#1a3a1a,color:#fff
```

---

### `bus_sw_spi` — Software-(Bit-Banged)-SPI-Bus-Treiber

**Quelle:** `hardware/common/drivers/bus_sw_spi/bus_sw_spi.h`

Bietet eine Software-SPI-Implementierung auf einfachen GPIO-Pins. Wird ausschließlich für **resistive Touchcontroller** (XPT2046) auf Boards verwendet, auf denen der Touch-IC den Hardware-SPI-Bus des Displaypanels nicht teilen kann (z. B. `esp32_2432s028r`, `esp32_3248s035r`).

#### Konfigurationsstruktur

```c
typedef struct {
    int8_t cs_pin;    // Chip-select (active-low)
    int8_t clk_pin;   // SPI clock (SCK)
    int8_t mosi_pin;  // Master-out, slave-in (MOSI)
    int8_t miso_pin;  // Master-in, slave-out (MISO)
} bus_sw_spi_config_t;
```

#### API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Konfiguriert die GPIO-Pins für bit-banged SPI. Muss einmal vor jedem Lesevorgang aufgerufen werden. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Aktiviert CS, taktet das Register-/Kommandobyte heraus, taktet eine 16-Bit-Antwort ein und deaktiviert anschließend CS. Gibt den gelesenen 16-Bit-Wert zurück. |

#### Timing der SPI-Transaktionen

```mermaid
sequenceDiagram
    participant Driver as Touch-Treiber<br/>(xpt2046)
    participant SWSPI as bus_sw_spi
    participant GPIO as ESP32-GPIO-Pins

    Driver->>SWSPI: bus_sw_spi_read_reg16(0x90)
    SWSPI->>GPIO: CS → LOW
    loop 8 Taktzyklen (Befehlsbyte)
        SWSPI->>GPIO: CLK-Toggle + MOSI-Bit
    end
    loop 16 Taktzyklen (Antwortwort)
        SWSPI->>GPIO: CLK-Toggle
        GPIO-->>SWSPI: MISO abtasten
    end
    SWSPI->>GPIO: CS → HIGH
    SWSPI-->>Driver: uint16_t result
```

---

## Integration in das BSP

Das Modul `bus_drivers` ist für den Board-Initialisierungscode transparent. Jede BSP initialisiert ihre Peripherie-Treiber direkt in `board_init.c` (Touch-Controller, I/O-Expander), und diese Treiber rufen intern `bus_i2c` oder `bus_sw_spi` auf.

```mermaid
graph LR
    subgraph Board["board_init.c (pro Board)"]
        BI["board_init()"]
        IT["init_touch_controller()"]
    end

    subgraph Peripherals["Peripherie-Treiber"]
        GT["touch_gt911_init()"]
        TCA["io_tca9554_init()"]
        XPT["touch_xpt2046_init()"]
    end

    subgraph Buses["bus_drivers"]
        I2C["bus_i2c_init()"]
        SWS["bus_sw_spi_init()"]
    end

    BI --> IT
    BI --> TCA
    IT --> GT
    IT --> XPT

    GT  -->|"I2C-Port 0"| I2C
    TCA -->|"I2C-Port 0"| I2C
    XPT -->|"GPIO-Pins"| SWS

    style Buses fill:#2a4a6b,color:#fff,stroke:#4a8abf
```

> **Hinweis:** Der Aufruf von `bus_i2c_init()` aus `touch_gt911_init()` und aus `io_tca9554_init()` zielt beide auf Port 0 auf Boards wie `esp32s3_hmi43v3`. Die Deduplizierungssicherung stellt sicher, dass nur der erste Aufruf den Treiber installiert; der zweite ist ein No-op.

---

## Busauswahl nach Peripheriegerät

| Peripheriegerät | Treiber | Bus | Boards |
|---|---|---|---|
| FocalTech FT5x06 | `touch_ft5x06` | `bus_i2c` | `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7` |
| FocalTech FT6336U | `touch_ft6336u` | `bus_i2c` | `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` |
| Goodix GT911 | `touch_gt911` | `bus_i2c` | `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3` |
| XPT2046 | `touch_xpt2046` | `bus_sw_spi` | `esp32_2432s028r`, `esp32_3248s035r` |
| TI TCA9554 | `io_tca9554` | `bus_i2c` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| CH422G | `io_ch422g` | `bus_i2c` | `esp32s3_8048_touch_lcd_7` und verwandte 80xx-Serien |

---

## ESP32-Speicher- und Laufzeitbeschränkungen

- **Nur statischer Zustand:** Das Array `s_installed[]` ist ein statisches Array mit zur Compile-Zeit festgelegter Größe (`I2C_NUM_MAX` Einträge, typischerweise 2 auf ESP32, 1 auf ESP32-S3). In diesem Modul findet keine Heap-Allokation statt.
- **Keine FreeRTOS-Tasks:** Beide Treiber sind rein synchron. `bus_sw_spi_read_reg16()` ist eine blockierende GPIO-Bit-Bang-Routine; sie darf nicht aus einem ISR oder aus dem LVGL-Task während eines Frame-Flushs aufgerufen werden.
- **Trennung von Core 0 / Core 1:** Die Bus-Initialisierung erfolgt aus dem BSP-Init-Kontext (Core 0). Nach der Initialisierung werden die Touch-Lese-Callbacks (`touch_read_cb`) von LVGL auf Core 1 aufgerufen. Die Funktion `bus_sw_spi_read_reg16()` ist zwischen den Aufrufen zustandslos und für dieses Zugriffsmuster sicher, solange nur ein Aufrufer gleichzeitig aktiv ist (garantiert durch das LVGL-Polling-Modell).
- **Vermeidung von SPI-Konflikten:** Auf Boards mit resistivem Touch (XPT2046) verwendet das Display-Panel die Hardware-SPI-Peripherie, und `bus_sw_spi` läuft unabhängig darüber auf dedizierten GPIO-Pins, wodurch jede Notwendigkeit für Bus-Arbitrierung oder Locking entfällt.

---

## Abhängigkeiten & verwandte Module

| Modul | Beziehung | Dokumentation |
|---|---|---|
| `touch_controllers` | Primärer Verwender von `bus_i2c` (FT5x06, FT6336U, GT911) und `bus_sw_spi` (XPT2046) | [touch_controllers.md](touch_controllers.md) |
| `io_expanders` | Verwender von `bus_i2c` (TCA9554, CH422G) | [io_expanders.md](io_expanders.md) |
| `bsp` / `board_init` | Steuert die Peripherie-Initialisierung; bus_drivers wird transitiv aufgerufen | [bsp_board_initialization.md](bsp_board_initialization.md) |

---

## Dateistruktur

```
hardware/common/drivers/
├── bus_i2c/
│   ├── bus_i2c.h          # Public API: bus_i2c_init(), bus_i2c_deinit()
│   └── bus_i2c.c          # Implementation with s_installed[] dedup guard
└── bus_sw_spi/
    ├── bus_sw_spi.h        # Public API + bus_sw_spi_config_t struct
    └── bus_sw_spi.c        # Bit-bang GPIO implementation
```
