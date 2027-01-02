---
title: "BSP-Bustreiber"
---

# BSP-Bustreiber

## Übersicht

Das Modul `bsp_bus_drivers` stellt **abstraktionen für niedrigschwellige Kommunikationsbusse** für die Hardware Abstraction Layer (HAL) bereit. Es enthält genau zwei Treiber:

| Treiber | Protokoll | Zweck |
|--------|----------|---------|
| `bus_i2c` | I²C (Hardware) | Gemeinsamer I²C-Master-Bus — bedient mehrere Peripheriegeräte gleichzeitig (Touch-Controller, IO-Expander) |
| `bus_sw_spi` | SPI (Bit-Banging) | Software-SPI-Bus — für Touch-Controller, die den Hardware-SPI-Bus des Displays nicht teilen können |

Diese Treiber sind **Infrastrukturkomponenten** und keine APIs für Endbenutzer. Sie liegen unter den Touch-Controllern und IO-Expandern und über den Peripherie-Treibern von ESP-IDF. Kein Anwendungscode ruft sie direkt auf — sie werden immer von [bsp_touch_controllers](bsp_touch_controllers.md) und [bsp_io_expanders](bsp_io_expanders.md) während [bsp_board_initialization](bsp_board_initialization.md) aufgerufen.

---

## Architektur

### Position in der Hardware Abstraction Layer

```mermaid
graph TD
    BSP["BSP - board_init.c\n(bsp_board_initialization)"]

    subgraph BUS["bsp_bus_drivers - Aktuelles Modul"]
        I2C["bus_i2c\nHardware-I²C-Master"]
        SWSPI["bus_sw_spi\nSoftware-gesteuertes SPI"]
    end

    subgraph TOUCH["bsp_touch_controllers"]
        FT5["FT5x06 (I²C)"]
        FT6["FT6336U (I²C)"]
        GT9["GT911 (I²C)"]
        XPT["XPT2046 (SPI)"]
    end

    subgraph IOEXP["bsp_io_expanders"]
        TCA["TCA9554 (I²C)"]
        CH4["CH422G (I²C)"]
    end

    ESPIDF["ESP-IDF\ni2c_driver_install / GPIO"]

    BSP -->|"ruft bus_i2c_init() auf"| I2C
    BSP -->|"ruft bus_sw_spi_init() auf"| SWSPI

    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    I2C --> TCA
    I2C --> CH4

    SWSPI --> XPT

    I2C --> ESPIDF
    SWSPI --> ESPIDF

    style BUS fill:#e8f5e9,stroke:#388e3c
```

### Busauswahl nach Board

Die `board_init.c` jedes Boards wählt seinen Bus anhand der eingesetzten Peripheriegeräte aus:

```mermaid
flowchart LR
    subgraph I2C_Boards["I²C-Bus-Boards"]
        B1["esp32s3_4827s043c\nGT911"]
        B2["esp32s3_8048_touch_lcd_7\nCH422G + GT911"]
        B3["esp32s3_8048s043c/050c/070c\nGT911"]
        B4["esp32s3_bzm_tft35_gt911\nGT911"]
        B5["esp32s3_hmi43v3\nFT5x06 + TCA9554"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\nFT5x06"]
        B7["pibot_pendant_v1_0\nFT6336U"]
    end

    subgraph SWSPI_Boards["Software-SPI-Boards"]
        C1["esp32_2432s028r\nXPT2046"]
    end

    subgraph HWSPI_Boards["Hardware-SPI-Boards\n(ohne bus_sw_spi)"]
        D1["esp32_3248s035r\nXPT2046 am Display-SPI"]
    end

    I2C_Boards --> BUS_I2C["bus_i2c"]
    SWSPI_Boards --> BUS_SWSPI["bus_sw_spi"]
    HWSPI_Boards --> ESP_SPI["ESP-IDF spi_bus_add_device\n(direkt - ohne Bus-Wrapper)"]
```

> **Hinweis zu `esp32_3248s035r`**: Auf diesem Board ist der XPT2046-Touch-Controller direkt an den Hardware-SPI-Bus des Displays angeschlossen, und zwar mit `spi_bus_add_device()`. Er verwendet **nicht** `bus_sw_spi`. Der `bus_sw_spi`-Treiber wird nur benötigt, wenn der Touch-Controller auf einem völlig separaten, dedizierten SPI-Bus läuft (wie auf `esp32_2432s028r`).

---

## Komponenten

### 1. I²C-Bustreiber (`bus_i2c`)

**Dateien**: `hardware/common/drivers/bus_i2c/bus_i2c.c` / `bus_i2c.h`

#### Zweck

Bereitstellung eines **idempotenten I²C-Master-Bus**-Wrappers. Das kritische Problem, das er löst: Auf Boards, auf denen ein Touch-Controller und ein IO-Expander denselben physischen I²C-Bus teilen, rufen beide Treiber `bus_i2c_init()` unabhängig voneinander auf. Ohne diesen Wrapper würde der zweite Aufruf von `i2c_driver_install()` fehlschlagen — ESP-IDF gibt bei einer erneuten Installation nicht zuverlässig `ESP_ERR_INVALID_STATE` zurück (beobachtet wurde `ESP_FAIL` auf `esp32s3_hmi43v3`). Der Wrapper verwaltet die installierten Ports in einem statischen Array und macht den Aufruf von init mehrfach sicher.

#### API

| Funktion | Signatur | Beschreibung |
|----------|----------|--------------|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda, gpio_num_t scl, int clk_speed)` | Installiert den I²C-Master-Treiber auf `port`. Idempotent — gibt sofort `ESP_OK` zurück, wenn der Treiber bereits installiert ist. Aktiviert die Pull-ups an SDA und SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Löscht den I²C-Treiber für `port` und entfernt seinen Nachverfolgungs-Flag. |

#### Interne Nachverfolgung

```c
/* Per-port installation state */
static bool s_installed[I2C_NUM_MAX] = {false};
```

Dieses statische Array besteht über die gesamte Lebensdauer der Firmware. Ein Port wird nach einem erfolgreichen `i2c_driver_install()` als installiert markiert und nur durch `bus_i2c_deinit()` wieder gelöscht.

#### Konfiguration

Der Treiber konfiguriert I²C immer als Master mit aktivierten Hardware-Pull-ups:

```c
i2c_config_t conf = {
    .mode             = I2C_MODE_MASTER,
    .sda_io_num       = sda_pin,
    .scl_io_num       = scl_pin,
    .sda_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .scl_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .master.clk_speed = clk_speed,
};
```

---

### 2. Software-SPI-Bus-Treiber (`bus_sw_spi`)

**Dateien**: `hardware/common/drivers/bus_sw_spi/bus_sw_spi.c` / `bus_sw_spi.h`

#### Zweck

Implementiert einen **bit-manipulierten (softwarebasierten) SPI-Bus** für den Touch-Controller XPT2046, wenn dieser den Hardware-SPI-Bus des Displays nicht teilen kann. Dies ist auf Boards wie `esp32_2432s028r` erforderlich, auf denen Display und Touch auf getrennten SPI-Bussen mit inkompatiblem Timing oder inkompatibler CS-Behandlung liegen.

#### Konfigurationsstruktur

```c
typedef struct {
    int8_t cs_pin;    // Chip Select GPIO
    int8_t clk_pin;   // Clock GPIO
    int8_t mosi_pin;  // MOSI GPIO
    int8_t miso_pin;  // MISO GPIO
} bus_sw_spi_config_t;
```

#### API

| Funktion | Signatur | Beschreibung |
|----------|----------|--------------|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Konfiguriert die vier GPIO-Pins für SPI-Betrieb durch Bit-Banging. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Sendet ein Kommando-/Registerbyte und taktet eine 16-Bit-Antwort ein. Wird von `touch_xpt2046_spi_read_reg12` verwendet, um den rohen 12-Bit-ADC-Wert zu lesen. |

#### XPT2046-Integration

Die boardseitige `touch_xpt2046_def.h` stellt einen dünnen Adapter bereit, der `bus_sw_spi_read_reg16()` auf die Callback-Schnittstelle des XPT2046-Treibers abbildet:

```c
static inline uint16_t touch_xpt2046_spi_read_reg12(uint8_t reg) {
    return bus_sw_spi_read_reg16(reg) >> 3;  // 16-bit raw → 12-bit ADC value
}
```

Dieser Callback wird bei der Board-Initialisierung in `touch_xpt2046_config_t.read_reg12_fn` eingebunden, wodurch der XPT2046-Treiber selbst busunabhängig bleibt — er sieht nur den Callback, nicht den Bus-Typ.

---

## Datenfluss und Initialisierungsabläufe

### Initialisierung des I²C-Bus (gemeinsames Bus-Muster)

```mermaid
sequenceDiagram
    participant BI as board_init.c
    participant BUS as bus_i2c
    participant IO as io_ch422g / io_tca9554
    participant TC as touch_gt911 / touch_ft5x06

    BI->>BUS: bus_i2c_init(port, sda, scl, freq)
    BUS->>BUS: s_installed[port] prüfen
    alt Port noch nicht installiert
        BUS->>BUS: i2c_param_config()
        BUS->>BUS: i2c_driver_install()
        BUS->>BUS: s_installed[port] = true
    else Port bereits installiert
        BUS-->>BI: ESP_OK (keine Aktion)
    end
    BUS-->>BI: ESP_OK

    opt IO-Expander vorhanden (z. B. esp32s3_8048_touch_lcd_7)
        BI->>IO: io_ch422g_configure(&cfg)
        IO->>BUS: bus_i2c_init(port, ...) ← idempotent, kehrt sofort zurück
        IO->>BUS: i2c_master_write_read_device(...)
    end

    BI->>TC: touch_gt911_configure(&cfg)
    TC->>BUS: bus_i2c_init(port, ...) ← idempotent, kehrt sofort zurück
    TC->>BUS: i2c_master_write_read_device(...)
```

### Initialisierung des Software-SPI (Bus nur für Touch)

```mermaid
sequenceDiagram
    participant BI as board_init.c (esp32_2432s028r)
    participant BSS as bus_sw_spi
    participant XPT as touch_xpt2046

    BI->>BSS: bus_sw_spi_init(&sw_spi_cfg)
    BSS->>BSS: gpio_set_direction(cs, clk, mosi, miso)
    BSS-->>BI: ESP_OK

    BI->>XPT: touch_xpt2046_configure(&cfg)
    Note over XPT: cfg.read_reg12_fn = touch_xpt2046_spi_read_reg12

    loop LVGL-Touch-Abfrage (alle 10 ms)
        XPT->>BSS: bus_sw_spi_read_reg16(reg)
        BSS->>BSS: Bit-Banging von CS/CLK/MOSI/MISO
        BSS-->>XPT: uint16_t raw_value
        XPT->>XPT: raw_value >> 3 → 12-Bit-ADC
    end
```

---

## Gemeinsames Bus-Muster: I²C
Das wichtigste Design-Muster in diesem Modul ist der **gemeinsame I²C-Bus**. Auf vielen Boards verbindet ein einziger I²C-Bus zwei unabhängige Peripheriegeräte — typischerweise einen Touch-Controller und einen IO-Expander. Jeder Treiber ruft `bus_i2c_init()` bei seiner eigenen Initialisierung unabhängig voneinander auf.

```mermaid
graph LR
    subgraph SharedI2C["Physischer I²C-Bus (gemeinsame Nutzung)"]
        GT["GT911 Touch\n(Adresse 0x5D oder 0x14)"]
        CH["CH422G IO-Expander\n(Adresse 0x24)"]
    end

    BUS["bus_i2c\ns_installed-Verfolgung"] --> GT
    BUS --> CH

    BI1["board_init:\ninit_touch_controller()"] -->|"1. Aufruf: installiert den Treiber"| BUS
    BI1 -->|"io_ch422g_configure()"| CH
    BI1 -->|"touch_gt911_configure()"| GT
```

**Warum der Wrapper benötigt wird**: Auf `esp32s3_hmi43v3` versuchen sowohl die Initialisierung des TCA9554-Expanders als auch der FT5x06-Touch-Treiber, `i2c_driver_install()` auf demselben Port aufzurufen. Ohne Idempotenz gibt der zweite Aufruf `ESP_FAIL` zurück (nicht `ESP_ERR_INVALID_STATE`, wie die ESP-IDF-Dokumentation nahelegt), was zu einem fälschlichen Initialisierungsfehler führt. Die statische Absicherung `s_installed[]` verhindert dies vollständig.

---

## Board × Bus-Treiber-Matrix

| Board | I²C-Bus | SW-SPI-Bus | Touch-Controller | IO-Expander |
|-------|:-------:|:----------:|-----------------|-------------|
| `esp32_2432s028r` | ✗ | ✓ | XPT2046 | — |
| `esp32_3248s035r` | ✗ | ✗ | XPT2046 (HW SPI, direkt) | — |
| `esp32s3_4827s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✗ | GT911 | CH422G |
| `esp32s3_8048s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s050c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s070c` | ✓ | ✗ | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✗ | GT911 | — |
| `esp32s3_hmi43v3` | ✓ | ✗ | FT5x06 | TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✗ | FT5x06 | — |
| `pibot_pendant_v1_0` | ✓ | ✗ | FT6336U | — |
| `dlc32_max_lcd` | — | — | (boardspezifisch) | — |
| `fysetc_wifi_pro` | — | — | keine | — |

---

## Abhängigkeiten

### Upstream (Abhängigkeiten dieses Moduls)

| Abhängigkeit | Rolle |
|------------|------|
| **ESP-IDF-I²C-Treiber** | `i2c_param_config`, `i2c_driver_install`, `i2c_driver_delete`, `i2c_master_write_read_device` |
| **ESP-IDF-GPIO-Treiber** | GPIO-Konfiguration und Festlegung der Richtung für die Software-SPI-Pins |

### Downstream (Module, die von diesem Modul abhängen)

| Modul | Dokumentation | Verwendung |
|--------|--------------|-------|
| Touch-Controller | [bsp_touch_controllers.md](bsp_touch_controllers.md) | `bus_i2c_init` (FT5x06, FT6336U, GT911) · `bus_sw_spi_init` / `bus_sw_spi_read_reg16` (XPT2046) |
| IO-Expander | [bsp_io_expanders.md](bsp_io_expanders.md) | `bus_i2c_init` (TCA9554, CH422G) |
| Board-Initialisierung | [bsp_board_initialization.md](bsp_board_initialization.md) | Ruft `bus_i2c_init` / `bus_sw_spi_init` beim Start auf |

```mermaid
graph TD
    BUS_DRV["bsp_bus_drivers\n(aktuelles Modul)"]

    TOUCH["bsp_touch_controllers\nFT5x06 · FT6336U · GT911 · XPT2046"]
    IO_EXP["bsp_io_expanders\nTCA9554 · CH422G"]
    BOARD["bsp_board_initialization\nboard_init.c"]

    BUS_DRV -->|"I²C-Transport"| TOUCH
    BUS_DRV -->|"I²C-Transport"| IO_EXP
    BOARD -->|"bus_i2c_init / bus_sw_spi_init"| BUS_DRV

    TOUCH -->|"touch_read_cb → LVGL indev"| LVGL["UI-Framework\n(LVGL)"]
    IO_EXP -->|"Expander-GPIO"| PANEL["Display-Panel-Initialisierung\nSD-Karten-Mux"]
```

---

## Design-Beschränkungen

### Speicher

Beide Treiber verwenden nur **statischen Speicher** (`s_installed[]` für I²C; GPIO-Status für SW SPI). Es gibt **keine Heap-Allokierung** zur Laufzeit. Dies ist auf einem ESP32 mit knappem Speicher absichtlich so, denn eine dynamische Allokierung während des Init-Pfads birgt die Gefahr von Fragmentierung. Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für das allgemeine Heap-Budget.

### Echtzeit-Sicherheit

- `bus_i2c_init` / `bus_i2c_deinit` sind **nicht ISR-sicher**. Sie dürfen nur aus einem Task-Kontext aufgerufen werden — immer aus `board_init()` bevor der LVGL-Task startet.
- `bus_sw_spi_read_reg16()` wird aus dem LVGL-Touch-Lese-Callback (`touch_read_cb`) aufgerufen, der alle 10 ms im LVGL-Task (Core 1) läuft. Die Bit-Bang-Schleife muss innerhalb einer sicheren Margin der LVGL-Tick-Periode abgeschlossen werden. **Rufen Sie dies nicht aus einer ISR mit hoher Frequenz auf.**
- I²C-Lesezugriffe, die von Touch-Controllern und IO-Expandern während des LVGL-Pollings ausgeführt werden, verwenden `i2c_master_write_read_device()`, was die gesamte Dauer der I²C-Transaktion blockiert. Halten Sie die I²C-Taktraten in bewährten Bereichen (typischerweise 400 kHz), um den LVGL-Task nicht blockieren zu lassen. Siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die Timing-Vorgaben des LVGL-Tasks.

### Reihenfolge bei gemeinsamem Bus

Wenn ein Touch-Controller und ein IO-Expander einen I²C-Port teilen, muss das Board-BSP **den Bus einmal initialisieren**, bevor ein Peripheriegerät konfiguriert wird. Das empfohlene Muster (aus `esp32s3_8048_touch_lcd_7`):

```c
// 1. Initialize shared bus once
bus_i2c_init(I2C_PORT_IDX, I2C_SDA_PIN, I2C_SCL_PIN, I2C_FREQ_HZ);

// 2. Configure IO expander (calls bus_i2c_init internally — no-op)
io_ch422g_configure(&ch422g_cfg);

// 3. Configure touch controller (calls bus_i2c_init internally — no-op)
touch_gt911_configure(&touch_gt911_default_config);
```

Die Idempotenz von `bus_i2c_init()` macht die Reihenfolge der Schritte flexibel — jeder Peripherie-Treiber kann sie bedenkenlos aufrufen, auch wenn der Bus bereits aktiv ist.

### Einschränkungen des Software-SPI

Die bitmanipulierte SPI-Implementierung ist **nur einmal instanziiert**: Sie speichert den Pin-Zustand in statischen Variablen auf Modulebene. Pro Firmware-Build kann immer nur ein Software-SPI-Bus aktiv sein. Das ist ausreichend, da jeweils nur eine Board-Variante kompiliert wird und pro Board höchstens ein XPT2046-Touch-Controller vorhanden ist.
