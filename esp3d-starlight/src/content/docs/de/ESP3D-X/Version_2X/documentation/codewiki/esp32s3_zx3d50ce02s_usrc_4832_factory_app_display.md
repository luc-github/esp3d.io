---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_display

Anzeigesubsystem für die Factory-Anwendung des ESP32-S3 ZX3D50CE02S USRC 4832. Dieses Modul umfasst den vollständigen Rendering-Stack, der während des Factory-Tests und der Firmware-Wiederherstellung verwendet wird: einen ST7796-Controller, der über einen 8-Bit-Intel-8080-(i80)-Parallelbus angesteuert wird, dem eine schlanke Software-Grafikbibliothek vorgeschaltet ist. Es ist eines von vier Geschwistermodulen, die zusammen die vollständige Factory-Anwendung für dieses Board bilden — siehe [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) für die Wiederherstellungs-/Menülogik, die diese Schicht aufruft.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#1-modulübersicht)
2. [Architektur](#2-architektur)
3. [Komponente: ST7796-I80-Treiber (`st7796_i80.c`)](#3-komponente-st7796-i80-treiber-st7796_i80c)
4. [Komponente: GFX-Grafikbibliothek (`gfx.c`)](#4-komponente-gfx-grafikbibliothek-gfxc)
5. [Datenfluss](#5-datenfluss)
6. [Snapshot-Subsystem](#6-snapshot-subsystem)
7. [Konfigurationsreferenz](#7-konfigurationsreferenz)
8. [Modulübergreifende Abhängigkeiten](#8-abhängigkeiten-zwischen-modulen)
9. [Vergleich mit gleichwertigen Anzeigemodulen](#9-vergleich-mit-vergleichbaren-display-modulen)

---

## 1. Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Board** | ESP32-S3 · ZX3D50CE02S USRC 4832 |
| **Display-Controller** | ST7796 |
| **Busschnittstelle** | 8-Bit Intel 8080 (i80) parallel |
| **Auflösung** | 480 × 320 px (Querformat) |
| **Farbformat** | RGB565, BGR-Elementreihenfolge |
| **Endianness auf dem Bus** | Big-Endian (vor der Übertragung byte-getauscht) |
| **Quelldateien** | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` |
| | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c` |
| **Gemeinsamer HW-Treiber** | `hardware/drivers_video_i80/disp_st7796_i80/` |

### Designphilosophie

Die Factory-Anwendung verwendet kein LVGL. Stattdessen kommt ein minimaler, in sich geschlossener Grafik-Stack ohne dynamische Speicherallokierung und mit sehr geringem RAM-Verbrauch zum Einsatz:

- Ein **statischer Zeilenpuffer** (`line_buf[SCREEN_WIDTH]`) in `gfx.c` wird für jeden Zeilenschreibvorgang wiederverwendet.
- Ein **statischer Scratch-Puffer** (`scratch[SCREEN_WIDTH]`) innerhalb von `st7796_i80_flush()` hält die byte-getauschte Zeile bis zur Übergabe an den DMA.
- Ein **binäres Semaphor** serialisiert aufeinanderfolgende asynchrone Übertragungen, damit keiner der beiden Puffer überschrieben wird, solange eine DMA-Transaktion läuft.

---

## 2. Architektur

### 2.1 Position des Moduls in der Factory-Anwendung

```mermaid
graph TD
    subgraph esp32s3_zx3d50ce02s_usrc_4832_factory_app["Factory-Anwendung"]
        RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery\n(main.c - Menü, OTA, Update-Logik)"]
        DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display\n◀ DIESES MODUL ▶\n(gfx.c + st7796_i80.c)"]
        INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input\n(buttons.c, encoder.c, touch.c)"]
        FLASH["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools\n(flash_all.py, flash_factory.py)"]
    end

    RECOVERY -->|"gfx_*-Zeichenaufrufe"| DISPLAY
    RECOVERY -->|"liest Ereignisse"| INPUT
    FLASH -.->|"Flash-Skript"| RECOVERY
```

### 2.2 Interner Komponenten-Stack

```mermaid
graph TD
    GFX["gfx.c\nSoftware-Grafikbibliothek\n─────────────────\ngfx_clear / gfx_fill_rect\ngfx_draw_char / gfx_draw_string\ngfx_hline / gfx_vline / gfx_rect\ngfx_snapshot_begin/end"]

    I80["st7796_i80.c\nI80-Bus-Treiber-Wrapper\n─────────────────\nst7796_i80_init()\nst7796_i80_flush()\nst7796_i80_flush_ready_cb() ← ISR"]

    HW["disp_st7796_i80 (gemeinsame Hardware-Komponente)\nhardware/drivers_video_i80/disp_st7796_i80/\n─────────────────\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]

    ESPIDF["ESP-IDF esp_lcd i80-Bus\nesp_lcd_panel_draw_bitmap()"]

    PANEL["ST7796-Panel (Hardware)\n480 × 320 · BGR · 8-Bit i80"]

    GFX -->|"st7796_i80_flush(x0,y0,x1,y1,data,len)"| I80
    I80 -->|"disp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"| HW
    HW -->|"esp_lcd_new_i80_bus()\nnew_panel_st7796()"| ESPIDF
    ESPIDF -->|"DMA / paralleles Schreiben"| PANEL
    PANEL -.->|"ISR für abgeschlossene Übertragung"| I80
```

---

## 3. Komponente: ST7796 I80 Treiber (`st7796_i80.c`)

### 3.1 Zuständigkeiten

| Belang | Lösung |
|---|---|
| Bus-Initialisierung | Kapselt `disp_st7796_i80_configure()` mit board-spezifischen Pin- und Timing-Konstanten aus `hw_config.h` |
| Synchronisierung asynchroner Übertragungen | Binäre Semaphore — beim Init freigegeben, bei jedem Flush-Aufruf genommen, aus dem ISR wieder freigegeben |
| Byte-Reihenfolge | `gfx.c` erzeugt RGB565 in Big-Endian-Reihenfolge; dieser Treiber tauscht sie vor der Übergabe an den DMA in die native Byte-Reihenfolge um |
| Panel-Handle | Wird einmal nach `disp_st7796_i80_configure()` abgerufen und in `s_panel` zwischengespeichert |

### 3.2 Zustandsvariablen

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static SemaphoreHandle_t      s_flush_done_sem = NULL;
```

`s_panel` ist nach einem erfolgreichen `st7796_i80_init()` gültig. `s_flush_done_sem` ist ein binärer Semaphor, der auf den *übergebenen* Zustand vorinitialisiert wird, damit der allererste Flush niemals blockiert.

### 3.3 Öffentliche API

#### `st7796_i80_init()`

```c
esp_err_t st7796_i80_init(void);
```

Führt die einmalige Einrichtung durch:

1. Erzeugt den binären Semaphor und gibt ihn vorab frei.
2. Füllt eine `disp_st7796_i80_config_t` mit den Hardware-Konstanten des Boards:
   - **8-Bit-Datenbus** — Pins `TFT_DATA_PIN_0 … TFT_DATA_PIN_7`; die oberen 8 `data_gpio_nums`-Slots werden mit `-1` aufgefüllt.
   - **Steuerpins** — `TFT_DC_PIN`, `TFT_WR_PIN`, `TFT_CS_PIN`, `TFT_RST_PIN`.
   - **Takt** — `TFT_PCLK_FREQ_HZ`; `trans_queue_depth = 10`.
   - **Panel** — BGR-Elementreihenfolge, 16 bpp, Reset bei Low-Pegel aktiv, Querformat.
   - `max_transfer_bytes = SCREEN_WIDTH * 2` (eine Zeile nach der anderen).
3. Ruft `disp_st7796_i80_configure()` auf und übergibt `st7796_i80_flush_ready_cb` als Abschluss-ISR.
4. Holt den Panel-Handle über `disp_st7796_i80_get_panel_handle()`.

Gibt `ESP_OK` bei Erfolg zurück; `ESP_ERR_NO_MEM`, wenn das Erzeugen des Semaphors fehlschlägt; `ESP_FAIL`, wenn der Panel-Handle null ist.

#### `st7796_i80_flush()`

```c
void st7796_i80_flush(uint16_t x0, uint16_t y0,
                       uint16_t x1, uint16_t y1,
                       const uint16_t *data, size_t len);
```

Überträgt einen rechteckigen Bereich (in der Praxis immer eine Zeile) an das Panel:

1. **Nimmt** `s_flush_done_sem` — blockiert, bis der vorherige DMA abgeschlossen ist.
2. **Vertauscht** die Bytes von bis zu `SCREEN_WIDTH` Pixeln aus `data` in den statischen Puffer `scratch[]`:
   `scratch[i] = (v >> 8) | (v << 8)` — wandelt Big-Endian-RGB565 in native Endianness um.
3. Ruft `esp_lcd_panel_draw_bitmap()` mit `scratch` als Quelle auf.

`len` ist eine **Pixelanzahl**, keine Byteanzahl. Wird als Sicherheitsmaßnahme auf `SCREEN_WIDTH` begrenzt.

### 3.4 ISR-Callback

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void);
```

Wird vom i80-Bustreiber ausgelöst, wenn eine DMA-Übertragung abgeschlossen ist. Ruft `xSemaphoreGiveFromISR()` auf und gibt `portYIELD_FROM_ISR()` aus, falls eine Task mit höherer Priorität aufgeweckt wurde. In IRAM platziert (`IRAM_ATTR`), um die Anforderungen von ESP-IDF an die Platzierung von ISR zu erfüllen.

### 3.5 Lebenszyklus des Semaphors

```mermaid
sequenceDiagram
    participant INIT  as st7796_i80_init()
    participant FLUSH as st7796_i80_flush()
    participant ISR   as flush_ready_cb (ISR)
    participant SEM   as Binäre Semaphore

    INIT->>SEM: xSemaphoreCreateBinary()
    INIT->>SEM: xSemaphoreGive()  [vorab freigegeben]

    Note over FLUSH,SEM: Erster Flush - wird sofort ausgeführt
    FLUSH->>SEM: xSemaphoreTake()  [verfügbar → übernommen]
    FLUSH->>FLUSH: Byte-Swap in scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()

    Note over FLUSH,SEM: Zweiter Flush - wartet auf DMA
    FLUSH->>SEM: xSemaphoreTake()  [blockiert, bis das ISR auftritt]
    FLUSH->>FLUSH: Byte-Swap in scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()
```

---

## 4. Komponente: GFX-Grafikbibliothek (`gfx.c`)

### 4.1 Aufgaben

`gfx.c` ist die einzige Zeichenfläche, die der Rest der Factory-Anwendung zur Verfügung steht. Sie verwaltet den gemeinsamen Zeilenpuffer, führt das gesamte Clipping durch, übernimmt das Byte-Swapping auf Ebene der Farbfüllung und spiegelt optional jeden Schreibvorgang in eine Snapshot-Datei auf der SD-Karte.

### 4.2 Interner Zustand

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* reused across every draw call */
```

Alle in `line_buf` und im aufrufbezogenen `char_buf` gespeicherten Farbwerte werden vor der Übergabe an `gfx_flush()` bereits zu Big-Endian vertauscht.

### 4.3 Interner Flush-Wrapper

```c
static void gfx_flush(int x0, int y0, int x1, int y1,
                       const uint16_t *data, int count);
```

Dies ist der **einzige Pfad**, über den Pixel die Hardware erreichen:

- Ruft immer `st7796_i80_flush()` auf.
- Wenn `ENABLE_SNAPSHOT` definiert ist, wird zusätzlich `snap_write()` aufgerufen.

### 4.4 Öffentliche API

Alle Farbparameter sind **native RGB565**-Werte (Aufrufer führen kein Byte-Swapping durch). Die Bibliothek behandelt die Byte-Reihenfolge intern.

#### `gfx_init()`

```c
void gfx_init(void);
```

Derzeit ein No-op. Der Snapshot-Zustand wird bei Bedarf verwaltet. Bereitgestellt zur API-Symmetrie mit den Implementierungen vergleichbarer Boards.

#### `gfx_clear()`

```c
void gfx_clear(uint16_t color);
```

Füllt den gesamten Bildschirm mit `color`. Tauscht die Farbe einmal byte-weise, füllt `line_buf` mit diesem Wert und sendet dieselbe Zeile dann `SCREEN_HEIGHT`-mal.

#### `gfx_draw_char()`

```c
void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg);
```

Zeichnet ein einzelnes Zeichen aus der eingebauten 8 × 16 Bitmap-Schriftart (`font8x16`):

1. Begrenzt `c` auf den druckbaren Bereich `[0x20, 0x7E]`; ersetzt es sonst durch `'?'`.
2. Sucht die Glyphe über `font8x16_get_glyph(c)` nach.
3. Erweitert jedes Bit in einen lokalen Pixel-Puffer von `FONT_WIDTH × FONT_HEIGHT` unter Verwendung der vorab getauschten Werte `fg_swap`/`bg_swap`.
4. Begrenzt `x1`/`y1` auf die Bildschirmgrenzen und gibt die gesamte Glyphe in einem einzigen Aufruf aus.

#### `gfx_draw_string()`

```c
void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg);
```

Ruft `gfx_draw_char()` für jedes Zeichen auf und erhöht `x` um `FONT_WIDTH`. Stoppt, wenn `x + FONT_WIDTH > SCREEN_WIDTH`.

#### `gfx_hline()`

```c
void gfx_hline(int x, int y, int w, uint16_t color);
```

Zeichnet eine horizontale Linie. Beschneidet auf die Bildschirmgrenzen, füllt `line_buf[0..w-1]` mit der vertauschten Farbe und schreibt sie als einen einzigen Zeilenbereich.

#### `gfx_vline()`

```c
void gfx_vline(int x, int y, int h, uint16_t color);
```

Zeichnet eine vertikale Linie. Jedes Pixel ist ein eigener `gfx_flush()`-Aufruf für ein einzelnes Pixel (eine Zeile pro Iteration).

#### `gfx_rect()`

```c
void gfx_rect(int x, int y, int w, int h, uint16_t color);
```

Zeichnet ein nicht gefülltes Rechteck mithilfe von vier Linienaufrufen:

```c
gfx_hline(x,     y,     w, color);   // top
gfx_hline(x,     y+h-1, w, color);   // bottom
gfx_vline(x,     y,     h, color);   // left
gfx_vline(x+w-1, y,     h, color);   // right
```

#### `gfx_fill_rect()`

```c
void gfx_fill_rect(int x, int y, int w, int h, uint16_t color);
```

Füllt ein gefülltes Rechteck. Nach dem Beschneiden wird `line_buf[0..w-1]` einmal gefüllt und `h`-mal geschrieben (ein Aufruf pro Zeile).

### 4.5 Ablauf der Zeichenaufrufe

```mermaid
flowchart TD
    CALLER["Recovery / main.c\n(draw_header, draw_menu, draw_progress …)"]

    subgraph gfx["gfx.c"]
        PRIM["Primitive Funktionen\ngfx_clear / gfx_fill_rect\ngfx_hline / gfx_vline / gfx_rect\ngfx_draw_char / gfx_draw_string"]
        SWAP["Byte-Swap der Farbe\nswapped = (color >> 8) | (color << 8)"]
        FILL["line_buf oder char_buf füllen"]
        GFLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    end

    subgraph driver["st7796_i80.c"]
        TAKE["xSemaphoreTake(s_flush_done_sem)"]
        BSWAP["Pixel per Byte-Swap nach scratch[]"]
        DMA["esp_lcd_panel_draw_bitmap()"]
        ISR["ISR von flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SNAP["snap_write()\n(nur wenn ENABLE_SNAPSHOT)"]

    CALLER --> PRIM
    PRIM --> SWAP --> FILL --> GFLUSH
    GFLUSH -->|"st7796_i80_flush()"| TAKE
    GFLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    TAKE --> BSWAP --> DMA
    DMA -.->|"transfer done"| ISR
```

---

## 5. Datenfluss

### 5.1 Pixelfarbe durch den Stack

Jede Schicht fügt einen Byte-Swap hinzu oder entfernt ihn. Der Gesamteffekt ist, dass der ST7796 immer RGB565 in nativer Byte-Reihenfolge mit BGR-Elementreihenfolge erhält.

```mermaid
flowchart LR
    A["Caller\nRGB565 native\ne.g. 0xF800 = red"]
    B["gfx.c\nByte-swap → big-endian\n0x00F8"]
    C["line_buf / char_buf\nbig-endian RGB565\nin SRAM"]
    D["st7796_i80_flush()\nByte-swap → native\n0xF800 in scratch[]"]
    E["esp_lcd_panel_draw_bitmap()\nDMA → 8-bit i80 bus\nnative endian"]
    F["ST7796 panel\nBGR element order\nDisplayed correctly"]

    A -->|"(c>>8)|(c<<8)"| B
    B --> C
    C -->|"übergeben als data[]"| D
    D -->|"(v>>8)|(v<<8)"| E
    E --> F
```

> **Warum der doppelte Swap?** `gfx.c` folgt der Big-Endian-Konvention, die in diesem Projekt von der `gfx.c` jedes anderen Boards geteilt wird (ursprünglich für SPI-Panels geschrieben). Der i80-Treiber kehrt den Swap vor der DMA-Übergabe um. So bleibt die Graphikebene über alle Boards hinweg einheitlich, während die Anpassung auf der Transportschicht erfolgt.

### 5.2 Speicherlayout des statischen Puffers

```
SRAM: line_buf[SCREEN_WIDTH]       480 × uint16_t = 960 bytes  (static in gfx.c)
SRAM: scratch[SCREEN_WIDTH]        480 × uint16_t = 960 bytes  (static local in st7796_i80_flush)

Total static RAM for render buffers: 1 920 bytes
No dynamic allocation anywhere in the render path.
```

---

## 6. Snapshot-Subsystem

Wird mit `-DENABLE_SNAPSHOT` kompiliert, wird jedes Pixel, das an den Bildschirm übergeben wird, zusätzlich in eine rohe Binärdatei geschrieben. Dies wird bei der Werksprüfung verwendet, um den Bildschirmzustand ohne eine physische Kamera aufzuzeichnen.

### 6.1 Dateiformat

```
Offset       Size      Type          Description
──────       ────      ──────────    ──────────────────────────────────────────
0            4 bytes   uint32_t LE   Width in pixels  (= SCREEN_WIDTH)
4            4 bytes   uint32_t LE   Height in pixels (= SCREEN_HEIGHT)
8            W×H×2     uint16_t[]    Raw RGB565, native endian, row-major,
                                     top-left origin
```

Gesamtgröße der Datei: `8 + 480 × 320 × 2 = 307 208 bytes` (≈ 300 KB).

### 6.2 Öffentliche Snapshot-API

```c
bool gfx_snapshot_begin(const char *filepath);  // open file, write header, zero-fill pixel area
bool gfx_snapshot_end(void);                    // flush and close file
bool gfx_snapshot_is_capturing(void);           // true while file is open
```

`gfx_snapshot_begin()` füllt den gesamten Pixelbereich vorab mit Nullen, damit jeder nicht gezeichnete Bereich schwarz erscheint anstatt nicht initialisierter Daten.

### 6.3 Interne `snap_write()`

```c
static void snap_write(int x0, int y0, int x1, int y1,
                        const uint16_t *data_swapped, int count);
```

Wird aus `gfx_flush()` für jede Zeile aufgerufen, wenn eine Aufnahme aktiv ist. Springt pro Zeile zum richtigen Datei-Offset und tauscht die eingehenden Big-Endian-Pixel vor dem Schreiben wieder in die native Reihenfolge um:

```
file_offset = SNAP_HEADER_SIZE + (row × SCREEN_WIDTH + x0) × sizeof(uint16_t)
```

### 6.4 Ablauf der Snapshot-Aufnahme

```mermaid
sequenceDiagram
    participant MAIN as main.c (Wiederherstellungsmodul)
    participant GFX  as gfx.c
    participant FILE as Snapshot-Datei (SD-Karte)
    participant HW   as ST7796-Display

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snap_001.raw")
    GFX->>FILE: fopen(), 8-Byte-Header schreiben
    GFX->>FILE: 307 200 Bytes mit Nullen auffüllen
    Note over GFX: s_snap_file != NULL

    loop Vollständiges Neuzeichnen des Bildschirms
        MAIN->>GFX: gfx_clear() / gfx_fill_rect() / draw_header() …
        GFX->>HW: st7796_i80_flush(row pixels)
        GFX->>FILE: snap_write(row pixels, un-swapped to native)
    end

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()
    Note over GFX: s_snap_file = NULL
```

---

## 7. Konfigurationsreferenz

Alle Hardware-Pin-Konstanten und die Display-Geometrie sind in `hw_config.h` definiert (board-spezifisch, nicht Teil dieses Moduls). Die von diesem Modul verwendeten Symbole sind:

| Symbol | Verwendung in | Bedeutung |
|---|---|---|
| `SCREEN_WIDTH` | `gfx.c`, `st7796_i80.c` | Horizontale Auflösung (480) |
| `SCREEN_HEIGHT` | `gfx.c` | Vertikale Auflösung (320) |
| `TFT_DC_PIN` | `st7796_i80_init()` | GPIO für Daten-/Befehlsauswahl |
| `TFT_WR_PIN` | `st7796_i80_init()` | GPIO für Schreib-Strobe |
| `TFT_CS_PIN` | `st7796_i80_init()` | GPIO für Chip-Auswahl |
| `TFT_RST_PIN` | `st7796_i80_init()` | GPIO für Reset |
| `TFT_DATA_PIN_0..7` | `st7796_i80_init()` | GPIOs des 8-Bit-parallelen Datenbusses |
| `TFT_PCLK_FREQ_HZ` | `st7796_i80_init()` | Pixel-Taktfrequenz des i80 |
| `FONT_WIDTH` | `gfx.c` | Zeichenbreite in Pixeln (8) |
| `FONT_HEIGHT` | `gfx.c` | Zeichenhöhe in Pixeln (16) |
| `FONT_BYTES_PER_ROW` | `gfx.c` | Bytes pro Zeichenzeile (1 bei einer 8 Pixel breiten Schrift) |
| `ENABLE_SNAPSHOT` | `gfx.c` (optional) | Compile-Zeit-Flag zum Aktivieren der SD-Snapshot-Aufnahme |

---

## 8. Abhängigkeiten zwischen Modulen

### 8.1 Abhängigkeitsdiagramm

```mermaid
graph TD
    subgraph THIS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"]
        GFX["gfx.c"]
        I80["st7796_i80.c"]
    end

    subgraph SHARED_HW["display_drivers_i80 (gemeinsame Hardware-Komponente)"]
        DRV["disp_st7796_i80/\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]
    end

    subgraph FONTS["Schriftarten-Assets"]
        FONT["font8x16.h\nfont8x16_get_glyph()"]
    end

    subgraph BOARD_CFG["Board-Konfiguration"]
        HWCFG["hw_config.h\nPin-Zuweisungen, Auflösung"]
    end

    subgraph RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery"]
        MAIN["main.c\ndraw_header(), draw_menu()\ndraw_progress(), …"]
    end

    subgraph LOG["Factory-Logging"]
        FLOG["factory_log.h\nFACTORY_LOGD()"]
    end

    MAIN -->|"ruft gfx_*-API auf"| GFX
    GFX -->|"ruft st7796_i80_flush() auf"| I80
    GFX --> FONT
    GFX --> HWCFG
    I80 -->|"disp_st7796_i80_configure()"| DRV
    I80 --> HWCFG
    I80 --> FLOG
    DRV -->|"ESP-IDF esp_lcd i80 Bus"| ESPIDF["ESP-IDF esp_lcd"]
```

### 8.2 Übersicht der Laufzeitschnittstelle

| Aufrufer | Funktion | Zweck |
|---|---|---|
| `main.c` (Wiederherstellungsmodul) | `gfx_init()` | Einmalige Initialisierung beim Booten |
| `main.c` | `gfx_clear()` | Bildschirm zwischen Zuständen leeren |
| `main.c` | `gfx_fill_rect()` | Hintergrundbereiche, Fortschrittsbalken |
| `main.c` | `gfx_draw_string()` | Beschriftungen, Statustexte |
| `main.c` | `gfx_rect()` | Rahmen von Menüpunkten |
| `main.c` | `gfx_hline()` / `gfx_vline()` | Trennlinien, Anzeigen |
| `main.c` | `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `gfx_snapshot_is_capturing()` | Aufnahme des Factory-Snapshots |
| `gfx.c` | `st7796_i80_init()` | Einmalig während des Board-Init aufgerufen |
| `gfx.c` | `st7796_i80_flush()` | Pixeldatenübertragung pro Zeile |

---

## 9. Vergleich mit vergleichbaren Display-Modulen

Die Display-Schicht der Factory-Anwendung folgt in allen Boards dieses Projekts dem gleichen Zwei-Datei-Muster (`gfx.c` + ein Wrapper für den Panel-Treiber). Die Implementierung dieses Boards ist durch den **8-Bit-i80-Parallelbus** und das **asynchrone Semaphor-Design** gekennzeichnet, die es sich im Muster mit dem Board HMI43v3 (16-Bit-i80 RM68120-Panel) teilt.

| Modul | Controller | Bus | Byte-Swap im Treiber | Asynchrones Semaphor | Anmerkungen |
|---|---|---|---|---|---|
| **Dieses Modul** (zx3d50ce02s) | ST7796 | 8-Bit-i80 | ✅ | ✅ binäres Semaphor | 8 Datenpins + 8 Auffüll `-1`s; CS-Pin verwendet; BGR-Reihenfolge |
| [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) | RM68120 | 16-Bit-i80 | ✅ | ✅ (gleiches ISR-Muster) | 16-Bit-Bus; kein CS-Pin; RGB-Reihenfolge |
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | N/A | N/A | SPI-Übertragungen sind synchron |
| `esp32_3248s035r` / `esp32_3248s035c` | ST7796 | SPI | N/A | N/A | Gleicher Controller, SPI-Pfad |
| `esp32s3_8048s043c` / `esp32s3_8048s050c` | ST7262 | RGB-parallel | N/A | ✅ Vsync-Event | RGB-Panels nutzen den Vsync-Callback und nicht die ISR für abgeschlossene Übertragungen |
| `esp32s3_4827s043c` | ILI9485 | RGB-parallel | N/A | ✅ Vsync-Event | Gleiches Vsync-Muster wie bei den ST7262-Boards |

### Vergleich der Bustypen

```mermaid
flowchart LR
    subgraph SPI["SPI boards\n(synchronous)"]
        direction TB
        S1["gfx.c"] -->|"blocking SPI write\n(returns when done)"| S2["LCD"]
    end
    subgraph I80["i80 boards - this module\n(async DMA)"]
        direction TB
        I1["gfx.c"] -->|"DMA-Schreibvorgang in der Warteschlange"| I2["i80 ISR\n(semaphore give)"] -->|"Der nächste Flush hebt die Blockierung auf"| I3["LCD"]
    end
    subgraph RGB["RGB-parallel boards\n(async vsync)"]
        direction TB
        R1["gfx.c"] -->|"In den Framebuffer schreiben"| R2["vsync DMA\n(event callback)"] --> R3["LCD"]
    end
```

Für den gemeinsamen Hardware-Treiber, der dieses Modul unterstützt, siehe die Moduldokumentation von [`display_drivers_i80`](display_drivers_i80.md).

---

*Dieses Modul ist Teil der Gruppe `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Verwandte Teilsysteme finden Sie hier:*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — Tasten-, Encoder- und Touch-Eingabe*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) — OTA-Wiederherstellungslogik und Menüsystem*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — Flash-Skripte für die Fertigung*
- *[`display_drivers_i80`](display_drivers_i80.md) — gemeinsame ST7796-i80- und RM68120-Hardware-Treiber*
