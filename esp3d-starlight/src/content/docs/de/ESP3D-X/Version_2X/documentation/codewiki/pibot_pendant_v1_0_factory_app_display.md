---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

Anzeigesubsystem für die PiBot Pendant V1.0 Werksanwendung. Es stellt einen zweischichtigen Stack bereit — eine Zeichen-API (`gfx.c`), die auf einem minimalen ILI9341-SPI-Treiber (`ili9341.c`) sitzt —, mit dem die Werksanwendung ihre interaktive Menü-Benutzeroberfläche, Fortschrittsanzeigen und Diagnosebildschirme rendert. Ein optionales Snapshot-Subsystem (wird eingekompiliert, wenn `ENABLE_SNAPSHOT` definiert ist) leitet jeden gerenderten Frame in eine Rohdatei auf der SD-Karte weiter, damit das Tool `snap2png.py` einen PNG-Audit-Trail der Werksprüfergebnisse erstellen kann.

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Komponentenbeschreibungen](#komponentenbeschreibungen)
   - [gfx.c — Grafik-Abstraktionsschicht](#gfxc--grafik-abstraktionsschicht)
   - [ili9341.c — ILI9341-SPI-Anzeigetreiber](#ili9341c--ili9341-spi-anzeigetreiber)
3. [API-Referenz](#api-referenz)
   - [Zeichen-API (gfx.h)](#zeichen-api-gfxh)
   - [Treiber-API (ili9341.h)](#treiber-api-ili9341h)
4. [Datenfluss](#datenfluss)
   - [Normaler Render-Pfad](#normaler-render-pfad)
   - [Snapshot-Aufzeichnungspfad](#pfad-der-snapshot-aufnahme)
5. [Snapshot-Dateiformat](#dateiformat-des-snapshots)
6. [Initialisierungssequenz des ILI9341](#initialisierungssequenz-des-ili9341)
7. [Speicherdesign](#speicherdesign)
8. [Hardwarekonfiguration](#hardware-konfiguration)
9. [Farbcodierung und Byte-Reihenfolge](#farbcodierung-und-byte-reihenfolge)
10. [Modulbeziehungen](#modulbeziehungen)

---

## Architekturübersicht

Das Modul ist ein in sich geschlossener Anzeigestack, der vom LVGL-basierten Benutzeroberflächensystem der Haupt-Firmware isoliert ist. Er arbeitet vollständig im Kontext des einzelnen Tasks der Werksanwendung — kein LVGL, keine DMA-Callbacks, keine FreeRTOS-Warteschlangen. Alle SPI-Übertragungen verwenden synchrones Polling (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Factory-Anwendung (pibot_pendant_v1_0_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["pibot_pendant_v1_0_factory_app_display"]
        GFX["gfx.c\nGrafik-Abstraktionsschicht\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Snapshot-Subsystem\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ILI["ili9341.c\nILI9341-SPITreiber\n───────────────────────\nili9341_init / ili9341_flush\nili9341_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI-Master\n(Polling-Modus)"]
        TFT["ILI9341 TFT\n240×320 RGB565"]
        SD["SD-Karte\n(Snapshot-Dateien)"]
    end

    MAIN -->|"gfx_*-Aufrufe"| GFX
    GFX -->|"gfx_flush()-Wrapper"| ILI
    GFX -.->|"snap_write()\n[bei Aufnahme]"| SNAP
    SNAP -.->|"fwrite()"| SD
    ILI -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Verantwortlichkeiten der Schichten

| Schicht | Datei | Rolle |
|-------|------|------|
| **Zeichen-API** | `gfx.c` | Primitive auf Pixelebene; Verwaltung des Byte-Swap; Snapshot-Tee |
| **Hardware-Treiber** | `ili9341.c` | SPI-Bus-Setup; ILI9341-Registersequenzen; Übertragung in Chunks |
| **Schriftartdaten** | `font8x16.h` | Eingebettete 8×16-Bitmap-Schriftart, auf die über `font8x16_get_glyph()` zugegriffen wird |
| **Pin-Konfiguration** | `hw_config.h` | `TFT_*`-GPIO/SPI-Makros; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Komponentenbeschreibungen

### gfx.c — Grafik-Abstraktionsschicht

`gfx.c` stellt das vollständige Zeichen-Vokabular bereit, das vom UI-Renderer der Werksanwendung verwendet wird. Die Design-Prioritäten sind:

- **Keine dynamische Speicherallokierung** im heißen Zeichenpfad — ein `static uint16_t line_buf[SCREEN_WIDTH]` wird für alle Linien-, Füll- und Löschoperationen wiederverwendet.
- **Einheitlicher Byte-Swap** — jeder Farbwert wird genau einmal vom Host-Endianness in das SPI-Big-Endian-Format (das Übertragungsformat des ILI9341) getauscht, bevor er in `line_buf` oder `char_buf` geschrieben wird.
- **Transparenter Snapshot-Tee** — der einzige interne `gfx_flush()`-Wrapper ruft sowohl `ili9341_flush()` als auch (bei aktiver Aufzeichnung) `snap_write()` auf, sodass keine Zeichenaufrufstelle mit dem Snapshotting vertraut sein muss.

`gfx_init()` ist absichtlich leer. Der ILI9341-Treiber muss vor jedem Zeichenaufruf separat über `ili9341_init()` initialisiert werden.

#### Snapshot-Subsystem (`ENABLE_SNAPSHOT`)

Wenn `ENABLE_SNAPSHOT` zur Compile-Zeit definiert ist, erhält `gfx.c` einen dateibasierten Framebuffer-Tee:

- `gfx_snapshot_begin(filepath)` öffnet eine Datei, schreibt einen 8 Byte langen Header und füllt den Pixelbereich mit Nullen (schwarz) vor. Anschließend wird vom Aufrufer eine **vollständige Neuzenung des Bildschirms** erwartet, um die Datei zu füllen.
- Jeder folgende `gfx_flush()`-Aufruf schreibt seine Pixeldaten über `snap_write()` in die offene Datei und tauscht die Bytes zurück vom SPI-Big-Endian-Format ins native RGB565.
- `gfx_snapshot_end()` schließt die Datei.
- `snap_write()` verwendet `fseek`, um jede Zeile am richtigen Datei-Offset zu positionieren (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), sodass Aktualisierungen von Teilbereichen in der richtigen Zeile landen, ohne einen vollständigen Puffer anzulegen.

Die rohe Snapshot-Datei wird offline vom `snap2png.py`-Skript von [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) verarbeitet, das die Abmessungen aus dem Header liest und den RGB565-Pixelstrom in ein Standard-PNG umwandelt.

---

### ili9341.c — ILI9341-SPI-Anzeigetreiber

`ili9341.c` ist ein minimaler SPI-Treiber nur für die Werksanwendung für den ILI9341-TFT-Controller. Er verwendet nicht den gemeinsamen Hardware-Treiber aus [`display_spi_drivers`](display_drivers_spi.md), sondern stellt eine schlanke, eigenständige Implementierung bereit, die zur Werksanwendung passt (kein LVGL, keine ESP-LCD-Panel-API-Abstraktion).

**Wichtige Designentscheidungen:**

- Verwendet `spi_device_polling_transmit` — synchron, ohne Abhängigkeiten von DMA-Callbacks, vorhersagbare Latenz in einem Single-Task-Kontext ohne RTOS-Anforderungen.
- Ruft `spi_bus_free()` vor `spi_bus_initialize()` auf, um den Fall abzudecken, in dem die SPI2-Peripherie nach dem Software-Reset der vorherigen Firmware ihren Zustand behält.
- Pixeldaten werden in **Chunks mit 4096 Bytes** gesendet, um innerhalb der Grenzen für die SPI-DMA-Übertragungsgröße zu bleiben.
- Die Hintergrundbeleuchtung bleibt während `ili9341_init()` ausgeschaltet (`gpio_set_level(TFT_LED, 0)`), damit der Benutzer keine teilweisen Initialisierungsframes sieht; der Aufrufer aktiviert sie danach mit `ili9341_backlight(true)`.
- Die Display-Inversion (`0x21`) ist standardmäßig aktiviert, da die meisten ILI9341-Panels sie für eine korrekte Farbwiedergabe benötigen. Ein Kommentar im Quellcode weist Hardware-Portierer auf die korrekten Einstellungen hin, die bei invertierten Farben nötig sind.
- Der DC-GPIO (Data/Command) wird direkt von `lcd_cmd()` (DC=0) und `lcd_data()` (DC=1) vor jeder SPI-Transaktion angesteuert.

---

## API-Referenz

### Zeichen-API (gfx.h)

Alle Koordinaten sind Pixel relativ zur oberen linken Ecke `(0, 0)`. Alle Funktionen beschneiden stillschweigend auf die Bildschirmgrenzen — kein Aufruf führt zu einer SPI-Übertragung außerhalb des Bereichs.

| Funktion | Signatur | Beschreibung |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Platzhalter; derzeit ein No-op. `ili9341_init()` vor dem Zeichnen separat aufrufen. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Füllt den gesamten Bildschirm mit einer einfarbigen RGB565-Farbe. Zeilenweises Rendern mit `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Zeichnet ein einzelnes Zeichen 8×16 bei `(x, y)` mit Vorder- und Hintergrundfarbe. Nicht darstellbare Zeichen werden durch `?` ersetzt. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Zeichnet einen nullterminierten String von links nach rechts. Hält an, wenn das nächste Zeichen `SCREEN_WIDTH` überschreiten würde. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Zeichnet eine horizontale Linie der Breite `w`, beginnend bei `(x, y)`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Zeichnet eine vertikale Linie der Höhe `h`, beginnend bei `(x, y)`. Sendet einen Pixel pro Flush-Aufruf. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Zeichnet einen leeren Rechteckrahmen mit vier Linienaufrufen. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Zeichnet ein gefülltes Rechteck, zeilenweise mit `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Erfordert `ENABLE_SNAPSHOT`)* Öffnet eine rohe Capture-Datei. Gibt `false` zurück, wenn bereits aufgezeichnet wird oder die Datei nicht erstellt werden kann. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Erfordert `ENABLE_SNAPSHOT`)* Schließt die Capture-Datei. Gibt `false` zurück, wenn derzeit nicht aufgezeichnet wird. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Erfordert `ENABLE_SNAPSHOT`)* Gibt `true` zurück, wenn derzeit eine Snapshot-Datei offen ist. |

### Treiber-API (ili9341.h)

| Funktion | Signatur | Beschreibung |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | Konfiguriert die GPIO-Pins, initialisiert SPI-Bus und Gerät, führt die Startsequenz des ILI9341 aus. Gibt bei Erfolg `ESP_OK` zurück. |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | Aktiviert (`true`) oder deaktiviert (`false`) den GPIO der TFT-Hintergrundbeleuchtung. |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Legt das Adressfenster für Spalte/Zeile fest und überträgt `len` RGB565-Pixel in Chunks mit 4096 Bytes. Die Daten müssen bereits in der SPI-Big-Endian-Byte-Reihenfolge vorliegen. |

Die statischen Funktionen `lcd_cmd()`, `lcd_data()` und `lcd_data_byte()` sind intern in `ili9341.c` und nicht Teil der öffentlichen Schnittstelle.

---

## Datenfluss

### Normaler Render-Pfad

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant S as ESP-IDF SPI
    participant D as ILI9341 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop für jede Zeile
        G->>G: Farbwert bytevertauscht in line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>I: ili9341_flush(x0, y0, x1, y1, data, len)
        I->>S: lcd_cmd(0x2A) - Spaltenadresse
        I->>S: lcd_data(col_data, 4)
        I->>S: lcd_cmd(0x2B) - Zeilenadresse
        I->>S: lcd_data(row_data, 4)
        I->>S: lcd_cmd(0x2C) - Speicherschreiben
        loop Blöcke von 4096 Bytes
            I->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Pfad der Snapshot-Aufnahme

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant SD as SD-Karten-Datei

    M->>G: gfx_snapshot_begin("/sdcard/snap_001.raw")
    G->>SD: fopen() → 8-Byte-Header schreiben → mit Nullen vorfüllen (schwarz)
    G-->>M: true

    note over M: Vollständiges Neuzeichnen des Bildschirms beginnt

    loop bei jedem Zeichenaufruf
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>I: ili9341_flush(…) - Anzeige aktualisiert
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek auf Zeilenoffset → Bytes entswappen → fwrite Pixel
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: Rohdatei bereit für snap2png.py
```

---

## Dateiformat des Snapshots

Die Rohdatei des Snapshots, die von `gfx_snapshot_begin` / `gfx_snapshot_end` erzeugt wird, hat das folgende binäre Layout:

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (e.g. 240)
4        4        uint32 LE     Screen height (e.g. 320)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Gesamtgröße der Datei** (240×320-Bildschirm): `8 + 240 × 320 × 2 = 153,608 bytes`

Die Funktion `snap_write()` macht den SPI-Big-Endian-Byte-Swap rückgängig, den die Zeichenfunktionen in `gfx.c` anwenden, bevor in die Datei geschrieben wird, sodass die gespeicherten Werte native-endian im RGB565-Format vorliegen, wie sie von Standard-Bildtools verwendet werden.

Das Skript `snap2png.py` aus [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) liest dieses Format und erzeugt eine Standard-PNG-Datei.

---

## Initialisierungssequenz des ILI9341

`ili9341_init()` konfiguriert GPIO und SPI, bevor die Start-Registersequenz des ILI9341 ausgeführt wird:

```mermaid
flowchart TD
    A["GPIO-Konfiguration\nDC-Pin + LED-Pin als OUTPUT\nHintergrundbeleuchtung während der Initialisierung AUS"] --> B
    B["spi_bus_free(TFT_HOST)\nVeralteten SPI-Zustand der vorherigen Firmware entfernen"] --> C
    C["spi_bus_initialize(TFT_HOST)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = TFT_SPI_FREQ_HZ, CS = TFT_CS"] --> E
    E["CMD 0x01 - Software-Reset\n⏱ Verzögerung 150 ms"] --> F
    F["CMD 0x11 - Sleep Out\n⏱ Verzögerung 120 ms"] --> G
    G["CMD 0x3A + 0x55\nPixelformat = 16-Bit RGB565"] --> H
    H["CMD 0x21 - Display-Inversion EIN\nFür korrekte Farben auf den meisten ILI9341-Paneln erforderlich\nAuf 0x20 ändern, wenn die Farben invertiert wirken"] --> I
    I["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMemory Access Control - legt die Ausrichtung fest"] --> J
    J["CMD 0x29 - Display EIN\n⏱ Verzögerung 50 ms"] --> K
    K["Initialisierung abgeschlossen\nAufrufer ruft ili9341_backlight(true) auf"]
```

**Zuordnung der Rotation (MADCTL-Byte über `SCREEN_ROTATION`):**

| `SCREEN_ROTATION` | MADCTL | Ausrichtung |
|:-----------------:|--------|-------------|
| 0 | `0x28` | Querformat |
| 1 | `0x48` | Hochformat |
| 2 | `0xE8` | Querformat invertiert |
| 3 | `0x88` | Hochformat invertiert |

---

## Speicherdesign

Dieses Modul ist darauf ausgelegt, innerhalb des begrenzten DRAM-Budgets der Werksanwendung zu arbeiten (kein WiFi-Stack, kein Bluetooth, aber trotzdem ein ressourcenbegrenzter ESP32).

```mermaid
graph LR
    subgraph Static_BSS["Statisch / BSS - keine Heap-Kosten"]
        LB["line_buf[SCREEN_WIDTH]\n240 × 2 = 480 Bytes\nWird in ALLEN Zeichenaufrufen wiederverwendet"]
        SF["s_snap_file  FILE*\nnur bei ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - wird pro Aufruf zugewiesen und bei der Rückgabe freigegeben"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n8 × 16 × 2 = 256 Bytes\nnur gfx_draw_char"]
        TX["spi_transaction_t  ~32 Bytes\nnnere Schleife von ili9341_flush"]
    end
```

**Eingehalten werden folgende wesentlichen Randbedingungen:**

- Kein `malloc()` / `new` in einem Zeichenpfad.
- `char_buf` (256 Bytes) ist die größte Stack-Allokierung pro Aufruf; sie liegt innerhalb der 512-Byte-Sicherheitsgrenze, die in den Speicherrichtlinien des Projekts definiert ist.
- `line_buf` ist ein statisches Element auf Modulebene — derselbe Puffer wird für jede Zeile jeder Füll- oder Löschoperation wiederverwendet, wodurch sowohl der Allokations-Overhead als auch das Fragmentierungsrisiko entfallen.
- `snap_write()` verwendet `fseek`/`fwrite` in einer engen Pixel-Schleife ohne zwischengeschalteten Heap-Puffer; das interne Puffern der SD-Karte übernimmt die I/O-Effizienz.

---

## Hardware-Konfiguration

Alle Pin-Zuweisungen und die Display-Geometrie werden zur Compile-Zeit aus `hw_config.h` aufgelöst. Die Werksanwendung unterstützt keine Rekonfiguration zur Laufzeit.

| Makro | Zweck |
|-------|---------|
| `TFT_HOST` | ESP32-SPI-Host (`SPI2_HOST` / `SPI3_HOST`) |
| `TFT_MOSI` | GPIO: SPI Master-Out (Daten an das Display) |
| `TFT_MISO` | GPIO: SPI Master-In (typischerweise `-1`; das Display ist nur schreibend) |
| `TFT_CLK` | GPIO: SPI-Takt |
| `TFT_CS` | GPIO: Chip Select (aktiv low) |
| `TFT_DC` | GPIO: Auswahl Daten/Befehl (low = Befehl, high = Daten) |
| `TFT_LED` | GPIO: Aktivierung der Hintergrundbeleuchtung |
| `TFT_SPI_FREQ_HZ` | SPI-Taktfrequenz in Hz |
| `SCREEN_WIDTH` | Displaybreite in Pixeln (z. B. 240) |
| `SCREEN_HEIGHT` | Displayhöhe in Pixeln (z. B. 320) |
| `SCREEN_ROTATION` | Rotationsindex 0–3 (siehe Rotationszuordnung oben) |
| `FONT_WIDTH` | Breite der Zeichenzelle in Pixeln (8) |
| `FONT_HEIGHT` | Höhe der Zeichenzelle in Pixeln (16) |
| `FONT_BYTES_PER_ROW` | Bytes pro Glyphenzeile in der Bitmap `font8x16` |

Die vollständige Hardware-Schaltplanung und Pin-Belegung finden Sie in der [Hardware-Dokumentation zum PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## Farbcodierung und Byte-Reihenfolge

Wenn Sie Rendering-Code lesen oder ändern, ist es wichtig, die Byte-Swap-Pipeline zu verstehen:

```mermaid
flowchart LR
    APP["Anwendungsfarbe\nRGB565 Host-Endian\nz. B. 0xF800 = Rot"]
    -->|"(c >> 8) | (c << 8)\nbyte-swap in gfx.c"| BUF
    BUF["SPI-Puffer / line_buf\nRGB565 Big-Endian\nz. B. 0x00F8 = Rot auf der Leitung"]
    -->|"ili9341_flush()\nMOSI-Leitung"| PANEL
    PANEL["ILI9341-Panel\ndecodiert RGB565 korrekt\nzeigt rotes Pixel an"]

    BUF -->|"snap_write()\n(sw >> 8) | (sw << 8)\nun-swap"| FILE
    FILE["Rohe Snapshot-Datei\nRGB565 nativer Endian\nbereit für snap2png.py"]
```

- **Jede Farbe wird innerhalb von `gfx.c` genau einmal byte-getauscht**, bevor sie in `line_buf` oder `char_buf` gelangt.
- `ili9341_flush()` empfängt bereits getauschte Daten und überträgt sie unverändert über SPI.
- `snap_write()` empfängt die getauschten Daten von `gfx_flush()` und **enttauscht** sie, bevor sie in die Datei geschrieben wird; dadurch wird RGB565 in nativer Byte-Reihenfolge wiederhergestellt, was für Offline-Verarbeitungstools geeignet ist.

---

## Modulbeziehungen

```mermaid
graph TB
    subgraph Parent["pibot_pendant_v1_0_factory_app"]
        DISP["pibot_pendant_v1_0_factory_app_display\n(dieses Modul)"]
        MAIN_MOD["pibot_pendant_v1_0_factory_app_main"]
        INPUT["pibot_pendant_v1_0_factory_app_input"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools"]
    end

    MAIN_MOD -->|"gfx_* Zeichenaufrufe"| DISP
    DISP -.->|"Snapshot-.raw-Dateien\n(ENABLE_SNAPSHOT)"| STORAGE
    TOOLS -.->|"snap2png.py liest\nrohe Snapshot-Dateien"| STORAGE
    INPUT -->|"Button-/Touch-Ereignisse\nlösen eine UI-Neuzeichnung aus"| MAIN_MOD

    subgraph Bootloader["pibot_pendant_v1_0_bootloader"]
        BL["custom_bootloader/hooks.c\nStartet die Factory-App"]
    end
    BL --> MAIN_MOD

    subgraph HWDrivers["Hardware_Peripheral_Drivers"]
        SHARED_ILI["display_spi_drivers\nGemeinsamer ILI9341-Treiber\nfür die Hauptfirmware"]
    end

    DISP -.->|"Parallele Implementierung\nnur Factory-App, ohne LVGL"| SHARED_ILI
```

**Zusammenfassung der Beziehungen:**

| Verwandtes Modul | Beziehung |
|---------------|-------------|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | Hauptverwender — alle `draw_*`-Funktionen in `main.c` rufen die `gfx_*`-API dieses Moduls auf |
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Geschwistermodul — Tasten-, Touch- und Encoder-Ereignisse lösen über `main.c` eine Neuzeichnung des Displays aus |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Ziel der Snapshot-Ausgabe — Die SD-Karte muss über `sdcard_mount()` eingebunden sein, bevor `gfx_snapshot_begin()` aufgerufen wird |
| [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) | Offline-Verwender — `snap2png.py` konvertiert die von diesem Modul erzeugten `.raw`-Dateien in PNG-Bilder |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Startet die Factory-App, die dieses Anzeigesubsystem initialisiert |
| [`display_spi_drivers`](display_drivers_spi.md) | Parallele Implementierung — die Haupt-Firmware verwendet den gemeinsamen ESP-LCD-Panel-API-ILI9341-Treiber; die Factory-App verwendet ihre eigene schlanke Version ohne LVGL-Abhängigkeit |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | BSP-Ebene, die dasselbe physische Display in der Haupt-Firmware mit LVGL ansteuert — anderer Code-Pfad, gleiche Hardware |

> **Wichtig:** Dieses Modul ist nur Teil der **Factory-Firmware**. Es wird **nicht** in die Haupt-Firmware des Handbediengeräts eingebunden. Der Display-Stack der Haupt-Firmware verwendet LVGL mit dem Panel-Treiber aus [`display_spi_drivers`](display_drivers_spi.md) über das Board Support Package [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md). Auf [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) finden Sie den vollständigen Vergleich der Display-Treiberarchitektur zwischen Factory- und Haupt-Firmware.
