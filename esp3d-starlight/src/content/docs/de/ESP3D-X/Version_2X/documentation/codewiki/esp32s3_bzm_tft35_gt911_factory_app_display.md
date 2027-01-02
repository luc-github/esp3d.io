---
title: "esp32s3_bzm_tft35_gt911_factory_app_display"
---

# esp32s3_bzm_tft35_gt911_factory_app_display

Anzeigesubsystem für die Factory-Wiederherstellungsanwendung auf dem Board **ESP32-S3 BZM TFT 3.5"** (Variante mit kapazitivem GT911-Touch). Es stellt einen zweischichtigen Stack bereit — eine Zeichen-API (`gfx.c`), die auf einem minimalen eigenständigen ST7796-SPI-Treiber (`st7796.c`) sitzt —, den die Factory-Anwendung verwendet, um ihr interaktives Menü-UI, Fortschrittsanzeigen und Diagnosebildschirme darzustellen. Ein optionales Snapshot-Subsystem (wird einkompiliert, wenn `ENABLE_SNAPSHOT` definiert ist) leitet jeden gerenderten Frame in eine Rohdatei auf der SD-Karte weiter, damit das Tool `snap2png.py` eine PNG-Audit-Spur erstellen kann.

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Beschreibung der Komponenten](#komponentenbeschreibungen)
   - [gfx.c — Grafik-Abstraktionsschicht](#gfxc--grafik-abstraktionsschicht)
   - [st7796.c — ST7796-SPI-Display-Treiber](#st7796c--st7796-spi-anzeigetreiber)
3. [API-Referenz](#api-referenz)
   - [Zeichen-API (gfx.h)](#drawing-api-gfxh)
   - [Treiber-API (st7796.h)](#treiber-api-st7796h)
4. [Datenfluss](#datenfluss)
   - [Normaler Render-Pfad](#normaler-render-pfad)
   - [Snapshot-Aufzeichnungspfad](#snapshot-aufnahme-pfad)
5. [Snapshot-Dateiformat](#format-der-snapshot-datei)
6. [Initialisierungssequenz von ST7796](#initialisierungssequenz-des-st7796)
7. [Speicherdesign](#speicherdesign)
8. [Hardware-Konfiguration](#hardware-konfiguration)
9. [Farbcodierung und Byte-Reihenfolge](#farbcodierung-und-byte-reihenfolge)
10. [Modulbeziehungen](#modulbeziehungen)

---

## Architekturübersicht

Das Modul ist ein in sich geschlossener Display-Stack, der vom LVGL-basierten Benutzeroberflächensystem der Haupt-Firmware isoliert ist. Er arbeitet vollständig im Kontext des einzelnen Tasks der Factory-Anwendung — kein LVGL, keine DMA-Callbacks, keine FreeRTOS-Warteschlangen. Alle SPI-Übertragungen verwenden synchrones Polling (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Factory-Anwendung (esp32s3_bzm_tft35_gt911_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        GFX["gfx.c\nGraphics-Abstraktionsschicht\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Snapshot-Subsystem\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ST77["st7796.c\nST7796-SPI-Treiber\n───────────────────────\nst7796_init / st7796_flush\nst7796_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI-Master\n(Polling-Modus, SPI3_HOST)"]
        TFT["ST7796-TFT\n320×480 RGB565\n(Hochformat-Modus)"]
        SD["SD-Karte\n(Snapshot-Dateien)"]
        FONT["font11x21\n11×21-Bitmap-Schriftart"]
    end

    MAIN -->|"gfx_*-Aufrufe"| GFX
    GFX -->|"gfx_flush() Wrapper"| ST77
    GFX -.->|"snap_write()\n[bei Aufnahme]"| SNAP
    SNAP -.->|"fwrite()"| SD
    GFX --> FONT
    ST77 -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Zuständigkeiten der Schichten

| Schicht | Datei | Aufgabe |
|-------|------|------|
| **Drawing-API** | `gfx.c` | Primitive auf Pixelebene; Verwaltung des Byte-Swap; Snapshot-Tee |
| **Hardware-Treiber** | `st7796.c` | SPI-Bus-Initialisierung; ST7796-Registersequenzen; chunkweiser DMA-Transfer |
| **Schriftartdaten** | `font11x21.h` | Eingebettete 11×21-Bitmap-Schriftart, aufgerufen über `font11x21_get_glyph()` |
| **Pin-Konfiguration** | `hw_config.h` | `TFT_*`-GPIO/SPI-Makros; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Komponentenbeschreibungen

### gfx.c — Grafik-Abstraktionsschicht

`gfx.c` stellt das vollständige Zeichen-Vokabular bereit, das vom UI-Renderer der Factory-Anwendung verwendet wird. Die Design-Prioritäten sind:

- **Keine dynamische Speicherallokierung** im heißen Zeichenpfad — ein `static uint16_t line_buf[SCREEN_WIDTH]` (640 Bytes im Hochformat) wird für alle Linien-, Füll- und Löschoperationen wiederverwendet.
- **Einheitlicher Byte-Swap** — jeder Farbwert wird genau einmal vom Host-Endianness in SPI-Big-Endian (das Drahtformat des ST7796) geswappt, bevor er in `line_buf` oder `char_buf` geschrieben wird.
- **Transparenter Snapshot-Tee** — der einzige interne `gfx_flush()`-Wrapper ruft sowohl `st7796_flush()` als auch (bei aktiver Aufnahme) `snap_write()` auf, sodass keine Zeichen-Aufrufstelle das Snapshotting kennen muss.

`gfx_init()` ist absichtlich leer. Der ST7796-Treiber muss vor jedem Zeichenaufruf separat über `st7796_init()` initialisiert werden.

#### Snapshot-Subsystem (`ENABLE_SNAPSHOT`)

Wenn `ENABLE_SNAPSHOT` zur Compile-Zeit definiert ist, erhält `gfx.c` einen dateibasierten Framebuffer-Tee:

- `gfx_snapshot_begin(filepath)` öffnet eine Datei, schreibt einen 8 Byte langen Header (Breite + Höhe als `uint32_t` LE) und füllt den Pixelbereich vorab mit Nullen (schwarz). Anschließend wird vom Aufrufer ein **vollständiges Neuzeichnen des Bildschirms** erwartet, um die Datei zu füllen.
- Jeder folgende `gfx_flush()`-Aufruf schreibt seine Pixeldaten über `snap_write()` in die offene Datei, wobei die Bytes von SPI-Big-Endian zurück in natives RGB565 geswappt werden.
- `gfx_snapshot_end()` schließt die Datei.
- `snap_write()` verwendet `fseek`, um jede Zeile am richtigen Datei-Offset zu positionieren (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), sodass Aktualisierungen von Teilbereichen in der richtigen Zeile landen, ohne einen vollständigen Scratch-Buffer zu benötigen.

Die rohe Snapshot-Datei wird offline vom [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md)-Skript `snap2png.py` verarbeitet, das die Abmessungen aus dem Header liest und den RGB565-Pixelstrom in ein Standard-PNG konvertiert.

---

### st7796.c — ST7796-SPI-Anzeigetreiber

`st7796.c` ist ein minimaler SPI-Treiber nur für die Factory-Anwendung für den ST7796-TFT-Controller. Er verwendet **nicht** den gemeinsamen Hardware-Treiber aus [`display_spi_drivers`](display_spi_drivers.md) (`hardware/common/drivers/disp_st7796/`); stattdessen stellt er eine schlanke, eigenständige Implementierung bereit, die zur Factory-Umgebung passt (kein LVGL, keine `esp_lcd`-Panel-API-Abstraktion, keine ESP3D-X-Log-Abhängigkeit).

**Wichtige Design-Entscheidungen:**

- Verwendet `spi_device_polling_transmit` — synchron, ohne Abhängigkeiten von DMA-Callbacks, vorhersagbare Latenz in einem Single-Task-Kontext ohne RTOS-Empfindlichkeit.
- Ruft `spi_bus_free()` vor `spi_bus_initialize()` auf, um den Fall abzudecken, in dem die SPI3-Peripherie nach dem Software-Reset der Haupt-Firmware in die Factory-Partition ihren Zustand behält.
- Pixeldaten werden in **Chunks zu 4096 Bytes** gesendet, um innerhalb der Grenzen der SPI-DMA-Transfergröße zu bleiben.
- Die Hintergrundbeleuchtung bleibt während `st7796_init()` ausgeschaltet (`gpio_set_level(TFT_LED, 0)`), damit der Benutzer keine teilweisen Initialisierungsframes sieht; der Aufrufer aktiviert sie danach mit `st7796_backlight(true)`.
- Die Gamma-Tuning-Bytes (Befehle `0xE0`/`0xE1`) spiegeln die Werte des Produktiv-ST7796-Treibers in `hardware/common/drivers/disp_st7796/st7796.c` wider und sorgen so für visuelle Konsistenz zwischen der Factory-Anwendung und der Haupt-Firmware.
- Der DC-GPIO (Data/Command) wird direkt von `lcd_cmd()` (DC=0) und `lcd_data()` (DC=1) vor jeder SPI-Transaktion angesteuert.

---

## API-Referenz

### Drawing-API (gfx.h)

Alle Koordinaten sind Pixel relativ zur oberen linken Ecke `(0, 0)`. Alle Funktionen beschneiden stillschweigend auf die Bildschirmgrenzen — kein Aufruf führt zu einem SPI-Transfer außerhalb des Bereichs. Farben werden in nativem Host-Endianness-RGB565 angegeben; der interne `gfx_flush()`-Wrapper übernimmt den SPI-Byte-Swap transparent.

**Hilfsfunktionen für Farben:**

```c
/* Compose an RGB565 value from 8-bit R, G, B components */
#define GFX_RGB565(r, g, b)  ((uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)))

/* Predefined constants */
#define COLOR_BLACK     0x0000
#define COLOR_WHITE     0xFFFF
#define COLOR_RED       GFX_RGB565(255,   0,   0)
#define COLOR_GREEN     GFX_RGB565(  0, 255,   0)
#define COLOR_BLUE      GFX_RGB565(  0,   0, 255)
#define COLOR_YELLOW    GFX_RGB565(255, 255,   0)
#define COLOR_CYAN      GFX_RGB565(  0, 255, 255)
#define COLOR_GRAY      GFX_RGB565(128, 128, 128)
#define COLOR_DARKGRAY  GFX_RGB565( 64,  64,  64)
```

**Funktionsreferenz:**

| Funktion | Signatur | Beschreibung |
|----------|----------|--------------|
| `gfx_init` | `void gfx_init(void)` | Platzhalter; derzeit ein No-op. `st7796_init()` separat vor dem Zeichnen aufrufen. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Füllt den gesamten Bildschirm mit einer einfarbigen RGB565-Farbe. Sendet pro Zeile einen zeilenbreiten Flush (480 Aufrufe im Hochformat). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Rendert ein einzelnes Zeichen 11×21 bei `(x, y)` mit Vorder- und Hintergrundfarbe. Nicht druckbare Zeichen werden durch `?` ersetzt. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Rendert einen nullterminierten String von links nach rechts. Hält an, wenn das nächste Zeichen `SCREEN_WIDTH` überschreiten würde. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Zeichnet eine horizontale Linie der Breite `w`, beginnend bei `(x, y)`. Einzelner `gfx_flush()`-Aufruf. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Zeichnet eine vertikale Linie der Höhe `h`, beginnend bei `(x, y)`. Sendet **einen Pixel pro Flush-Aufruf** — sehr hohe Linien in performancekritischen Pfaden vermeiden. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Zeichnet einen hohlen Rechteckrahmen mit 2 hlines + 2 vlines. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Zeichnet ein gefülltes Rechteck, pro Zeile ein zeilenbreiter Flush. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Erfordert `ENABLE_SNAPSHOT`)* Öffnet eine Rohdatendatei für die Aufnahme. Gibt `false` zurück, wenn bereits aufgenommen wird oder die Datei nicht erstellt werden kann. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Erfordert `ENABLE_SNAPSHOT`)* Schließt die Aufnahmedatei. Gibt `false` zurück, wenn derzeit keine Aufnahme läuft. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Erfordert `ENABLE_SNAPSHOT`)* Gibt `true` zurück, wenn derzeit eine Snapshot-Datei offen ist. |

### Treiber-API (st7796.h)

| Funktion | Signatur | Beschreibung |
|----------|----------|--------------|
| `st7796_init` | `esp_err_t st7796_init(void)` | Konfiguriert die GPIO-Pins, initialisiert SPI-Bus und Gerät auf SPI3_HOST und führt die Startsequenz des ST7796 aus. Gibt bei Erfolg `ESP_OK` zurück. |
| `st7796_backlight` | `void st7796_backlight(bool on)` | Aktiviert (`true`) oder deaktiviert (`false`) den GPIO der TFT-Beleuchtung (GPIO 48). |
| `st7796_flush` | `void st7796_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Setzt das Adressfenster CASET/RASET und überträgt `len` RGB565-Pixel in DMA-Chunks von 4096 Bytes. Die Daten müssen bereits in der SPI-Byte-Reihenfolge Big-Endian vorliegen. |

Die statischen Funktionen `lcd_cmd()`, `lcd_data()` und `lcd_data_byte()` sind intern in `st7796.c` und nicht Teil der öffentlichen Schnittstelle.

---

## Datenfluss

### Normaler Render-Pfad

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant S as ESP-IDF SPI
    participant D as ST7796 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop für jede Zeile
        G->>G: Farbbytes in line_buf[w] vertauschen
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>ST: st7796_flush(x0, y0, x1, y1, data, len)
        ST->>S: lcd_cmd(0x2A) - CASET (Spaltenadresse)
        ST->>S: lcd_data(col_data, 4)
        ST->>S: lcd_cmd(0x2B) - RASET (Zeilenadresse)
        ST->>S: lcd_data(row_data, 4)
        ST->>S: lcd_cmd(0x2C) - RAMWR (Speicher schreiben)
        loop Chunks von 4096 Bytes
            ST->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Snapshot-Aufnahme-Pfad

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant SD as SD-Karten-Datei

    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>SD: fopen() → 8-Byte-Header schreiben (Breite=320, Höhe=480 LE) → 307.200 Nullbytes vorab füllen
    G-->>M: true

    note over M: Das vollständige Neuzeichnen des Bildschirms beginnt

    loop bei jedem Zeichenaufruf
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>ST: st7796_flush(…) - Anzeige aktualisiert
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek zum Zeilenoffset → Bytes zurückswappt → fwrite Pixel
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: Rohdatei bereit für snap2png.py
```

---

## Format der Snapshot-Datei

Die Roh-Snapshot-Datei, die von `gfx_snapshot_begin` / `gfx_snapshot_end` erzeugt wird, hat das folgende Binärlayout:

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (320 in default portrait mode)
4        4        uint32 LE     Screen height (480 in default portrait mode)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Gesamtgröße der Datei** (320×480 im Hochformat): `8 + 320 × 480 × 2 = 307,208 bytes`

Die Funktion `snap_write()` macht den SPI-Big-Endian-Byte-Swap, den die Zeichenfunktionen in `gfx.c` anwenden, vor dem Schreiben in die Datei rückgängig, sodass die gespeicherten Werte native-endian RGB565 sind, wie sie von Standard-Bildwerkzeugen verwendet werden:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

Das Skript `snap2png.py` aus [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) liest dieses Format und erzeugt eine Standard-PNG-Datei.

---

## Initialisierungssequenz des ST7796

`st7796_init()` konfiguriert GPIO und SPI, bevor die Start-Registersequenz des ST7796 ausgeführt wird:

```mermaid
flowchart TD
    A["GPIO-Konfiguration\nDC(40) + LED(48) + RST(45) als OUTPUT\nHintergrundbeleuchtung während der Initialisierung AUS"] --> B
    B["spi_bus_free(SPI3_HOST)\nVeralteten SPI-Zustand aus vorheriger Firmware löschen"] --> C
    C["spi_bus_initialize(SPI3_HOST, DMA_AUTO)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\ngeschwindigkeit = 20 MHz, CS = GPIO 41"] --> E
    E["RST low 10 ms → RST high\n⏱ Verzögerung 120 ms"] --> F
    F["CMD 0x11 - Sleep Out\n⏱ Verzögerung 120 ms"] --> G
    G["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMADCTL - legt die Ausrichtung fest (Standard: 0x48 Hochformat)"] --> H
    H["CMD 0x3A + 0x55\nPixelformat = 16-Bit RGB565"] --> I
    I["CMD 0xF0 + 0xC3\nErweiterten Befehlssatz 2 entsperren"] --> J
    J["CMD 0xE0 - Positives Gamma (14 Bytes)"] --> K
    K["CMD 0xE1 - Negatives Gamma (14 Bytes)"] --> L
    L["CMD 0xF0 + 0x3C\nErweiterten Befehlssatz 2 sperren"] --> M
    M["CMD 0x29 - Anzeige EIN\n⏱ Verzögerung 50 ms"] --> N
    N["Init abgeschlossen\nAufrufer ruft st7796_backlight(true) auf"]
```

**Zuordnung der Rotation (`SCREEN_ROTATION` → MADCTL-Byte):**

| `SCREEN_ROTATION` | MADCTL | Logische Größe | Ausrichtung |
|:-----------------:|--------|:------------:|-------------|
| `0` | `0x28` | 480 × 320 | Querformat |
| `1` (**Standard**) | `0x48` | **320 × 480** | **Hochformat** |
| `2` | `0xE8` | 480 × 320 | Querformat invertiert |
| `3` | `0x88` | 320 × 480 | Hochformat invertiert |

> ⚠️ Der Standard im Hochformat (`SCREEN_ROTATION = 1`) entspricht der Ausrichtung des UI-Ressourcensatzes `res_480_320`, den die Haupt-Firmware verwendet. Er wurde aus hardwarebestätigten Werten für dieselbe GT911+ST7796-Kombination auf `esp32_3248s035c` abgeleitet und wurde **noch nicht unabhängig auf der Hardware dieses bestimmten Boards bestätigt**.

---

## Speicherdesign

Dieses Modul ist für den Betrieb innerhalb des begrenzten DRAM-Budgets der Fabrikationsanwendung ausgelegt (kein WiFi-Stack, kein Bluetooth).

```mermaid
graph LR
    subgraph Static_BSS["Statisch / BSS - keine Heap-Kosten"]
        LB["line_buf[SCREEN_WIDTH]\n320 × 2 = 640 Bytes\nWird in ALLEN Zeichenaufrufen wiederverwendet"]
        SF["s_snap_file  FILE*\nnur bei ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - bei jedem Aufruf zugewiesen, bei der Rückkehr freigegeben"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n11 × 21 × 2 = 462 Bytes\nnur bei gfx_draw_char"]
        TX["spi_transaction_t  ~32 Bytes\ninnere Schleife von st7796_flush"]
    end
```

**Zentrale Einschränkungen werden eingehalten:**

- Kein `malloc()` / `new` in irgendeinem Zeichenpfad.
- `char_buf` (462 Bytes) ist die größte Stack-Zuweisung pro Aufruf; sie liegt innerhalb des 512-Byte-Grenzwerts, der im [Leitfaden zu den Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) des Projekts definiert ist.
- `line_buf` ist ein statisches Element auf Modulebene — derselbe Puffer wird für jede Zeile jeder Füll- oder Löschoperation wiederverwendet, wodurch sowohl Zuweisungsaufwand als auch Fragmentierungsrisiko entfallen.
- `snap_write()` verwendet `fseek`/`fwrite` in einer engen Pixel-Schleife ohne zwischengeschalteten Heap-Puffer; das interne Puffern der SD-Karte übernimmt die I/O-Effizienz.

---

## Hardware-Konfiguration

Alle Pin-Zuweisungen und die Displaygeometrie werden bereits zur Compile-Zeit aus `hw_config.h` aufgelöst. Die Werksanwendung unterstützt keine Rekonfiguration zur Laufzeit.

### ST7796 SPI-Display (SPI3_HOST)

| Makro | GPIO | Zweck |
|-------|------|---------|
| `TFT_HOST` | `SPI3_HOST` | SPI-Peripheriegerät |
| `TFT_CS` | 41 | Chip Select (aktiv low) |
| `TFT_DC` | 40 | Daten-/Kommando-Auswahl (low = Kommando, high = Daten) |
| `TFT_MOSI` | 38 | SPI-Datenausgabe zum Display |
| `TFT_CLK` | 39 | SPI-Takt |
| `TFT_MISO` | NC | Nicht angeschlossen — das Panel ist nur schreibend |
| `TFT_RST` | 45 | Hardware-Reset (auch geteilt mit GT911-Touch-RST) |
| `TFT_LED` | 48 | Hintergrundbeleuchtung aktivieren (aktiv high) |
| `TFT_SPI_FREQ_HZ` | — | 20 MHz (konservativ; 40 MHz ist das Ziel der Haupt-Firmware) |

### Bildschirmabmessungen

| Makro | Hochformat (Standard) | Querformat |
|-------|--------------------|-----------|
| `SCREEN_WIDTH` | 320 | 480 |
| `SCREEN_HEIGHT` | 480 | 320 |
| `SCREEN_ROTATION` | 1 | 0 oder 2 |

### Touch-Controller (GT911, I2C) — zur Einordnung

Der GT911-Touch-Controller teilt sich die Leitung `TFT_RST` (GPIO 45). Da `st7796_init()` RST bereits von low nach high schaltet, um das ST7796-Panel zurückzusetzen, ist kein separater Hardware-Reset des GT911 erforderlich. Touch wird von [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) behandelt und ist nicht Teil dieses Display-Moduls.

### Nicht bestückte Peripheriegeräte

Tasten (`BUTTON_1/2/3_PIN`), Summer (`BUZZER_PIN`) und Encoder (`ENCODER_A/B_PIN`) sind alle `GPIO_NUM_NC` — dieses Board ist nur mit Touch ausgestattet.

---

## Farbcodierung und Byte-Reihenfolge

Es ist wichtig, die Byte-Swap-Pipeline zu verstehen, wenn Rendercode gelesen oder geändert wird:

```mermaid
flowchart LR
    APP["Anwendungsfarbe\nRGB565 mit Big-Endian-Byteordnung\nz. B. COLOR_RED = 0xF800"]
    -->|"swapped = (color >> 8) | (color << 8)\napplied once per color, before line_buf fill"| LBUF
    LBUF["line_buf[]\nRGB565 mit Big-Endian-Byteordnung\n(ST7796-Busformat)"]
    -->|"st7796_flush():\nspi_device_polling_transmit"| PANEL
    PANEL["ST7796-TFT\nempfängt RGB565 mit Big-Endian-Byteordnung\nvon SPI MOSI"]

    LBUF -->|"snap_write():\nnative = (sw >> 8) | (sw << 8)\nfwrite(&native, …)"| FILE
    FILE["SD-Karten-Datei\nRGB565 mit nativer Byteordnung\n(direkt mit Bildbearbeitungsprogrammen lesbar)"]
```

Das Byte-Swap in `gfx.c` wird einmal angewendet, bevor `line_buf` oder `char_buf` gefüllt wird. Da `line_buf` über mehrere Zeilenaufrufe hinweg wiederverwendet wird (z. B. ruft `gfx_fill_rect` `gfx_flush` H-mal mit demselben Puffer auf), erfolgt der Swap nur während der Pufferinitialisierung und nicht bei jedem Flush — dadurch wird der Double-Swap-Fehler vermieden, der entstehen würde, wenn der Treiber die Daten direkt noch einmal vertauschen würde. Anders als bei einigen RGB-parallel-Board-Treibern (z. B. `esp32s3_8048s043c`) überträgt `st7796_flush()` die Pixeldaten direkt an SPI, ohne zusätzliche Byte-Manipulation.

---

## Modulbeziehungen

```mermaid
graph LR
    Main["esp32s3_bzm_tft35_gt911_factory_app_main\n(main.c - menu, actions, snapshot trigger)"]
    Display["esp32s3_bzm_tft35_gt911_factory_app_display\ngfx.c + st7796.c"]
    Storage["esp32s3_bzm_tft35_gt911_factory_app_storage\nsdcard.c"]
    Input["esp32s3_bzm_tft35_gt911_factory_app_input\ntouch.c · buttons.c · encoder.c · buzzer.c"]
    Tools["esp32s3_bzm_tft35_gt911_factory_app_tools\nsnap2png.py · flash_all.py · …"]
    BSP["esp32s3_bzm_tft35_gt911_bsp\nboard_init.c (LVGL + esp_lcd runtime)"]
    SPIDrivers["display_spi_drivers\nhardware/common/drivers/disp_st7796/"]

    Main -->|"gfx_*-API"| Display
    Main -->|"sdcard_mount() before\nsnap file path is valid"| Storage
    Main --> Input
    Tools -.->|"snap2png.py consumes\n.raw files from SD"| Storage

    Display -.->|"Same physical panel,\ndifferent driver stack"| BSP
    BSP -.->|"Production runtime\nuses esp_lcd + LVGL"| SPIDrivers

    style Display fill:#f0f4ff,stroke:#3366cc,stroke-width:2px
```

| Modul | Beziehung |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) | **Konsument** — ruft alle `gfx_*`-Funktionen auf, um die Factory-Benutzeroberfläche zu rendern; steuert den Lebenszyklus der Snapshots (`gfx_snapshot_begin` → vollständiges Neuzeichnen → `gfx_snapshot_end`) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | **Peer** — bindet die SD-Karte ein (`/sdcard`), damit die Dateipfade der Snapshots (z. B. `/sdcard/snap000.raw`) gültig sind, bevor `gfx_snapshot_begin()` aufgerufen wird |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | **Peer** — verarbeitet den kapazitiven Touch des GT911, Tasten, Encoder und Summer; teilt den `TFT_RST`-GPIO (GPIO 45) mit dem Reset des ST7796-Displays |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | **Werkzeuge** — `snap2png.py` wandelt die von diesem Modul geschriebenen `.raw`-Snapshots in PNG-Dateien um |
| [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) | **Parallel** — das BSP steuert dasselbe physische ST7796-Panel in der Haupt-Firmware des Handbediengeräts mit dem `esp_lcd`-Framework + LVGL; dieses Factory-Modul stellt einen völlig unabhängigeren, einfacheren Treiber bereit |
| [`display_spi_drivers`](display_spi_drivers.md) | **Produktionsgegenstück** — `hardware/common/drivers/disp_st7796/st7796.c` ist der Produktionstreiber für ST7796, den das BSP verwendet; `st7796.c` in diesem Modul setzt dieselbe Initialisierungssequenz ohne die Abhängigkeitskette `esp_lcd`/ESP3D-X neu um |

### Vergleich mit anderen Factory-Display-Modulen

Die API von `gfx.c` ist in allen SPI-basierten Factory-Display-Modulen in diesem Repository identisch (gleiche Funktionsnamen, dieselbe `GFX_RGB565`-Makro, dieselben `COLOR_*`-Konstanten, dasselbe Snapshot-Protokoll). Nur die zugrunde liegende Hardware-Treiberdatei unterscheidet sich:

| Board-Modul | Display-IC | Schnittstelle | Treiberdatei |
|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** *(dieses)* | ST7796 | SPI3, 20 MHz | `st7796.c` |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| [`esp32_3248s035r`](esp32_3248s035r_factory.md) | ST7796 | SPI | `st7796.c` |
| [`esp32_3248s035c`](esp32_3248s035c_factory.md) | ST7796 | SPI | `st7796.c` (nur schreiben) |
| [`esp32s3_8048s043c`](esp32s3_8048s043c_factory.md) | ST7262 | RGB-parallel | `st7262.c` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c_factory.md) | ST7262 | RGB-parallel | `st7262.c` |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_display.md) | EK9716 | RGB-parallel | `ek9716.c` |

Die Größe der Schriftglyphen variiert je nach Board: Dieses Board verwendet eine **11×21**-Schrift (breiter als die 8×16-Schrift von `pibot_pendant_v1_0` und die 12×24-Schrift von `esp32s3_8048s070c`), abgestimmt auf die 320 Pixel betragende Breite im Hochformat.

---

## Wichtige Designentscheidungen

### Keine `esp_lcd`-Abhängigkeit

Die Factory-App muss minimal bleiben und frei vom Komponentenbaum der Haupt-Firmware sein. `st7796.c` verwendet nur den reinen ESP-IDF-SPI-Mastertreiber (`driver/spi_master.h`) und die Standard-GPIO-API — kein `esp_lcd`, kein `esp3d_log`, kein LVGL.

### Statischer Zeilenpuffer vermeidet Heap-Fragmentierung

`line_buf[SCREEN_WIDTH]` wird statisch im Modulbereich alloziert. Alle Fülloperationen (`gfx_clear`, `gfx_fill_rect`, `gfx_hline`) füllen den Puffer einmal vor und verwenden ihn über mehrere Zeilen-Flush-Aufrufe hinweg wieder. Dadurch wird eine Heap-Fragmentierung in einer begrenzten Umgebung verhindert und eine wiederholte Farb-/Swap-Berechnung vermieden.

### Polling-Übertragung statt interruptgesteuertem SPI

`spi_device_polling_transmit()` wird durchgängig verwendet. Die Factory-App ist single-threaded und profitiert nicht von SPI mit Warteschlange/async — Polling vermeidet FreeRTOS-Task-Overhead bei kurzen Übertragungen und macht die Übertragungssequenz vollständig vorhersagbar.

### Schutz vor erneuter Initialisierung des SPI-Busses

`spi_bus_free(SPI3_HOST)` wird unbedingt vor `spi_bus_initialize()` aufgerufen. Das behandelt den häufigen Fall, dass SPI3 nach einem Software-Reset in die Factory-Partition den Zustand des `disp_st7796`-Treibers der Haupt-Firmware behält.

### 4096-Byte-DMA-Chunks

`st7796_flush()` zerlegt große Pixel-Payloads in 4096-Byte-Chunks. Damit bleibt man unabhängig von der gerade geschriebenen Pixelfläche innerhalb der Übertragungsgrenzen der SPI-DMA-Hardware.

### Strategie zum Vorfüllen des Snapshots

Die Snapshot-Datei wird zum Zeitpunkt von `gfx_snapshot_begin()` mit 307.200 Nullbytes (schwarz) vorgefüllt. Dadurch erscheint jeder Bildschirmbereich, der während des Capture-Zeitraums nicht ausdrücklich neu gezeichnet wird, schwarz anstatt veraltete oder nicht initialisierte Daten zu enthalten — entscheidend, weil es keinen RAM-Framebuffer gibt, aus dem kopiert werden könnte.

### Gemeinsame RST-Leitung mit dem Touch-Controller

GPIO 45 ist die Hardware-Reset-Leitung sowohl für das ST7796-Panel als auch für den GT911-Touch-Controller. Der Toggle von `st7796_init()` (RST low → high) setzt beide ICs gleichzeitig zurück. Ein separater Touch-Reset wird nicht ausgeführt, was die Initialisierung vereinfacht und dem auf den Boards `esp32_3248s035c`/`esp32_3248s035r` verwendeten Muster entspricht.
