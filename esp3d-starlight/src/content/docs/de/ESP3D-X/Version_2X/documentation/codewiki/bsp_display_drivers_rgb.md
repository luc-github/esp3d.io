---
title: "BSP-Displaytreiber — RGB-Parallel-(DPI)-Panelmodul"
---

# BSP-Displaytreiber — RGB-Parallel-(DPI)-Panelmodul

> **Modul:** `bsp_display_drivers_rgb`
> **Pfad:** `hardware/drivers_video_rgb/`
> **Geltungsbereich:** Konfigurationsstrukturen und Panel-Identitäten für alle RGB-Parallel-(DPI)-Display-
> controller, die von dieser Firmware unterstützt werden.
> **Verwandt:** Siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die maßgebliche
> familiesübergreifende Architekturreferenz (SPI vs. RGB vs. i80, Orientierungsmathematik, PCLK-Kosten,
> Konventionen von `gfx.c`).

---

## Inhaltsverzeichnis

1. [Zweck und Geltungsbereich](#1-zweck-und-geltungsbereich)
2. [Architekturübersicht](#2-architekturübersicht)
3. [RGB-Parallel im Vergleich zu anderen Display-Familien](#3-rgb-parallel-im-vergleich-zu-anderen-display-familien)
4. [Unterstützte Panel-Treiber](#4-unterstützte-panel-treiber)
   - 4.1 [ST7262](#41-st7262)
   - 4.2 [EK9716](#42-ek9716)
   - 4.3 [ILI9485](#43-ili9485)
5. [Aufbau der Konfigurationsstruktur](#5-aufbau-der-konfigurationsstruktur)
6. [Orientierungs-Enumerations](#6-ausrichtungs-enumerationen)
7. [Physische vs. logische Auflösung](#7-physische-vs-logische-auflösung)
8. [BSP-Integration — Ablauf von Flush und VSYNC](#8-bsp-integration--flush--und-vsync-ablauf)
9. [Board-Kompatibilitätsmatrix](#9-board-kompatibilitätsmatrix)
10. [Portierung eines neuen RGB-Panels](#10-portierung-eines-neuen-rgb-panels)
11. [Kritische Einschränkungen und Fallstricke](#11-kritische-einschränkungen-und-fallstricke)
12. [Verwandte Module](#12-verwandte-module)

---

## 1. Zweck und Geltungsbereich

Das Modul `bsp_display_drivers_rgb` stellt die **Konfigurationsschicht** für RGB-Parallel-(DPI)-
Display-Panels bereit. Es enthält keinen Code zur Laufzeitsteuerung von Panels; seine Aufgabe besteht
darin, die typisierten Konfigurationsstrukturen zu definieren, die das BSP jedes Boards
(`board_init.c`) ausfüllt und an die zugrunde liegende Initialisierungsfunktion
`disp_<panel>_configure()` übergibt.

Jedes unterstützte Panel liefert:

| Datei | Inhalt |
|---|---|
| `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` | `disp_st7262_config_t`, `disp_st7262_orientation_t` |
| `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_config_t`, `disp_ek9716_orientation_t` |
| `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_config_t`, `disp_ili9485_orientation_t` |

Alle drei Strukturen teilen ein identisches Speicherlayout: eine eingebettete
`esp_lcd_rgb_panel_config_t` (der RGB-Bus-/Timing-Beschreiber des ESP-IDF), gefolgt von einer
Orientierungs-Enumeration, einer logischen horizontalen Auflösung und einer logischen vertikalen
Auflösung.

---

## 2. Architekturübersicht

```mermaid
graph TD
    subgraph BSP["BSP-Ebene - board_init.c"]
        BI[board_init]
        FLUSH[lvgl_flush_cb]
        VSYNC[disp_on_vsync_event ISR]
    end

    subgraph RGB_MODULE["bsp_display_drivers_rgb"]
        ST7262_CFG["disp_st7262_config.h\n(disp_st7262_config_t)"]
        EK9716_CFG["disp_ek9716_config.h\n(disp_ek9716_config_t)"]
        ILI9485_CFG["disp_ili9485_config.h\n(disp_ili9485_config_t)"]
    end

    subgraph ESPIDF["ESP-IDF - esp_lcd"]
        RGB_PANEL["esp_lcd_rgb_panel\n(esp_lcd_panel_rgb.h)"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SWAP_XY["esp_lcd_panel_swap_xy()"]
        MIRROR["esp_lcd_panel_mirror()"]
    end

    subgraph MEMORY["Speicher"]
        PSRAM["PSRAM-Framespeicher\n(per DMA zum Glas gestreamt)"]
    end

    subgraph LVGL_LAYER["UI-Ebene - LVGL (Core 1)"]
        LVGL["lv_display_t"]
    end

    BI -->|"disp_st7262_configure(&cfg)"| ST7262_CFG
    BI -->|"disp_ek9716_configure(&cfg)"| EK9716_CFG
    BI -->|"disp_ili9485_configure(&cfg)"| ILI9485_CFG

    ST7262_CFG -->|"panel_config"| RGB_PANEL
    EK9716_CFG -->|"panel_config"| RGB_PANEL
    ILI9485_CFG -->|"panel_config"| RGB_PANEL

    RGB_PANEL --> DRAW_BMP
    RGB_PANEL --> SWAP_XY
    RGB_PANEL --> MIRROR
    DRAW_BMP --> PSRAM

    LVGL -->|"Flush-Callback"| FLUSH
    FLUSH -->|"sem_gui_ready / sem_vsync_end"| VSYNC
    FLUSH --> DRAW_BMP
    VSYNC -->|"RGB-VSYNC-Interrupt"| FLUSH
```

---

## 3. RGB-parallel im Vergleich zu anderen Display-Familien

RGB-parallel-Panels sind architektonisch grundlegend anders aufgebaut als die SPI- und i80-Panels,
die auf anderen Boards verwendet werden.
Vor dem Ändern eines RGB-Treibers ist es unverzichtbar, diesen Unterschied zu verstehen.

| Eigenschaft | SPI-Panel-Controller | i80 parallel | **RGB-parallel (dieses Modul)** |
|---|---|---|---|
| Beispiel-Chips | ILI9341, ST7796 | RM68120, ST7796-i80 | **ST7262, EK9716, ILI9485** |
| Bildpuffer im Chip (GRAM)? | **Ja** — der Controller hält das vollständige Bild | **Ja** | **Nein** — der PSRAM des ESP32-S3 ist der Bildpuffer |
| Pixeldatenübertragung | SPI-DMA pro veränderter Region | i80-DMA pro veränderter Region | Kontinuierlicher GDMA-Stream HSYNC/VSYNC/PCLK |
| Kosten des Orientierungswechsels | Kostenlos — ein einziger MADCTL-Register-Schreibvorgang | Kostenlos — ein einziger Register-Schreibvorgang | **Software-Pixeltransformation auf der CPU-Seite** (siehe §6 und §11) |
| ESP-IDF-Treiber | `esp_lcd_panel_io_spi` + Vendor-Treiber | `esp_lcd_panel_io_i80` + Vendor-Treiber | **`esp_lcd_rgb_panel`** |
| Mechanismus zur Flush-Synchronisierung | `notify_lvgl_flush_ready`-Callback | `i80_flush_ready_cb`-Callback | **`disp_on_vsync_event` VSYNC-ISR + Semaphore-Paar** |
| PSRAM erforderlich? | Nein | Nein | **Ja** (der Bildpuffer liegt im PSRAM) |

Eine vollständige architektonische Erörterung beider Familien finden Sie in [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## 4. Unterstützte Panel-Treiber

### 4.1 ST7262

| Eigenschaft | Wert |
|---|---|
| Konfigurations-Header | `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` |
| Konfigurationstyp | `disp_st7262_config_t` |
| Orientierungs-Enum | `disp_st7262_orientation_t` |
| Native Basis-Orientierung | `PORTRAIT` = 0° |
| Typische Glasgröße | 800×480 (4.3" und 5.0") |
| Boards, die es verwenden | `esp32s3_8048s043c`, `esp32s3_8048s050c` |

Der ST7262 ist ein gängiger RGB-Schnittstellen-Bridge-Chip, der auf 800×480-Boards zu finden ist. Er gibt
die Timing-Signale mit minimaler Initialisierung direkt an das LCD-Glas weiter. Sein Orientierungs-Enum beginnt bei
`PORTRAIT` = 0° (Identität), wodurch seine 4-Wege-Zuordnung konsistent mit dem EK9716 ist.

### 4.2 EK9716

| Eigenschaft | Wert |
|---|---|
| Konfigurations-Header | `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` |
| Konfigurationstyp | `disp_ek9716_config_t` |
| Orientierungs-Enum | `disp_ek9716_orientation_t` |
| Native Basis-Orientierung | `PORTRAIT` = 0° |
| Typische Glasgröße | 800×480 (7.0") |
| Boards, die es verwenden | `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

Der EK9716 steuert größere 7"-RGB-Panels. Wie beim ST7262 ist seine `PORTRAIT`-Orientierung als 0° definiert
(kein Swap, keine Spiegelung). Die beiden Chips sind auf Konfigurationsebene austauschbar.

### 4.3 ILI9485

| Eigenschaft | Wert |
|---|---|
| Konfigurations-Header | `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` |
| Konfigurationstyp | `disp_ili9485_config_t` |
| Orientierungs-Enum | `disp_ili9485_orientation_t` |
| Native Basis-Orientierung | **`LANDSCAPE` = 0°** (weicht von ST7262/EK9716 ab — siehe §6) |
| Typische Glasgröße | 480×272 (4.3") — physisch im Querformat |
| Boards, die es verwenden | `esp32s3_4827s043c` |

Das Orientierungs-Enum des ILI9485 ist bewusst gegenüber den anderen beiden versetzt: Da sein Glas
von Natur aus im Querformat vorliegt (480 breit × 272 hoch), wird `LANDSCAPE` auf 0° / Identität abgebildet und
`PORTRAIT` auf die 90°-Drehung, die für eine Anwendung mit Hochformat-Einbau benötigt wird. Dies unterscheidet sich
vom ST7262/EK9716, bei denen `PORTRAIT` der Identität entspricht. Siehe §6 für die vollständige Orientierungsberechnung.

---

## 5. Aufbau der Konfigurationsstruktur

Alle drei Konfigurationsstrukturen folgen demselben Aufbaumuster:

```c
typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; // RGB panel bus/timing — feeds esp_lcd_rgb_panel
    disp_<panel>_orientation_t orientation;  // Logical orientation (drives swap_xy/mirror)
    uint16_t hor_res;                        // Logical horizontal resolution (LVGL-facing)
    uint16_t ver_res;                        // Logical vertical resolution (LVGL-facing)
} disp_<panel>_config_t;
```

```mermaid
classDiagram
    class disp_st7262_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_st7262_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ek9716_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ek9716_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ili9485_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ili9485_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class esp_lcd_rgb_panel_config_t {
        +esp_lcd_rgb_timing_t timings
        +size_t data_width
        +int hsync_gpio_num
        +int vsync_gpio_num
        +int de_gpio_num
        +int pclk_gpio_num
        +int data_gpio_nums[]
        +on_frame_trans_done callback
    }

    disp_st7262_config_t *-- esp_lcd_rgb_panel_config_t : enthält
    disp_ek9716_config_t *-- esp_lcd_rgb_panel_config_t : enthält
    disp_ili9485_config_t *-- esp_lcd_rgb_panel_config_t : enthält
```

### Wichtige Felder in `esp_lcd_rgb_panel_config_t`

| Feld | Zweck |
|---|---|
| `timings.h_res` / `timings.v_res` | **Physische** Abtastauflösung — muss exakt der Verdrahtung des Glases entsprechen |
| `timings.pclk_hz` | Pixeltaktfrequenz — niedriger wählen, wenn ein gedrehtes Panel Drift zeigt (siehe §11) |
| `timings.hsync_pulse_width` / `timings.vsync_pulse_width` | Glasspezifische Timing-Parameter aus dem Datenblatt des Panels |
| `data_width` | Bits pro Pixel auf dem Parallelbus (typischerweise 16 bei RGB565) |
| `hsync_gpio_num`, `vsync_gpio_num`, `de_gpio_num`, `pclk_gpio_num` | Zuweisung der GPIOs für die Timingsignale |
| `data_gpio_nums[]` | 16 parallele Daten-GPIO-Zuweisungen |
| `on_frame_trans_done` | Callback für das Ende von VSYNC — vom BSP mit `disp_on_vsync_event` verdrahtet |

---

## 6. Ausrichtungs-Enumerationen

### ST7262 und EK9716 (identische Semantik)

```c
typedef enum {
    DISP_ST7262_ORIENTATION_PORTRAIT          = 0, // 0°   — identity (no swap, no mirror)
    DISP_ST7262_ORIENTATION_LANDSCAPE         = 1, // 90°  — swap_xy + mirror_x
    DISP_ST7262_ORIENTATION_PORTRAIT_INVERTED = 2, // 180° — mirror_x + mirror_y
    DISP_ST7262_ORIENTATION_LANDSCAPE_INVERTED = 3,// 270° — swap_xy + mirror_y
} disp_st7262_orientation_t;
```

### ILI9485 (LANDSCAPE zuerst, weil das Glas physisch breiter als hoch ist)

```c
typedef enum {
    DISP_ILI9485_ORIENTATION_PORTRAIT          = 0, // 90°  — swap_xy + mirror_x
    DISP_ILI9485_ORIENTATION_LANDSCAPE         = 1, // 0°   — identity (no swap, no mirror)
    DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED = 2, // 270° — swap_xy + mirror_y
    DISP_ILI9485_ORIENTATION_LANDSCAPE_INVERTED = 3,// 180° — mirror_x + mirror_y
} disp_ili9485_orientation_t;
```

### Zuordnung Rotation → transform (alle drei Panels)

| Rotation | `swap_xy` | `mirror_x` | `mirror_y` | Determinante | Gültige Rotation? |
|---|---|---|---|---|---|
| 0° (Identität) | false | false | false | +1 | ✅ |
| 90° | true | true | false | +1 | ✅ |
| 180° | false | true | true | +1 | ✅ |
| 270° | true | false | true | +1 | ✅ |
| `swap_xy` allein *(ungültig)* | true | false | false | **−1** | ❌ Spiegelung, keine Rotation |
| `swap_xy` + beide Achsen gespiegelt *(ungültig)* | true | true | true | **−1** | ❌ Spiegelung, keine Rotation |

> ⚠️ **Wichtige Regel:** `swap_xy` allein hat die Determinante −1 — es ist eine Spiegelung an der
> Diagonalen, **keine Rotation**. Der Text würde rückwärts gerendert. `swap_xy` **erfordert** immer
> genau eine gespiegelte Achse zusätzlich, um eine echte 90°- oder 270°-Rotation zu bilden.
>
> Dies war ein echter Fehler, der in `disp_ili9485.c` während des Bring-up von `esp32s3_4827s043c`
> gefunden und behoben wurde (2026-08-05). Siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §5 für den vollständigen
> mathematischen Beweis und die Korrekturhistorie.

### Verweis auf `ESP3D_DEFAULT_ORIENTATION`

Die pro Board vorhandene `disp_<panel>_def.h` des BSP bildet die `ESP3D_ORIENTATION_*`-Makros auf
CMake-Ebene über eine 4-teilige `#if`-Kette direkt auf die Orientierungs-Enum des Treibers ab.
Dadurch wird sichergestellt, dass die physische Treiber-Orientierung immer der
Orientierungseinstellung der UI-Ebene folgt und nicht stillschweigend abweichen kann.
Siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §9 für die vollständige Architektur zur
Vereinheitlichung von `ESP3D_DEFAULT_ORIENTATION`.

## 7. Physische vs. logische Auflösung

RGB-Panels können ihre physische Scan-Auflösung nicht so umbelegen, wie es ein SPI-MADCTL-Register
kann. Die physische Auflösung wird durch die Spalten-/Zeilenanzahl des Glases bestimmt und **muss**
exakt an `esp_lcd_rgb_panel_config_t.timings.h_res/v_res` übergeben werden.

Für Boards, auf denen das Panel gedreht montiert ist (z. B. das 480×272-Glas von
`esp32s3_4827s043c`, das um 90° gedreht montiert ist, um eine Hochformat-Benutzeroberfläche
anzuzeigen), sind in `board_config.h` zwei separate Auflösungspaare erforderlich:

```c
// Logical, portrait, LVGL-facing
#define DISPLAY_WIDTH_PX                  272
#define DISPLAY_HEIGHT_PX                 480

// Physical RGB scan — fixed by the glass wiring.
// These feed panel_config.timings.h_res / v_res only.
#define DISPLAY_PANEL_PHYSICAL_WIDTH_PX   480
#define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX  272
```

Das `disp_<panel>_config_t` enthält beides:
- **`panel_config.timings.h_res / v_res`** — physisch (Verdrahtung des Glases, was die GDMA-Streams erfasst)
- **`hor_res / ver_res`** — logisch (wird an die Display-Treiber-Registrierung von LVGL übergeben)

```mermaid
flowchart LR
    subgraph HW["Hardware (durch die Verdrahtung des Glaspanels festgelegt)"]
        GLASS["Glas: 480 x 272 px\n(physisch quer)"]
    end

    subgraph CFG["disp_ili9485_config_t"]
        PC["panel_config.timings\nh_res=480, v_res=272"]
        LR["hor_res=272, ver_res=480\n(logisch hoch)"]
    end

    subgraph SW["Software"]
        LVGL_D["LVGL-Display\nwidth=272, height=480"]
        SW_ROT["swap_xy=true + mirror_y=true\n(PORTRAIT_INVERTED = 270 Grad)"]
    end

    GLASS -- "Scan-Timing" --> PC
    PC -- "physische Abmessungen" --> SW_ROT
    LR -- "logische Abmessungen" --> LVGL_D
    SW_ROT -- "bildet Pixelkoordinaten in den PSRAM um" --> GLASS
```

> Bei nicht gedrehten Boards (z. B. `esp32s3_8048s043c` mit ST7262 in nativer 800×480 Landscape)
> sind die physische und die logische Auflösung identisch. Beide Makro-Paare dennoch definieren,
> um selbstdokumentierend festzuhalten, ob das Board drehend montiert ist, und um zu vermeiden,
> dass die Aufrufstellen erneut geprüft werden müssen, falls später eine Drehung hinzukommt.

---

## 8. BSP-Integration — Flush- und VSYNC-Ablauf

RGB-Parallelpanels verwenden ein **VSYNC-synchronisiertes Flush-Muster**, das sich grundlegend vom
`notify_lvgl_flush_ready`-Callback unterscheidet, den SPI- und i80-Panels nutzen. Der Grund: Da der
PSRAM-Frame-Buffer kontinuierlich per DMA gestreamt wird, führt ein Schreiben mitten in einem Frame
zu sichtbarem Bildzerreißen. Der VSYNC-Interrupt signalisiert das Fenster, in dem geschrieben
werden darf.

### Synchronisationskomponenten

| Symbol | Ort | Aufgabe |
|---|---|---|
| `sem_gui_ready` | `board_init.c` (statisch) | Binäres Semaphor: LVGL meldet, wenn ein Frame zum Übertragen bereit ist |
| `sem_vsync_end` | `board_init.c` (statisch) | Binäres Semaphor: Die VSYNC-ISR meldet, wenn der Frame-Scan des vorherigen Frames beendet ist |
| `disp_on_vsync_event` | `board_init.c` | Registriert als `panel_config.on_frame_trans_done`; läuft im ISR-Kontext |
| `lvgl_flush_cb` | `board_init.c` | Registriert als LVGL-`flush_cb`; läuft im LVGL-Task (Core 1) |

### Flush-Ablauf

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task (Kern 1)
    participant FLUSH as lvgl_flush_cb
    participant SEM as Semaphore
    participant ISR as disp_on_vsync_event (ISR)
    participant DRV as esp_lcd_panel_draw_bitmap
    participant PSRAM as PSRAM-Frame-Buffer
    participant GDMA as GDMA zum Glas

    LVGL->>FLUSH: Dirty-Bereich bereit (px_map)
    opt DISPLAY_SWAP_COLOR_FLAG
        FLUSH->>FLUSH: lv_draw_sw_rgb565_swap(px_map, pixel_count)
    end
    FLUSH->>SEM: xSemaphoreGive(sem_gui_ready)
    FLUSH->>SEM: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)

    Note over GDMA,ISR: VSYNC-Interrupt wird ausgelöst - Ende des Frame-Scans
    ISR->>SEM: xSemaphoreTakeFromISR(sem_gui_ready)
    ISR->>SEM: xSemaphoreGiveFromISR(sem_vsync_end)

    FLUSH->>DRV: esp_lcd_panel_draw_bitmap(panel, x1, y1, x2+1, y2+1, px_map)
    DRV->>PSRAM: Pixel schreiben (mit Software-Rotation/-Spiegelung, wenn swap_xy aktiv ist)
    PSRAM-->>GDMA: kontinuierlicher DMA-Stream zum Glas
    FLUSH->>LVGL: lv_display_flush_ready(disp)
```

### Warum dies von SPI/i80 abweicht

SPI- und i80-Panelcontroller haben ihre eigene GRAM. Das Flush-bereit-Signal dieser Controller
(`notify_lvgl_flush_ready` / `i80_flush_ready_cb`) bedeutet "die DMA-Übertragung in die interne
GRAM des Controllers ist abgeschlossen" — der Controller steuert das Glas dann unabhängig davon an.
Bei RGB-Panels gibt es kein Controller-GRAM: `disp_on_vsync_event` signalisiert, dass das Glas das
Auslesen des vorherigen Frames aus dem PSRAM beendet hat und der Puffer ohne Tearing
überschrieben werden kann. Die CPU muss dieses Signal **abwarten**, bevor sie schreibt, während
SPI/i80-Boards eine DMA-Übertragung starten und einen "fertig"-Interrupt empfangen.

---

## 9. Board-Kompatibilitätsmatrix

| Board | Paneltreiber | Physische Auflösung | Logische Auflösung | Montage | Wert der Ausrichtungs-Enum |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | ILI9485 | 480×272 (Querformat) | 272×480 (Hochformat) | 90° gedreht | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` (swap_xy + mirror_y = 270°) |
| `esp32s3_8048s043c` | ST7262 | 800×480 | 800×480 | Natives Querformat | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s050c` | ST7262 | 800×480 | 800×480 | Natives Querformat | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s070c` | EK9716 | 800×480 | 800×480 | Natives Querformat | `DISP_EK9716_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048_touch_lcd_7` | EK9716 | 800×480 | 800×480 | Natives Querformat | `DISP_EK9716_ORIENTATION_LANDSCAPE` |

> ⚠️ Die Ausrichtungswerte für die 800×480-Boards sind als erwartete Werte auf Grundlage ihres
> nativen Querformats angegeben. **Vor der Auslieferung hardwareseitig bestätigen.** Die
> Touch-Ausrichtung muss nach jeder Änderung der Displayausrichtung immer unabhängig auf echter
> Hardware neu ermittelt werden.
> Siehe die Tabelle mit dem Status der Hardware-Bestätigungen in
> [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §11.

---

## 10. Portierung eines neuen RGB-Panels

```mermaid
flowchart TD
    A["1. disp_panel_config.h unter\nhardware/drivers_video_rgb/disp_panel/ erstellen"]
    B["2. Ausrichtungs-Enum definieren\n0 Grad passend zur nativen Glasform zuordnen:\nPORTRAIT=0, wenn das Glas höher als breit ist\nLANDSCAPE=0, wenn das Glas breiter als hoch ist"]
    C["3. Konfigurations-Struct definieren\nmit panel_config, orientation, hor_res, ver_res"]
    D["4. disp_panel_configure() in der .c-Datei implementieren\n- esp_lcd_new_rgb_panel\n- swap_xy/mirror gemäß der Ausrichtung anwenden\n- disp_on_vsync_event als\n  panel_config.on_frame_trans_done registrieren"]
    E["5. In board_init.c:\n- Konfigurations-Struct instanziieren\n- Ausrichtung über die 4-stufige #if-Kette an\n  ESP3D_DEFAULT_ORIENTATION anbinden\n- panel_config.timings auf die physische Auflösung setzen\n- hor_res/ver_res auf die logische (LVGL-)Auflösung setzen"]
    F["6. In board_config.h:\nDISPLAY_PANEL_PHYSICAL_WIDTH/HEIGHT_PX definieren,\nwenn die Montage gedreht ist (beide Paare immer definieren)"]
    G["7. Hardware-Verifikation:\n- Flashen und prüfen, ob der Text korrekt lesbar ist\n- Bei Spiegelung: Enum-Wert der Ausrichtung umkehren\n- Touch-Kalibrierung unabhängig erneut ermitteln"]
    H["8. Falls nach der Drehung Tearing oder Drift auftritt:\nDISPLAY_PCLK_FREQ_HZ senken\n(swap_xy hat messbare CPU-Kosten im\nRGB-DMA-Pixelkopier-Pfad)"]

    A --> B --> C --> D --> E --> F --> G --> H
```

### Regeln zum Verfassen des Orientierungs-Enums

1. Die **native Glasform** bestimmen: breiter als hoch (landscape-nativ) oder höher als breit
   (portrait-nativ).
2. `LANDSCAPE` (breiter) oder `PORTRAIT` (höher) auf **0° / Identität** abbilden — kein Swap,
   keine Spiegelung.
3. Für die Werte 90° und 270°: **`swap_xy` muss mit genau einer gespiegelten Achse gekoppelt
   werden.** `swap_xy` niemals allein verwenden.
4. 180° ist immer `mirror_x + mirror_y`, kein Swap.
5. Welches von `PORTRAIT` und `PORTRAIT_INVERTED` (90° vs 270°) für eine gedrehte Montage
   physikalisch korrekt ist, lässt sich nicht berechnen — für jedes neue Board mit gedrehter
   Montage ist mit einer Hardware-Iteration zu rechnen.

---

## 11. Kritische Einschränkungen und Fallstricke

### PSRAM ist verpflichtend

Alle Boards in diesem Modul sind mit ESP32-S3 und 8 MB oder 16 MB Octal-SPI-PSRAM ausgestattet.
`esp_lcd_rgb_panel` alloziert den Framebuffer bei der Initialisierung aus dem PSRAM. Versuchen
Sie nicht, einen RGB-Panel-Treiber auf einen einfachen ESP32 (ohne PSRAM) zu portieren — die
Allokierung schlägt zur Laufzeit fehl, ohne dass beim Kompilieren eine Warnung erscheint.

### `swap_xy` hat messbare CPU-Kosten

Wenn `swap_xy=true` aktiv ist, wechselt `esp_lcd_rgb_panel` von seinem schnellen
Zeilen-`memcpy`-Pfad zu einer Kopie mit indexbasierter Berechnung pro Pixel
(`components/esp_lcd/rgb/rgb_lcd_rotation_sw.h` in ESP-IDF). Das ist bei
`esp_lcd_panel_draw_bitmap()` messbar langsamer und kann auf Panels mit knappem Timing Tearing
oder Drift wieder hervorrufen, selbst wenn das Panel in der Ausrichtung 0°/180° stabil ist.
**Reduzieren Sie zuerst `DISPLAY_PCLK_FREQ_HZ`**, wenn ein gedrehtes RGB-Board Drift zeigt, den
ein nicht gedrehtes Board derselben Familie nicht zeigt. Für `esp32s3_4827s043c` waren
14 MHz → 8 MHz genau wegen dieser Kosten erforderlich.

### Einen Puffer, der mehr als einmal geflushet wird, nicht per Byte-Swap umstellen

`DISPLAY_SWAP_COLOR_FLAG` in `lvgl_flush_cb()` löst `lv_draw_sw_rgb565_swap()` aus. Die `gfx.c`
der Factory-App ruft `_flush()` möglicherweise mehrfach mit demselben Puffer auf (ein Aufruf pro
Zeile, aus Effizienzgründen). Ein Swap am selben Ort kehrt die Byte-Reihenfolge beim ersten
Aufruf um und macht sie beim zweiten wieder rückgängig, wodurch stillschweigend jede zweite
Zeile/Linie beschädigt wird. Wenn ein Byte-Swap nötig ist, muss immer in einen **separaten
Scratch-Puffer** geswappt werden. Siehe [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §8 für die
Pixelzähl-Konvention von `gfx.c` und die Scratch-Puffer-Regel.

### Die Touch-Orientierung wird immer unabhängig eingestellt

Touch-Controller, die mit RGB-Panel-Boards gekoppelt werden (GT911, FT6336U, FT5x06), haben
eigene Einstellungen für `swap_xy`, `invert_x` und `invert_y`, die völlig unabhängig von der
`swap_xy`-/Mirror-Konfiguration des Displays sind. **Nach jeder Änderung am
Orientierungs-Enum des Displays muss die Touch-Kalibrierung auf echter Hardware neu ermittelt
werden** — es gibt keine Formel, die die Swap-/Mirror-Bits des Displays mit der Achsenzuordnung
des Touchs verknüpft.
Siehe [bsp_touch_controllers.md](bsp_touch_controllers.md) für die Treiber-API des Touchs.

### `hor_res` / `ver_res` sind logisch, nicht physisch

`disp_<panel>_config_t.hor_res` / `ver_res` sind die an LVGL übergebenen Werte und müssen den
**logischen** (nach der Rotation) Koordinatenraum widerspiegeln. Für ein Board mit einem um 90°
gedrehten 480×272-Glas gilt `hor_res=272` und `ver_res=480`. Kopieren Sie die physischen Werte
`panel_config.timings.h_res` / `v_res` für ein Board mit gedrehter Montage **nicht** in diese
Felder — das Ergebnis ist ein LVGL-Display, das mit dem falschen Seitenverhältnis registriert
wird, ohne dass beim Kompilieren ein Fehler auftritt.

---

## 12. Verwandte Module

| Modul / Dokument | Beziehung |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Primäre Architekturreferenz**: Familien SPI, RGB und i80, Orientierungsmathematik (Determinantenbeweis für swap_xy), PCLK-Kosten, Pixelzähl-Konvention von `gfx.c`, physische vs. logische Auflösung, Architektur von `ESP3D_DEFAULT_ORIENTATION` / `ESP3D_FIXED_UI`, Statusübersicht der Hardware-Bestätigungen der Boards |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | SPI-Panel-Treiber (ILI9341, ST7796) — gleiches Muster für die Konfigurationsstruktur, SPI-Transport; MADCTL-basierte Orientierung ist gratis (keine CPU-Kosten) |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | i80-Parallel-Panel-Treiber (RM68120, ST7796-i80) — DMA-Transport; `notify_flush_ready`-Synchronisation statt VSYNC-Semaphore |
| [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) | Wo `disp_<panel>_configure()` aufgerufen wird, Semaphore erstellt werden und `disp_on_vsync_event` / `lvgl_flush_cb` an LVGL angebunden werden |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Touch-Treiber (GT911, FT6336U, FT5x06), gekoppelt mit RGB-Panel-Boards — Orientierung unabhängig vom Display eingestellt |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL-UI-Schicht, die die logische Auflösung aus der Konfiguration dieses Moduls verwendet |
