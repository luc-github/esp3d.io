---
title: "Factory Touch Modul"
---

# Factory Touch Modul

Das Modul `factory_touch` stellt **minimale, abfragebasierte Touch-Eingabe** für die Factory-Anwendung bereit. Es bietet eine einzige einheitliche API (`touch_init` / `touch_read`), die kalibrierte Koordinaten in Bildschirmpixeln zurückgibt und alle Hardware-Unterschiede hinter einer board-spezifischen `.c`-Implementierung verbirgt. Es gibt keine FreeRTOS-Tasks, keine Interrupts und keine LVGL-Abhängigkeit — die Factory-App fragt Touch direkt aus ihrer Hauptschleife über [`factory_input_dispatch`](factory_input_dispatch.md) ab.

Dies ist bewusst getrennt vom BSP-Touch-Stack der Firmware des Haupt-Handbediengeräts (siehe [`bsp_touch_controllers`](bsp_touch_controllers.md)): Die Factory-App ist eine eigenständige ESP-IDF-Anwendung, die in ihre eigene OTA-Partition geflasht wird, und muss booten, auch wenn die Partition der Haupt-Firmware beschädigt oder nicht vorhanden ist.

---

## Architekturübersicht

```mermaid
graph TD
    FA["Factory Application\n(app_main)"]
    FID["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]
    FT["factory_touch\ntouch_init / touch_read"]

    subgraph "Board-spezifische Implementierungen"
        GT_SIMPLE["GT911 - direct\nesp32_3248s035c\nesp32s3_4827s043c"]
        GT_RESCALE["GT911 - rescaled\nesp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c"]
        XPT_BB["XPT2046 - bit-bang SPI\nesp32_2432s028r"]
        XPT_HW["XPT2046 - shared HW SPI\nesp32_3248s035r"]
    end

    subgraph "Shared hardware drivers (BSP)"
        GT911["touch_gt911\nhardware/common/drivers/touch_gt911"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
        SPIDRV["ESP-IDF spi_master"]
    end

    FA --> FID
    FID --> FT
    FT --> GT_SIMPLE
    FT --> GT_RESCALE
    FT --> XPT_BB
    FT --> XPT_HW

    GT_SIMPLE --> GT911
    GT_RESCALE --> GT911
    GT911 --> I2C
    XPT_HW --> SPIDRV
```

---

## Position des Moduls in der Factory-Anwendung

`factory_touch` ist eines mehrerer Hardware-Treiber-Submodule, aus denen [`factory_app`](factory_app.md) zusammengesetzt wird. Es wird ausschließlich von [`factory_input_dispatch`](factory_input_dispatch.md) verwendet, das Touch-Koordinaten auf die Trefferbereiche der Schaltflächen auf dem Bildschirm abbildet und Menüereignisse an [`factory_core`](factory_core.md) weiterleitet.

```mermaid
graph LR
    subgraph Fabrik-Anwendung
        FC["factory_core\n(Menü, Aktualisierungsaktionen,\nvisuelles Feedback, Snapshot)"]
        FID["factory_input_dispatch"]
        FT["factory_touch"]
        FB["factory_buttons"]
        FENC["factory_encoder"]
        FBUZ["factory_buzzer"]
        FLCD["factory_lcd_drivers"]
        FGFX["factory_graphics"]
        FSDCARD["factory_sdcard"]
    end

    FID --> FT
    FID --> FB
    FC --> FID
    FC --> FGFX
    FC --> FLCD
    FC --> FSDCARD
    FC --> FBUZ
```

---

## Öffentliche API

Jede Board-Variante stellt über ihr `touch.h` / `touch.c`-Paar eine identische C-Schnittstelle bereit.

### `touch_point_t`

```c
typedef struct {
    bool    pressed;   // true when a touch is actively detected
    int16_t x;         // screen X coordinate in pixels, or -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, or -1 if not pressed
} touch_point_t;
```

Alle Koordinaten sind bereits auf den endgültigen Bildschirm-Pixelraum abgebildet (Ursprung oben links, wachsend nach rechts und nach unten). Aufrufer benötigen keine weitere Skalierung.

### `touch_init(void)`

Initialisiert die Hardware des Touch-Controllers auf dem aktuellen Board. Muss einmalig während `app_main` aufgerufen werden, typischerweise nachdem der LCD-Treiber initialisiert wurde (obligatorisch auf Boards, auf denen der Touch den SPI-Bus des Displays teilt).

- Bei einem Fehler (z. B. I2C-Busfehler, Fehler bei der Registrierung des SPI-Geräts) kehrt die Funktion still zurück und setzt die interne Flag-Variable `s_initialized = false`. Nachfolgende `touch_read()`-Aufrufe geben `{ .pressed = false, .x = -1, .y = -1 }` zurück.
- Auf GT911-Boards initialisiert die Funktion zusätzlich den I2C-Bus über `bus_i2c_init()`.

### `touch_read(void) → touch_point_t`

Fragt den Touch-Controller ab und gibt den aktuellen Touch-Zustand zurück.

| Rückgabefeld | Nicht gedrückt | Gedrückt |
|---|---|---|
| `pressed` | `false` | `true` |
| `x` | `-1` | Pixelspalte [0, SCREEN_WIDTH − 1] |
| `y` | `-1` | Pixelzeile [0, SCREEN_HEIGHT − 1] |

Die Funktion ist **nicht blockierend** und **kann aus der Hauptschleife in beliebiger Geschwindigkeit aufgerufen werden**. Sie führt bei jedem Aufruf eine synchrone Hardware-Transaktion durch (kein Caching).

---

## Matrix von Board zu Implementierung

| Board | Controller | Bus | Koordinatenstrategie |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | Bit-manipuliertes SPI (dediziert) | Kalibrierung erfolgt in `touch.c` |
| `esp32_3248s035c` | GT911 | I2C | Treiberintern (x/y-Max automatisch erkannt, keine Skalierung nötig) |
| `esp32_3248s035r` | XPT2046 | Gemeinsames Hardware-SPI (mit ST7796) | Lineare Kalibrierung über `TOUCH_CALIBRATION_X/Y_MIN/MAX` + Druckschwelle |
| `esp32s3_4827s043c` | GT911 | I2C | Treiberintern (x/y-Max automatisch erkannt, keine Skalierung nötig) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Neu skaliert: `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s043c` | GT911 | I2C | Neu skaliert: `raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s050c` | GT911 | I2C | Neu skaliert: `raw * SCREEN_H / touch_gt911_get_y_max()` |

> **Weitere Boards** (`esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0`) folgen dem gleichen Muster und sind im Modulbaum unter [`factory_hardware_drivers`](factory_app.md) gruppiert.

---

## Implementierungsvarianten

### Variante A — GT911 / I2C, direkte Weitergabe

**Boards:** `esp32_3248s035c`, `esp32s3_4827s043c`

```mermaid
sequenceDiagram
    participant App as app_main
    participant TH as touch.c
    participant GT as touch_gt911 (gemeinsam)
    participant HW as GT911 IC (I2C)

    App->>TH: touch_init()
    TH->>GT: bus_i2c_init(port, sda, scl, freq)
    TH->>GT: touch_gt911_configure(&config)
    GT->>HW: I2C-Probe + Schreiben der Konfigurationsregister
    HW-->>GT: ACK
    GT-->>TH: ESP_OK

    loop Abfrage der Hauptschleife
        App->>TH: touch_read()
        TH->>GT: touch_gt911_read()
        GT->>HW: I2C-Lesen der Status- und Punktregister
        HW-->>GT: Rohwerte x, y, gedrückt
        GT-->>TH: touch_gt911_data_t
        TH-->>App: touch_point_t (x, y bereits in Bildschirmpixeln)
    end
```

Der GT911-Treiber wendet die Flags `swap_xy`, `invert_x` und `invert_y` intern an (aus `hw_config.h`). Die gemeldeten Koordinaten entsprechen der nativen Auflösung des Panels, daher ist keine Nachverarbeitung erforderlich.

Das `touch_gt911_config_t`, das zur Initialisierung verwendet wird:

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
    .x_max         = 0,  // auto-detected from device registers
    .y_max         = 0,  // auto-detected from device registers
};
```

---

### Variante B — GT911 / I2C, neu skalierte Koordinaten

**Boards:** `esp32s3_8048_touch_lcd_7`, `esp32s3_8048s043c`, `esp32s3_8048s050c`

Identische Initialisierung wie bei Variante A. Der Unterschied liegt in `touch_read()`:

```c
// GT911 config registers report ~468x253 for an 800x480 physical panel.
// Rescale to actual SCREEN_WIDTH / SCREEN_HEIGHT at read time.
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

```mermaid
flowchart TD
    A["touch_read() aufgerufen"] --> B{s_initialized?}
    B -- Nein --> C["return\n{pressed=false, x=-1, y=-1}"]
    B -- Ja --> D["touch_gt911_read()"]
    D --> E{is_pressed?}
    E -- Nein --> C
    E -- Ja --> F["pt.x = data.x * SCREEN_WIDTH / get_x_max()\npt.y = data.y * SCREEN_HEIGHT / get_y_max()"]
    F --> G["return {pressed=true, x, y}"]
```

> **Warum die Neuskalierung erforderlich ist:** Der GT911 speichert seine eigene maximale Auflösung in On-Chip-Konfigurationsregistern. Bei diesen Panels entspricht der programmierte Wert (~468 / ~253) nicht der physischen RGB-Panelauflösung (800 × 480). `touch_gt911_get_x_max()` / `get_y_max()` lesen zurück, was der IC tatsächlich meldet, daher ist die Neuskalierung unabhängig vom Konfigurationswert immer genau.

---

### Variante C — XPT2046 / Gemeinsames Hardware-SPI

**Board:** `esp32_3248s035r`

Der XPT2046 wird als zweites SPI-Gerät auf demselben `TFT_HOST`-Bus hinzugefügt, den das ST7796-LCD verwendet. `touch_init()` muss daher **nach** `st7796_init()` aufgerufen werden, da dieser den Bus bereits konfiguriert hat.

```mermaid
sequenceDiagram
    participant App as app_main
    participant ST as st7796_init() [wird zuerst aufgerufen]
    participant TH as touch.c
    participant SPI as ESP-IDF spi_master
    participant HW as XPT2046 IC

    App->>ST: st7796_init() - konfiguriert den TFT_HOST-Bus
    App->>TH: touch_init()
    TH->>SPI: spi_bus_add_device(TFT_HOST, &dev_cfg, &s_spi_dev)
    SPI-->>TH: s_spi_dev-Handle

    loop Abfrage der Hauptschleife
        App->>TH: touch_read()
        TH->>SPI: read_reg12(CMD_Z1_READ)
        TH->>SPI: read_reg12(CMD_Z2_READ)
        TH->>TH: z = z1 + 4095 - z2
        alt z < TOUCH_PRESSURE_THRESHOLD
            TH-->>App: {pressed=false, x=-1, y=-1}
        else berührt
            TH->>SPI: read_reg12(CMD_X_READ)
            TH->>SPI: read_reg12(CMD_Y_READ)
            TH->>TH: swap_xy / mirror_x / mirror_y-Flags anwenden
            TH->>TH: calibrate(raw, cal_min, cal_max, screen_range)
            TH-->>App: {pressed=true, x, y}
        end
    end
```

#### XPT2046 Rohleseprotokoll (`read_reg12`)

Jede SPI-Transaktion ist ein Vollduplex-Austausch mit 3 Bytes. Das 12-Bit-ADC-Ergebnis belegt die oberen Bits der 16-Bit-Antwort:

```
TX: [ CMD ][ 0x00 ][ 0x00 ]
RX: [ --- ][ MSB  ][ LSB  ]
result = (MSB << 8 | LSB) >> 3   // 12-bit ADC value [0..4095]
```

Verwendete XPT2046-Befehlsbytes:

| Konstante | Wert | Misst |
|---|---|---|
| `CMD_X_READ` | `0xD0` | X-Position |
| `CMD_Y_READ` | `0x90` | Y-Position |
| `CMD_Z1_READ` | `0xB0` | Druck Z1 |
| `CMD_Z2_READ` | `0xC0` | Druck Z2 |

#### Druckererkennung

```c
int16_t z = z1 + 4095 - z2;
if (z < TOUCH_PRESSURE_THRESHOLD) { return; }  // TOUCH_PRESSURE_THRESHOLD = 300
```

Dies ist nicht die Impedanzformel aus dem Datenblatt des XPT2046, aber sie ist in der Praxis zuverlässig bei der Unterscheidung zwischen einem echten Druck und Rauschen des Panels.

#### Lineare Kalibrierung (`calibrate`)

```c
static int16_t calibrate(int16_t raw, int16_t cal_min, int16_t cal_max, int16_t range)
{
    int32_t clamped = (raw > cal_min) ? (raw - cal_min) : 0;
    return (int16_t)(clamped * range / (cal_max - cal_min));
}
```

`TOUCH_CALIBRATION_X_MIN`, `TOUCH_CALIBRATION_X_MAX`, `TOUCH_CALIBRATION_Y_MIN`, `TOUCH_CALIBRATION_Y_MAX` sind in der `hw_config.h` jedes Boards definiert.

#### Reihenfolge der Achsentransformation

Wird nach dem Lesen der Rohwerte und vor der Kalibrierung angewendet:

```
1. TOUCH_SWAP_XY_FLAG  → swap raw_x ↔ raw_y
2. TOUCH_MIRROR_X_FLAG → raw_x = 4095 - raw_x
3. TOUCH_MIRROR_Y_FLAG → raw_y = 4095 - raw_y
4. calibrate() to pixel coordinates
```

---

### Variante D — XPT2046 / Bit-Banged SPI

**Board:** `esp32_2432s028r`

Verwendet einen dedizierten GPIO-Bit-Banged-SPI-Bus (unabhängig vom Display-Bus). Die Pin-Zuweisungen und die Kalibrierungskonstanten befinden sich in `hw_config.h`. Die Struktur entspricht der Variante C, ohne den Schritt `spi_bus_add_device`. Siehe die gemeinsame Treiberreferenz unter [`bsp_touch_controllers`](bsp_touch_controllers.md) → `touch_xpt2046`.

---

## Datenfluss: Vom Touch zum Factory-Menü

```mermaid
flowchart LR
    HW["Touch-IC\n(GT911 / XPT2046)"] -->|I2C- oder SPI-Abfrage| TR["touch_read()\ntouch_point_t"]
    TR -->|gedrückt + x,y| THT["touch_hint_hit_test()\nfactory_input_dispatch"]
    THT -->|getroffener Button-Index| DB["dispatch_button()\nfactory_input_dispatch"]
    DB -->|MENU_UP / MENU_DOWN\n/ SELECT| MS["menu_move() / menu_select()\nfactory_menu_system"]
    MS --> EA["execute_selected_action()\nfactory_update_actions"]
```

`touch_hint_hit_test()` vergleicht die Koordinate `(x, y)` mit den rechteckigen Schaltflächenhinweisen, die von [`factory_graphics`](factory_graphics.md) (`draw_button_hint_at`) auf dem Bildschirm gezeichnet werden. Wird ein Treffer gefunden, löst `dispatch_button()` denselben Code-Pfad aus wie ein physisches Drücken einer Taste über [`factory_buttons`](factory_buttons.md).

---

## Initialisierungs-Guard-Muster

Alle Implementierungen verwenden dasselbe Guard-Idiom, um `touch_read()` sicher zu machen, bevor `touch_init()` erfolgreich abgeschlossen ist:

```c
static bool s_initialized = false;

void touch_init(void) {
    // ... hardware setup ...
    if (error) { return; }   // s_initialized stays false
    s_initialized = true;
}

touch_point_t touch_read(void) {
    touch_point_t pt = { .pressed = false, .x = -1, .y = -1 };
    if (!s_initialized) {
        return pt;
    }
    // ... hardware poll ...
}
```

Das bedeutet, dass das Werksmenü auch dann weiterhin über die physischen Tasten bedient werden kann, wenn der Touch-Controller nicht initialisiert werden kann.

---

## Abhängigkeiten

| Abhängigkeit | Typ | Verwendet von Varianten |
|---|---|---|
| `touch_gt911` (`hardware/common/drivers/touch_gt911`) | Gemeinsamer BSP-Treiber | A, B |
| `bus_i2c` (`hardware/common/drivers/bus_i2c`) | Gemeinsamer BSP-Treiber | A, B |
| `ESP-IDF spi_master` | ESP-IDF-Komponente | C, D |
| `hw_config.h` | Boardlokaler Header (Pin-/Kalibrierungskonstanten) | Alle |
| `factory_log.h` | Makro für die Werks-Protokollierung | Alle |

Die vollständige API des gemeinsamen Treibers finden Sie in [`bsp_touch_controllers`](bsp_touch_controllers.md) und [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Dateistruktur

```
boards/
├── esp32_2432s028r/Factory/main/
│   └── touch.h                     # touch_point_t; XPT2046 bit-banged SPI
├── esp32_3248s035c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32_3248s035r/Factory/main/
│   ├── touch.h                     # touch_point_t; XPT2046 shared HW SPI
│   └── touch.c                     # Variant C — XPT2046 shared SPI + calibration
├── esp32s3_4827s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32s3_8048_touch_lcd_7/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
├── esp32s3_8048s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
└── esp32s3_8048s050c/Factory/main/
    ├── touch.h                     # touch_point_t; GT911 I2C
    └── touch.c                     # Variant B — GT911 rescaled
```

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`factory_app`](factory_app.md) | Elternmodul — vereint alle Hardware-Submodule des Factory-Bereichs |
| [`factory_input_dispatch`](factory_input_dispatch.md) | Konsument — ruft `touch_read()` auf und bildet Koordinaten auf Menüereignisse ab |
| [`factory_buttons`](factory_buttons.md) | Geschwister-Eingangsquelle — physische GPIO-Tasten, derselbe Dispatch-Pfad |
| [`factory_encoder`](factory_encoder.md) | Geschwister-Eingangsquelle — Drehgeber zur Menünavigation |
| [`factory_lcd_drivers`](factory_lcd_drivers.md) | Muss zuerst initialisiert werden auf Boards mit gemeinsamem SPI (`esp32_3248s035r`) |
| [`factory_graphics`](factory_graphics.md) | Zeichnet Hinweiszonen für Tasten, deren Koordinaten `touch_hint_hit_test()` prüft |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Stellt die gemeinsamen Hardware-Treiber `touch_gt911` und `touch_xpt2046` bereit |
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Stellt `bus_i2c_init()` bereit, das von GT911-Varianten verwendet wird |
