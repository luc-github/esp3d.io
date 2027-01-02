---
title: "RGB-Parallel-Display-Treiber — Technische Dokumentation"
---

# RGB-Parallel-Display-Treiber — Technische Dokumentation

> **Modul:** `bsp_display_drivers_rgb`
> **Quelpfad:** `hardware/drivers_video_rgb/`
> **Komponenten:** `disp_ek9716_config_t`, `disp_ili9485_config_t`, `disp_st7262_config_t`
> **Zweck:** Konfigurationsschicht für die drei von der Firmware unterstützten RGB-Parallel-(DPI)-Panel-Controller. Jeder Treiber stellt eine typisierte Konfigurationsstruktur und eine Orientierungs-Enumeration bereit, die die rohen Aufrufe von ESP-IDF (`esp_lcd_rgb_panel_config_t` + `swap_xy`/`mirror`) hinter einer Board-orientierten API abstrahieren.

---

## Inhaltsverzeichnis

1. [Einführung](#einführung)
2. [Architekturübersicht](#architekturübersicht)
3. [Treiberübersicht](#treiberübersicht)
4. [Konfigurationsstrukturen](#konfigurationsstrukturen)
   - [Gemeinsame Felder](#gemeinsame-felder)
   - [disp_st7262_config_t](#disp_st7262_config_t)
   - [disp_ek9716_config_t](#disp_ek9716_config_t)
   - [disp_ili9485_config_t](#disp_ili9485_config_t)
5. [Orientierungs-Enumerationen](#ausrichtungs-enumerationen)
   - [ST7262 und EK9716 (nativer Hochformat)](#st7262-und-ek9716-nativ-hochformatig)
   - [ILI9485 (nativer Querformat — die Orientierungszuordnung weicht ab)](#ili9485-nativ-querformatig--die-ausrichtungs-zuordnung-weicht-ab)
6. [RGB-Parallel im Vergleich zu SPI/I80-Treibern](#rgb-parallel-vs-spii80-treiber)
7. [Physische vs. logische Auflösung](#physische-vs-logische-auflösung)
8. [VSync-Synchronisierung und der LVGL-Flush-Pfad](#vsync-synchronisierung-und-der-lvgl-flush-pfad)
9. [Einschränkung durch den gemeinsamen SD-Karten-Bus](#beschränkung-des-shared-bus-der-sd-karte)
10. [Board-Kompatibilitätsmatrix](#board-kompatibilitätsmatrix)
11. [Integration in die BSP-Schicht](#integration-in-die-bsp-ebene)
12. [Datenflussdiagramm](#diagramm-des-datenflusses)
13. [Diagramm der Komponenteninteraktion](#diagramm-der-komponenteninteraktion)
14. [Wichtige Einschränkungen und Fallstricke](#wichtige-einschränkungen-und-fallstricke)
15. [Verwandte Dokumentation](#verwandte-dokumentation)

---

## Einführung

Das Modul `display_drivers_rgb` liefert die Hardwarkonfigurationsschicht für Displays, die über die **RGB-Parallel-Schnittstelle (DPI)** angesteuert werden. Anders als SPI- oder Intel-8080-(i80)-Panel-Controller — die ihren eigenen Frame-Buffer-RAM (GRAM) auf dem Chip vorhalten und Pixeldaten über eine serielle oder 8/16-Bit-Datenbus entgegennehmen — haben RGB-Parallel-Panels **keinen Frame-Buffer auf dem Chip**. Der PSRAM des ESP32-S3 selbst ist der Framebuffer; eine GDMA-Engine streamt ihn kontinuierlich zum Glas, synchronisiert mit den Hardware-Signalen HSYNC/VSYNC/DE/PCLK.

Dieser strukturelle Unterschied macht das RGB-Treibermodul auf C-API-Ebene deutlich einfacher (es ist *nur Konfiguration*, kein Panel-Command-Treiber), erfordert aber eine sorgfältigere Systemintegration: PSRAM-Allokierung, VSync-Semaphore-Synchronisierung innerhalb der BSP und die PCLK-Frequenzplanung sind kritische Korrektheitsaspekte, die es bei SPI-Panels nicht gibt.

Die drei Treiber in diesem Modul haben ein identisches Struktur-Layout:

```
esp_lcd_rgb_panel_config_t  ←  physical timing/wiring (fixed by glass)
orientation enum             ←  logical orientation for the mounted board
hor_res / ver_res            ←  logical (LVGL-facing) resolution
```

Zur Orientierungsmathematik, zum Validierungsstatus und zu den Auswirkungen dieser Entscheidungen auf die UI-Schicht siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md), die maßgebliche familiesübergreifende Referenz.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Application Layer (Core 1)"
        LVGL["LVGL\n(lv_display_t)"]
    end

    subgraph "BSP-Ebene - board_init.c pro Board"
        FLUSH["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()\n(ISR)"]
        SEM["VSync-Semaphore\nsem_gui_ready\nsem_vsync_end"]
        INIT["init_lvgl()\ninit_display_panel()"]
    end

    subgraph "ESP-IDF-RGB-Treiber"
        RGB["esp_lcd_rgb_panel\nesp_lcd_panel_draw_bitmap()"]
        GDMA["GDMA-Engine\n(kontinuierliches Streaming)"]
    end

    subgraph "display_drivers_rgb-Modul"
        ST7262["disp_st7262_config_t\nhardware/drivers_video_rgb/disp_st7262/"]
        EK9716["disp_ek9716_config_t\nhardware/drivers_video_rgb/disp_ek9716/"]
        ILI9485["disp_ili9485_config_t\nhardware/drivers_video_rgb/disp_ili9485/"]
    end

    subgraph "Hardware"
        PSRAM["ESP32-S3 PSRAM\n(Framebuffer)"]
        GLASS["RGB-Panel-Glas\n(HSYNC/VSYNC/DE/PCLK\n+ 16 Datenleitungen)"]
    end

    LVGL -->|"Flush-Anfrage"| FLUSH
    FLUSH -->|"sem_give(gui_ready)\nsem_take(vsync_end)"| SEM
    VSYNC -->|"ISR-Semaphoren-Austausch"| SEM
    FLUSH -->|"draw_bitmap()"| RGB
    RGB -->|"Pixel-Transformation\n(swap_xy/mirror)"| PSRAM
    GDMA -->|"kontinuierlicher DMA-Stream"| GLASS
    PSRAM --> GDMA
    RGB --> GDMA

    INIT -->|"on_vsync registrieren"| RGB
    ST7262 -->|"panel_config übergeben an\nesp_lcd_new_rgb_panel()"| RGB
    EK9716 -->|"panel_config übergeben an\nesp_lcd_new_rgb_panel()"| RGB
    ILI9485 -->|"panel_config übergeben an\nesp_lcd_new_rgb_panel()"| RGB

    style ST7262 fill:#2d6a9f,color:#fff
    style EK9716 fill:#2d6a9f,color:#fff
    style ILI9485 fill:#2d6a9f,color:#fff
```

---

## Treiberübersicht

| Treiber | Konfigurations-Header | Orientierungs-Enum | Typisches Board / Panelgröße |
|---|---|---|---|
| **ST7262** | `disp_st7262/disp_st7262_config.h` | `disp_st7262_orientation_t` | esp32s3_8048s043c, esp32s3_8048s050c (800×480) |
| **EK9716** | `disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_orientation_t` | esp32s3_8048s070c, esp32s3_8048_touch_lcd_7 (800×480 / 1024×600) |
| **ILI9485** | `disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_orientation_t` | esp32s3_4827s043c (480×272 nativ, 90° montiert) |

Alle drei Treiber delegieren die Panel-Initialisierung vollständig an die ESP-IDF-Komponente `esp_lcd_rgb_panel` (`esp_lcd_new_rgb_panel()`). Die Konfigurationsstruktur ist die einzige Ausgabe dieses Moduls — sie versorgt die `board_init.c` der BSP-Schicht, die die ESP-IDF-API aufruft.

---

## Konfigurationsstrukturen

### Gemeinsame Felder

Jede RGB-Konfigurationsstruktur enthält dieselben drei Felder:

| Feld | Typ | Beschreibung |
|---|---|---|
| `panel_config` | `esp_lcd_rgb_panel_config_t` | ESP-IDF-Konfiguration des RGB-Panels: PSRAM-Handle, GDMA-Einstellungen, PCLK-Frequenz, Polarität von HSYNC/VSYNC/DE, Timings für Back-/Front-Porch, 16 parallele Datenpin-Zuweisungen und **physische** `h_res`/`v_res` (Pixelanzahl des Glases — durch die Verdrahtung festgelegt, niemals virtuell). |
| `orientation` | `disp_<panel>_orientation_t` | Logische Orientierung für das montierte Board. Wird direkt auf eine Aufrufsequenz aus `esp_lcd_panel_swap_xy()` + `esp_lcd_panel_mirror()` bei der Initialisierung abgebildet. |
| `hor_res` | `uint16_t` | **Logische** horizontale Auflösung in Pixeln für LVGL. Entspricht `DISPLAY_WIDTH_PX`. Kann von `panel_config.timings.h_res` abweichen, wenn das Board um 90°/270° gedreht ist. |
| `ver_res` | `uint16_t` | **Logische** vertikale Auflösung in Pixeln für LVGL. Entspricht `DISPLAY_HEIGHT_PX`. Kann von `panel_config.timings.v_res` abweichen, wenn das Board um 90°/270° gedreht ist. |

> **Wichtig:** `panel_config.timings.h_res` und `v_res` müssen **immer** der physischen Pixelmatrix des Glases entsprechen. Sie sind durch die Hardware-Verdrahtung festgelegt und können nicht virtuell sein. Die logischen Felder `hor_res`/`ver_res` tragen die orientierungskorrigierte Form des Boards, mit der LVGL arbeitet.

---

### disp_st7262_config_t

```c
/* hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_st7262_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_st7262_config_t;
```

Der ST7262 ist ein nativ querformatiger RGB-Controller mit 800×480. Seine Ausrichtungs-Enum verwendet eine direkte 0°/90°/180°/270°-Zuordnung (siehe [Ausrichtungs-Enumerationen](#ausrichtungs-enumerationen) unten).

---

### disp_ek9716_config_t

```c
/* hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ek9716_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ek9716_config_t;
```

Der EK9716 ist ein weiterer nativ querformatiger RGB-Controller. Seine Ausrichtungs-Enum folgt derselben 0°/90°/180°/270°-Zuordnung wie der ST7262.

---

### disp_ili9485_config_t

```c
/* hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ili9485_orientation_t orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ili9485_config_t;
```

Der in dieser Codebasis verwendete ILI9485 ist im **RGB565-Parallelmodus** verdrahtet (nicht im Modus seiner SPI-Befehlsschnittstelle). Seine native Glasausrichtung ist **Querformat** (480×272), aber das Referenz-Board (`esp32s3_4827s043c`) montiert es in einem um 90° gedrehten Gehäuse. Daher haben seine Ausrichtungs-Enum-Werte eine andere `swap_xy`/`mirror`-Semantik als die beiden anderen Treiber — siehe den Abschnitt unten.

---

## Ausrichtungs-Enumerationen

### ST7262 und EK9716 (nativ hochformatig)

Die Ausrichtungs-Enums des ST7262 und des EK9716 folgen derselben direkten Zuordnung:

| Enum-Wert | Drehung in Grad | `swap_xy` | `mirror_x` | `mirror_y` | Determinante |
|---|---|---|---|---|---|
| `PORTRAIT` | 0° | — | — | — | +1 ✅ |
| `LANDSCAPE` | 90° | ✓ | ✓ | — | +1 ✅ |
| `PORTRAIT_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ |
| `LANDSCAPE_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ |

> **Hinweis:** Die Variante `PORTRAIT` entspricht 0° bei der nativen Glasausrichtung dieser Panels.

---

### ILI9485 (nativ querformatig — die Ausrichtungs-Zuordnung weicht ab)

Das native Glaslayout des ILI9485 ist **Querformat** (480×272). Das Board `esp32s3_4827s043c` montiert es um 90° gedreht im Gehäuse des CNC-Handbediengeräts, daher bedeutet sein Enum-Wert `PORTRAIT` **nicht** 0° — er bedeutet eine um 90° gedrehte Darstellung. Die Zuordnung wurde 2026-08 korrigiert, um einen Spiegelungsfehler zu beheben (siehe [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)):

| Enum-Wert | Logische Ausrichtung | `swap_xy` | `mirror_x` | `mirror_y` | Determinante | Kommentar |
|---|---|---|---|---|---|---|
| `LANDSCAPE` | 0° (nativ) | — | — | — | +1 ✅ | Keine Transformation |
| `LANDSCAPE_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ | Punktspiegelung |
| `PORTRAIT` | 90° | ✓ | ✓ | — | +1 ✅ | Swap + Spiegelung X |
| `PORTRAIT_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ | Swap + Spiegelung Y |

> ⚠️ **Wichtige Regel:** `swap_xy` allein hat eine Determinante von −1 für die Transformationsmatrix (eine Spiegelung, keine Drehung — Text wird auf der Hardware gespiegelt/rückwärts dargestellt). `swap_xy` benötigt immer genau **eine** gespiegelte Achse zusätzlich, um eine echte Drehung zu erzeugen (Determinante +1). Dies war ein bestätigter Hardware-Fehler in einer früheren Revision. Siehe [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) für die vollständige Herleitung.

---

## RGB-Parallel vs. SPI/I80-Treiber

```mermaid
graph LR
    subgraph "SPI-/I80-Panel-Controller"
        S1["ILI9341, ST7796\nILI9488"]
        S2["Eigener GRAM\n(Framebuffer im\nController-Chip)"]
        S3["MADCTL-Register 0x36\nHardware-Remap\nkeine CPU-Kosten"]
        S4["esp_lcd_panel_io_spi\noder esp_lcd_panel_io_i80"]
        S1 --> S2
        S2 --> S3
        S1 --> S4
    end

    subgraph "RGB-Parallel-Panels - dieses Modul"
        R1["ILI9485, ST7262\nEK9716"]
        R2["Kein GRAM - ESP32-S3\nPSRAM ist der Framebuffer"]
        R3["swap_xy + mirror\nPixeltransformation auf der CPU\nTatsächliche Kosten: niedrigerer PCLK\nwenn Tearing auftritt"]
        R4["esp_lcd_rgb_panel\n+ kontinuierlicher GDMA-Stream"]
        R1 --> R2
        R2 --> R3
        R1 --> R4
    end

    subgraph "I80-Parallel - separates Modul"
        I1["RM68120, ST7796-i80"]
        I2["Eigener GRAM + 8/16-Bit\nDatenbus (kein DPI)"]
        I3["notify_flush_ready()\noder i80_flush_ready_cb()"]
        I1 --> I2
        I2 --> I3
    end
```

Details zum SPI-Treiber finden Sie in [display_drivers_spi.md](display_drivers_spi.md). Details zum I80-Treiber finden Sie in [display_drivers_i80.md](display_drivers_i80.md).

| Merkmal | SPI (MADCTL) | RGB Parallel (dieses Modul) | I80 Parallel |
|---|---|---|---|
| Speicherort des Framebuffers | GRAM des Controllers | PSRAM des ESP32 | GRAM des Controllers |
| Kosten der Ausrichtung | Kostenlos (Schreiben ins Register) | Pixeltransformation durch die CPU (tatsächliche Kosten) | Kostenlos (Schreiben ins Register) |
| VSync erforderlich | Nein | **Ja** (Semaphore-Paar) | Nein — `notify_flush_ready`-Callback |
| Stil des Flush-Callbacks | `notify_lvgl_flush_ready()` | VSync-Semaphore-Gate | `i80_flush_ready_cb()` |
| PCLK / Pixeltakt | Nicht zutreffend (SPI-Takt) | Kritisch — niedriger wählen bei Tearing | Nicht zutreffend (i80 WR-Strobe) |
| PSRAM erforderlich | Nein | **Ja** (Zeichenpuffer) | Nein |

---

## Physische vs. logische Auflösung

Da RGB-Parallel-Panels ihre physische Abtastauflösung nicht neu zuordnen können, gibt es für jedes Board mit gedrehter Einbaulage **zwei getrennte Auflösungspaare**:

```
┌──────────────────────────────────────────────────────────┐
│  board_config.h (main firmware)                          │
│                                                          │
│  // Logical (LVGL-facing, portrait terms)                │
│  #define DISPLAY_WIDTH_PX              272               │
│  #define DISPLAY_HEIGHT_PX             480               │
│                                                          │
│  // Physical (glass wiring, feeds panel_config.timings)  │
│  #define DISPLAY_PANEL_PHYSICAL_WIDTH_PX    480          │
│  #define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX   272          │
└──────────────────────────────────────────────────────────┘
```

```mermaid
graph TD
    subgraph "Board mit gedrehter Montage - z. B. esp32s3_4827s043c"
        P["Physische Glas-Matrix\n480 Spalten x 272 Zeilen\npanel_config.timings.h_res = 480\npanel_config.timings.v_res = 272"]
        T["swap_xy + mirror_y\nDISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED\nverbindet physische mit logischer Ebene"]
        L["Logische LVGL-Canvas\n272 breit x 480 hoch\nhor_res = 272  ver_res = 480\nDISPLAY_WIDTH_PX = 272\nDISPLAY_HEIGHT_PX = 480"]
        P -->|"Physischer Scan"| T
        T -->|"Logische Canvas"| L
    end

    subgraph "Board mit nativer Ausrichtung - z. B. esp32s3_8048s043c"
        P2["Physisches Glas\n800 x 480\ntimings.h_res = 800\ntimings.v_res = 480"]
        L2["Logische Canvas\n800 x 480\nhor_res = 800  ver_res = 480\nkeine Transformation erforderlich"]
        P2 -->|"Identität"| L2
    end
```

> **Definieren Sie beide Makro-Paare für jedes RGB-Board**, auch wenn die physische und die logische Auflösung identisch sind. Dadurch werden Boards mit gedrehter Montage selbstbeschreibend und eine stillschweigende Abweichung wird vermieden, falls die Ausrichtung später geändert wird.

Die Factory-App verwendet dieselbe Konvention unter anderen Makro-Namen:
- `SCREEN_WIDTH` / `SCREEN_HEIGHT` — logisch
- `TFT_PANEL_PHYSICAL_WIDTH` / `TFT_PANEL_PHYSICAL_HEIGHT` — physisch

---

## VSync-Synchronisierung und der LVGL-Flush-Pfad

RGB-Parallelpanels erfordern eine explizite VSync-Synchronisierung, um Screen-Tearing zu verhindern. Da die GDMA-Engine den Framebuffer kontinuierlich an das Glas streamt, führt das Schreiben von Pixels zu einem beliebigen Zeitpunkt zu Artefakten in Teilen eines Frames. Die BSP-Ebene implementiert ein Protokoll mit zwei Semaphoren:

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]
    participant EDMA as esp_lcd_panel_draw_bitmap()

    LVGL->>FLUSH: Flush-Anforderung (beschmutzter Bereich)
    Note over FLUSH: optional: lv_draw_sw_rgb565_swap()<br/>(wenn DISPLAY_SWAP_COLOR_FLAG)
    FLUSH->>ISR: sem_give(sem_gui_ready)
    ISR-->>FLUSH: sem_give(sem_vsync_end) beim nächsten VSync-Impuls
    FLUSH->>FLUSH: sem_take(sem_vsync_end, portMAX_DELAY)
    FLUSH->>EDMA: esp_lcd_panel_draw_bitmap(x1,y1,x2+1,y2+1,px_map)
    Note over EDMA: Pixeltransformation (swap_xy/Spiegelung)<br/>in den PSRAM-Framebuffer geschrieben
    FLUSH->>LVGL: lv_display_flush_ready()
```

**Kernpunkte:**
- `sem_gui_ready` und `sem_vsync_end` sind binäre FreeRTOS-Semaphore, die in `init_lvgl()` erstellt werden.
- Die VSync-ISR (`disp_on_vsync_event`) wird über `esp_lcd_rgb_panel_register_event_callbacks()` registriert.
- Der Flush-Callback **blockiert** auf `sem_vsync_end` — er darf niemals aus einem ISR-Kontext oder aus einer Task mit hoher Priorität aufgerufen werden, die nicht blockieren kann.
- Die Zeichenpuffer von LVGL werden aus dem PSRAM zugewiesen (`MALLOC_CAP_SPIRAM`), weil der interne SRAM für die Puffergrößen eines RGB-Panels nicht ausreicht.
- Das optionale `DISPLAY_SWAP_COLOR_FLAG` vertauscht die Bytes des Pixelbuffers **vor** dem Warten auf VSync — niemals direkt im Buffer selbst, wenn der Buffer über mehrere Flush-Aufrufe hinweg wiederverwendet wird (siehe [Wichtigste Einschränkungen](#wichtige-einschränkungen-und-fallstricke)).

---

## Beschränkung des Shared-Bus der SD-Karte

Mehrere RGB-Boards teilen sich GPIO-Pins zwischen dem parallelen RGB-Datenbus und dem SPI/SDIO-Bus der SD-Karte. Die BSP-Schicht auf den betroffenen Boards stellt Folgendes bereit:

```c
esp_err_t bsp_accessFs(void);   // Pause RGB panel DMA, reconfigure shared pins for SD
esp_err_t bsp_releaseFs(void);  // Restore shared pins to RGB panel, resume DMA
```

Diese Guards finden sich in `board_init.c` für: `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` und `esp32s3_8048_touch_lcd_7`.

```mermaid
sequenceDiagram
    participant APP as Anwendung
    participant BSP as BSP board_init.c
    participant SD as SD-Karten-Treiber
    participant RGB as RGB-Panel-DMA

    APP->>BSP: bsp_accessFs()
    BSP->>RGB: DMA pausieren / anhalten
    BSP->>SD: Gemeinsame GPIO-Pins für SD neu konfigurieren
    APP->>SD: SD-Lese-/Schreibvorgänge
    APP->>BSP: bsp_releaseFs()
    BSP->>SD: Gemeinsame GPIO-Pins freigeben
    BSP->>RGB: DMA fortsetzen, RGB-Pin-Konfiguration wiederherstellen
```

> **Nicht alle RGB-Boards haben diese Einschränkung.** `esp32s3_4827s043c` stellt `bsp_accessFs`/`bsp_releaseFs` nicht bereit, da seine SD-Karte eigene Pins verwendet. Prüfen Sie die `board_init.c` des jeweiligen Boards, bevor auf einem RGB-Board auf das Dateisystem zugegriffen wird.

Siehe [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) für das vollständige SD-Sharing-Protokoll.

---

## Board-Kompatibilitätsmatrix

| Board | Treiber-Konfigurationsstruct | Physische Auflösung | Logische Auflösung | Standard-Ausrichtung | `bsp_accessFs`? |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | `disp_ili9485_config_t` | 480×272 | 272×480 (Hochformat) | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` | Nein |
| `esp32s3_8048s043c` | `disp_st7262_config_t` | 800×480 | 800×480 (Querformat) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Ja** |
| `esp32s3_8048s050c` | `disp_st7262_config_t` | 800×480 | 800×480 (Querformat) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Ja** |
| `esp32s3_8048s070c` | `disp_ek9716_config_t` | 800×480 | 800×480 (Querformat) | TBD — noch nicht portiert | **Ja** |
| `esp32s3_8048_touch_lcd_7` | `disp_ek9716_config_t` | 1024×600 | 1024×600 (Querformat) | TBD — noch nicht portiert | **Ja** |

> **"Noch nicht portiert"**: Ausrichtung, PCLK-Frequenz und Touch-Kalibrierung müssen auf jedem Board hardwareseitig bestätigt werden, bevor der Eintrag als abgeschlossen markiert wird. Gehen Sie nicht davon aus, dass sich Werte von einem baugleichen Board übernehmen lassen — siehe [display_drivers.md §Common pitfalls](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#common-pitfalls).

---

## Integration in die BSP-Ebene

Die RGB-Konfigurations-Structs werden ausschließlich von der `board_init.c` jedes Boards innerhalb der BSP-Komponente verwendet. Die typische Aufrufkette beim Booten:

```mermaid
flowchart TD
    A["board_init()"] --> B["init_display_panel()"]
    B --> C["disp_panel_config_t befüllen\nPin-Zuweisungen, Timings, Ausrichtung"]
    C --> D["esp_lcd_new_rgb_panel\npanel_config, disp_panel"]
    D --> E["esp_lcd_panel_reset()"]
    E --> F["esp_lcd_panel_init()"]
    F --> G{"Ausrichtung != 0 Grad?"}
    G -->|Ja| H["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()"]
    G -->|Nein| I["Transformationsaufrufe überspringen"]
    H --> J["init_lvgl()"]
    I --> J
    J --> K["sem_gui_ready\nsem_vsync_end erstellen"]
    K --> L["esp_lcd_rgb_panel_register_event_callbacks\non_vsync = disp_on_vsync_event"]
    L --> M["lv_display_create\nhor_res, ver_res"]
    M --> N["PSRAM-Zeichenpuffer zuweisen\nMALLOC_CAP_SPIRAM"]
    N --> O["lv_display_set_flush_cb\nlvgl_flush_cb"]
    O --> P["LVGL-Tick-Timer starten"]
```

Das Feld `orientation` in der Konfigurationsstruktur steuert die Aufrufreihenfolge von `swap_xy`/`mirror` — es ist die **einzige maßgebliche Quelle** für die physische Ausrichtung des Displays. Die Felder `hor_res`/`ver_res` werden direkt an `lv_display_create()` als logische LVGL-Canvas-Größe übergeben.

Auf Boards, die `DEFAULT_ORIENTATION` aus CMake verknüpfen (z. B. `esp32s3_4827s043c`), wird das Feld `orientation` aus dem CMake-Makro `ESP3D_ORIENTATION_*` abgeleitet — die physische Treiberausrichtung und die Auswahl der Ausrichtung in der UI-Ebene verwenden dieselbe Quelle der Wahrheit. Siehe [display_drivers.md §UI-layer orientation](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation) für das vollständige Vereinheitlichungsdesign.

---

## Diagramm des Datenflusses

```mermaid
flowchart LR
    subgraph "LVGL Core 1"
        LV1["lv_timer_handler()"]
        LV2["Zeichnen der Dirty-Regionen\nin den Zeichenpuffer\nPSRAM"]
        LV3["lvgl_flush_cb()\nwird pro Dirty-Region aufgerufen"]
    end

    subgraph "BSP-Flush-Pfad"
        F1["Optionaler RGB565-Byte-Swap\nDISPLAY_SWAP_COLOR_FLAG"]
        F2["sem_give(sem_gui_ready)"]
        F3["sem_take(sem_vsync_end)\nblockiert, bis die VSync-ISR\nausgelöst wird"]
        F4["esp_lcd_panel_draw_bitmap()\nPixelumwandlung in\nPSRAM-Framebuffer"]
        F5["lv_display_flush_ready()"]
    end

    subgraph "Hardware-Pfad"
        H1["VSync-ISR\ndisp_on_vsync_event()"]
        H2["GDMA: überträgt PSRAM-Framebuffer\nzum Displayglas"]
        H3["RGB-Panel-Glas\nkontinuierlicher Rasterscan"]
    end

    LV1 --> LV2 --> LV3
    LV3 --> F1 --> F2 --> F3
    H1 -->|"sem_give(sem_vsync_end)"| F3
    F3 --> F4 --> F5 --> LV1
    F4 -->|"In PSRAM-Framebuffer schreiben"| H2
    H2 --> H3
    H3 -->|"VSYNC-Impuls"| H1
```

---

## Diagramm der Komponenteninteraktion

```mermaid
graph TD
    subgraph "display_drivers_rgb-Modul"
        C1["disp_st7262_config.h\ndisp_st7262_config_t\ndisp_st7262_orientation_t"]
        C2["disp_ek9716_config.h\ndisp_ek9716_config_t\ndisp_ek9716_orientation_t"]
        C3["disp_ili9485_config.h\ndisp_ili9485_config_t\ndisp_ili9485_orientation_t"]
    end

    subgraph "BSP-Ebene - board_init.c pro Board"
        B1["esp32s3_8048s043c\nboard_init.c"]
        B2["esp32s3_8048s050c\nboard_init.c"]
        B3["esp32s3_8048s070c\nboard_init.c"]
        B4["esp32s3_8048_touch_lcd_7\nboard_init.c"]
        B5["esp32s3_4827s043c\nboard_init.c"]
    end

    subgraph "Factory-App - pro Board"
        FA1["esp32s3_8048s043c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
        FA2["esp32s3_8048s050c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
    end

    subgraph "ESP-IDF"
        E1["esp_lcd_panel_rgb.h\nesp_lcd_rgb_panel_config_t\nesp_lcd_new_rgb_panel()"]
    end

    subgraph "Touch-Controller - benachbartes Modul"
        T1["touch_gt911 GT911\nI2C - große RGB-Panels"]
        T2["touch_ft5x06 / ft6336u\nI2C-Alternativen"]
    end

    C1 -->|"verwendet von"| B1
    C1 -->|"verwendet von"| B2
    C2 -->|"verwendet von"| B3
    C2 -->|"verwendet von"| B4
    C3 -->|"verwendet von"| B5
    C1 -->|"bindet ein"| E1
    C2 -->|"bindet ein"| E1
    C3 -->|"bettet ein"| E1

    B1 --> T1
    B2 --> T1
    B3 --> T1
    B4 --> T1
    B5 --> T2

    FA1 -->|"Standalone-Treiber\nkeine Konfig-Struktur verwendet"| E1
    FA2 -->|"Standalone-Treiber\nkeine Konfig-Struktur verwendet"| E1

    style C1 fill:#2d6a9f,color:#fff
    style C2 fill:#2d6a9f,color:#fff
    style C3 fill:#2d6a9f,color:#fff
```

> **Hinweis zur Factory-App:** Die Factory-App (`boards/*/Factory/main/st7262.c`) implementiert ihr eigenes minimales `st7262_init()` / `st7262_flush()`, ohne die Struktur `disp_st7262_config_t` zu verwenden. Sie ruft `esp_lcd_new_rgb_panel()` direkt mit hartcodierten Konfigurationswerten auf. Die beiden Codepfade sind **unabhängig** — Änderungen an der Konfigurationsstruktur des BSP-Treiblers werden nicht automatisch auf die Factory-App übertragen.

## Wichtige Einschränkungen und Fallstricke

### PCLK-Frequenz und CPU-Kosten von `swap_xy`

`esp_lcd_rgb_panel` aus ESP-IDF implementiert `swap_xy` als Indexberechnung pro Pixel (`rgb_lcd_rotation_sw.h`) anstelle des einfachen `memcpy`, das für nicht rotierte Panels verwendet wird. Das erhöht die CPU-Last bei jedem Aufruf von `draw_bitmap()` messbar.

> **Wenn ein rotiertes RGB-Board Screen-Tearing oder Drift zeigt, das bei einem nicht rotierten Board derselben Familie nicht auftritt:** Reduzieren Sie zuerst `DISPLAY_PCLK_FREQ_HZ` (z. B. war 14 MHz → 8 MHz für `esp32s3_4827s043c` erforderlich). Nehmen Sie nicht an, dass es dasselbe Bandbreitenproblem mit Flash/PSRAM ist, das in [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) dokumentiert ist — beide treten ähnlich auf, haben aber unterschiedliche Ursachen.

### Die Touch-Kalibrierung ist unabhängig

Touch-Controller (GT911, FT5x06, FT6336U) haben eigene `swap_xy`/`invert_x`/`invert_y`-Einstellungen, die physikalisch nichts mit der Ausrichtung des Display-Treibers zu tun haben. Diese **müssen bei jeder Änderung der Display-Ausrichtung auf echter Hardware von neuem ermittelt werden**, auch zwischen den Varianten `PORTRAIT` und `PORTRAIT_INVERTED`. Es gibt keine Formel, die die Bits `swap_xy`/`mirror` des Displays auf die Konfigurationsbits des Touchs abbildet. Siehe [display_drivers.md §Abstimmung der Touch-Achsen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#touch-axis-tuning).

### Einen wiederverwendeten Puffer niemals in Place per Byte-Swap umwandeln

Ist `DISPLAY_SWAP_COLOR_FLAG` gesetzt, muss die Byte-Swap-Operation einen **separaten Scratch-Puffer** zum Ziel haben und nicht die Pixel-Map des Aufrufers. Das BSP ruft `lv_draw_sw_rgb565_swap()` auf den `px_map`-Zeiger vor dem VSync-Wait auf; wenn LVGL denselben Puffer über mehrere `lvgl_flush_cb()`-Aufrufe hinweg wiederverwendet (z. B. für mehrzeilige Füllvorgänge), beschädigt ein In-Place-Swap jeden zweiten Aufruf. Siehe [display_drivers.md §Konvention für die Pixelanzahl in gfx.c](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#gfxcs-pixel-count-convention) für den zugehörigen Hinweis zur Byte-Reihenfolge in `gfx.c`.

### Isolation der Ausrichtung: CMake → Treiber → UI müssen synchron bleiben

Auf Boards, die `DEFAULT_ORIENTATION` über CMake durchschleifen (z. B. `esp32s3_4827s043c`), wird das Feld `orientation` der Konfigurationsstruktur aus einer CMake-Makro-Kette abgeleitet. Wenn der Wert auf CMake-Ebene und der hartcodierte C-Wert einmal auseinanderdriften können, scannt das Panel in die falsche Richtung, während LVGL in die andere rendert — ein Fehlermodus, der kompiliert, ohne eine Meldung zu erzeugen. Leiten Sie die Ausrichtung immer aus einer einzigen CMake-Quelle ab. Siehe [display_drivers.md §Ausrichtung der UI-Ebene](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation).

### Die physische Auflösung in `panel_config.timings` muss zum Glas passen

`panel_config.timings.h_res` und `v_res` sind keine softwarekonfigurierbaren Fenstergrößen — sie sind die Zählwerte der Hardware-Pixelmatrix des physischen Glases. Setzt man sie auf die *logische* (rotierte) Auflösung, führt das zu falschem GDMA-Timing und einem beschädigten Bild. Bei einer um 90° rotierten Montage gilt: `timings.h_res` = physische Breite (Spalten), `timings.v_res` = physische Höhe (Zeilen) — diese sind gegenüber dem logischen `hor_res`/`ver_res` vertauscht.

### Die PSRAM-Allokation kann bei Fragmentierung fehlschlagen

Draw-Puffer für RGB-Panels sind groß (ein 800×480 RGB565-Puffer sind ~768 KB). Diese müssen aus dem PSRAM alloziert werden (`MALLOC_CAP_SPIRAM`). Die Allokation erfolgt in `init_lvgl()` mit einem protokollierten Fehlerpfad — prüfen Sie immer das Log und den größten freien PSRAM-Block, bevor Sie zu dem Schluss kommen, dass "der Speicher ausreicht". Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Verwandte Dokumentation

| Dokument | Relevanz |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Primäre referenzübergreifende Quelle:** Vergleich SPI vs. RGB vs. I80, Ausrichtungsmathematik (Determinantenbeweis), physische vs. logische Auflösung, PCLK-Kosten, Touch-Abstimmung, Konvention für die Pixelanzahl in `gfx.c`, Ausrichtung der UI-Ebene (`ESP3D_DYNAMIC_ROTATION_FEATURE`), Board-Referenztabelle |
| [display_drivers_spi.md](display_drivers_spi.md) | Details zum SPI-Panel-Treiber (ILI9341, ST7796) — MADCTL, GRAM, Ausrichtung ohne Kosten |
| [display_drivers_i80.md](display_drivers_i80.md) | Details zum parallelen Intel-8080-Treiber (RM68120, ST7796-i80) — `notify_flush_ready`, `i80_flush_ready_cb` |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Shared-Bus-Protokoll der SD-Karte für RGB-Boards mit SD über Pin-Multiplexing (`bsp_accessFs`/`bsp_releaseFs`) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL-Bildschirmssystem, das das von diesem Modul initialisierte Display verwendet |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | PSRAM-Fragmentierung, Heap-Einschränkungen, Strategie zur Allokation von Draw-Puffern |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Wie man ein neues Board portiert, einschließlich Checkliste zur Inbetriebnahme der RGB-Panel-Ausrichtung |
