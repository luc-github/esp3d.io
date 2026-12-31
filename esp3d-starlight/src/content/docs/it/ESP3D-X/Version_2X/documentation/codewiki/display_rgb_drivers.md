---
title: "Driver per display RGB paralleli — Documentazione tecnica"
---

# Driver per display RGB paralleli — Documentazione tecnica

> **Modulo:** `bsp_display_drivers_rgb`
> **Percorso sorgente:** `hardware/drivers_video_rgb/`
> **Componenti:** `disp_ek9716_config_t`, `disp_ili9485_config_t`, `disp_st7262_config_t`
> **Scopo:** Livello di configurazione per i tre controller di pannelli RGB paralleli (DPI) supportati dal firmware. Ogni driver espone una struct di configurazione tipizzata e una enum di orientamento che astrae le chiamate grezze di ESP-IDF `esp_lcd_rgb_panel_config_t` + `swap_xy`/`mirror` dietro un'API rivolta alle schede.

---

## Indice

1. [Introduzione](#introduzione)
2. [Panoramica dell'architettura](#panoramica-dellarchitettura)
3. [Inventario dei driver](#elenco-dei-driver)
4. [Strutture di configurazione](#strutture-di-configurazione)
   - [Campi comuni](#campi-comuni)
   - [disp_st7262_config_t](#disp_st7262_config_t)
   - [disp_ek9716_config_t](#disp_ek9716_config_t)
   - [disp_ili9485_config_t](#disp_ili9485_config_t)
5. [Enum di orientamento](#enumerazioni-di-orientamento)
   - [ST7262 ed EK9716 (verticale nativo)](#st7262-ed-ek9716-orientamento-nativo-portrait)
   - [ILI9485 (orizzontale nativo — la mappatura dell'orientamento è diversa)](#ili9485-nativo-landscape--la-mappatura-dellorientamento-è-diversa)
6. [Driver RGB parallelo vs. SPI/I80](#driver-rgb-parallelo-vs-spii80)
7. [Risoluzione fisica vs. logica](#risoluzione-fisica-vs-logica)
8. [Sincronizzazione VSync e percorso di flush di LVGL](#sincronizzazione-vsync-e-percorso-di-flush-lvgl)
9. [Vincolo del bus condiviso della scheda SD](#vincolo-del-bus-condiviso-della-scheda-sd)
10. [Matrice di compatibilità delle schede](#matrice-di-compatibilità-delle-schede)
11. [Integrazione con il livello BSP](#integrazione-con-il-livello-bsp)
12. [Diagramma del flusso di dati](#diagramma-del-flusso-di-dati)
13. [Diagramma d'interazione dei componenti](#diagramma-dellinterazione-tra-i-componenti)
14. [Vincoli principali e insidie](#vincoli-principali-e-insidie)
15. [Documentazione correlata](#documentazione-correlata)

---

## Introduzione

Il modulo `display_drivers_rgb` fornisce il livello di configurazione hardware per i display gestiti tramite l'interfaccia **RGB parallela (DPI)**. A differenza dei controller di pannelli SPI o Intel 8080 (i80) — che possiedono la propria RAM frame buffer (GRAM) sul chip e accettano i dati dei pixel tramite un bus seriale o a 8/16 bit — i pannelli RGB paralleli **non hanno alcun frame buffer sul chip**. La PSRAM dell'ESP32-S3 è il framebuffer; un motore GDMA lo trasmette continuamente al vetro, sincronizzato con i segnali hardware HSYNC/VSYNC/DE/PCLK.

Questa differenza strutturale rende il modulo dei driver RGB notevolmente più semplice a livello di C-API (è *sola configurazione*, non un driver di comandi del pannello), ma richiede un'integrazione di sistema più accurata: l'allocazione della PSRAM, la sincronizzazione dei semafori VSync all'interno del BSP e la pianificazione della frequenza del PCLK sono tutti aspetti critici per la correttezza che non esistono per i pannelli SPI.

I tre driver di questo modulo condividono una struct con layout identico:

```
esp_lcd_rgb_panel_config_t  ←  physical timing/wiring (fixed by glass)
orientation enum             ←  logical orientation for the mounted board
hor_res / ver_res            ←  logical (LVGL-facing) resolution
```

Per i calcoli di orientamento, lo stato della validazione e le implicazioni a livello dell'interfaccia di queste scelte, consulta [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md), che è il riferimento canonico trasversale alle famiglie.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Application Layer (Core 1)"
        LVGL["LVGL\n(lv_display_t)"]
    end

    subgraph "Livello BSP - board_init.c per scheda"
        FLUSH["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()\n(ISR)"]
        SEM["Semafori VSync\nsem_gui_ready\nsem_vsync_end"]
        INIT["init_lvgl()\ninit_display_panel()"]
    end

    subgraph "ESP-IDF RGB Driver"
        RGB["esp_lcd_rgb_panel\nesp_lcd_panel_draw_bitmap()"]
        GDMA["Motore GDMA\n(streaming continuo)"]
    end

    subgraph "modulo display_drivers_rgb"
        ST7262["disp_st7262_config_t\nhardware/drivers_video_rgb/disp_st7262/"]
        EK9716["disp_ek9716_config_t\nhardware/drivers_video_rgb/disp_ek9716/"]
        ILI9485["disp_ili9485_config_t\nhardware/drivers_video_rgb/disp_ili9485/"]
    end

    subgraph "Hardware"
        PSRAM["ESP32-S3 PSRAM\n(framebuffer)"]
        GLASS["Vetro del pannello RGB\n(HSYNC/VSYNC/DE/PCLK\n+ 16 linee dati)"]
    end

    LVGL -->|"richiesta di flush"| FLUSH
    FLUSH -->|"sem_give(gui_ready)\nsem_take(vsync_end)"| SEM
    VSYNC -->|"Scambio di semaforo ISR"| SEM
    FLUSH -->|"draw_bitmap()"| RGB
    RGB -->|"trasformazione pixel\n(swap_xy/mirror)"| PSRAM
    GDMA -->|"flusso DMA continuo"| GLASS
    PSRAM --> GDMA
    RGB --> GDMA

    INIT -->|"registrazione di on_vsync"| RGB
    ST7262 -->|"panel_config passato a\nesp_lcd_new_rgb_panel()"| RGB
    EK9716 -->|"panel_config passato a\nesp_lcd_new_rgb_panel()"| RGB
    ILI9485 -->|"panel_config passato a\nesp_lcd_new_rgb_panel()"| RGB

    style ST7262 fill:#2d6a9f,color:#fff
    style EK9716 fill:#2d6a9f,color:#fff
    style ILI9485 fill:#2d6a9f,color:#fff
```

---

## Elenco dei driver

| Driver | Header di configurazione | Enum di orientamento | Scheda tipica / dimensioni del pannello |
|---|---|---|---|
| **ST7262** | `disp_st7262/disp_st7262_config.h` | `disp_st7262_orientation_t` | esp32s3_8048s043c, esp32s3_8048s050c (800×480) |
| **EK9716** | `disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_orientation_t` | esp32s3_8048s070c, esp32s3_8048_touch_lcd_7 (800×480 / 1024×600) |
| **ILI9485** | `disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_orientation_t` | esp32s3_4827s043c (480×272 nativo, montato a 90°) |

Tutti e tre i driver delegano completamente l'inizializzazione del pannello al componente `esp_lcd_rgb_panel` di ESP-IDF (`esp_lcd_new_rgb_panel()`). La struct di configurazione è l'unico output di questo modulo — alimenta `board_init.c` del layer BSP, che chiama l'API di ESP-IDF.

---

## Strutture di configurazione

### Campi comuni

Ogni struct di configurazione RGB contiene gli stessi tre campi:

| Campo | Tipo | Descrizione |
|---|---|---|
| `panel_config` | `esp_lcd_rgb_panel_config_t` | Configurazione del pannello RGB di ESP-IDF: handle della PSRAM, impostazioni GDMA, frequenza PCLK, polarità HSYNC/VSYNC/DE, timing del porch posteriore/anteriore, assegnazione dei 16 pin dati paralleli e `h_res`/`v_res` **fisici** (numero di pixel del vetro — fissato dal cablaggio, mai virtuale). |
| `orientation` | `disp_<panel>_orientation_t` | Orientamento logico della scheda montata. Corrisponde direttamente a una sequenza di chiamate `esp_lcd_panel_swap_xy()` + `esp_lcd_panel_mirror()` all'inizializzazione. |
| `hor_res` | `uint16_t` | Risoluzione orizzontale **logica** in pixel, esposta a LVGL. Equala `DISPLAY_WIDTH_PX`. Può differire da `panel_config.timings.h_res` quando la scheda è ruotata di 90°/270°. |
| `ver_res` | `uint16_t` | Risoluzione verticale **logica** in pixel, esposta a LVGL. Equala `DISPLAY_HEIGHT_PX`. Può differire da `panel_config.timings.v_res` quando la scheda è ruotata di 90°/270°. |

> **Importante:** `panel_config.timings.h_res` e `v_res` devono **sempre** essere uguali alle dimensioni della matrice di pixel fisica del vetro. Sono fissate dal cablaggio hardware e non possono essere virtualizzate. I campi logici `hor_res`/`ver_res` contengono la forma della scheda corretta in base all'orientamento, su cui LVGL opera.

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

ST7262 è un controller RGB 800×480 con orientamento nativo landscape. La sua enum di orientamento usa una mappatura diretta 0°/90°/180°/270° (vedi [Enumerazioni di orientamento](#enumerazioni-di-orientamento) sotto).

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

EK9716 è un altro controller RGB con orientamento nativo landscape. La sua enum di orientamento segue la stessa mappatura 0°/90°/180°/270° del ST7262.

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

L'ILI9485 usato in questo codebase è cablato in **modalità parallela RGB565** (non nella sua modalità di interfaccia comandi SPI). L'orientamento nativo del suo vetro è **landscape** (480×272), ma la scheda di riferimento (`esp32s3_4827s043c`) la monta in un case ruotato di 90°. Di conseguenza i valori della sua enum di orientamento hanno una semantica di `swap_xy`/`mirror` diversa rispetto agli altri due driver — vedi la sezione seguente.

---

## Enumerazioni di orientamento

### ST7262 ed EK9716 (orientamento nativo portrait)

Le enum di orientamento sia del ST7262 sia dell'EK9716 seguono la stessa mappatura diretta:

| Valore enum | Rotazione in gradi | `swap_xy` | `mirror_x` | `mirror_y` | Determinante |
|---|---|---|---|---|---|
| `PORTRAIT` | 0° | — | — | — | +1 ✅ |
| `LANDSCAPE` | 90° | ✓ | ✓ | — | +1 ✅ |
| `PORTRAIT_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ |
| `LANDSCAPE_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ |

> **Nota:** la variante `PORTRAIT` corrisponde a 0° con l'orientamento nativo del vetro di questi pannelli.

---

### ILI9485 (nativo landscape — la mappatura dell'orientamento è diversa)

Il layout nativo del vetro dell'ILI9485 è **landscape** (480×272). La scheda `esp32s3_4827s043c` la monta ruotata di 90° all'interno del case della pulsantiera, quindi il suo valore enum `PORTRAIT` **non** significa 0°, bensì una presentazione ruotata di 90°. La mappatura è stata corretta nel 2026-08 per risolvere un bug di riflessione (vedi [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)):

| Valore enum | Orientamento logico | `swap_xy` | `mirror_x` | `mirror_y` | Determinante | Commento |
|---|---|---|---|---|---|---|
| `LANDSCAPE` | 0° (nativo) | — | — | — | +1 ✅ | Nessuna trasformazione |
| `LANDSCAPE_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ | Riflessione puntuale |
| `PORTRAIT` | 90° | ✓ | ✓ | — | +1 ✅ | swap + mirror X |
| `PORTRAIT_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ | swap + mirror Y |

> ⚠️ **Regola critica:** `swap_xy` da solo ha un determinante della matrice di trasformazione pari a −1 (una riflessione, non una rotazione — su hardware il testo viene renderizzato specchiato/al contrario). `swap_xy` richiede sempre esattamente **un** asse specchiato accanto a esso per produrre una rotazione genuina (determinante +1). Si trattava di un bug hardware confermato in una revisione precedente. Vedi [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) per la derivazione completa.

---

## Driver RGB parallelo vs. SPI/I80

```mermaid
graph LR
    subgraph "Controller di pannelli SPI / I80"
        S1["ILI9341, ST7796\nILI9488"]
        S2["Own GRAM\n(frame buffer in the\ncontroller chip)"]
        S3["MADCTL register 0x36\nhardware remap\nzero CPU cost"]
        S4["esp_lcd_panel_io_spi\nor esp_lcd_panel_io_i80"]
        S1 --> S2
        S2 --> S3
        S1 --> S4
    end

    subgraph "Pannelli paralleli RGB - questo modulo"
        R1["ILI9485, ST7262\nEK9716"]
        R2["No GRAM - ESP32-S3\nPSRAM is the framebuffer"]
        R3["swap_xy + mirror\nCPU-side pixel transform\nReal cost: lower PCLK\nif tearing appears"]
        R4["esp_lcd_rgb_panel\n+ GDMA continuous stream"]
        R1 --> R2
        R2 --> R3
        R1 --> R4
    end

    subgraph "Parallelo I80 - modulo separato"
        I1["RM68120, ST7796-i80"]
        I2["GRAM + bus dati 8/16-bit propri\n(non DPI)"]
        I3["notify_flush_ready()\no i80_flush_ready_cb()"]
        I1 --> I2
        I2 --> I3
    end
```

Per i dettagli del driver SPI, vedi [display_drivers_spi.md](display_drivers_spi.md). Per i dettagli del driver I80, vedi [display_drivers_i80.md](display_drivers_i80.md).

| Caratteristica | SPI (MADCTL) | RGB parallelo (questo modulo) | I80 parallelo |
|---|---|---|---|
| Posizione del frame buffer | GRAM del controller | PSRAM di ESP32 | GRAM del controller |
| Costo dell'orientamento | Nullo (scrittura su registro) | Trasformazione dei pixel sulla CPU (costo reale) | Nullo (scrittura su registro) |
| VSync richiesto | No | **Sì** (coppia di semafori) | No — callback `notify_flush_ready` |
| Stile della callback di flush | `notify_lvgl_flush_ready()` | Gate del semaforo VSync | `i80_flush_ready_cb()` |
| PCLK / clock dei pixel | N/A (clock SPI) | Critico — abbassarlo se c'è tearing | N/A (strobe WR i80) |
| PSRAM richiesta | No | **Sì** (buffer di disegno) | No |

---

## Risoluzione fisica vs. logica

Poiché i pannelli RGB paralleli non possono rimappare la loro risoluzione di scansione fisica, **esistono due coppie di risoluzione distinte** per qualsiasi scheda con montaggio ruotato:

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
    subgraph "Scheda con montaggio ruotato - ad es. esp32s3_4827s043c"
        P["Vetro fisico\n480 colonne x 272 righe\npanel_config.timings.h_res = 480\npanel_config.timings.v_res = 272"]
        T["swap_xy + mirror_y\nDISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED\ncollega il fisico al logico"]
        L["Canvas LVGL logico\n272 in larghezza x 480 in altezza\nhor_res = 272  ver_res = 480\nDISPLAY_WIDTH_PX = 272\nDISPLAY_HEIGHT_PX = 480"]
        P -->|"scansione fisica"| T
        T -->|"canvas logico"| L
    end

    subgraph "Scheda con orientamento nativo - ad es. esp32s3_8048s043c"
        P2["Vetro fisico\n800 x 480\ntimings.h_res = 800\ntimings.v_res = 480"]
        L2["Canvas logico\n800 x 480\nhor_res = 800  ver_res = 480\nnessuna trasformazione necessaria"]
        P2 -->|"identità"| L2
    end
```

> **Definisci entrambe le coppie di macro per ogni scheda RGB**, anche se le risoluzioni fisica e logica sono identiche. Questo rende le schede con montaggio ruotato autoesplicative ed evita divergenze silenziose se l'orientamento viene successivamente modificato.

L'app Factory usa la stessa convenzione con nomi di macro diversi:
- `SCREEN_WIDTH` / `SCREEN_HEIGHT` — logica
- `TFT_PANEL_PHYSICAL_WIDTH` / `TFT_PANEL_PHYSICAL_HEIGHT` — fisica

---

## Sincronizzazione VSync e percorso di flush LVGL

I pannelli RGB paralleli richiedono una sincronizzazione VSync esplicita per prevenire lo screen tearing. Poiché il motore GDMA trasmette il framebuffer al vetro in modo continuo, scrivere i pixel in un momento arbitrario produrrà artefatti di frame parziale. Il livello BSP implementa un protocollo a due semafori:

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]
    participant EDMA as esp_lcd_panel_draw_bitmap()

    LVGL->>FLUSH: richiesta di flush (regione sporca)
    Note over FLUSH: opzionale: lv_draw_sw_rgb565_swap()<br/>(se DISPLAY_SWAP_COLOR_FLAG)
    FLUSH->>ISR: sem_give(sem_gui_ready)
    ISR-->>FLUSH: sem_give(sem_vsync_end) al successivo impulso VSync
    FLUSH->>FLUSH: sem_take(sem_vsync_end, portMAX_DELAY)
    FLUSH->>EDMA: esp_lcd_panel_draw_bitmap(x1,y1,x2+1,y2+1,px_map)
    Note over EDMA: trasformazione dei pixel (swap_xy/mirror)<br/>scritta nel framebuffer PSRAM
    FLUSH->>LVGL: lv_display_flush_ready()
```

**Punti chiave:**
- `sem_gui_ready` e `sem_vsync_end` sono semafori binari FreeRTOS creati in `init_lvgl()`.
- L'ISR di VSync (`disp_on_vsync_event`) viene registrata tramite `esp_lcd_rgb_panel_register_event_callbacks()`.
- La callback di flush **blocca** su `sem_vsync_end`: non deve mai essere chiamata da un contesto ISR o da un task ad alta priorità che non può permettersi di bloccarsi.
- I buffer di disegno di LVGL vengono allocati dalla PSRAM (`MALLOC_CAP_SPIRAM`) perché la SRAM interna è insufficiente per le dimensioni dei buffer del pannello RGB.
- Il flag facoltativo `DISPLAY_SWAP_COLOR_FLAG` scambia i byte del buffer dei pixel **prima** dell'attesa del VSync, mai in-place se il buffer viene riutilizzato in più chiamate di flush (vedi [Vincoli chiave](#vincoli-principali-e-insidie)).

---

## Vincolo del bus condiviso della scheda SD

Diverse schede RGB condividono i pin GPIO tra il bus dati parallelo RGB e il bus SPI/SDIO della scheda SD. Il layer BSP sulle schede interessate espone:

```c
esp_err_t bsp_accessFs(void);   // Pause RGB panel DMA, reconfigure shared pins for SD
esp_err_t bsp_releaseFs(void);  // Restore shared pins to RGB panel, resume DMA
```

Queste protezioni sono presenti in `board_init.c` per: `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` e `esp32s3_8048_touch_lcd_7`.

```mermaid
sequenceDiagram
    participant APP as Applicazione
    participant BSP as BSP board_init.c
    participant SD as Driver scheda SD
    participant RGB as DMA del pannello RGB

    APP->>BSP: bsp_accessFs()
    BSP->>RGB: Metti in pausa / sospendi il DMA
    BSP->>SD: Riconfigura i pin GPIO condivisi per la SD
    APP->>SD: Operazioni di lettura/scrittura della SD
    APP->>BSP: bsp_releaseFs()
    BSP->>SD: Rilascia i pin GPIO condivisi
    BSP->>RGB: Riprendi il DMA, ripristina la configurazione dei pin RGB
```

> **Non tutte le schede RGB hanno questo vincolo.** `esp32s3_4827s043c` non espone `bsp_accessFs`/`bsp_releaseFs` perché la sua scheda SD usa pin dedicati. Controlla il `board_init.c` della scheda specifica prima di accedere al filesystem su una scheda RGB.

Vedi [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) per il protocollo completo di condivisione della SD.

---

## Matrice di compatibilità delle schede

| Scheda | Struct di configurazione del driver | Risoluzione fisica | Risoluzione logica | Orientamento predefinito | `bsp_accessFs`? |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | `disp_ili9485_config_t` | 480×272 | 272×480 (verticale) | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` | No |
| `esp32s3_8048s043c` | `disp_st7262_config_t` | 800×480 | 800×480 (orizzontale) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Sì** |
| `esp32s3_8048s050c` | `disp_st7262_config_t` | 800×480 | 800×480 (orizzontale) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Sì** |
| `esp32s3_8048s070c` | `disp_ek9716_config_t` | 800×480 | 800×480 (orizzontale) | Da definire — non ancora portato | **Sì** |
| `esp32s3_8048_touch_lcd_7` | `disp_ek9716_config_t` | 1024×600 | 1024×600 (orizzontale) | Da definire — non ancora portato | **Sì** |

> Voci **"non ancora portato"**: orientamento, frequenza del PCLK e calibrazione del touch devono essere confermati sull'hardware di ciascuna scheda prima di essere contrassegnate come complete. Non dare per scontato che i valori si trasferiscano da una scheda simile — vedi [display_drivers.md §Problemi comuni](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#common-pitfalls).

---

## Integrazione con il livello BSP

Le struct di configurazione RGB sono utilizzate esclusivamente dal `board_init.c` di ciascuna scheda all'interno del componente BSP. La tipica catena di chiamate all'avvio:

```mermaid
flowchart TD
    A["board_init()"] --> B["init_display_panel()"]
    B --> C["Compila disp_panel_config_t\nassegnazione dei pin, timing, orientamento"]
    C --> D["esp_lcd_new_rgb_panel\npanel_config, disp_panel"]
    D --> E["esp_lcd_panel_reset()"]
    E --> F["esp_lcd_panel_init()"]
    F --> G{"orientamento != 0 gradi?"}
    G -->|Sì| H["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()"]
    G -->|No| I["salta le chiamate di trasformazione"]
    H --> J["init_lvgl()"]
    I --> J
    J --> K["Crea sem_gui_ready\nsem_vsync_end"]
    K --> L["esp_lcd_rgb_panel_register_event_callbacks\non_vsync = disp_on_vsync_event"]
    L --> M["lv_display_create\nhor_res, ver_res"]
    M --> N["Alloca buffer di disegno in PSRAM\nMALLOC_CAP_SPIRAM"]
    N --> O["lv_display_set_flush_cb\nlvgl_flush_cb"]
    O --> P["Avvia il timer tick di LVGL"]
```

Il campo `orientation` nella struct di configurazione determina la sequenza di chiamate `swap_xy`/`mirror`: è la **fonte autorevole unica** per l'orientamento fisico del display. I campi `hor_res`/`ver_res` vengono passati direttamente a `lv_display_create()` come dimensioni logiche del canvas LVGL.

Sulle schede che collegano `DEFAULT_ORIENTATION` da CMake (ad es. `esp32s3_4827s043c`), il campo `orientation` viene derivato dalla macro `ESP3D_ORIENTATION_*` a livello CMake: l'orientamento del driver fisico e la selezione dell'orientamento nel livello UI condividono la stessa fonte di verità. Vedi [display_drivers.md §orientamento del livello UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation) per il progetto completo di unificazione.

---

## Diagramma del flusso di dati

```mermaid
flowchart LR
    subgraph "LVGL Core 1"
        LV1["lv_timer_handler()"]
        LV2["Render dirty regions\ninto draw buffer\nPSRAM"]
        LV3["lvgl_flush_cb()\ncalled per dirty region"]
    end

    subgraph "Percorso di flush BSP"
        F1["Optional RGB565 byte-swap\nDISPLAY_SWAP_COLOR_FLAG"]
        F2["sem_give(sem_gui_ready)"]
        F3["sem_take(sem_vsync_end)\nblocks until VSync ISR fires"]
        F4["esp_lcd_panel_draw_bitmap()\npixel transform into\nPSRAM framebuffer"]
        F5["lv_display_flush_ready()"]
    end

    subgraph "Percorso hardware"
        H1["VSync ISR\ndisp_on_vsync_event()"]
        H2["GDMA: stream PSRAM\nframebuffer to glass"]
        H3["RGB Panel glass\ncontinuous raster scan"]
    end

    LV1 --> LV2 --> LV3
    LV3 --> F1 --> F2 --> F3
    H1 -->|"sem_give(sem_vsync_end)"| F3
    F3 --> F4 --> F5 --> LV1
    F4 -->|"Scrittura nel framebuffer PSRAM"| H2
    H2 --> H3
    H3 -->|"Impulso VSYNC"| H1
```

---

## Diagramma dell'interazione tra i componenti

```mermaid
graph TD
    subgraph "modulo display_drivers_rgb"
        C1["disp_st7262_config.h\ndisp_st7262_config_t\ndisp_st7262_orientation_t"]
        C2["disp_ek9716_config.h\ndisp_ek9716_config_t\ndisp_ek9716_orientation_t"]
        C3["disp_ili9485_config.h\ndisp_ili9485_config_t\ndisp_ili9485_orientation_t"]
    end

    subgraph "Livello BSP - board_init.c per scheda"
        B1["esp32s3_8048s043c\nboard_init.c"]
        B2["esp32s3_8048s050c\nboard_init.c"]
        B3["esp32s3_8048s070c\nboard_init.c"]
        B4["esp32s3_8048_touch_lcd_7\nboard_init.c"]
        B5["esp32s3_4827s043c\nboard_init.c"]
    end

    subgraph "App Factory - per scheda"
        FA1["esp32s3_8048s043c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
        FA2["esp32s3_8048s050c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
    end

    subgraph "ESP-IDF"
        E1["esp_lcd_panel_rgb.h\nesp_lcd_rgb_panel_config_t\nesp_lcd_new_rgb_panel()"]
    end

    subgraph "Controller touch - modulo correlato"
        T1["touch_gt911 GT911\nI2C - pannelli RGB grandi"]
        T2["touch_ft5x06 / ft6336u\nAlternative I2C"]
    end

    C1 -->|"utilizzato da"| B1
    C1 -->|"utilizzato da"| B2
    C2 -->|"utilizzato da"| B3
    C2 -->|"utilizzato da"| B4
    C3 -->|"utilizzato da"| B5
    C1 -->|"include"| E1
    C2 -->|"include"| E1
    C3 -->|"contenuti incorporati"| E1

    B1 --> T1
    B2 --> T1
    B3 --> T1
    B4 --> T1
    B5 --> T2

    FA1 -->|"driver standalone\nnessuna struct di configurazione utilizzata"| E1
    FA2 -->|"driver standalone\nnessuna struct di configurazione utilizzata"| E1

    style C1 fill:#2d6a9f,color:#fff
    style C2 fill:#2d6a9f,color:#fff
    style C3 fill:#2d6a9f,color:#fff
```

> **Nota sull'app Factory:** l'app Factory (`boards/*/Factory/main/st7262.c`) implementa la propria `st7262_init()` / `st7262_flush()` minima senza utilizzare la struct `disp_st7262_config_t`. Chiama direttamente `esp_lcd_new_rgb_panel()` con valori di configurazione impostati direttamente nel codice. I due percorsi di codice sono **indipendenti**: le modifiche alla struct di configurazione del driver BSP non si propagano automaticamente all'app Factory.

## Vincoli principali e insidie

### Frequenza PCLK e costo CPU di `swap_xy`

Il `esp_lcd_rgb_panel` di ESP-IDF implementa `swap_xy` come un calcolo dell'indice per singolo pixel (`rgb_lcd_rotation_sw.h`) invece del semplice `memcpy` usato per i pannelli non ruotati. Questo aumenta in modo misurabile il carico della CPU a ogni chiamata di `draw_bitmap()`.

> **Se una scheda RGB ruotata mostra tearing dello schermo o derive che una scheda non ruotata della stessa famiglia non mostra:** riduci prima `DISPLAY_PCLK_FREQ_HZ` (ad esempio per `esp32s3_4827s043c` è stato necessario passare da 14 MHz a 8 MHz). Non dare per scontato che si tratti dello stesso problema di larghezza di banda della flash/PSRAM documentato in [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md): si manifestano in modo simile ma hanno cause diverse.

### La calibrazione del touch è indipendente

I controller del touch (GT911, FT5x06, FT6336U) hanno impostazioni `swap_xy`/`invert_x`/`invert_y` proprie, fisicamente scollegate dall'orientamento del driver del display. **Devono essere ricalcolate da zero** sull'hardware reale ogni volta che cambia l'orientamento del display, anche tra le varianti `PORTRAIT` e `PORTRAIT_INVERTED`. Non esiste alcuna formula che mappa i bit `swap_xy`/`mirror` del display sui bit della configurazione del touch. Vedi [display_drivers.md §Touch axis tuning](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#touch-axis-tuning).

### Non eseguire mai lo byte swap in place su un buffer riutilizzato

Se `DISPLAY_SWAP_COLOR_FLAG` è impostato, l'operazione di byte swap deve puntare a un **buffer di lavoro separato**, non alla mappa pixel di chi chiama. Il BSP invoca `lv_draw_sw_rgb565_swap()` sul puntatore `px_map` prima dell'attesa del VSync; se LVGL riutilizza lo stesso buffer in più chiamate di `lvgl_flush_cb()` (ad esempio per riempimenti su più righe), uno swap in place corromperà una chiamata sì e una no. Vedi [display_drivers.md §gfx.c pixel-count convention](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#gfxcs-pixel-count-convention) per l'avvertenza relativa all'ordine dei byte in `gfx.c`.

### Isolamento dell'orientamento: CMake → driver → UI devono restare sincronizzati

Sulle schede che collegano `DEFAULT_ORIENTATION` tramite CMake (ad esempio `esp32s3_4827s043c`), il campo `orientation` della struct di configurazione è derivato da una catena di macro CMake. Se si consente ai valori a livello CMake e a quelli hardcoded in C di divergere, il pannello scannerà nella direzione sbagliata mentre LVGL esegue il rendering nell'altra: una modalità di errore che compila silenziosamente. Guidare sempre l'orientamento da un'unica fonte di verità in CMake. Vedi [display_drivers.md §UI-layer orientation](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation).

### La risoluzione fisica in `panel_config.timings` deve corrispondere al vetro

`panel_config.timings.h_res` e `v_res` non sono dimensioni della finestra configurabili via software: sono il numero di pixel della matrice hardware del vetro fisico. Impostarle sulla risoluzione *logica* (ruotata) produrrà un timing GDMA errato e un'immagine corrotta. Per un montaggio ruotato di 90°, `timings.h_res` = larghezza fisica (colonne) e `timings.v_res` = altezza fisica (righe): sono invertite rispetto a `hor_res`/`ver_res` logici.

### L'allocazione della PSRAM può fallire in presenza di frammentazione

I buffer di disegno per i pannelli RGB sono grandi (un buffer RGB565 800×480 è di ~768 KB). Devono essere allocati dalla PSRAM (`MALLOC_CAP_SPIRAM`). L'allocazione avviene in `init_lvgl()` con un percorso di errore registrato nei log: controlla sempre il log e il blocco di PSRAM libera più grande prima di concludere che "c'è memoria sufficiente". Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentazione correlata

| Documento | Rilevanza |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Riferimento principale trasversale alle famiglie:** confronto SPI vs RGB vs I80, matematica dell'orientamento (dimostrazione con il determinante), risoluzione fisica vs logica, costo del PCLK, taratura del touch, convenzione sul conteggio dei pixel in `gfx.c`, orientamento del livello UI (`ESP3D_DYNAMIC_ROTATION_FEATURE`), tabella di riferimento delle schede |
| [display_drivers_spi.md](display_drivers_spi.md) | Dettagli del driver del pannello SPI (ILI9341, ST7796): MADCTL, GRAM, orientamento a costo zero |
| [display_drivers_i80.md](display_drivers_i80.md) | Dettagli del driver parallelo Intel 8080 (RM68120, ST7796-i80): `notify_flush_ready`, `i80_flush_ready_cb` |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Protocollo del bus condiviso della scheda SD per le schede RGB con SD su pin condivisi (`bsp_accessFs`/`bsp_releaseFs`) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema di schermate LVGL che utilizza il display inizializzato da questo modulo |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Frammentazione della PSRAM, vincoli dell'heap, strategia di allocazione dei buffer di disegno |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Come portare una nuova scheda, inclusa la checklist di avvio dell'orientamento del pannello RGB |
