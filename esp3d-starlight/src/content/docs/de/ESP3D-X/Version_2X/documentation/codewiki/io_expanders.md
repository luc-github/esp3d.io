---
title: "IO-Expander-Modul"
---

# IO-Expander-Modul

## Einführung

Das Modul `io_expanders` stellt schlanke, boardunabhängige C-Treiber für zwei I²C-GPIO-Expander-ICs bereit, die in der gesamten unterstützten Boardfamilie verwendet werden: der **CH422G** und der **TCA9554**. Beide Chips gehen eine fundamentale ESP32-Einschränkung an — die Zahl der direkt zugänglichen GPIO-Pins ist oft zu klein, um gleichzeitig einen Display-Controller, einen Touch-Controller, eine SD-Karte, einen Summer und zusätzliche Board-Schaltungen anzuschließen. Anstatt allgemeine GPIOs zu verwenden, führen diese Boards ausgewählte Signale (Hintergrundbeleuchtungsfreigabe, Touch-Reset, SD-Kartenauswahl, LCD-Reset) über einen I²C-Expander, der nur zwei gemeinsame Busleitungen benötigt, unabhängig davon, wie viele Signale er steuert.

Dieses Modul befindet sich vollständig unter `hardware/common/drivers/` und wird von allen Boards geteilt, die es instanziieren. Es weiß nicht, auf welchem Board es läuft — die gesamte boardspezifische Konfiguration (welche Pins Eingänge sind, welcher initiale Ausgangszustand gelten soll, welcher I²C-Port verwendet wird) wird über eine Konfigurationsstruktur injiziert, die von der BSP-Schicht des Boards bereitgestellt wird.

---

## Architektur und Position im System

Die IO-Expander sitzen direkt über dem I²C-Bustreiber und werden ausschließlich vom Board-BSP-Initialisierungscode verwendet. Sie sind von der Anwendungsschicht oder von LVGL aus nicht erreichbar.

```mermaid
graph TD
    subgraph Application["Anwendungsschicht (Core 1)"]
        LVGL["LVGL / UIManager"]
    end

    subgraph BSP["Board Support Package (BSP)"]
        board_init["board_init.c\n(boardspezifisch)"]
        bsp_accessFs["bsp_accessFs / bsp_releaseFs"]
    end

    subgraph IO_Expanders["IO-Expander-Modul\nhardware/common/drivers/"]
        CH422G["io_ch422g\n(nur Ausgang, Dual-Adresse)"]
        TCA9554["io_tca9554\n(bidirektional, Register-Offset)"]
    end

    subgraph Bus["Bustreiber"]
        I2C["bus_i2c\n(gemeinsamer I²C-Bus)"]
    end

    subgraph HW["Physische Hardware"]
        CH422G_HW["CH422G IC\nEXIO0-7 Push-Pull-Ausgang"]
        TCA9554_HW["TCA9554 IC\n8-Bit bidirektionaler Port"]
        SD["SD-Karte CS"]
        BL["Hintergrundbeleuchtung aktivieren"]
        TR["Touch-Reset"]
        LR["LCD-Reset"]
    end

    LVGL -->|"lv_display_flush_ready()"| board_init
    board_init -->|"einmal beim Booten konfigurieren"| CH422G
    board_init -->|"einmal beim Booten konfigurieren"| TCA9554
    bsp_accessFs -->|"optionales Umschalten des SD-Karten-CS"| CH422G
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_read_device()"| I2C
    I2C --> CH422G_HW
    I2C --> TCA9554_HW
    CH422G_HW --> SD
    CH422G_HW --> BL
    CH422G_HW --> TR
    TCA9554_HW --> BL
    TCA9554_HW --> TR
    TCA9554_HW --> LR
```

### Wichtige Designbeschränkungen

| Beschränkung | Auswirkung |
|---|---|
| I²C-Timeout festgelegt auf **50 ms** | Kurz genug, um das LVGL-Polling auf Core 1 während eines Flush-Zyklus nicht zu blockieren |
| **Keine dynamische Speicherallokierung** | Beide Treiber verwenden ausschließlich statische Variablen im Dateibereich — sicher auf einem fragmentierten Heap |
| **Singleton pro Chip-Typ** | Jeder Treiber verwaltet genau eine Geräteinstanz; Boards, die zwei Expander desselben Typs benötigen, müssen einen anderen Treiber verwenden oder den Zustand erweitern |
| **Alle Funktionen sind C** | Die Header sind in `extern "C"` eingebettet, damit BSP-Code in C++ sie ohne Mangling-Probleme einbinden kann |

---

## Komponentenbeschreibungen

### CH422G — Expander nur für Ausgänge

**Dateien:** `hardware/common/drivers/io_ch422g/io_ch422g.c` · `io_ch422g.h` · `io_ch422g_config.h`

Der CH422G ist ein 8-Bit-I²C-GPIO-Expander mit einem ungewöhnlichen Adressierungsmodell: Anstelle einer einzigen I²C-Geräteadresse mit Registerwahl-Byte stellt er jedes Funktionsregister unter seiner eigenen **festen Busadresse** bereit:

| Register | I²C-Adresse | Zweck |
|---|---|---|
| System / Modus | `0x24` | `0x01` schreiben, um den Push-Pull-Ausgabemodus auf EXIO0–7 zu aktivieren |
| Ausgangsdaten | `0x38` | Ausgabewert pro Bit für EXIO0–7 |

Das bedeutet, der Chip unterstützt **nur Ausgänge** — es gibt kein lesbares Eingangsregister, und die Richtung ist von der Anwendung aus nicht konfigurierbar. Der Treiber spiegelt diese Beschränkung wider, indem er nur `io_ch422g_write_output_pins()` anbietet.

**Board-Verwendung:** `esp32s3_8048_touch_lcd_7`  
Auf diesem Board ist die Chip-Auswahl der SD-Karte (`SD_CS`) mit keinem ESP32-GPIO verbunden; sie ist stattdessen über EXIO3 des CH422G geführt. Da der SPI2_HOST-Bus kein anderes Gerät hat, wird `SD_CS` einmal beim Booten auf Low gezogen und muss pro Transaktion nicht umgeschaltet werden.

### TCA9554 — Bidirektionaler Expander

**Dateien:** `hardware/common/drivers/io_tca9554/io_tca9554.c` · `io_tca9554.h` · `io_tca9554_config.h`

Der TCA9554 ist ein Standard-8-Bit-I²C-GPIO-Expander, der dem konventionellen Register-Offset-Modell folgt: Alle Register werden über eine **einzige Geräteadresse** angesprochen, der jeder Transaktion ein Registerwahl-Byte vorangestellt wird.

| Register | Offset | Zweck |
|---|---|---|
| Eingangsport | `0x00` | Aktuellen Logikzustand aller Pins lesen (umgeht den Ausgangslatch) |
| Ausgangsport | `0x01` | Latch-Wert, der an als Ausgang konfigurierten Pins ausgegeben wird |
| Polaritätsinversion | `0x02` | Pro Bit: `1` = den gemeldeten Eingangszustand invertieren |
| Konfiguration | `0x03` | Richtung pro Bit: `1` = Eingang, `0` = Ausgang |

Der Treiber unterstützt **Adresssondierung**: Das Board liefert bis zu drei Kandidatenadressen (nullterminiertes Array in `io_tca9554_config_t`). Während `io_tca9554_configure()` durchläuft der Treiber die Liste und stoppt bei der ersten Adresse, die das Schreiben eines Konfigurationsregisters mit ACK bestätigt. So werden Boards berücksichtigt, bei denen die Hardware-Adresspins (`A0`–`A2`) über verschiedene Revisionen hinweg unterschiedlich verdrahtet sein können.

**Board-Verwendung:** `esp32s3_hmi43v3`  
Auf diesem Board sind sowohl die Enable-Leitung der Display-Hintergrundbeleuchtung als auch die Touch-Reset-Leitung über den TCA9554 geführt, daher muss der Expander *vor* dem Display-Treiber und dem Touch-Controller initialisiert werden.

---

## Konfigurationsstrukturen

### `io_ch422g_config_t`

```c
typedef struct {
    i2c_port_t i2c_port;    // I²C port number (I2C_NUM_0 or I2C_NUM_1)
    int i2c_clk_speed;      // I²C clock speed in Hz (typically 400000)
    uint8_t initial_output; // Per-bit initial state of EXIO0–7
} io_ch422g_config_t;
```

`i2c_clk_speed` wird in der Konfiguration gespeichert, aber der aktuelle Treiber ruft `i2c_param_config()` nicht selbst auf — er geht davon aus, dass der Bus bereits durch den `bus_i2c`-Treiber initialisiert wurde. Das Feld ist nur der Dokumentation und der Konsistenz mit den anderen Treiberkonfigurationen wegen vorhanden.

### `io_tca9554_config_t`

```c
typedef struct {
    uint8_t i2c_addr[3];    // Candidate addresses, 0-terminated (e.g. {0x20, 0x21, 0})
    i2c_port_t i2c_port;    // I²C port number
    int i2c_clk_speed;      // I²C clock speed in Hz
    uint8_t direction_mask; // Per-bit: 1 = input, 0 = output
    uint8_t initial_output; // Initial value written to the output port
} io_tca9554_config_t;
```

`direction_mask` und `initial_output` sind reine Board-Vorgaben — der Treiber setzt keinen Standardwert voraus. Ein `direction_mask` von `0xFF` legt alle Pins als Eingänge fest; `0x00` legt alle Pins als Ausgänge fest.

---

## API-Referenz

### CH422G-API

#### `io_ch422g_configure()`

```c
esp_err_t io_ch422g_configure(const io_ch422g_config_t *config);
```

Initialisiert den CH422G. Führt zwei I²C-Schreibvorgänge durch:
1. `0x01` → Systemregister (`0x24`) — wählt den Push-Pull-Ausgabemodus.
2. `config->initial_output` → Ausgaberegister (`0x38`) — legt den anfänglichen Pin-Zustand fest.

Kann bedenkenlos mehrfach aufgerufen werden; spätere Aufrufe geben sofort `ESP_OK` zurück, ohne den CH422G neu zu initialisieren.

| Parameter | Beschreibung |
|---|---|
| `config` | Zeiger auf ein ausgefülltes `io_ch422g_config_t`. Darf nicht `NULL` sein. |

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_ARG`, wenn `config` `NULL` ist; ein I²C-Fehlercode, wenn die Busübertragung fehlschlägt.

---

#### `io_ch422g_write_output_pins()`

```c
esp_err_t io_ch422g_write_output_pins(uint8_t pin_val);
```

Schreibt `pin_val` in das Ausgaberegister EXIO0–7 (I²C-Adresse `0x38`). Bit 0 entspricht EXIO0, Bit 7 entspricht EXIO7. Darf erst nach `io_ch422g_configure()` aufgerufen werden.

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_STATE` wenn nicht initialisiert; I²C-Fehler andernfalls.

---

#### `io_ch422g_deinit()`

```c
void io_ch422g_deinit(void);
```

Löscht das interne Initialisierungs-Flag. Schreibt nicht in die Hardware. Nach diesem Aufruf geben alle API-Funktionen, die die Initialisierung prüfen, `ESP_ERR_INVALID_STATE` zurück, bis `io_ch422g_configure()` erneut aufgerufen wird.

---

### TCA9554-API

#### `io_tca9554_configure()`

```c
esp_err_t io_tca9554_configure(const io_tca9554_config_t *config);
```

Initialisiert den TCA9554. Prüft der Reihe nach jede Adresse in `config->i2c_addr[]`; die erste Adresse, die das Schreiben eines Konfigurationsregisters mit einem ACK bestätigt, wird für alle weiteren Operationen verwendet. Anschließend wird `config->initial_output` in das Register des Ausgabeports geschrieben.

Kann mehrfach aufgerufen werden; weitere Aufrufe geben sofort `ESP_OK` zurück, ohne die Adressen erneut zu prüfen.

| Parameter | Beschreibung |
|---|---|
| `config` | Zeiger auf ein gefülltes `io_tca9554_config_t`. Darf nicht `NULL` sein. |

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_ARG` wenn `config` `NULL` ist; der letzte I²C-Fehlercode, wenn keine Adresse ein ACK gesendet hat.

---

#### `io_tca9554_set_configuration()`

```c
esp_err_t io_tca9554_set_configuration(uint8_t val);
```

Schreibt `val` in das Konfigurationsregister (`0x03`). Jedes Bit setzt die Richtung unabhängig fest: `1` = Eingang, `0` = Ausgang. Die initiale Richtung wird bereits von `io_tca9554_configure()` über `config->direction_mask` angewendet; diese Funktion nur aufrufen, wenn die Richtung zur Laufzeit geändert werden muss.

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_STATE` wenn nicht initialisiert; sonst ein I²C-Fehler.

---

#### `io_tca9554_write_output_pins()`

```c
esp_err_t io_tca9554_write_output_pins(uint8_t pin_val);
```

Schreibt `pin_val` in das Register des Ausgangsports (`0x01`). Betrifft nur Pins, die als Ausgänge konfiguriert sind; Pins, die als Eingänge konfiguriert sind, ignorieren diesen Wert.

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_STATE` wenn nicht initialisiert; sonst ein I²C-Fehler.

---

#### `io_tca9554_read_output_pins()`

```c
esp_err_t io_tca9554_read_output_pins(uint8_t *pin_val);
```

Liest den **Ausgabe-Latch-Register** (`0x01`) zurück — der zuletzt geschriebene Wert, nicht der tatsächliche Pin-Zustand. Nützlich für Read-Modify-Write-Sequenzen, ohne dass ein externer Shadow-Register erforderlich ist.

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_STATE` wenn nicht initialisiert oder wenn `pin_val` `NULL` ist; sonst I²C-Fehler.

---

#### `io_tca9554_read_input_pins()`

```c
esp_err_t io_tca9554_read_input_pins(uint8_t *pin_val);
```

Liest das **Eingangs-Port-Register** (`0x00`), das den tatsächlichen Logikpegel an jedem Pin unabhängig von der Richtungseinstellung widerspiegelt. Bei Pins, die als Ausgang konfiguriert sind, wird der angesteuerte Zustand zurückgelesen; bei Pins, die als Eingang konfiguriert sind, wird der externe Signalpegel gelesen.

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_STATE` wenn nicht initialisiert oder wenn `pin_val` `NULL` ist; sonst I²C-Fehler.

---

#### `io_tca9554_set_polarity_inversion()`

```c
esp_err_t io_tca9554_set_polarity_inversion(uint8_t val);
```

Schreibt `val` in das Register für die Polaritätsinversion (`0x02`). Pro Bit: `1` = der entsprechende Eingangs-Pin wird über `io_tca9554_read_input_pins()` invertiert gemeldet. Wirkt sich nicht auf Ausgangspins oder das Ausgaberegister aus.

**Rückgabe:** `ESP_OK` bei Erfolg; `ESP_ERR_INVALID_STATE` wenn nicht initialisiert; sonst ein I²C-Fehler.

---

#### `io_tca9554_deinit()`

```c
void io_tca9554_deinit(void);
```

Löscht die interne Adresse und das Initialisierungs-Flag. Schreibt nicht in die Hardware. Nach diesem Aufruf geben alle API-Funktionen `ESP_ERR_INVALID_STATE` zurück, bis `io_tca9554_configure()` erneut aufgerufen wird.

---

## Initialisierungsablauf

### CH422G-Initialisierung

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_ch422g.c
    participant I2C as ESP-IDF I²C-Treiber

    BSP->>Driver: io_ch422g_configure(&cfg)
    Driver->>Driver: _is_initialized prüfen → false
    Driver->>Driver: _i2c_port speichern
    Driver->>I2C: i2c_master_write_to_device(0x24, [0x01], 50 ms)
    note over I2C: Systemsregister: Ausgangsmodus Push-Pull
    I2C-->>Driver: ESP_OK
    Driver->>Driver: _is_initialized = true
    Driver->>Driver: io_ch422g_write_output_pins(cfg.initial_output)
    Driver->>I2C: i2c_master_write_to_device(0x38, [initial_output], 50 ms)
    note over I2C: Ausgangsregister: initialer Pin-Zustand
    I2C-->>Driver: ESP_OK
    Driver-->>BSP: ESP_OK
```

### Initialisierung von TCA9554 (mit Adresssondierung)

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_tca9554.c
    participant I2C as ESP-IDF I²C-Treiber

    BSP->>Driver: io_tca9554_configure(&cfg)
    Driver->>Driver: _is_initialized prüfen → false
    Driver->>Driver: config mit memcpy in statisches _config kopieren

    loop Für jede Kandidatenadresse, solange addr != 0
        Driver->>I2C: i2c_master_write_to_device(addr, [0x03, direction_mask], 50 ms)
        alt ACK empfangen (Gerät gefunden)
            I2C-->>Driver: ESP_OK
            Driver->>Driver: _i2c_addr speichern, Abfragen beenden
        else NACK (kein Gerät an dieser Adresse)
            I2C-->>Driver: I²C-Fehler
            Driver->>Driver: _i2c_addr zurücksetzen, nächste Adresse versuchen
        end
    end

    alt Keine Adresse hat geantwortet
        Driver-->>BSP: letzter I²C-Fehler
    else Gerät gefunden unter _i2c_addr
        Driver->>I2C: i2c_master_write_to_device(_i2c_addr, [0x01, initial_output], 50 ms)
        note over I2C: Ausgaberegister: anfänglicher Pin-Zustand
        I2C-->>Driver: ESP_OK
        Driver->>Driver: _is_initialized = true
        Driver-->>BSP: ESP_OK
    end
```

---

## I²C-Kommunikationsmodelle

Die beiden Treiber verwenden grundlegend unterschiedliche I²C-Transaktionsmuster, was den verschiedenen Chiparchitekturen entspricht:

```mermaid
graph LR
    subgraph CH422G_model["CH422G - Modell mit zwei festen Adressen"]
        direction TB
        ch_sys["Schreiben an Adresse 0x24\n→ nur mode_byte"]
        ch_out["Schreiben an Adresse 0x38\n→ nur output_byte"]
    end

    subgraph TCA9554_model["TCA9554 - Modell mit Register-Offset"]
        direction TB
        tca_wr["Schreiben an Adresse A\n→ reg_byte + data_byte"]
        tca_rd["Lesen von Adresse A\n→ reg_byte schreiben\n   data_byte lesen"]
    end
```

| Aspekt | CH422G | TCA9554 |
|---|---|---|
| Verwendete I²C-Adressen | Zwei (`0x24`, `0x38`) | Eine (aus der Kandidatenliste ermittelt) |
| Registerauswahl | In der Zieladresse kodiert | Erstes Byte jeder Transaktion |
| Lesefähigkeit | Keine | Eingangs-Port und Ausgangslatch |
| Richtungssteuerung | Fester Ausgang (nur Ausgang) | Pro Bit über das Konfigurationsregister |
| I²C-Transaktionstyp | Nur `write_to_device` | `write_to_device` + `write_read_device` |

---

## Datenfluss: Pin-Schreibvorgang zur Laufzeit

Nach der Initialisierung folgt ein Pin-Schreibvorgang aus der BSP-Schicht einem minimalen synchronen Pfad ohne Taskwechsel und ohne Warteschlangen:

```mermaid
flowchart LR
    BSP["BSP caller\ne.g. bsp_accessFs()"] -->|"io_ch422g_write_output_pins(val)"| CHK{"_is_initialized?"}
    CHK -->|Nein| ERR["return\nESP_ERR_INVALID_STATE"]
    CHK -->|Ja| I2C_TX["i2c_master_write_to_device()\n50 ms timeout"]
    I2C_TX --> PHY["Physical I²C bus\n(shared with touch, display)"]
    PHY --> IC["Expander-IC"]
    IC --> PIN["GPIO-Pin ändert seinen Zustand"]
```

Das Timeout von 50 ms ist absichtlich kurz. Ist der I²C-Bus blockiert oder das Gerät nicht vorhanden, gibt der Aufruf einen Fehler zurück, ohne die LVGL-Task anzuhalten.

---

## Board × Expander-Matrix

| Board | Expander | Über den Expander geführte Signale |
|---|---|---|
| `esp32s3_8048_touch_lcd_7` | CH422G | SD_CS (EXIO3 active-low), Touch Reset (EXIO2), LCD Reset (EXIO1), EXIO5 auf High gehalten |
| `esp32s3_hmi43v3` | TCA9554 | Aktivierung der Hintergrundbeleuchtung, Touch-Reset |

Nicht aufgeführte Boards verwalten alle erforderlichen Signale direkt über ESP32-GPIOs und binden diese Treiber nicht ein.

---

## Verwendungsmuster (BSP-Perspektive)

Der folgende Abschnitt zeigt die kanonische Reihenfolge für die Einbindung eines IO-Expanders in der `board_init.c` eines Boards:

```c
// 1. Initialize the shared I²C bus first (see bus_drivers module)
ret = bus_i2c_init(&i2c_bus_config);
if (ret != ESP_OK) { return ret; }

// 2. Configure the expander (CH422G example)
io_ch422g_config_t ch422g_cfg = {
    .i2c_port       = I2C_PORT_IDX,
    .i2c_clk_speed  = I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  // board-specific constant
};
ret = io_ch422g_configure(&ch422g_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("CH422G IO expander initialization failed: %d", ret);
    return ret;
}

// 3. Initialize display and touch drivers that depend on expander pins
ret = init_lvgl();
// ...
```

**Reihenfolgebedingung:** Der IO-Expander muss konfiguriert werden, bevor ein Treiber konfiguriert wird, der auf einen von ihm gesteuerten Pin angewiesen ist. Auf `esp32s3_hmi43v3` muss TCA9554 sowohl vor den Display- als auch vor den Touch-Controllern initialisiert werden, da beide von über den Expander gesteuerten Signalen abhängen (Hintergrundbeleuchtung, Touch-Reset).

---

## Design-Hinweise

### Warum statische Singletons?

Beide Treiber speichern den gesamten Zustand in statischen Variablen im Dateiumfang (`_is_initialized`, `_i2c_port`, `_config`, `_i2c_addr`). Bei einem ESP32 mit begrenztem Speicher und fragmentiertem Heap schließt die Vermeidung von `malloc()` in den Initialisierungspfaden der Treiber eine Klasse von Allokationsfehlern aus – auf Kosten der Flexibilität. Die Hardware selbst ist ein Singleton — pro Board gibt es höchstens einen CH422G und einen TCA9554. Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die allgemeinen Heap-Beschränkungen, die dieses Muster im gesamten Codebase begründen.

### Warum keine Interrupt-Unterstützung?

Der TCA9554 verfügt über einen `INT`-Ausgang, der auf Low geht, wenn sich ein Eingangs-Pin ändert; der CH422G hat überhaupt keinen Interrupt-Ausgang. Interrupt-gesteuerte Lesevorgänge sind derzeit nicht verdrahtet, weil:
- Die Boards, die diese Expander verwenden, die `INT`-Leitung nicht mit einem ESP32-GPIO verbinden.
- Die über die Expander geführten Signale (Hintergrundbeleuchtung, Reset, SD CS) entweder nur geschrieben oder nur so selten abgefragt werden, dass eine periodische Prüfung ausreicht.

Wenn in Zukunft eine interrupt-gesteuerte Eingangslesung hinzugefügt wird, ist `io_tca9554_read_input_pins()` bereits vorhanden und kann aus einer verzögerten Aufgabe aufgerufen werden, die durch einen GPIO-ISR ausgelöst wird — die I²C-Transaktion selbst darf nicht innerhalb des ISR laufen.

### I²C-Timeout und LVGL-Sicherheit

Das 50-ms-Timeout (`I2C_TIMEOUT_MS`) verhindert, dass der aufrufende Kontext unbegrenzt blockiert, wenn der Expander nicht antwortet. Da `board_init()` ausgeführt wird, bevor die LVGL-Aufgabe startet, und Laufzeitschreibvorgänge (z. B. `bsp_accessFs`) aus jedem Kontext ausgelöst werden können, ist ein begrenztes Timeout entscheidend. 50 ms liegen deutlich über der im Worst Case auftretenden I²C-Transaktionsdauer bei 100–400 kHz, sind aber kurz genug, um die Reaktionsfähigkeit der Benutzeroberfläche nicht zu beeinträchtigen, die erfordert, dass Flush-Callbacks innerhalb einer Frame-Periode (~16 ms bei 60 Hz) abgeschlossen werden.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [bsp.md](bsp.md) | BSP-Schicht, die die IO-Expander während `board_init()` instanziiert und konfiguriert |
| [bus_drivers.md](bus_drivers.md) | Stellt den gemeinsamen I²C-Bus (`bus_i2c`) bereit, von dem beide Expander-Treiber abhängen — muss vor jedem Expander-Aufruf initialisiert sein |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Touch-Treiber (FT5x06, GT911) nutzen denselben I²C-Bus und können von über den Expander gesteuerten Reset-Leitungen abhängen |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | I80-Display-Treiber benötigen möglicherweise über den Expander gesteuerte Reset-/Hintergrundbeleuchtungsleitungen vor der Initialisierung des Panels |
