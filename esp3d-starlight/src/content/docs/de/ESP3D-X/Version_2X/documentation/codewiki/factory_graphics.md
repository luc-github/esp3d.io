---
title: "Factory Graphics-Modul"
---

# Factory Graphics-Modul

Das Modul `factory_graphics` ist eine minimale, in sich abgeschlossene 2D-Grafikbibliothek, die ausschließlich von der **Factory Application** verwendet wird. Sie stellt Zeichenprimitiven auf roher Pixelebene bereit, die direkt in den LCD-Controller schreiben — dabei LVGL und den UI-Stack der Hauptfirmware vollständig umgehen — und eignet sich damit für die Factory-Tests vor dem Booten, für Benutzeroberflächen zum Flashen der Firmware und für Snapshot-Aufnahmen während der Produktionsprüfung.

Jedes unterstützte Board hat eine eigene Kopie von `gfx.c`, die die einheitliche öffentliche API an den boardspezifischen LCD-Treiber und die Schriftgröße anpasst. Der API-Vertrag ist über alle Varianten hinweg identisch.

> **Verwandte Module:**
> - [factory_app.md](factory_app.md) — übergeordneter Einstiegspunkt und Orchestrierung der Factory Application
> - [factory_lcd_drivers.md](factory_lcd_drivers.md) — boardspezifische Flush-Funktionen des LCD-Treibers, die `gfx.c` kapselt
> - [factory_core.md](factory_core.md) — UI-Schicht, die die `draw_*`-Helfer aufruft, welche an dieses Modul weitergeben
> - [factory_tools.md](factory_app.md) — Tool `snap2png.py`, das rohe Snapshot-Dateien in PNG-Bilder konvertiert

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Werksanwendung"
        MAIN["factory_core<br/>(main.c)<br/>draw_header / draw_menu<br/>draw_progress / ..."]
    end

    subgraph "factory_graphics (gfx.c)"
        API["Öffentliche API<br/>gfx_init · gfx_clear<br/>gfx_draw_char · gfx_draw_string<br/>gfx_hline · gfx_vline<br/>gfx_rect · gfx_fill_rect"]
        FLUSH["gfx_flush()-Wrapper<br/>(intern)"]
        SNAP["Snapshot-Subsystem<br/>gfx_snapshot_begin/end<br/>gfx_snapshot_is_capturing<br/>snap_write() (intern)"]
        LINEBUF["Statisches line_buf[SCREEN_WIDTH]<br/>uint16_t - keine Heap-Allokierung"]
    end

    subgraph "factory_lcd_drivers"
        ST7796["st7796_flush()<br/>(SPI)"]
        ILI9341["ili9341_flush()<br/>(SPI)"]
        ILI9485["ili9485_flush()<br/>(RGB)"]
        ST7262["st7262_flush()<br/>(RGB parallel)"]
        RM68120["rm68120_flush()<br/>(I80)"]
        ST7796I80["st7796_i80_flush()<br/>(I80)"]
    end

    subgraph "Fonts (Compile-Zeit, pro Board)"
        F8["font8x16<br/>(480x272-Boards)"]
        F11["font11x21<br/>(320x480-Boards)"]
        F12["font12x24<br/>(800x480-Boards)"]
    end

    subgraph "Snapshot Output"
        RAWFILE["Rohe .snap-Datei<br/>auf SD-Karte<br/>(RGB565, zeilenweise)"]
        SNAP2PNG["snap2png.py<br/>(factory_tools)"]
        PNG["PNG-Vorschaubild"]
    end

    MAIN -->|Aufrufe| API
    API --> FLUSH
    API --> LINEBUF
    FLUSH -->|boardspezifisch| ST7796
    FLUSH -->|boardspezifisch| ILI9341
    FLUSH -->|boardspezifisch| ILI9485
    FLUSH -->|board-spezifisch| ST7262
    FLUSH -->|board-spezifisch| RM68120
    FLUSH -->|board-spezifisch| ST7796I80
    FLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    SNAP --> RAWFILE
    RAWFILE --> SNAP2PNG --> PNG
    API -->|Glyphensuche| F8
    API -->|Glyphensuche| F11
    API -->|Glyphensuche| F12
```

---

## Board-Varianten-Matrix

Jedes Board hat eine eigene `gfx.c` unter `boards/<board>/Factory/main/`. Die Implementierung ist strukturell identisch; nur der eingebundene LCD-Treiber-Header und der Header der Schriftart unterscheiden sich.

| Board | LCD-Treiber (Flush-Funktion) | Bus | Schriftart | Bildschirmgröße |
|---|---|---|---|---|
| `esp32_3248s035c` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32_3248s035r` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_4827s043c` | `ili9485_flush()` | RGB | `font8x16` | 480 x 272 |
| `esp32s3_8048_touch_lcd_7` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_8048s043c` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_8048s050c` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_8048s070c` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_bzm_tft35_gt911` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_hmi43v3` | `rm68120_flush()` | I80 | board-spezifisch | board-spezifisch |
| `esp32s3_zx3d50ce02s_usrc_4832` | `st7796_i80_flush()` | I80 | board-spezifisch | board-spezifisch |
| `pibot_pendant_v1_0` | `ili9341_flush()` | SPI | board-spezifisch | 240 x 320 |

> **Hinweis:** `SCREEN_WIDTH` und `SCREEN_HEIGHT` sind in der board-lokalen `hw_config.h` definiert. `gfx.c` hard-codiert Anzeigedimensionen nie — alle Größenangaben laufen über diese Makros.

---

## Komponentenbeziehungen

```mermaid
graph LR
    subgraph "Pro Board  boards/board/Factory/main/"
        GFX["gfx.c / gfx.h"]
        LCD["LCD-Treiber .c/.h<br/>(st7796 / ili9341 / st7262 / ...)"]
        FONT["Schriftarten-Bitmap .c/.h<br/>(font11x21 / font8x16 / font12x24)"]
        HW["hw_config.h<br/>SCREEN_WIDTH / SCREEN_HEIGHT<br/>FONT_WIDTH / FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
        MAIN_C["main.c<br/>(factory_core)"]
    end

    GFX -->|enthält| LCD
    GFX -->|enthält| FONT
    GFX -->|enthält| HW
    MAIN_C -->|"ruft gfx_*() auf"| GFX
    LCD -->|"SPI / RGB / I80-Übertragung"| DISPLAY["Physisches LCD"]
```

## Referenz der öffentlichen API

Alle folgenden Funktionen sind in `gfx.h` deklariert und haben bei allen Board-Varianten identische Signaturen.

### Initialisierung

#### `void gfx_init(void)`

Initialisiert das Grafik-Subsystem. Derzeit ein Platzhalter ohne Funktion — die Snapshot-Aufnahme wird bei Bedarf über `gfx_snapshot_begin()` geöffnet. Muss einmal vor jeder anderen `gfx_*`-Funktion aufgerufen werden.

---

### Primitive Zeichenoperationen

Alle Farben sind 16-Bit-**RGB565** in der Byteschriftfolge des Hosts (nativer Byteschriftfolge). Das Modul erledigt intern das Byte-Swapping für SPI-Displays, bevor die Daten an die Hardware gesendet werden.

#### `void gfx_clear(uint16_t color)`

Füllt den gesamten Bildschirm mit einer einfarbigen Fläche. Verwendet den statischen `line_buf` und schreibt zeilenweise, um große Stack-Allokationen zu vermeiden.

| Parameter | Beschreibung |
|---|---|
| `color` | Füllfarbe in RGB565 (Byteschriftfolge des Hosts) |

---

#### `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)`

Zeichnet ein einzelnes ASCII-Zeichen (0x20-0x7E) an der Pixelposition `(x, y)`. Nicht darstellbare Zeichen werden durch `?` ersetzt. Die Glyphe wird in einen temporären Stack-Puffer (`FONT_WIDTH x FONT_HEIGHT` Pixel) gerendert und anschließend mit einem einzigen LCD-Schreibaufruf ausgegeben.

| Parameter | Beschreibung |
|---|---|
| `x`, `y` | Obere linke Ecke der Zeichenzelle, in Pixel |
| `c` | Zu renderndes ASCII-Zeichen |
| `fg` | Vordergrundfarbe (Tintenfarbe), RGB565 |
| `bg` | Hintergrundfarbe, RGB565 |

**Clipping:** Zeichen, die über den rechten oder unteren Rand hinausragen, werden an der Bildschirmgrenze abgeschnitten. Wenn `x < 0` oder `y < 0` ist, wird das Zeichen vollständig übersprungen.

---

#### `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)`

Zeichnet einen null-terminierten String, indem `gfx_draw_char()` für jedes Zeichen aufgerufen wird, wobei `x` pro Zeichen um `FONT_WIDTH` weitergeschaltet wird. Hält am rechten Bildschirmrand, ohne umzubrechen.

| Parameter | Beschreibung |
|---|---|
| `x`, `y` | Position der Grundlinie des ersten Zeichens, in Pixel |
| `str` | Null-terminierter ASCII-String |
| `fg`, `bg` | Vorder- und Hintergrundfarben, RGB565 |

---

#### `void gfx_hline(int x, int y, int w, uint16_t color)`

Zeichnet eine horizontale Linie der Breite `w`, beginnend bei `(x, y)`. Füllt `line_buf` mit der Farbe und veranlasst einen einzigen LCD-Flush. Wird auf die Bildschirmgrenzen beschnitten.

| Parameter | Beschreibung |
|---|---|
| `x`, `y` | Startposition |
| `w` | Breite in Pixel |
| `color` | Linienfarbe in RGB565 |

---

#### `void gfx_vline(int x, int y, int h, uint16_t color)`

Zeichnet eine vertikale Linie der Höhe `h`, beginnend bei `(x, y)`. Veranlasst pro Zeile einen einzelnen Ein-Pixel-Flush. Wird auf die Bildschirmgrenzen beschnitten.

| Parameter | Beschreibung |
|---|---|
| `x`, `y` | Startposition |
| `h` | Höhe in Pixel |
| `color` | Linienfarbe in RGB565 |

---

#### `void gfx_rect(int x, int y, int w, int h, uint16_t color)`

Zeichnet einen leeren Rechtecksumriss. Intern zusammengesetzt aus vier Aufrufen von `gfx_hline()` und `gfx_vline()`: obere Kante, untere Kante, linke Kante, rechte Kante.

| Parameter | Beschreibung |
|---|---|
| `x`, `y` | Obere linke Ecke |
| `w`, `h` | Breite und Höhe in Pixel |
| `color` | Rahmenfarbe in RGB565 |

---

#### `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)`

Zeichnet ein einfarbig gefülltes Rechteck. Füllt `line_buf` einmal mit der Farbe und schreibt dann zeilenweise. Wird auf die Bildschirmgrenzen beschnitten.

| Parameter | Beschreibung |
|---|---|
| `x`, `y` | Obere linke Ecke |
| `w`, `h` | Breite und Höhe in Pixel |
| `color` | Füllfarbe in RGB565 |

---

### Snapshot-API

Das Snapshot-Subsystem wird nur dann mit einkompiliert, wenn `ENABLE_SNAPSHOT` zur Build-Zeit definiert ist. Fehlt das Makro, geben `gfx_snapshot_begin()` und `gfx_snapshot_end()` `false` zurück und `gfx_snapshot_is_capturing()` gibt `false` zurück — alle anderen Zeichenfunktionen verhalten sich normal.

#### `bool gfx_snapshot_begin(const char *filepath)`

Öffnet eine rohe Binärdatei unter `filepath` (muss ein Pfad auf einem eingebundenen Dateisystem sein, typischerweise die SD-Karte) und beginnt, alle `gfx_flush()`-Aufrufe abzufangen, um die Pixeldaten gleichzeitig mit der Bildschirmausgabe in die Datei zu spiegeln.

Die Datei wird beim Öffnen sofort vorbelegt und mit Nullen gefüllt, damit jeder Bereich, der nicht ausdrücklich neu gezeichnet wird, schwarz bleibt und keine Datenmüll enthält.

| Parameter | Beschreibung |
|---|---|
| `filepath` | Vollständiger Pfad zur Ausgabedatei, z. B. `/sdcard/snap0001.snap` |

**Rückgabe:** `true` bei Erfolg; `false`, wenn bereits eine Aufnahme läuft oder die Datei nicht erstellt werden kann (Fehler wird über `ESP_LOGE` protokolliert).

**Geschriebenes Dateiformat:**
```
Offset  0 : uint32_t  width   (little-endian)
Offset  4 : uint32_t  height  (little-endian)
Offset  8 : uint16_t  pixels[height][width]   native RGB565, row-major
```
Gesamtgröße der Datei: `8 + SCREEN_WIDTH x SCREEN_HEIGHT x 2` Bytes.

> **Verantwortung des Aufrufers:** Nach dem Aufruf von `gfx_snapshot_begin()` muss der Aufrufer eine vollständige Nezeichnung des Bildschirms auslösen, bevor `gfx_snapshot_end()` aufgerufen wird. Nur Zeichenoperationen, die in diesem Zeitfenster ausgeführt werden, werden erfasst.

---

#### `bool gfx_snapshot_end(void)`

Schließt die Snapshot-Datei und beendet das Abfangen von Pixeln.

**Rückgabe:** `true` bei Erfolg; `false`, wenn keine Aufnahme lief.

---

#### `bool gfx_snapshot_is_capturing(void)`

Gibt `true` zurück, wenn derzeit eine Snapshot-Datei geöffnet ist und Pixeldaten erfasst werden.

---

## Datenfluss

### Normaler Zeichenpfad

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as LCD-Treiber (st7796 / st7262 / ...)
    participant HW as Physisches Display

    APP->>GFX: gfx_draw_string(x, y, "Hello", fg, bg)
    loop pro Zeichen
        GFX->>GFX: gfx_draw_char() - char_buf auf dem Stack erstellen
        GFX->>GFX: gfx_flush(x, y, x1, y1, char_buf, count)
        GFX->>LCD: st7796_flush() / st7262_flush() / ...
        LCD->>HW: SPI / RGB / I80 Pixelübertragung
    end
```

### Pfad der Snapshot-Aufnahme

```mermaid
sequenceDiagram
    participant APP as .factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as LCD-Treiber
    participant FILE as .snap-Datei auf der SD-Karte

    APP->>GFX: gfx_snapshot_begin("/sdcard/snap0001.snap")
    GFX->>FILE: fopen() - 8-Byte-Header schreiben, mit Nullen vorfüllen

    note over APP,FILE: Aufrufer löst ein vollständiges Neuzeichnen des Bildschirms aus

    APP->>GFX: gfx_clear(BLACK)
    GFX->>GFX: gfx_flush() wird pro Zeile aufgerufen
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek auf den Zeilenoffset, fwrite nativer RGB565-Daten

    APP->>GFX: gfx_draw_string(...)
    GFX->>GFX: gfx_flush() wird pro Zeichen aufgerufen
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek auf den Zeichenbereich, fwrite

    APP->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()

    note over FILE: .snap-Datei auf der SD-Karte vollständig
    note over FILE: factory_tools snap2png.py konvertiert nach PNG
```

### Ablauf der Farbcodierung

```mermaid
flowchart LR
    A["API-Aufruf<br/>color = native RGB565<br/>(Byteordnung des Hosts)"]
    B["Byte-Tausch für die SPI-Leitung<br/>swapped = (color >> 8) | (color << 8)"]
    C["Gespeichert in line_buf / char_buf"]
    D["gfx_flush() an den LCD-Treiber<br/>(Big-Endian auf der SPI-Leitung)"]
    E["snap_write()<br/>Zurücktauschen ins native Format<br/>native = (sw >> 8) | (sw << 8)"]
    F["In die .snap-Datei geschrieben<br/>(natives RGB565 LE)"]

    A --> B --> C --> D
    C --> E --> F
```

> **Warum zwei Byte-Swaps?** SPI-LCD-Controller erwarten Big-Endian-RGB565 auf der Leitung. Die Rendering-Puffer enthalten vorgetauschte Daten, die direkt für den LCD-Treiber bestimmt sind. Der Snapshot-Writer erhält dieselben vorgetauschten Puffer und macht den Swap rückgängig, bevor er auf dem Datenträger speichert; so entsteht natives Little-Endian-RGB565, das `snap2png.py` direkt ohne weitere Umwandlung lesen kann.

---

## Interne Design-Notizen

### Statischer Zeilenpuffer

Ein einzelnes `static uint16_t line_buf[SCREEN_WIDTH]` wird gemeinsam von `gfx_clear()`, `gfx_hline()` und `gfx_fill_rect()` verwendet. Dadurch entfallen alle Heap-Allokationen in den heißen Rendering-Pfaden, und der Speicherverbrauch bleibt in der eingeschränkten Umgebung der Factory-App vorhersehbar.

Der Zeichenpfad für Buchstaben verwendet einen lokalen **Stack**-Puffer von `FONT_WIDTH x FONT_HEIGHT` Pixeln (maximal 288 Bytes für font12x24). Alle Puffer bleiben innerhalb der sicheren Allokationsgrenzen für die ESP32-Factory-Umgebung.

### Keine LVGL-Abhängigkeit

`gfx.c` hat keinerlei Abhängigkeit von LVGL. Das ist absichtlich so: Die Factory-App startet vor der Hauptanwendung, initialisiert weder den LVGL-Scheduler noch den LVGL-Task und benötigt eine einfache, deterministische Pixelausgabe mit minimalem Initialisierungsaufwand. Zum UI-System der Haupt-Firmware siehe [display_core.md](ui_core.md).

### Clipping

Jedes Zeichenprimitiv prüft die Koordinaten und schneidet sie ab, bevor `gfx_flush()` aufgerufen wird. Koordinaten, die vollständig außerhalb von `[0, SCREEN_WIDTH) x [0, SCREEN_HEIGHT)` liegen, erzeugen keine Ausgabe, ohne dabei abzustürzen.

### Berechnung des Snapshot-Byte-Offsets

```c
long offset = SNAP_HEADER_SIZE + (long)(row * SCREEN_WIDTH + x0) * 2;
fseek(s_snap_file, offset, SEEK_SET);
```

`fseek()` wird einmal pro aktualisierter Zeile innerhalb des gezeichneten Bereichs aufgerufen. Dieses Schreibmodell mit direktem Zugriff ermöglicht es einzelnen Zeichenaufrufen (Zeichen, Rechtecke), nur ihren eigenen Bereich der Datei zu aktualisieren, ohne einen vollständigen Framebuffer im RAM zu benötigen.

### Vorabreservierung des Snapshots

`gfx_snapshot_begin()` schreibt den vollständigen Pixelbereich `SCREEN_WIDTH x SCREEN_HEIGHT x 2` als Nullen in 512-Byte-Chunks. Dies garantiert ein vollständiges, gültiges Bild, selbst wenn der Aufrufer nicht jedes Pixel neu zeichnet, und vermeidet undefinierte Daten in nicht verwendeten Bildschirmbereichen.

---

## Dateispeicherorte

```
boards/
├── esp32_3248s035c/Factory/main/gfx.c           ST7796 / font11x21
├── esp32_3248s035r/Factory/main/gfx.c           ST7796 / font11x21
├── esp32s3_4827s043c/Factory/main/gfx.c         ILI9485 / font8x16
├── esp32s3_8048_touch_lcd_7/Factory/main/gfx.c  ST7262  / font12x24
├── esp32s3_8048s043c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s050c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s070c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_bzm_tft35_gt911/Factory/main/gfx.c   ST7796  / font11x21
├── esp32s3_hmi43v3/Factory/main/gfx.c           RM68120 / board-specific font
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c  ST7796 I80 / board-specific font
└── pibot_pendant_v1_0/Factory/main/gfx.c        ILI9341 / board-specific font
```

---

## Zusammenfassung der Abhängigkeiten

```mermaid
graph TD
    GFX["gfx.c"]

    GFX --> GFX_H["gfx.h<br/>Deklarationen der öffentlichen API"]
    GFX --> HW_CFG["hw_config.h<br/>SCREEN_WIDTH, SCREEN_HEIGHT<br/>FONT_WIDTH, FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
    GFX --> LCD_DRV["Header des Board-LCD-Treibers<br/>st7796.h / ili9341.h / st7262.h / ili9485.h / ..."]
    GFX --> FONT_H["Schriftarten-Header<br/>font11x21.h / font8x16.h / font12x24.h<br/>stellt font_get_glyph() bereit"]
    GFX -->|"nur ENABLE_SNAPSHOT"| STDIO["stdio.h  errno.h  esp_log.h"]
    GFX --> STRING["string.h - memset für das Vorfüllen des Snapshots"]
```

| Header / Bibliothek | Rolle |
|---|---|
| `gfx.h` | Öffentliche API-Deklarationen (eingebunden von `main.c` und anderen Aufrufern) |
| `hw_config.h` | Makros für Bildschirm- und Schriftabmessungen (boardspezifische Werte) |
| `st7796.h` / `ili9341.h` / `st7262.h` / `ili9485.h` | Deklaration der Flush-Funktion des LCD-Treibers |
| `font11x21.h` / `font8x16.h` / `font12x24.h` | Bitmap-Tabellen der Glyphen und `font*_get_glyph()`-Lookup |
| `<string.h>` | `memset()` zum Vorfüllen der Snapshot-Datei |
| `<stdio.h>`, `<errno.h>` | I/O der Snapshot-Datei (`fopen`, `fwrite`, `fseek`, `fclose`) |
| `esp_log.h` | Statusmeldungen des Snapshots (`ESP_LOGI` / `ESP_LOGE` / `ESP_LOGW`) |
