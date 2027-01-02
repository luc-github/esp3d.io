---
title: "BSP-IO-Expander"
---

# BSP-IO-Expander

## Einführung

Das Modul `bsp_io_expanders` stellt schlanke, boardunabhängige I2C-IO-Expander-Treiber bereit, die in der Hardware-Abstraktionsschicht (HAL) verwendet werden. Derzeit werden zwei Chips abgedeckt — **CH422G** und **TCA9554** — die beide die Anzahl der verfügbaren GPIO-Leitungen über den I2C-Bus erweitern. Diese Treiber werden für alle unterstützten Board-Varianten gemeinsam genutzt und befinden sich unter `hardware/common/drivers/`.

IO-Expander werden überall dort eingesetzt, wo der ESP32 oder ESP32-S3 nicht über genügend native GPIO-Pins verfügt, um Signale für die Hintergrundbeleuchtung des Displays, Reset-Leitungen, Enable-Pins oder andere boardseitige Steuersignale zu treiben. Der boardspezifische BSP-Code in [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) instanziiert und konfiguriert diese Treiber beim Booten; sie sitzen auf dem I2C-Bus, der von [`bsp_bus_drivers`](bsp_bus_drivers.md) bereitgestellt wird.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph HAL["Hardware Abstraction Layer"]
        subgraph BSP["Board Support Package"]
            BOARD_INIT["bsp_board_initialization\n(board_init)"]
        end

        subgraph IO_EXP["bsp_io_expanders (dieses Modul)"]
            CH422G["CH422G-Treiber\nio_ch422g.c\nio_ch422g_config.h"]
            TCA9554["TCA9554-Treiber\nio_tca9554.c\nio_tca9554_config.h"]
        end

        subgraph BUS["bsp_bus_drivers"]
            I2C["bus_i2c\n(ESP-IDF-i2c-Treiber)"]
        end
    end

    BOARD_INIT -->|"io_ch422g_configure()"| CH422G
    BOARD_INIT -->|"io_tca9554_configure()"| TCA9554
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_to_device()\ni2c_master_write_read_device()"| I2C
    I2C -->|"I2C-Bus-Transaktionen"| HW["Physische IO-Expander-Chips"]
```

Beide Treiber folgen demselben Lebenszyklusmuster:

1. Das BSP ruft `*_configure()` einmal während `board_init` auf.
2. Das BSP (oder der Initialisierungscode für Anzeige/Touch) ruft zur Laufzeit bei Bedarf Schreib-/Lesefunktionen auf.
3. `*_deinit()` markiert den Treiber als nicht initialisiert; der I2C-Bus selbst wird separat von [`bsp_bus_drivers`](bsp_bus_drivers.md) verwaltet.

---

## Komponentenbeschreibungen

### CH422G-Treiber

**Dateien:**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

Der CH422G ist ein reiner **nur mit Ausgängen** versehener IO-Expander (EXIO0–EXIO7, Push-Pull) mit einem unkonventionellen I2C-Adressierungsmodell: Anstatt einer einzigen Geräteadresse in Kombination mit einem Registerwahl-Byte stellt der Chip jedes Register als **eigenständige, feste I2C-Busadresse** bereit. Das bedeutet:

| Register | Feste I2C-Adresse | Zweck |
|---|---|---|
| System/Modus | `0x24` | EXIO0-7 in den Push-Pull-Ausgabemodus setzen (`0x01` schreiben) |
| Ausgangsdaten | `0x38` | EXIO0-7 auf High/Low steuern (ein Byte, ein Bit pro Pin) |

Der Treiber verwaltet einen Singleton-Zustand (`_is_initialized`, `_i2c_port`), sodass er aus jedem Punkt des BSP ohne Übergabe eines Handles aufgerufen werden kann.

#### Konfigurationsstruktur — `io_ch422g_config_t`

| Feld | Typ | Beschreibung |
|---|---|---|
| `i2c_port` | `i2c_port_t` | I2C-Port von ESP-IDF (`I2C_NUM_0` oder `I2C_NUM_1`) |
| `i2c_clk_speed` | `int` | I2C-Taktfrequenz in Hz |
| `initial_output` | `uint8_t` | Bitmaske, die beim Initialisieren an EXIO0-7 geschrieben wird |

#### Öffentliche API

| Funktion | Rückgabewert | Beschreibung |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | Versetzt den Chip in den Ausgabemodus und schreibt den anfänglichen Ausgabewert. Muss einmal vor jedem Schreibvorgang aufgerufen werden. |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Schreibt alle 8 Ausgabebits gleichzeitig. |
| `io_ch422g_deinit(void)` | `void` | Setzt das Initialisierungs-Flag zurück; berührt den I2C-Bus nicht. |

> **Hinweis:** Die I2C-Adressen `0x24` und `0x38` sind hartcodierte Konstanten im Treiber — sie sind vom Chip festgelegt, nicht vom Board. Nur `initial_output` und die Port-Einstellungen stammen aus dem Board-BSP.

---

### TCA9554-Treiber

**Dateien:**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

Der TCA9554 ist ein voll ausgestatteter **8-Bit bidirektionaler** IO-Expander mit einem konventionellen I2C-Modell: eine einzige Geräteadresse mit einem Register-Offset-Byte. Er unterstützt eine Richtungsteuerung pro Pin, Polaritätsinversion sowie Lese- und Schreiboperationen.

#### Registerübersicht

| Register | Offset | Beschreibung |
|---|---|---|
| Eingangsport | `0x00` | Liest den tatsächlichen Logikpegel an jedem Pin (unabhängig von der Richtung) |
| Ausgangsport | `0x01` | Legt den Ausgabegate-Wert für als Ausgang konfigurierte Pins fest |
| Polaritätsinversion | `0x02` | Kehrt die bei Eingangslesevorgängen sichtbare Polarität um (1 = pro Bit invertiert) |
| Konfiguration | `0x03` | Pinrichtung: 1 = Eingang, 0 = Ausgang |

Da die I2C-Adresse des Chips über Hardware-Adresspins (A0, A1, A2) festgelegt wird, unterstützt der Treiber eine **automatische Adressermittlung**: Das Board-BSP liefert bis zu drei Kandidatenadressen in `i2c_addr[]`; der Treiber testet beim Konfigurieren jede einzelne ab und verwendet die erste, die erfolgreich antwortet.

#### Konfigurationsstruktur — `io_tca9554_config_t`

| Feld | Typ | Beschreibung |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | Kandidatenadressen für I2C, nullterminiert |
| `i2c_port` | `i2c_port_t` | I2C-Port von ESP-IDF |
| `i2c_clk_speed` | `int` | I2C-Taktfrequenz in Hz |
| `direction_mask` | `uint8_t` | Richtung pro Bit (1 = Eingang, 0 = Ausgang) |
| `initial_output` | `uint8_t` | Anfänglicher Ausgabegate-Wert, der beim Konfigurieren geschrieben wird |

#### Öffentliche API

| Funktion | Rückgabewert | Beschreibung |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | Testet die Kandidatenadressen, setzt die Richtung, schreibt den anfänglichen Ausgang. |
| `io_tca9554_deinit(void)` | `void` | Setzt die Status-Flags zurück; berührt den I2C-Bus nicht. |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | Aktualisiert das Richtungsregister zur Laufzeit (1 = Eingang, 0 = Ausgang pro Bit). |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Schreibt alle 8 Ausgabebits gleichzeitig über das Register Ausgangsport. |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | Liest das Ausgabegate-Register zurück (nicht den aktuellen Pinpegel). |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | Liest den tatsächlichen Logikpegel an allen 8 Pins über das Register Eingangsport. |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | Legt das Register für die Polaritätsinversion fest (1 = pro Bit invertieren). |

---

## Treibervergleich

| Merkmal | CH422G | TCA9554 |
|---|---|---|
| Anzahl der Pins | 8 (EXIO0-7) | 8 (P0-P7) |
| Richtung | nur Ausgang | pro Bit konfigurierbar |
| I2C-Adressschema | zwei separate feste Busadressen pro Register | eine einzige Geräteadresse + Register-Offset-Byte |
| Adresssuche | nicht erforderlich (vom Chip festgelegt) | ja — bis zu 3 Kandidatenadressen werden durchsucht |
| Lesen des Eingangs | nein | ja (`io_tca9554_read_input_pins`) |
| Rücklesen des Ausgabegates | nein | ja (`io_tca9554_read_output_pins`) |
| Polaritätsinversion | nein | ja (`io_tca9554_set_polarity_inversion`) |
| Richtungsänderung zur Laufzeit | nein | ja (`io_tca9554_set_configuration`) |
| I2C-Timeout-Überwachung | 50 ms | 50 ms |

---

## Datenfluss

### Initialisierungsablauf

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant DRV as IO-Expander-Treiber
    participant I2C as ESP-IDF I2C
    participant CHIP as Physischer Chip

    BSP->>DRV: *_configure(&config)
    DRV->>I2C: Modes-/Richtungsregister schreiben
    I2C->>CHIP: I2C-Transaktion
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV->>I2C: Anfangswert des Ausgangsregisters schreiben
    I2C->>CHIP: I2C-Transaktion
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK (_is_initialized = true)
```

### Schreiben zur Laufzeit (beide Treiber)

```mermaid
sequenceDiagram
    participant BSP as Aufrufer (BSP / Display-Initialisierung)
    participant DRV as IO-Expander-Treiber
    participant I2C as ESP-IDF I2C
    participant CHIP as Physischer Chip

    BSP->>DRV: *_write_output_pins(val)
    DRV->>DRV: Absicherung: _is_initialized-Prüfung
    DRV->>I2C: i2c_master_write_to_device(port, addr, &val, 1, timeout)
    I2C->>CHIP: I2C-Schreibtransaktion
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK
```

### Lesen zur Laufzeit (nur TCA9554)

```mermaid
sequenceDiagram
    participant BSP as Aufrufer (BSP)
    participant DRV as TCA9554-Treiber
    participant I2C as ESP-IDF I2C
    participant CHIP as TCA9554-Chip

    BSP->>DRV: io_tca9554_read_input_pins(&pin_val)
    DRV->>DRV: Bedingung: _is_initialized + pin_val != NULL
    DRV->>I2C: i2c_master_write_read_device(port, addr, &reg, 1, &data, 1, timeout)
    I2C->>CHIP: Registeradresse-Byte schreiben (0x00)
    CHIP-->>I2C: Datenbyte (Pin-Status) + ACK
    I2C-->>DRV: 1 Byte in Daten
    DRV-->>BSP: ESP_OK + *pin_val gefüllt
```

---

## Ablauf der TCA9554-Adressermittlung

```mermaid
flowchart TD
    A["io_tca9554_configure() aufgerufen"] --> B["Konfiguration in statisches _config kopieren"]
    B --> C["i = 0, probe_ret = ESP_FAIL"]
    C --> D{"i2c_addr[i] != 0\nUND i < 3?"}
    D -->|Nein| E["Kein Gerät gefunden"]
    E --> F["probe_ret zurückgeben\n(ESP_ERR_*)"]
    D -->|Ja| G["_i2c_addr = i2c_addr[i] setzen"]
    G --> H["CONFIGURATION_REG\nmit direction_mask schreiben"]
    H --> I{"ESP_OK?"}
    I -->|Nein| J["_i2c_addr = 0, i++"]
    J --> D
    I -->|Ja| K["Gerät unter Adresse bestätigt"]
    K --> L["OUTPUT_PORT_REG mit initial_output schreiben"]
    L --> M["_is_initialized = true"]
    M --> N["ESP_OK zurückgeben"]
```

---

## Hinweise zur Implementierung

### Singleton-Muster
Beide Treiber verwenden statischen Zustand auf Modulebene (`_is_initialized`, `_i2c_port`/`_config`, `_i2c_addr`). Das bedeutet, dass pro Build nur eine Instanz jedes Chip-Typs aktiv sein kann. Dies ist eine bewusste Designentscheidung, um Heap-Allokierungen auf dem speicherbegrenzten ESP32 zu vermeiden — siehe Speicherbeschränkungen in `CLAUDE.md`.

### I2C-Timeout
Beide Treiber kodieren ein I2C-Timeout von 50 ms fest ein (`I2C_TIMEOUT_MS 50`). Dies ist absichtlich kurz, um zu vermeiden, dass der auf Core 1 laufende LVGL-Task blockiert wird. Der Kommentar in den Quelldateien besagt ausdrücklich: *"keep short to avoid blocking LVGL polling"*. Siehe [`bsp_bus_drivers`](bsp_bus_drivers.md) für die I2C-Bus-Initialisierung.

### Fehlerweitergabe
Alle öffentlichen Funktionen geben `esp_err_t` zurück. In jeder Schreib- und Lesefunktion sind Prüfungen vorhanden, die eine Verwendung vor der Initialisierung verhindern — sie geben sofort `ESP_ERR_INVALID_STATE` zurück, wenn der Treiber nicht konfiguriert wurde. Fehler während des Konfigurierens werden mit `esp3d_log_e()` protokolliert und an `board_init` weitergegeben.

### Besonderheit der Adressierung beim CH422G
Der CH422G hat in seinem I2C-Protokoll kein Registeradress-Byte. Jedes Register ist eine eigene I2C-Geräteadresse auf dem Bus. Beim Schreiben in den Chip wird nur ein **einziges Datenbyte** gesendet (kein vorangehendes Registeradress-Byte). Das ist das Gegenteil des konventionellen Musters, das vom TCA9554 und den meisten anderen I2C-Peripheriegeräten verwendet wird.

---

## Abhängigkeiten

```mermaid
graph TD
    IO_EXP["bsp_io_expanders"] --> BUS["bsp_bus_drivers\n(bus_i2c)"]
    IO_EXP --> LOG["esp3d_log\n(Logging-Makros)"]
    IO_EXP --> ESPIDF["ESP-IDF\ndriver/i2c.h"]
    BOARD["bsp_bsp_board_initialization"] --> IO_EXP
```

| Abhängigkeit | Rolle |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Stellt den initialisierten `i2c_port_t` bereit, der bei allen Transaktionen verwendet wird. Der I2C-Bus **muss** initialisiert sein, bevor eine `*_configure()`-Funktion aufgerufen wird. |
| `esp3d_log` | Diagnose-Logging über die Makros `esp3d_log()` und `esp3d_log_e()` |
| ESP-IDF `driver/i2c.h` | `i2c_master_write_to_device`, `i2c_master_write_read_device` |

Die Treiber initialisieren den I2C-Bus **nicht** selbst. Das BSP ist dafür verantwortlich, die Initialisierung des I2C-Busses aufzurufen, bevor `io_ch422g_configure()` oder `io_tca9554_configure()` aufgerufen wird.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Stellt den zugrunde liegenden I2C-Bus bereit, der von IO-Expandern, Touch-Controllern und anderen Peripheriegeräten genutzt wird |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | Ruft `*_configure()` beim Booten auf; verwaltet den Lebenszyklus der IO-Expander-Instanzen |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Touch-Controller (FT5x06, GT911) nutzen denselben I2C-Bus wie die IO-Expander |
| [`bsp`](bsp.md) | Übergeordnetes BSP-Modul, das alle Hardwaretreiber in der HAL zusammenfasst |
