---
title: "esp32s3_hmi43v3_factory_app_display"
---

# esp32s3_hmi43v3_factory_app_display

Anzeigesubsystem der Fabrik-Testanwendung für das **ESP32-S3 HMI43V3**-Board. Es stellt eine schlanke Grafik-API ohne Framebuffer (`gfx.c`) und einen boardspezifischen dünnen Wrapper über dem gemeinsamen RM68120-i80-Parallel-LCD-Treiber (`rm68120.c`) bereit.

Dieses Modul ist eines von fünf Subsystemen, aus denen [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) besteht:

| Modul der gleichen Ebene | Aufgabe |
|---|---|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Menülogik, OTA-Aktionen, Aufrufer aller `gfx_*`-Funktionen |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Tasten, Encoder, Touch, Summer |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Ein-/Aushängen der SD-Karte (Snapshot-Dateien landen hier) |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Hostseitige Werkzeuge, einschließlich `snap2png.py` zur Konvertierung von Snapshots |

---

## Architektur

### Position des Moduls in der Fabrik-App

```mermaid
graph TD
    MAIN["factory_app_main\ngfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\nsnapshot_take"]:::external

    subgraph DISPLAY["esp32s3_hmi43v3_factory_app_display"]
        GFX["gfx.c\nGraphische Abstraktionsschicht"]
        RM["rm68120.c\nTreiber-Wrapper"]
    end

    HW["hardware/drivers_video_i80/disp_rm68120\nGemeinsame RM68120-Komponente"]:::external
    PANEL["RM68120-LCD-Panel\n(480×272 - i80 16-Bit)"]:::hw

    MAIN --> GFX
    GFX --> RM
    RM --> HW
    HW --> PANEL

    SD["SD-Karte\n/sdcard/snapXXX.raw"]:::external
    GFX -- "ENABLE_SNAPSHOT\nsnap_write()" --> SD

    classDef external fill:#e8f4fd,stroke:#4a9eca
    classDef hw fill:#fff3cd,stroke:#f0a500
```

### Interne Komponentenarchitektur

```mermaid
graph LR
    subgraph GFX_LAYER["gfx.c - Öffentliche Grafik-API"]
        direction TB
        INIT["gfx_init()"]
        CLEAR["gfx_clear()"]
        PRIMITIVES["Primitives\ngfx_hline / gfx_vline\ngfx_rect / gfx_fill_rect"]
        TEXT["Text Rendering\ngfx_draw_char\ngfx_draw_string\nfont12x24 bitmap"]
        SNAP["Snapshot Subsystem\ngfx_snapshot_begin\ngfx_snapshot_end\ngfx_snapshot_is_capturing\n(#ifdef ENABLE_SNAPSHOT)"]
        FLUSH_GFX["static gfx_flush()\nProxy to RM68120 + snapshot file"]
    end

    subgraph RM_LAYER["rm68120.c - Wrapper für den Anzeigetreiber"]
        direction TB
        RM_INIT["rm68120_init()\nConfigures i80 bus, semaphore"]
        RM_FLUSH["rm68120_flush()\nByte-swap + draw_bitmap"]
        RM_CB["rm68120_flush_ready_cb()\nISR - gives semaphore"]
        SEM["Binary Semaphore\ns_flush_done_sem"]
    end

    CLEAR --> FLUSH_GFX
    PRIMITIVES --> FLUSH_GFX
    TEXT --> FLUSH_GFX
    FLUSH_GFX --> RM_FLUSH
    RM_FLUSH --> RM_CB
    RM_CB --> SEM
    SEM --> RM_FLUSH
```

---

## Hardware-Schnittstelle — i80 (Intel 8080) Parallel-Bus

Das HMI43V3-Board steuert sein LCD über einen **16-Bit-Parallelbus nach Intel 8080 (i80)**, der architektonisch deutlich von den SPI-Displays anderer Boards (z. B. ILI9341 am PiBot-Handbediengerät) und von den RGB-Parallel-Panels der Familie 8048s/8048_touch abweicht.

| Eigenschaft | Wert |
|---|---|
| Controller | Raydium RM68120 |
| Bus-Typ | Intel 8080 (i80) — 16 Bit breit |
| Übertragungsmodus | Asynchron / in der DMA-Warteschlange |
| Pixelformat | RGB565 (16 bpp) |
| Ausrichtung | Querformat (`DISP_RM68120_ORIENTATION_LANDSCAPE`) |
| Auflösung | `SCREEN_WIDTH` × `SCREEN_HEIGHT` (aus `hw_config.h`) |
| Takt | `TFT_PCLK_FREQ_HZ` (aus `hw_config.h`) |
| CS-Pin | `TFT_CS_PIN` |
| DC-Pin | `TFT_DC_PIN` |
| WR-Pin | `TFT_WR_PIN` |
| RST-Pin | `TFT_RST_PIN` |
| Datenleitungen | `TFT_DATA_PIN_0` … `TFT_DATA_PIN_15` (16 Leitungen) |

### Warum asynchrone Übertragungen ein Semaphore erfordern

Anders als SPI (das blockiert, bis die Übertragung abgeschlossen ist) sind i80-DMA-Übertragungen **Fire-and-forget** — die CPU kehrt sofort zurück, und ein Abschlussinterrupt wird später ausgelöst. Wird ein zweiter Flush ausgelöst, bevor der erste abgeschlossen ist, liest der DMA möglicherweise noch aus dem Scratch-Puffer, während dieser bereits überschrieben wird.

Der Treiber löst dies mit einem **binären Semaphore** (`s_flush_done_sem`):

```mermaid
sequenceDiagram
    participant APP as factory_app_main
    participant GFX as gfx.c
    participant RM as rm68120.c
    participant HW as esp_lcd (DMA)
    participant ISR as i80 ISR

    Note over RM: Init: Semaphore vorab freigegeben (verfügbar)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N)
    RM->>RM: xSemaphoreTake() - erster Aufruf läuft sofort durch
    RM->>HW: esp_lcd_panel_draw_bitmap()
    HW-->>RM: kehrt zurück (DMA in der Warteschlange)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N+1)
    RM->>RM: xSemaphoreTake() - BLOCKIERT, bis DMA abgeschlossen ist

    ISR->>RM: rm68120_flush_ready_cb()
    RM->>RM: xSemaphoreGiveFromISR()
    RM->>RM: Nicht mehr blockiert, schreibt den Scratch-Puffer
    RM->>HW: esp_lcd_panel_draw_bitmap()
```

### Konvention für die Byte-Reihenfolge

Alle Boards verwenden dieselbe Struktur in `gfx.c`, und gemäß der Konvention schreibt `gfx.c` immer **Big-Endian-RGB565** (Netzwerk-/SPI-Reihenfolge). Der RM68120-i80-Bus erwartet **nativen (Little-Endian-)RGB565**. `rm68120_flush()` führt den Byte-Swap pro Pixel in einem lokalen Puffer aus, bevor `esp_lcd_panel_draw_bitmap()` aufgerufen wird:

```c
// Inside rm68120_flush():
uint16_t v = data[i];
scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
```

Dadurch bleibt `gfx.c` über die Board-Familien hinweg portabel, während die hardwarespezifische Korrektur im Treiber-Wrapper gekapselt bleibt.

---

## Komponentenreferenz

### `gfx.c` — Grafik-Abstraktionsschicht

`gfx.c` besitzt den statischen Zeilenpuffer (`line_buf[SCREEN_WIDTH]`) und stellt die gesamte öffentliche Zeichenfläche bereit. Es gibt keine Heap-Allokierungen; das Rendern erfolgt zeilenweise.

#### Öffentliche API

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `gfx_init` | `void gfx_init(void)` | Platzhalter ohne Funktion (No-op). Der Snapshot erfolgt auf Anforderung; die Initialisierung des Displays übernimmt `rm68120_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Füllt den gesamten Bildschirm mit `color`. Sendet zeilenweise über `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Zeichnet ein einzelnes Zeichen mithilfe der eingebetteten `font12x24`-Bitmap mit 12×24 Pixel. Zeichen außerhalb von `0x20–0x7E` werden durch `'?'` ersetzt. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Zeichnet einen null-terminierten String von links nach rechts. Hält am rechten Bildschirmrand. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Horizontale Linie. Wird auf die Bildschirmgrenzen beschnitten. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Vertikale Linie. Wird auf die Bildschirmgrenzen beschnitten. Sendet pro Flush-Aufruf ein Pixel. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Umrissrechteck (vier Linien). |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Gefülltes Rechteck. Wird auf die Bildschirmgrenzen beschnitten. Sendet zeilenweise über `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | Öffnet eine Rohdatei und schreibt den 8-Byte-Header. Gibt `false` zurück, wenn bereits eine Aufnahme aktiv ist oder die Datei nicht erstellt werden kann. Wird nur kompiliert, wenn `ENABLE_SNAPSHOT` definiert ist. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | Schließt die Snapshot-Datei. Gibt `false` zurück, wenn keine Aufnahme aktiv war. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | Gibt `true` zurück, solange eine Snapshot-Datei offen ist. |

#### Interne Funktionen

| Funktion | Beschreibung |
|---|---|
| `static gfx_flush()` | Dünner Proxy: ruft `rm68120_flush()` auf und danach `snap_write()`, wenn `ENABLE_SNAPSHOT` definiert ist und eine Aufnahme aktiv ist. |
| `static snap_write()` | Springt zum richtigen Offset in der Snapshot-Datei für das Begrenzungsrechteck und schreibt die Pixel. Führt für die Datei den umgekehrten Byte-Swap aus (Big-Endian → nativ). |

#### Ablauf der Farbcodierung

Alle Funktionen der öffentlichen API erwarten Farben als **nativen RGB565** (Host-Endian). `gfx.c` wendet den Big-Endian-Swap an, bevor in `line_buf` oder in den Zeichen-Bitmap-Puffer geschrieben wird, unmittelbar vor dem Aufruf von `gfx_flush()`.

```
Native RGB565 (caller)
    → (color >> 8) | (color << 8)   in gfx.c
    → big-endian in line_buf / char_buf
    → passed to rm68120_flush()
    → (v >> 8) | (v << 8)           in rm68120.c
    → native RGB565 sent to panel DMA
```

### `rm68120.c` — Wrapper für den Display-Treiber

Ein dünner Wrapper um die gemeinsame Komponente `hardware/drivers_video_i80/disp_rm68120` (siehe [display_i80_drivers](display_i80_drivers.md)). Sie implementiert das Panelprotokoll nicht erneut; sie stellt nur die Initialisierungsverknüpfung, den Semaphor und den Byte-Swap des Scratch-Puffers bereit.

#### Funktionen

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `rm68120_init` | `esp_err_t rm68120_init(void)` | Erstellt den Flush-Semaphor (vorgegeben), konfiguriert den i80-Bus mit `disp_rm68120_configure()` und speichert den Panel-Handle. |
| `rm68120_flush` | `void rm68120_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Nimmt den Semaphor an (blockiert, wenn der vorherige DMA-Vorgang noch läuft), tauscht die Bytes in einen statischen Puffer `scratch[SCREEN_WIDTH]` um und ruft `esp_lcd_panel_draw_bitmap()` auf. `len` ist eine **Pixelanzahl**, keine Byteanzahl. |
| `static rm68120_flush_ready_cb` | `void IRAM_ATTR rm68120_flush_ready_cb(void)` | Callback im ISR-Kontext, der vom i80-Bus-Treiber aufgerufen wird, wenn eine Übertragung abgeschlossen ist. Gibt den Semaphor frei und gibt die Kontrolle ab, falls ein Task mit höherer Priorität freigeschaltet wurde. |

#### Konfiguration der Initialisierung

```c
disp_rm68120_config_t {
    .bus_config.bus_width          = 16,             // 16-bit data bus
    .bus_config.max_transfer_bytes = SCREEN_WIDTH*2, // one row at a time
    .io_config.pclk_hz             = TFT_PCLK_FREQ_HZ,
    .io_config.trans_queue_depth   = 10,
    .panel_config.bits_per_pixel   = 16,
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
}
```

Der Callback `rm68120_flush_ready_cb` wird als `user_ctx` an `disp_rm68120_configure()` übergeben, das ihn über `disp_rm68120_notify_flush_ready()` des gemeinsamen Treibers auf dem i80-Panel-IO-Event `on_color_trans_done` registriert.

---

## Snapshot-System

Die Snapshot-Funktion erfasst während eines Werks-Tests ein rohes Bild des gesamten Bildschirms auf der SD-Karte. Sie ist **bei der Kompilierung optional aktivierbar** über `ENABLE_SNAPSHOT`.

### Ablauf der Aufnahme

```mermaid
flowchart TD
    BOOT0["GPIO_NUM_0 gedrückt\nsnapshot_check() erkennt Flanke"]
    MOUNT["sdcard_mount()"]
    FIND["snap_find_next_number()\nfindet erste unbenutzte snapXXX.raw"]
    BEGIN["gfx_snapshot_begin(filepath)\nDatei öffnen, 8-Byte-Header schreiben\nMit Schwarz vorfüllen (512-Byte-Chunks)"]
    REDRAW["Vollständiges Neuzeichnen des Bildschirms\ndraw_menu() oder draw_flashing_screen()\nAlle gfx_*-Aufrufe schreiben jetzt dual"]
    END["gfx_snapshot_end()\nfclose(s_snap_file)"]
    CONVERT["[Host] snap2png.py snapXXX.raw\nKonvertiert zu PNG zur visuellen Überprüfung"]

    BOOT0 --> MOUNT --> FIND --> BEGIN --> REDRAW --> END --> CONVERT
```

### Format der Rohdatei

```
Offset  Size    Content
------  ------  ------------------------------------------
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   Raw RGB565 pixels, native endian, row-major
```

Gesamtgröße der Datei: `8 + SCREEN_WIDTH × SCREEN_HEIGHT × 2` Bytes.

### Pixel-Zuordnung von snap_write()

Für jeden während der Aufnahme abgefangenen Flush-Aufruf berechnet `snap_write()` den Ziel-Offset in der Datei für jede Zeile des Begrenzungsrechtecks:

```
offset = SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2
```

Da `gfx.c` die Pixel in den Zeichenpuffern big-endian speichert, führt `snap_write()` den Swap zurück in das native Format vor `fwrite()` durch:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

### Vergleich des BSP- mit dem Factory-App-Snapshot

Das BSP der Haupt-Firmware (`board_init.c`) implementiert in `lvgl_flush_cb()` einen eigenen Snapshot-Mechanismus. Die beiden Systeme sind unabhängig voneinander:

| Eigenschaft | Factory-App-Snapshot | BSP-/LVGL-Snapshot |
|---|---|---|
| Speicherort | `gfx.c` — `ENABLE_SNAPSHOT` | `board_init.c` — `ESP3D_SNAPSHOT_FEATURE` |
| Hook-Punkt | Statischer `gfx_flush()`-Proxy | `lvgl_flush_cb()` vor `draw_bitmap` |
| Auslöser | Drücken von `GPIO_NUM_0` | UI-Ebene / `esp3d_snapshot_*`-API |
| Synchronisierung | Nicht erforderlich (Single-Task) | Mutex (`g_snapshot.mutex`) |
| Dateiformat | `width(4) + height(4) + raw RGB565` | Roher Pixelstrom (ohne Header) |

---

## Datenflussdiagramm

```mermaid
flowchart LR
    subgraph CALLER["factory_app_main"]
        C1["gfx_clear(BLACK)"]
        C2["gfx_draw_string(x,y,label)"]
        C3["gfx_fill_rect(x,y,w,h,color)"]
    end

    subgraph GFX["gfx.c"]
        LINEBUF["static line_buf\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_GFX["byte-swap\nnative to big-endian"]
        FLUSH_PROXY["gfx_flush()\nProxy function"]
        SNAP_WRITE["snap_write()\n(if capturing)"]
    end

    subgraph RM["rm68120.c"]
        SEM_TAKE["xSemaphoreTake()\n(block if DMA busy)"]
        SCRATCH["static scratch\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_RM["byte-swap\nbig-endian to native"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SEM_GIVE["rm68120_flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SD["SD Card\n/sdcard/snapXXX.raw"]

    C1 & C2 & C3 --> BYTESWAP_GFX
    BYTESWAP_GFX --> LINEBUF
    LINEBUF --> FLUSH_PROXY
    FLUSH_PROXY --> SEM_TAKE
    FLUSH_PROXY -- "if ENABLE_SNAPSHOT\nand capturing" --> SNAP_WRITE
    SNAP_WRITE --> SD
    SEM_TAKE --> BYTESWAP_RM
    BYTESWAP_RM --> SCRATCH
    SCRATCH --> DRAW_BMP
    DRAW_BMP -- "DMA-Fertig-Interrupt" --> SEM_GIVE
```

---

## Abhängigkeiten

### Abhängigkeiten zur Compile-Zeit

| Abhängigkeit | Pfad | Zweck |
|---|---|---|
| `gfx.h` | `Factory/main/gfx.h` | Header der öffentlichen GFX-API |
| `rm68120.h` | `Factory/main/rm68120.h` | Header der RM68120-Wrapper-API |
| `font12x24.h` | `Factory/main/font12x24.h` | Eingebettete 12×24-Pixel-Bitmap-Schriftart |
| `hw_config.h` | `Factory/main/hw_config.h` | Pin-Definitionen, `SCREEN_WIDTH`, `SCREEN_HEIGHT`, `TFT_PCLK_FREQ_HZ` |
| `disp_rm68120.h` | `hardware/drivers_video_i80/disp_rm68120/` | Gemeinsame i80-Treiberkomponente (siehe [display_i80_drivers](display_i80_drivers.md)) |
| `factory_log.h` | `Factory/main/factory_log.h` | `FACTORY_LOGD`-Makro (unterdrückt das Rauschen des SD-Stacks) |
| FreeRTOS | ESP-IDF | `SemaphoreHandle_t`, `xSemaphoreTake`, `xSemaphoreGiveFromISR` |
| `esp_lcd` | ESP-IDF | `esp_lcd_panel_handle_t`, `esp_lcd_panel_draw_bitmap` |

### Abhängigkeitsgraph zur Laufzeit

```mermaid
graph TD
    GFX["gfx.c"]
    RM_WRAP["rm68120.c"]
    SHARED_DRV["disp_rm68120\n(gemeinsame Hardware-Komponente)"]
    FREERTOS["FreeRTOS\nBinäre Semaphore"]
    ESP_LCD["esp_lcd\nPanel Bitmap zeichnen"]
    SD_CARD["SD-Karte\n(optional, nur Snapshot)"]

    GFX --> RM_WRAP
    RM_WRAP --> SHARED_DRV
    RM_WRAP --> FREERTOS
    SHARED_DRV --> ESP_LCD
    GFX -.->|ENABLE_SNAPSHOT| SD_CARD
```

---

## Beziehung zum BSP

Das BSP ([esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)) und das Display der Factory-App nutzen dieselbe zugrunde liegende Hardware-Komponente `disp_rm68120`. Sie sind **niemals gleichzeitig aktiv** — die Factory-App läuft unabhängig von der Haupt-Firmware. Ihre Muster `i80_flush_ready_cb` / `rm68120_flush_ready_cb` folgen aus demselben zugrunde liegenden Grund (Reihenfolge des asynchronen DMA) derselben Semaphore-Disziplin.

```mermaid
graph TB
    subgraph FACTORY["Factory-App (dieses Modul)"]
        FA_GFX["gfx.c\nEinfache Pixel-API"]
        FA_RM["rm68120.c\nWrapper + Semaphore"]
    end

    subgraph BSP["Board-BSP (Haupt-Firmware)"]
        BSP_LVGL["lvgl_flush_cb()\nLVGL-Partial-Rendering"]
        BSP_CB["i80_flush_ready_cb()\nlv_display_flush_ready()"]
    end

    SHARED["hardware/drivers_video_i80/disp_rm68120\nGemeinsame Komponente"]

    FA_RM --> SHARED
    BSP_LVGL --> SHARED
    BSP_CB -.->|"signalisiert abgeschlossenen LVGL-Flush"| BSP_LVGL

    PANEL["RM68120-LCD-Panel"]
    SHARED --> PANEL
```

---

## Vergleich mit anderen Board-Anzeigemodulen

Das Anzeigesubsystem der Factory-App existiert auf jedem unterstützten Board in einer parallelen Struktur. Dieses Board ist eines von zwei Boards der Familie, die einen i80-Parallelbus verwenden:

| Board | Modul | Controller | Bus-Typ | Treiberdatei |
|---|---|---|---|---|
| **esp32s3_hmi43v3** | **esp32s3_hmi43v3_factory_app_display** | **RM68120** | **i80 16-bit** | **`rm68120.c`** |
| esp32s3_zx3d50ce02s_usrc_4832 | esp32s3_zx3d50ce02s_usrc_4832_factory_app (display) | ST7796 | i80 | `st7796_i80.c` |
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | `st7796.c` |
| esp32s3_8048s043c / 8048s050c | esp32s3_8048s043c_factory_app (display) | ST7262 | RGB parallel | `st7262.c` |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | ST7262 | RGB parallel | — |

Alle Boards nutzen dieselbe `gfx.c`-API-Oberfläche und dasselbe `snap_write()`-/Snapshot-Dateiformat. Nur die Treiberdatei des Displays und die Busschnittstelle unterscheiden sich.

---

## Wichtige Designentscheidungen

1. **Kein Framebuffer**: Das Rendern erfolgt sofort und zeilenweise über `line_buf[SCREEN_WIDTH]`. Dies minimiert den Arbeitsspeicherverbrauch auf einem ESP32-S3, bei dem der DRAM begrenzt ist; der Nachteil ist, dass kein Szenenzustand erhalten bleibt.

2. **Big-Endian-Konvention in gfx.c**: Da in `gfx.c` immer Big-Endian geschrieben wird, ist die Datei über SPI- und i80-Boards hinweg portabel. Jeder Treiber-Wrapper ist für das für seinen Bus passende Byte-Swapping zuständig.

3. **Beim Init bereits freigegebener Semaphore**: Der erste Aufruf von `rm68120_flush()` läuft garantiert ohne Blockierung durch. Folgende Aufrufe warten auf das laufende DMA, anstatt eine zweite Frame-Latenz hinzuzufügen.

4. **`IRAM_ATTR` am ISR-Callback**: `rm68120_flush_ready_cb()` wird vom ISR des i80-Bus ausgeführt und muss im IRAM liegen, um Stalls durch Cache-Misses während des Lesens aus dem Flash-Speicher zu vermeiden.

5. **`snap_write()` springt statt anzuhängen**: Die Snapshot-Datei wird bei `gfx_snapshot_begin()` bereits mit Schwarz gefüllt, damit teilweise Aufnahmen (z. B. wenn die App mitten im Zeichnen abstürzt) eine gültige Datei mit schwarzen Bereichen statt einer abgeschnittenen Datei ergeben.

---

## Verwandte Dokumentation

- [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) — Übergeordnete Factory-Anwendung
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — Menülogik und alle Aufrufer von `gfx_*`
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — Board Support Package (LVGL + derselbe RM68120-Treiber)
- [display_i80_drivers](display_i80_drivers.md) — Gemeinsame Hardware-Komponenten für RM68120 und ST7796-i80
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — SD-Karte (Ziel der Snapshot-Datei)
- [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) — Host-Tool `snap2png.py` zur Konvertierung von Snapshots
- `docs/architecture/display_drivers.md` — Übersicht der Display-Treiberarchitektur (SPI vs. RGB-parallel vs. i80)
- `docs/Factory/` — Übersicht der Factory-App und Verfahren zum Flashen
