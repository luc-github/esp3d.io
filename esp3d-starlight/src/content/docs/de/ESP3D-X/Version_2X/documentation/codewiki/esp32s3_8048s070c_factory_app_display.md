---
title: "esp32s3_8048s070c_factory_app_display"
---

# esp32s3_8048s070c_factory_app_display

Anzeigesubsystem für die Factory-Anwendung des Boards ESP32-S3 8048S070C. Es stellt eine leichtgewichtige Software-Grafik-API (`gfx.c`) bereit, die von einem dünnen EK9716-Panel-Treiber für RGB-Parallelbetrieb (`ek9716.c`) getragen wird, und steuert während des Factory-Tests, des Flashens der Firmware und von SD-Karten-Update-Vorgängen ein kapazitives Touch-Display mit 800×480 und 7 Zoll an.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#modulübersicht)
2. [Architektur](#architektur)
3. [Beschreibung der Komponenten](#komponentenbeschreibungen)
   - [gfx — Grafik-API](#gfx--grafik-api)
   - [ek9716 — Wrapper für den RGB-Panel-Treiber](#ek9716--wrapper-für-den-rgb-panel-treiber)
   - [font12x24 — Bitmap-Schriftart](#font12x24--bitmap-schrift)
   - [hw_config — Hardware-Konstanten](#hw_config--hardwarekonstanten)
4. [Datenfluss](#datenfluss)
5. [Farb-Pipeline & Byte-Swap-Konvention](#farbpipeline--byte-swap-konvention)
6. [Snapshot-Funktion](#snapshot-funktion)
7. [API-Referenz](#api-referenz)
8. [Wichtige Designentscheidungen](#zentrale-designentscheidungen)
9. [Abhängigkeiten und verwandte Module](#abhängigkeiten-und-verwandte-module)

---

## Modulübersicht

Dieses Modul behandelt zwei Quelldateien und ihre Header:

| Datei | Rolle |
|------|------|
| `Factory/main/gfx.c` + `gfx.h` | Öffentliche Zeichen-API: Löschen, Text, Linien, Rechtecke, Snapshot |
| `Factory/main/ek9716.c` + `ek9716.h` | RGB-paralleler Panel-Treiber: Initialisierung, Hintergrundbeleuchtung, Pixel-Flush |
| `Factory/main/font12x24.c` + `font12x24.h` | Automatisch generierte 12×24-Bitmap-Schriftart (ASCII 0x20–0x7E) |
| `Factory/main/hw_config.h` | Board-spezifische Pin-Definitionen und Bildschirmabmessungen |

**Hardware-Ziel:** ESP32-S3, 800×480 EK9716-RGB-Panel (natives Querformat, 16-Bit parallel), GT911 kapazitives Touch (I²C), SD-Karte (SPI).

**Kontext:** Die Factory-App ist eine eigenständige ESP-IDF-Anwendung, die in eine dedizierte Factory-Partition geflasht wird. Sie läuft vor der Haupt-Firmware des CNC-Handbediengeräts und stellt ein Wiederherstellungs-/Update-Menü bereit. Dieses Display-Modul rendert dieses Menü vollständig in C ohne LVGL-Abhängigkeit — siehe [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) für die Menülogik, die diese Funktionen aufruft.

---

## Architektur

```mermaid
graph TD
    A["esp32s3_8048s070c_factory_app_main\n(main.c - Menü, Aktionen)"]
    B["gfx.c\n(Zeichen-API)"]
    C["ek9716.c\n(RGB-Panel-Treiber-Wrapper)"]
    D["disp_ek9716\n(Gemeinsame Hardware-Treiberkomponente)"]
    E["esp_lcd_rgb_panel\n(ESP-IDF, PSRAM-Framebuffer)"]
    F["font12x24.c\n(Bitmap-Schriftart)"]
    G["hw_config.h\n(Pins, SCREEN_WIDTH/HEIGHT)"]
    H["SD-Karte\n(.raw-Snapshot-Dateien)"]

    A -->|"gfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\ngfx_snapshot_begin/end"| B
    B -->|"gfx_flush()\n(interner Wrapper)"| C
    B -->|"font12x24_get_glyph()"| F
    B -->|"SCREEN_WIDTH / SCREEN_HEIGHT"| G
    C -->|"disp_ek9716_configure()\nesp_lcd_panel_draw_bitmap()"| D
    D --> E
    C -->|"gpio_set_level(TFT_LED)"| G
    B -.->|"ENABLE_SNAPSHOT\nsnap_write()"| H

    style H stroke-dasharray: 5 5
```

---

## Komponentenbeschreibungen

### gfx — Grafik-API

**Datei:** `boards/esp32s3_8048s070c/Factory/main/gfx.c`

Die öffentliche Zeichenfläche für die Factory-Anwendung. Alle Zeichenaufrufe folgen dem gleichen Muster:

1. Clipping anwenden.
2. Eine Zeile aus Big-Endian-RGB565-Pixeln in einen statischen Zeilenpuffer mit 800 Pixeln aufbauen.
3. Den internen `gfx_flush()`-Wrapper aufrufen, der an `ek9716_flush()` weiterleitet und bei aktivierter Snapshot-Aufnahme zusätzlich `snap_write()` aufruft.

**Statische Ressourcen:**

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* 800 × 2 = 1 600 bytes, reused per row */
static FILE    *s_snap_file = NULL;       /* NULL when not capturing (ENABLE_SNAPSHOT only) */
```

`gfx_init()` ist absichtlich leer — die Initialisierung obliegt dem Panel-Treiber (`ek9716_init()`), der aus `main.c` vor `gfx_init()` aufgerufen wird.

---

### ek9716 — Wrapper für den RGB-Panel-Treiber

**Datei:** `boards/esp32s3_8048s070c/Factory/main/ek9716.c`

Ein dünner Wrapper um die gemeinsame Komponente `hardware/drivers_video_rgb/disp_ek9716` (derselbe Treiber, der von der Haupt-Firmware des Handbediengeräts verwendet wird). Wichtige Aufgaben:

- Das `esp_lcd_rgb_panel` mit den exakten Timing-Parametern des Boards konfigurieren (HSYNC, VSYNC, DE, PCLK, 16 Datenleitungen).
- Den GPIO der Hintergrundbeleuchtung steuern (nur ein/aus — für ein Wiederherstellungsmenü wird keine PWM-Dimmung benötigt).
- Big-Endian-RGB565-Pixeldaten von `gfx.c` empfangen, sie per Byte-Swap in die native Reihenfolge bringen und über `esp_lcd_panel_draw_bitmap()` in den Framebuffer im PSRAM schreiben.

**Statische Ressourcen:**

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static uint16_t scratch[SCREEN_WIDTH];    /* byte-swap scratch buffer, prevents in-place aliasing */
```

**Wichtige Timing-Parameter für das 7"-Panel EK9716:**

| Parameter | Wert |
|-----------|-------|
| Pixeltakt | 12 MHz |
| Auflösung | 800 × 480 |
| HSYNC-Impuls / Back Porch / Front Porch | 30 / 16 / 210 |
| VSYNC-Impuls / Back Porch / Front Porch | 13 / 10 / 22 |
| Aktive Flanke von PCLK | Negativ |
| Speicherort des Framebuffers | PSRAM (`fb_in_psram = true`) |

> **Hinweis zum Pixeltakt:** Der Kommentar in `hw_config.h` kennzeichnet 12 MHz als vorläufigen Wert. Tritt nach dem ersten Flashen ein Symptom wie "sauberes horizontales Verschieben des Bildschirms" auf, den Takt senken (z. B. auf 11 MHz oder 10 MHz) — dies ist dasselbe Diagnosemuster, das auf `esp32s3_8048s050c` beobachtet wurde. Siehe [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die allgemeine Methodik zur Diagnose von Ausrichtung/Timing.

---

### font12x24 — Bitmap-Schrift

**Datei:** `boards/esp32s3_8048s070c/Factory/main/font12x24.c` (automatisch erzeugt)

| Eigenschaft | Wert |
|----------|-------|
| Glyphengröße | 12 × 24 Pixel |
| Bytes pro Glyph | 48 (24 Zeilen × 2 Bytes/Zeile) |
| Zeichenumfang | ASCII 0x20 (Leerzeichen) – 0x7E (`~`) |
| Bitreihenfolge | MSB zuerst in jedem Byte |

Zeichen außerhalb des druckbaren Bereichs werden von `gfx_draw_char()` durch `?` ersetzt. Die Schriftdaten werden in den Firmware-Flash kompiliert und nicht von der SD-Karte geladen. Neu erzeugen mit `Factory/tools/generate_font/generate_font.py` (siehe [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)).

---

### hw_config — Hardwarekonstanten

**Datei:** `boards/esp32s3_8048s070c/Factory/main/hw_config.h`

Definiert die board-spezifische Hardwarekonfiguration, die von `gfx.c`, `ek9716.c`, `touch.c`, `sdcard.c`, `buttons.c` und `buzzer.c` verwendet wird.

**Bildschirmkonstanten (verwendet von gfx.c):**

```c
#define SCREEN_WIDTH   800
#define SCREEN_HEIGHT  480
```

Anders als beim Board 4827s043c (das eine um 90° gedrehte Panelmontage hat und daher separate physikalische/logische Maßkonstanten benötigt), ist dieses Panel nativ im Querformat. Die physikalischen und logischen Abmessungen sind identisch — `DISP_EK9716_ORIENTATION_LANDSCAPE` ist eine reine Weitergabe ohne `swap_xy`- oder Spiegeltransformationen.

**Übersicht der Peripherie-Pins:**

| Peripherie | Hinweise |
|------------|-------|
| RGB-Panel | 16 Datenpins (GPIO 1–48), HSYNC(39)/VSYNC(40)/DE(41)/PCLK(42), Hintergrundbeleuchtung GPIO 2 |
| Touch (GT911) | I²C0, SDA=19, SCL=20, RST=38, INT=NC (Interrupt-Pin standardmäßig nicht angeschlossen) |
| SD-Karte | SPI2, MISO=13, MOSI=11, CLK=12, CS=10, 20 MHz |
| Tasten | Nicht bestückt (GPIO_NUM_NC) |
| Buzzer | Nicht bestückt (GPIO_NUM_NC) |
| Encoder | Nicht bestückt (GPIO_NUM_NC) |

---

## Datenfluss

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant E as ek9716.c
    participant P as esp_lcd_rgb_panel<br/>(PSRAM FB)
    participant S as SD-Karte<br/>(Snapshot)

    M->>G: gfx_clear(COLOR_BLACK)
    loop für jede Zeile y = 0..479
        G->>G: line_buf[800] mit in Big-Endian getauschter Farbe füllen
        G->>E: gfx_flush(0, y, 799, y, line_buf, 800)
        E->>E: line_buf bytevertauschen → scratch[800]
        E->>P: esp_lcd_panel_draw_bitmap(x0,y0, x1+1,y1+1, scratch)
    end

    M->>G: gfx_draw_string(x, y, "Update?", WHITE, BLACK)
    loop für jedes Zeichen c
        G->>G: font12x24_get_glyph(c) → 48-Byte-Bitmap
        G->>G: Glyph in char_buf[288 Pixel] expandieren
        G->>E: gfx_flush(x, y, x+11, y+23, char_buf, 288)
        E->>E: bytevertauscht nach scratch, draw_bitmap
        E->>P: esp_lcd_panel_draw_bitmap(...)
    end

    Note over M,S: Snapshot-Aufnahme (ENABLE_SNAPSHOT)
    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>S: fopen → 8-Byte-Header schreiben → 768000 Bytes mit Nullen vorfüllen
    M->>G: gfx_fill_rect(...) [vollständiges Neuzeichnen]
    G->>E: gfx_flush(...)
    G->>S: snap_write() - Byte-Swap zurück zu nativ, fseek+fwrite pro Zeile
    M->>G: gfx_snapshot_end()
    G->>S: fclose
```

---

## Farbpipeline & Byte-Swap-Konvention

Zwei Byte-Swap-Operationen durchlaufen den gesamten Stack. Sie heben sich für den Anzeigepfad gegenseitig auf, aber jede erfüllt einen eigenen architektonischen Zweck:

```mermaid
graph LR
    A["gfx.c - Aufrufer\nRGB565 nativ\nz. B. COLOR_WHITE = 0xFFFF"]
    B["gfx.c - line_buf\nBig-Endian-Tausch angewendet\n(SPI-Konvention, gemeinsam\nfür alle Boards)"]
    C["ek9716.c - scratch\nNative Endian wiederhergestellt\n(RGB-Panel benötigt nativ)"]
    D["PSRAM-Framebuffer\nnatives RGB565"]
    E["Physisches EK9716-Panel\n16-Bit-Parallelbus"]

    A -->|"swapped = (color>>8)|(color<<8)"| B
    B -->|"native = (sw>>8)|(sw<<8)\nin ek9716_flush()"| C
    C --> D
    D --> E
```

**Warum big-endian in `gfx.c`?** Die Datei `gfx.c` ist eine gemeinsame Konvention, die in allen Boards in diesem Repository verwendet wird. SPI-basierte Panels (ILI9341, ST7796 usw.) übertragen die Bytes MSB-first, und die Panel-Controller erwarten big-endian RGB565 — daher wendet `gfx.c` den Swap einmal an, und alle SPI-basierten Board-Treiber erhalten transparent die richtige Byte-Reihenfolge. Für dieses RGB-Parallel-Board kehrt `ek9716.c` den Swap um, bevor `esp_lcd_panel_draw_bitmap()` aufgerufen wird.

**Warum ein separater Scratch-Puffer in `ek9716.c`?** `gfx_hline()`, `gfx_fill_rect()` und `gfx_clear()` füllen `line_buf` einmal und rufen `gfx_flush()` einmal pro Zeile mit dem *gleichen Pufferzeiger* auf. Wenn `ek9716_flush()` die Bytes direkt an Ort und Stelle swappt, würde der zweite Zeilenaufruf bereits geswappte Daten erhalten und wieder zurückswappen — was alternierend Zeilen mit falschen Farben erzeugt. Das statische `scratch[SCREEN_WIDTH]` in `ek9716.c` schreibt in einen separaten Puffer und lässt `line_buf` zwischen den Zeilen unverändert. Dies wurde erstmals in der `ili9485.c`-Implementierung des Boards `esp32s3_4827s043c` festgestellt.

**Snapshot-Byte-Swap:** `snap_write()` in `gfx.c` empfängt big-endian-Daten aus dem eigenen Zeilenpuffer von `gfx.c` und kehrt den Swap um, bevor in die Datei geschrieben wird:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

Dies stellt sicher, dass die `.raw`-Snapshot-Datei RGB565 in nativer Byte-Reihenfolge enthält, wie es `snap2png.py` erwartet.

---

## Snapshot-Funktion

Das Snapshot-System zeichnet während eines vollständigen Neuzeichnens des Bildschirms einen binären Screenshot auf der SD-Karte auf. Es wird nur kompiliert, wenn das Präprozessor-Flag `ENABLE_SNAPSHOT` gesetzt ist.

### Dateiformat

```
Offset    Size    Content
------    ----    -------
0         4       Width  (uint32_t, little-endian) — always 800
4         4       Height (uint32_t, little-endian) — always 480
8         N×2     Raw RGB565 pixels (native/little-endian, row-major)
                  N = 800 × 480 = 384 000 pixels → 768 000 bytes
Total             768 008 bytes per snapshot
```

### Ablauf der Aufnahme

```mermaid
stateDiagram-v2
    [*] --> Idle : s_snap_file == NULL
    Idle --> Capturing : gfx_snapshot_begin(filepath)\nfopen → 8-Byte-Header schreiben\n→ vorab 768 000 Nullbytes schreiben
    Capturing --> Capturing : Jeder Aufruf von gfx_flush() löst snap_write() aus\n(Pixel werden pro Zeile am berechneten Datei-Offset geschrieben)
    Capturing --> Idle : gfx_snapshot_end() → fclose
    Idle --> [*]
```

**Beabsichtigtes Verwendungsmuster** (gesteuert von `main.c`):
1. Die SD-Karte einhängen (mittels `sdcard_mount()`).
2. Den nächsten verfügbaren Snapshot-Dateinamen ermitteln (`snap_find_next_number()` in `main.c`).
3. `gfx_snapshot_begin("/sdcard/snap000.raw")` aufrufen.
4. Ein **vollständiges Neuzeichnen** des gewünschten Bildschirmzustands durchführen — die vorab eingefügten Nullen bedeuten, dass jeder Bereich, der in diesem Zeitfenster nicht neu gezeichnet wird, schwarz erscheint.
5. `gfx_snapshot_end()` aufrufen.
6. Die Datei ist auf der SD-Karte sofort lesbar.

`gfx_snapshot_is_capturing()` erlaubt Aufrufern, den Aufnahmestatus zu prüfen, ohne auf den internen Pointer `s_snap_file` zuzugreifen — in `main.c` verwendet, um die Funktionen `snapshot_check()` / `snapshot_take()` abzusichern.

### Konvertierung nach PNG

Werkzeug: `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`

```bash
# Single file
python snap2png.py snap000.raw

# Batch — all .raw files in current directory
python snap2png.py snap*.raw

# Custom output path
python snap2png.py snap000.raw -o screenshot.png
```

Erforderlich: `pip install Pillow`

Das Werkzeug dekodiert jedes Pixel von nativ-endianem RGB565 → RGB888 (mit 5-Bit- und 6-Bit-Kanalerweiterung) und speichert eine Standard-PNG. Siehe [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) für die vollständige Werkzeugübersicht.

---

## API-Referenz

### gfx.h — Öffentliche Zeichen-API

Alle Koordinaten sind in Pixeln. Der Ursprung (0, 0) ist die obere linke Ecke. Alle Funktionen beschneiden stillschweigend auf die Bildschirmgrenzen (0–799 × 0–479). Farben sind RGB565-Werte, ausgedrückt in der natürlichen nativen Reihenfolge des Aufrufers.

**Farbhilfsfunktionen:**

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
| `gfx_init` | `void gfx_init(void)` | Platzhalter ohne Funktion (No-op). Muss nach `ek9716_init()` aufgerufen werden. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Füllt den gesamten Bildschirm mit 800×480. Sendet 480 Flush-Aufrufe (einen pro Zeile). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Zeichnet ein ASCII-Zeichen mit 12×24 px. Ein `c` außerhalb des Bereichs wird als `?` gezeichnet. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Zeichnet einen null-terminierten String von links nach rechts; stoppt am rechten Bildschirmrand. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Horizontale Linie mit `w` Pixeln, beginnend bei (`x`, `y`). |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Vertikale Linie mit `h` Pixeln. **Ein `gfx_flush()` pro Pixelzeile** — sehr hohe Linien in performancekritischen Pfaden vermeiden. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Leere Rechteckumrandung; zusammengesetzt aus 2 hlines + 2 vlines. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Gefülltes Rechteck; sendet `h` zeilenbreite Flush-Aufrufe. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(ENABLE_SNAPSHOT)* Snapshot-Datei öffnen, Header schreiben, mit Schwarz vorfüllen. Gibt `false` zurück, wenn die Datei nicht erstellt werden kann oder die Aufnahme bereits aktiv ist. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(ENABLE_SNAPSHOT)* Snapshot-Datei schließen. Gibt `false` zurück, wenn keine Aufnahme läuft. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(ENABLE_SNAPSHOT)* Gibt `true` zurück, solange die Snapshot-Datei geöffnet ist. |

### ek9716.h — API des Panel-Treibers

```c
esp_err_t ek9716_init(void);
void      ek9716_backlight(bool on);
void      ek9716_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`ek9716_init()` muss vor jedem `gfx_*`-Aufruf aus `app_main()` aufgerufen werden. `ek9716_flush()` ist ein internes Implementierungsdetail, das nur von `gfx.c` aufgerufen wird; es soll nicht direkt aus `main.c` aufgerufen werden. Der Parameter `len` ist eine **Pixelanzahl**, keine Byteanzahl.

---

## Zentrale Designentscheidungen

### Natürliches Querformat — keine Aufteilung in physikalische/logische Abmessungen

Das EK9716-Panel ist in seiner natürlichen Querformat-Ausrichtung verbaut. `SCREEN_WIDTH` = `TFT_PANEL_PHYSICAL_WIDTH` = 800 und `SCREEN_HEIGHT` = `TFT_PANEL_PHYSICAL_HEIGHT` = 480. `DISP_EK9716_ORIENTATION_LANDSCAPE` bewirkt kein `swap_xy` und keine Spiegelung — es ist eine reine Durchreichung. Dies steht im Gegensatz zu `esp32s3_4827s043c`, wo das 4,3"-Panel auf der Leiterplatte um 90° gedreht ist und eine Aufteilung der physikalischen und logischen Abmessungen erfordert. Siehe [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für das vollständige mathematische Modell für Ausrichtung und Rotation.

### PSRAM-Framebuffer (RGB-Parallelschnittstelle)

`esp_lcd_rgb_panel` benötigt einen persistenten Framebuffer im PSRAM (`fb_in_psram = true`). Die DMA-Engine liest diesen Puffer kontinuierlich ein, um den RGB-Parallelsbus zu bestücken — es gibt keinen Befehl "Sendebereich" wie bei SPI-Panels. `esp_lcd_panel_draw_bitmap()` kopiert neue Pixel in den PSRAM-Puffer, und das Display übernimmt die Änderungen beim nächsten Frame-Scan. Dies bedeutet auch, dass ein einziger Framebuffer (kein Double-Buffering) verwendet wird, um den PSRAM-Verbrauch in Grenzen zu halten.

### Gemeinsame Konvention von `gfx.c` über alle Boards hinweg

Die `gfx.c`-API und ihre interne Big-Endian-Konvention sind in jedem Board dieses Repositorys, das ein Display-Modul für die Factory-App besitzt (pibot_pendant_v1_0, esp32s3_4827s043c, esp32s3_8048s043c, esp32s3_8048s050c usw.), Byte für Byte identisch. Das einzige boardspezifische Element ist das `*_flush()`-Backend (`ek9716_flush()` hier im Vergleich zu `st7262_flush()`, `ili9341_flush()` usw. an anderer Stelle). Diese Portabilität ist beabsichtigt und sollte beim Portieren auf neue Boards beibehalten werden.

### Keine LVGL-Abhängigkeit

Die Factory-App rendert ihr gesamtes Menü ausschließlich mit dieser rohen `gfx`-API. Dadurch entfällt der Initialisierungsaufwand von LVGL, die Binärgröße bleibt für die Factory-Partition minimal und FreeRTOS-Task-Beschränkungen werden vermieden (LVGL ist in der Hauptfirmware auf Core 1 single-threaded). Die BSP-Komponente (`esp32s3_8048s070c_bsp`), die LVGL für die Hauptfirmware konfiguriert, ist eine völlig separate Komponente, die nicht in das Binary der Factory-App eingebunden wird.

---

## Abhängigkeiten und verwandte Module

```mermaid
graph LR
    THIS["esp32s3_8048s070c_factory_app_display\ngfx.c + ek9716.c"]

    MAIN["esp32s3_8048s070c_factory_app_main\nmain.c - Menü- und Aktionslogik"]
    STOR["esp32s3_8048s070c_factory_app_storage\nsdcard.c - Ein-/Aushängen der SD-Karte"]
    INPUT["esp32s3_8048s070c_factory_app_input\nTouch, Tasten, Encoder, Summer"]
    TOOLS["esp32s3_8048s070c_factory_app_tools\nsnap2png.py, Flash-Skripte"]
    RGBDRV["display_rgb_drivers\ndisp_ek9716 gemeinsame Komponente"]
    BSP["esp32s3_8048s070c_bsp\nboard_init + LVGL (nur Haupt-Firmware)"]
    PIBOT["pibot_pendant_v1_0_factory_app_display\nAnaloges Modul, ILI9341 SPI-Panel"]

    MAIN -->|"ruft alle gfx_*-Funktionen auf"| THIS
    THIS -->|"ek9716_flush → disp_ek9716_configure\n+ esp_lcd_panel_draw_bitmap"| RGBDRV
    THIS -.->|"ENABLE_SNAPSHOT:\nsnap_write nach /sdcard"| STOR
    TOOLS -.->|"snap2png.py konvertiert .raw → .png\ngenerate_font.py erzeugt die Schriftart neu"| THIS
    BSP -.-|"shares EK9716 HW driver but\nindependent app & LVGL context"| THIS
    INPUT -->|"touch events trigger redraws\norchestrated through main.c"| MAIN
    PIBOT -.-|"same gfx.c API contract\ndifferent LCD backend"| THIS

    style STOR stroke-dasharray: 5 5
    style TOOLS stroke-dasharray: 5 5
    style BSP stroke-dasharray: 5 5
    style PIBOT stroke-dasharray: 5 5
```

| Modul | Beziehung |
|--------|-------------|
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | **Konsument.** Ruft alle `gfx_*`-Funktionen auf, um das Factory-Recovery-Menü, die Fortschrittsbalken und die Statusmeldungen darzustellen. |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | **Laufzeitabhängigkeit (bedingt).** Wenn `ENABLE_SNAPSHOT` aktiv ist, muss die SD-Karte eingebunden sein, bevor `gfx_snapshot_begin()` aufgerufen wird. |
| [esp32s3_8048s070c_factory_app_input](esp32s3_8048s070c_factory_app_input.md) | **Gleichrangiges Modul.** Touch-Ereignisse steuern die Menüauswahl und die Anfragen zum Neuzeichnen in `main.c`, nicht direkt in diesem Modul. |
| [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) | **Entwicklungswerkzeuge.** `snap2png.py` konvertiert `.raw`-Snapshot-Dateien nach PNG; `generate_font.py` erzeugt `font12x24.c` neu. |
| [display_rgb_drivers](display_rgb_drivers.md) | **Hardware-Treiber.** Stellt die gemeinsame Komponente `disp_ek9716` bereit (RGB-Panel-Konfiguration + `esp_lcd_rgb_panel`-Initialisierung), die von `ek9716.c` verwendet wird. |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | **Gemeinsame Hardware, anderer Kontext.** Das BSP konfiguriert dasselbe EK9716-Panel zur Verwendung mit LVGL in der Haupt-Firmware; die Factory-App verwendet das BSP nicht. |
| [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | **Analoges Modul.** Factory-Display des PiBot Pendant v1.0 (ILI9341 SPI, 240×320). Derselbe `gfx.c`-API-Vertrag; anderes `ili9341.c`-Backend und andere Bildschirmabmessungen. |
