---
title: "Driver BSP per display — modulo del pannello RGB parallelo (DPI)"
---

# Driver BSP per display — modulo del pannello RGB parallelo (DPI)

> **Modulo:** `bsp_display_drivers_rgb`
> **Percorso:** `hardware/drivers_video_rgb/`
> **Ambito:** strutture di configurazione e identità dei pannelli per tutti i controller di
> display RGB parallelo (DPI) supportati da questo firmware.
> **Correlati:** vedi [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per il riferimento
> autorevole dell'architettura trasversale alle famiglie (SPI vs RGB vs i80, calcoli dell'orientamento, costo del PCLK, convenzioni di `gfx.c`).

---

## Indice

1. [Scopo e ambito](#1-scopo-e-ambito)
2. [Panoramica dell'architettura](#2-panoramica-dellarchitettura)
3. [RGB parallelo vs altre famiglie di display](#3-rgb-parallelo-vs-altre-famiglie-di-display)
4. [Driver dei pannelli supportati](#4-driver-di-pannello-supportati)
   - 4.1 [ST7262](#41-st7262)
   - 4.2 [EK9716](#42-ek9716)
   - 4.3 [ILI9485](#43-ili9485)
5. [Anatomia della struttura di configurazione](#5-anatomia-della-struttura-di-configurazione)
6. [Enumerazioni dell'orientamento](#6-enumerazioni-dellorientamento)
7. [Risoluzione fisica vs logica](#7-risoluzione-fisica-vs-logica)
8. [Integrazione con il BSP — flusso di flush e vsync](#8-integrazione-con-il-bsp--flusso-di-flush-e-vsync)
9. [Matrice di compatibilità delle schede](#9-matrice-di-compatibilità-delle-schede)
10. [Portare un nuovo pannello RGB](#10-porting-di-un-nuovo-pannello-rgb)
11. [Vincoli critici e insidie](#11-vincoli-critici-e-insidie)
12. [Moduli correlati](#12-moduli-correlati)

---

## 1. Scopo e ambito

Il modulo `bsp_display_drivers_rgb` fornisce il **livello di configurazione** per i pannelli di
display RGB parallelo (DPI). Non contiene codice di controllo dei pannelli in tempo di esecuzione; il suo ruolo è definire le
strutture di configurazione tipizzate che il BSP di ciascuna scheda (`board_init.c`) compila e passa alla
sottostante funzione di inizializzazione `disp_<panel>_configure()`.

Ogni pannello supportato contribuisce con:

| File | Contenuto |
|---|---|
| `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` | `disp_st7262_config_t`, `disp_st7262_orientation_t` |
| `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_config_t`, `disp_ek9716_orientation_t` |
| `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_config_t`, `disp_ili9485_orientation_t` |

Tutte e tre le strutture condividono un layout di memoria identico: un
`esp_lcd_rgb_panel_config_t` incorporato (il descrittore del bus/timing RGB di ESP-IDF) seguito da un
enum di orientamento, una risoluzione orizzontale logica e una risoluzione verticale logica.

---

## 2. Panoramica dell'architettura

```mermaid
graph TD
    subgraph BSP["Livello BSP - board_init.c"]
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

    subgraph MEMORY["Memoria"]
        PSRAM["Frame buffer PSRAM\n(trasferito via DMA al vetro)"]
    end

    subgraph LVGL_LAYER["Livello UI - LVGL (Core 1)"]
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

    LVGL -->|"callback di flush"| FLUSH
    FLUSH -->|"sem_gui_ready / sem_vsync_end"| VSYNC
    FLUSH --> DRAW_BMP
    VSYNC -->|"Interruzione VSYNC RGB"| FLUSH
```

---

## 3. RGB parallelo vs altre famiglie di display

I pannelli RGB parallelo sono architettonicamente diversi dai pannelli SPI e i80 usati sulle altre schede.
Capire la differenza è essenziale prima di modificare qualsiasi driver RGB.

| Proprietà | Pannello-controller SPI | i80 parallelo | **RGB parallelo (questo modulo)** |
|---|---|---|---|
| Chip di esempio | ILI9341, ST7796 | RM68120, ST7796-i80 | **ST7262, EK9716, ILI9485** |
| Frame buffer on-chip (GRAM)? | **Sì** — il controller mantiene il frame completo | **Sì** | **No** — la PSRAM dell'ESP32-S3 è il frame buffer |
| Trasporto dei pixel | SPI DMA per dirty region | i80 DMA per dirty region | Flusso GDMA continuo HSYNC/VSYNC/PCLK |
| Costo del cambio di orientamento | Nullo — singola scrittura del registro MADCTL | Nullo — singola scrittura del registro | **Trasformazione software dei pixel lato CPU** (vedi §6 e §11) |
| Driver ESP-IDF | `esp_lcd_panel_io_spi` + driver del produttore | `esp_lcd_panel_io_i80` + driver del produttore | **`esp_lcd_rgb_panel`** |
| Meccanismo di sincronizzazione del flush | callback `notify_lvgl_flush_ready` | callback `i80_flush_ready_cb` | **ISR VSYNC `disp_on_vsync_event` + coppia di semafori** |
| PSRAM richiesta? | No | No | **Sì** (il frame buffer risiede nella PSRAM) |

Per la discussione architettonica completa di entrambe le famiglie, vedi [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## 4. Driver di pannello supportati

### 4.1 ST7262

| Proprietà | Valore |
|---|---|
| Header di configurazione | `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` |
| Tipo di configurazione | `disp_st7262_config_t` |
| Enum dell'orientamento | `disp_st7262_orientation_t` |
| Orientamento base nativo | `PORTRAIT` = 0° |
| Dimensione tipica del vetro | 800×480 (4.3" e 5.0") |
| Schede che lo usano | `esp32s3_8048s043c`, `esp32s3_8048s050c` |

Il ST7262 è un chip bridge comune con interfaccia RGB, presente sulle schede 800×480. Trasferisce i segnali
di timing direttamente al vetro LCD con un'inizializzazione minima. Il suo enum dell'orientamento inizia con
`PORTRAIT` = 0° (identità), il che rende la sua mappatura a 4 vie coerente con quella dell'EK9716.

### 4.2 EK9716

| Proprietà | Valore |
|---|---|
| Header di configurazione | `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` |
| Tipo di configurazione | `disp_ek9716_config_t` |
| Enum dell'orientamento | `disp_ek9716_orientation_t` |
| Orientamento base nativo | `PORTRAIT` = 0° |
| Dimensione tipica del vetro | 800×480 (7.0") |
| Schede che lo usano | `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

L'EK9716 gestisce pannelli RGB più grandi da 7". Come per lo ST7262, il suo orientamento `PORTRAIT` è definito
come 0° (nessuno swap, nessuno specchio). I due chip sono interscambiabili a livello di struttura di configurazione.

### 4.3 ILI9485

| Proprietà | Valore |
|---|---|
| Header di configurazione | `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` |
| Tipo di configurazione | `disp_ili9485_config_t` |
| Enum dell'orientamento | `disp_ili9485_orientation_t` |
| Orientamento base nativo | **`LANDSCAPE` = 0°** (diverso da ST7262/EK9716 — vedi §6) |
| Dimensione tipica del vetro | 480×272 (4.3") — fisicamente orizzontale |
| Schede che lo usano | `esp32s3_4827s043c` |

L'enum dell'orientamento dell'ILI9485 è volutamente sfalsato rispetto agli altri due: poiché il suo vetro è
nativamente in formato orizzontale (480 di larghezza × 272 di altezza), `LANDSCAPE` corrisponde a 0° / identità e
`PORTRAIT` corrisponde alla rotazione di 90° necessaria per un'applicazione montata in verticale. Questo differisce da
ST7262/EK9716, dove `PORTRAIT` è l'identità. Vedi §6 per i calcoli completi sull'orientamento.

---

## 5. Anatomia della struttura di configurazione

Tutte e tre le strutture di configurazione condividono lo stesso schema di layout:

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

    disp_st7262_config_t *-- esp_lcd_rgb_panel_config_t : include
    disp_ek9716_config_t *-- esp_lcd_rgb_panel_config_t : include
    disp_ili9485_config_t *-- esp_lcd_rgb_panel_config_t : include
```

### Campi principali all'interno di `esp_lcd_rgb_panel_config_t`

| Campo | Scopo |
|---|---|
| `timings.h_res` / `timings.v_res` | **Risoluzione** di scansione fisica — deve corrispondere esattamente al cablaggio del vetro |
| `timings.pclk_hz` | Frequenza del clock dei pixel — ridurla se un pannello ruotato mostra derive (vedi §11) |
| `timings.hsync_pulse_width` / `timings.vsync_pulse_width` | Parametri di timing specifici del vetro, presi dal datasheet del pannello |
| `data_width` | Bit per pixel sul bus parallelo (tipicamente 16 per RGB565) |
| `hsync_gpio_num`, `vsync_gpio_num`, `de_gpio_num`, `pclk_gpio_num` | Assegnazioni GPIO dei segnali di timing |
| `data_gpio_nums[]` | 16 assegnazioni GPIO per i dati paralleli |
| `on_frame_trans_done` | Callback di fine VSYNC — collegata a `disp_on_vsync_event` dal BSP |

---

## 6. Enumerazioni dell'orientamento

### ST7262 ed EK9716 (semantica identica)

```c
typedef enum {
    DISP_ST7262_ORIENTATION_PORTRAIT          = 0, // 0°   — identity (no swap, no mirror)
    DISP_ST7262_ORIENTATION_LANDSCAPE         = 1, // 90°  — swap_xy + mirror_x
    DISP_ST7262_ORIENTATION_PORTRAIT_INVERTED = 2, // 180° — mirror_x + mirror_y
    DISP_ST7262_ORIENTATION_LANDSCAPE_INVERTED = 3,// 270° — swap_xy + mirror_y
} disp_st7262_orientation_t;
```

### ILI9485 (prima in LANDSCAPE, perché il vetro è fisicamente più largo che alto)

```c
typedef enum {
    DISP_ILI9485_ORIENTATION_PORTRAIT          = 0, // 90°  — swap_xy + mirror_x
    DISP_ILI9485_ORIENTATION_LANDSCAPE         = 1, // 0°   — identity (no swap, no mirror)
    DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED = 2, // 270° — swap_xy + mirror_y
    DISP_ILI9485_ORIENTATION_LANDSCAPE_INVERTED = 3,// 180° — mirror_x + mirror_y
} disp_ili9485_orientation_t;
```

### Mappatura rotazione → trasformazione (tutti e tre i pannelli)

| Rotazione | `swap_xy` | `mirror_x` | `mirror_y` | Determinante | Rotazione valida? |
|---|---|---|---|---|---|
| 0° (identità) | false | false | false | +1 | ✅ |
| 90° | true | true | false | +1 | ✅ |
| 180° | false | true | true | +1 | ✅ |
| 270° | true | false | true | +1 | ✅ |
| `swap_xy` da solo *(non valido)* | true | false | false | **−1** | ❌ Riflessione, non rotazione |
| `swap_xy` + entrambi gli specchi *(non valido)* | true | true | true | **−1** | ❌ Riflessione, non rotazione |

> ⚠️ **Regola critica:** `swap_xy` da solo ha determinante della matrice −1: è una riflessione
> rispetto alla diagonale, **non una rotazione**. Il testo verrà renderizzato al contrario.
> `swap_xy` **richiede sempre** esattamente un asse specchiato accanto a sé per formare una
> vera rotazione di 90° o 270°.
>
> Si è trattato di un bug reale individuato e corretto in `disp_ili9485.c` durante il bring-up
> di `esp32s3_4827s043c` (2026-08-05). Vedi [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §5 per la dimostrazione matematica
> completa e la storia delle correzioni.

### Collegamento a `ESP3D_DEFAULT_ORIENTATION`

Il file `disp_<panel>_def.h` per ciascuna scheda del BSP mappa la macro `ESP3D_ORIENTATION_*`
a livello CMake direttamente nell'enum di orientamento del driver tramite una catena `#if` a
4 rami. Questo garantisce che l'orientamento fisico del driver segua sempre l'impostazione di
orientamento del livello UI e che non possa divergere silenziosamente.
Vedi [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §9 per l'architettura completa di
unificazione di `ESP3D_DEFAULT_ORIENTATION`.

---

## 7. Risoluzione fisica vs. logica

I pannelli RGB non possono rimappare la loro risoluzione di scansione fisica come fa un registro SPI MADCTL. La
risoluzione fisica è determinata dal numero di colonne/righe del vetro e **deve** essere fornita
esattamente a `esp_lcd_rgb_panel_config_t.timings.h_res/v_res`.

Per le schede in cui il pannello è montato ruotato (ad es. il vetro 480×272 di `esp32s3_4827s043c`
montato a 90° per presentare un'interfaccia in orientamento verticale), sono necessarie due coppie di risoluzione separate in
`board_config.h`:

```c
// Logical, portrait, LVGL-facing
#define DISPLAY_WIDTH_PX                  272
#define DISPLAY_HEIGHT_PX                 480

// Physical RGB scan — fixed by the glass wiring.
// These feed panel_config.timings.h_res / v_res only.
#define DISPLAY_PANEL_PHYSICAL_WIDTH_PX   480
#define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX  272
```

Il `disp_<panel>_config_t` contiene entrambi:
- **`panel_config.timings.h_res / v_res`** — fisica (cablaggio del vetro, ciò che il GDMA trasmette)
- **`hor_res / ver_res`** — logica (passata alla registrazione del driver del display in LVGL)

```mermaid
flowchart LR
    subgraph HW["Hardware (determinato dal cablaggio del vetro)"]
        GLASS["Vetro: 480 x 272 px\n(orizzontale fisico)"]
    end

    subgraph CFG["disp_ili9485_config_t"]
        PC["panel_config.timings\nh_res=480, v_res=272"]
        LR["hor_res=272, ver_res=480\n(verticale logico)"]
    end

    subgraph SW["Software"]
        LVGL_D["Display LVGL\nwidth=272, height=480"]
        SW_ROT["swap_xy=true + mirror_y=true\n(PORTRAIT_INVERTED = 270 gradi)"]
    end

    GLASS -- "timing di scansione" --> PC
    PC -- "dimensioni fisiche" --> SW_ROT
    LR -- "dimensioni logiche" --> LVGL_D
    SW_ROT -- "rimappa le coordinate dei pixel nella PSRAM" --> GLASS
```

> Per le schede non ruotate (ad es. `esp32s3_8048s043c` con ST7262 a 800×480 landscape nativo),
> le risoluzioni fisica e logica sono identiche. Definisci comunque entrambe le coppie di macro, per
> documentare in modo autoesplicativo se la scheda ha un montaggio ruotato ed evitare di dover
> ricontrollare i punti di chiamata qualora in futuro venisse aggiunta una rotazione.

---

## 8. Integrazione con il BSP — flusso di flush e vsync

I pannelli RGB paralleli utilizzano uno schema di **flush sincronizzato al VSYNC** fondamentalmente
diverso dalla callback `notify_lvgl_flush_ready` usata dai pannelli SPI e i80. Il motivo: poiché il
frame buffer in PSRAM viene trasmesso via DMA in modo continuo, scrivere in esso a metà frame
causa tearing visibile. L'interruzione VSYNC segnala la finestra in cui è sicuro scrivere.

### Componenti di sincronizzazione

| Simbolo | Posizione | Ruolo |
|---|---|---|
| `sem_gui_ready` | `board_init.c` (static) | Semaphore binario: LVGL segnala quando un frame è pronto per l'invio |
| `sem_vsync_end` | `board_init.c` (static) | Semaphore binario: la ISR del VSYNC segnala quando la scansione del frame precedente è terminata |
| `disp_on_vsync_event` | `board_init.c` | Registrato come `panel_config.on_frame_trans_done`; eseguito nel contesto della ISR |
| `lvgl_flush_cb` | `board_init.c` | Registrato come `flush_cb` di LVGL; eseguito nel task LVGL (Core 1) |

### Sequenza di flush

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb
    participant SEM as Semaforo
    participant ISR as disp_on_vsync_event (ISR)
    participant DRV as esp_lcd_panel_draw_bitmap
    participant PSRAM as Frame buffer PSRAM
    participant GDMA as GDMA verso il vetro

    LVGL->>FLUSH: Area dirty pronta (px_map)
    opt DISPLAY_SWAP_COLOR_FLAG
        FLUSH->>FLUSH: lv_draw_sw_rgb565_swap(px_map, pixel_count)
    end
    FLUSH->>SEM: xSemaphoreGive(sem_gui_ready)
    FLUSH->>SEM: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)

    Note over GDMA,ISR: Si verifica l'interruzione VSYNC - fine della scansione del frame
    ISR->>SEM: xSemaphoreTakeFromISR(sem_gui_ready)
    ISR->>SEM: xSemaphoreGiveFromISR(sem_vsync_end)

    FLUSH->>DRV: esp_lcd_panel_draw_bitmap(panel, x1, y1, x2+1, y2+1, px_map)
    DRV->>PSRAM: scrittura dei pixel (con rotazione/specchiatura software se swap_xy è attivo)
    PSRAM-->>GDMA: flusso DMA continuo verso il vetro
    FLUSH->>LVGL: lv_display_flush_ready(disp)
```

### Perché questo differisce da SPI/i80

I controller di pannello SPI e i80 hanno un GRAM proprio. Il segnale di flush pronto di questi controller
(`notify_lvgl_flush_ready` / `i80_flush_ready_cb`) significa "il trasferimento DMA verso il GRAM interno del
controller è completo": il controller guida poi il vetro in modo indipendente. Nei pannelli RGB non esiste
un GRAM nel controller: `disp_on_vsync_event` segnala che il vetro ha terminato la scansione del frame
precedente dalla PSRAM ed è quindi sicuro sovrascrivere il buffer senza tearing. La CPU deve **attendere**
questo segnale prima di scrivere, mentre le schede SPI/i80 avviano un DMA e ricevono un interrupt "done".

---

## 9. Matrice di compatibilità delle schede

| Scheda | Driver del pannello | Risoluzione fisica | Risoluzione logica | Montaggio | Valore dell'enum di orientamento |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | ILI9485 | 480×272 (landscape) | 272×480 (portrait) | Ruotato di 90° | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` (swap_xy + mirror_y = 270°) |
| `esp32s3_8048s043c` | ST7262 | 800×480 | 800×480 | Landscape nativo | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s050c` | ST7262 | 800×480 | 800×480 | Landscape nativo | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s070c` | EK9716 | 800×480 | 800×480 | Landscape nativo | `DISP_EK9716_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048_touch_lcd_7` | EK9716 | 800×480 | 800×480 | Landscape nativo | `DISP_EK9716_ORIENTATION_LANDSCAPE` |

> ⚠️ I valori di orientamento per le schede 800×480 sono elencati come valori attesi in base al loro vetro
> landscape nativo. **Confermare via hardware prima della spedizione.** L'orientamento del touch deve sempre
> essere ricalcolato in modo indipendente su hardware reale dopo ogni modifica dell'orientamento del display.
> Vedi la tabella dello stato della conferma hardware in [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §11.

---

## 10. Porting di un nuovo pannello RGB

```mermaid
flowchart TD
    A["1. Creare disp_panel_config.h in\nhardware/drivers_video_rgb/disp_panel/"]
    B["2. Definire l'enum dell'orientamento\nMappare 0 gradi per far coincidere la forma nativa del vetro:\nPORTRAIT=0 se il vetro è più alto che largo\nLANDSCAPE=0 se il vetro è più largo che alto"]
    C["3. Definire la struct di configurazione\ncon panel_config, orientation, hor_res, ver_res"]
    D["4. Implementare disp_panel_configure() nel file .c\n- esp_lcd_new_rgb_panel\n- Applicare swap_xy/mirror in base all'orientamento\n- Registrare disp_on_vsync_event come\n  panel_config.on_frame_trans_done"]
    E["5. In board_init.c:\n- Istanziare la struct di configurazione\n- Collegare l'orientamento a ESP3D_DEFAULT_ORIENTATION\n  tramite una catena #if a 4 rami\n- Impostare panel_config.timings sulla risoluzione fisica\n- Impostare hor_res/ver_res sulla risoluzione logica (LVGL)"]
    F["6. In board_config.h:\nDefinire DISPLAY_PANEL_PHYSICAL_WIDTH/HEIGHT_PX\nse il montaggio è ruotato (definire sempre entrambe le coppie)"]
    G["7. Verifica hardware:\n- Caricare il firmware e controllare che il testo venga letto correttamente\n- Se è specchiato: invertire il valore dell'enum dell'orientamento\n- Ricalcolare in modo indipendente la calibrazione del touch"]
    H["8. Se dopo la rotazione compaiono tearing o deriva:\nAbbassare DISPLAY_PCLK_FREQ_HZ\n(swap_xy ha un costo CPU misurabile sul\npercorso di copia dei pixel RGB DMA)"]

    A --> B --> C --> D --> E --> F --> G --> H
```

### Regole per la definizione dell'enum di orientamento

1. Identifica la **forma nativa del vetro**: più larga che alta (nativa orizzontale) o più alta che
   larga (nativa verticale).
2. Mappa `LANDSCAPE` (più larga) o `PORTRAIT` (più alta) su **0° / identità**: nessuno swap, nessuna
   specchiatura.
3. Per i valori a 90° e 270°: **`swap_xy` deve essere associato a esattamente un asse specchiato.**
   Non usare mai `swap_xy` da solo.
4. 180° è sempre `mirror_x + mirror_y`, nessuno swap.
5. Non è possibile calcolare quale tra `PORTRAIT` e `PORTRAIT_INVERTED` (90° vs 270°) sia
   fisicamente corretto per un montaggio ruotato: prevedi una iterazione hardware per ogni nuova
   scheda con montaggio ruotato.

---

## 11. Vincoli critici e insidie

### PSRAM obbligatoria

Tutte le schede di questo modulo montano un ESP32-S3 con 8 MB o 16 MB di PSRAM octal-SPI.
`esp_lcd_rgb_panel` alloca il frame buffer dalla PSRAM all'inizializzazione. Non cercare di portare
un driver di pannello RGB su un ESP32 semplice (senza PSRAM): l'allocazione fallirà a runtime senza
alcun avviso in fase di compilazione.

### `swap_xy` ha un costo CPU misurabile

Quando `swap_xy=true` è attivo, `esp_lcd_rgb_panel` passa dal suo percorso veloce con `memcpy` per
riga a una copia calcolata per indice, pixel per pixel (`components/esp_lcd/rgb/rgb_lcd_rotation_sw.h`
in ESP-IDF). Questo è misurabilmente più lento durante `esp_lcd_panel_draw_bitmap()` e può
reintrodurre tearing o derive su pannelli con timing marginale, anche quando il pannello è stabile
nell'orientamento 0°/180°.
**Riduci prima `DISPLAY_PCLK_FREQ_HZ`** se una scheda RGB ruotata mostra una derive che non si
verifica in una scheda analoga non ruotata. Per `esp32s3_4827s043c` è stato necessario passare da
14 MHz a 8 MHz proprio a causa di questo costo.

### Non eseguire il byte-swap di un buffer inviato più di una volta

`DISPLAY_SWAP_COLOR_FLAG` in `lvgl_flush_cb()` attiva `lv_draw_sw_rgb565_swap()`. Il file `gfx.c`
dell'app Factory può chiamare `_flush()` più volte con lo stesso buffer (una chiamata per riga, per
efficienza). Uno swap in place inverte l'ordine dei byte alla prima chiamata e lo ripristina alla
seconda, corrompendo silenziosamente tutte le righe alterni. Se è necessario un byte-swap, eseguirlo
sempre in un **buffer scratch separato**. Consulta [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §8 per la
convenzione sul conteggio dei pixel in `gfx.c` e la regola del buffer scratch.

### L'orientamento del touch è sempre regolato in modo indipendente

I controller touch associati alle schede con pannello RGB (GT911, FT6336U, FT5x06) hanno le loro
impostazioni `swap_xy`, `invert_x`, `invert_y`, completamente indipendenti dalla configurazione
`swap_xy`/specchiatura del display. **Dopo qualsiasi modifica all'enum di orientamento del display,
la calibrazione del touch deve essere ricalcolata su hardware reale**: non esiste alcuna formula che
colleghi i bit di swap/specchiatura del display alla mappatura degli assi touch.
Consulta [bsp_touch_controllers.md](bsp_touch_controllers.md) per l'API del driver touch.

### `hor_res` / `ver_res` sono logici, non fisici

`disp_<panel>_config_t.hor_res` / `ver_res` sono i valori passati a LVGL e devono riflettere lo
spazio delle coordinate **logico** (post-rotazione). Per una scheda con un vetro 480×272 ruotato di
90°, `hor_res=272` e `ver_res=480`. **Non** copiare i valori fisici `panel_config.timings.h_res` /
`v_res` in questi campi per una scheda con montaggio ruotato: il risultato è un display LVGL
registrato con il rapporto d'aspetto sbagliato, senza alcun errore in fase di compilazione.

---

## 12. Moduli correlati

| Modulo / Documento | Relazione |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Riferimento architetturale principale**: famiglie SPI vs RGB vs i80, matematica dell'orientamento (dimostrazione del determinante di swap_xy), costo del PCLK, convenzione sul conteggio dei pixel in `gfx.c`, risoluzione fisica vs logica, architettura `ESP3D_DEFAULT_ORIENTATION` / `ESP3D_FIXED_UI`, tabella di stato della conferma hardware delle schede |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | Driver di pannelli SPI (ILI9341, ST7796): stesso pattern di struttura di configurazione, trasporto SPI; l'orientamento basato su MADCTL è gratuito (nessun costo CPU) |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Driver di pannelli paralleli i80 (RM68120, ST7796-i80): trasporto DMA; sincronizzazione con `notify_flush_ready` invece del semaforo VSYNC |
| [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) | Dove viene chiamato `disp_<panel>_configure()`, dove vengono creati i semafori e dove `disp_on_vsync_event` / `lvgl_flush_cb` sono collegati a LVGL |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Driver touch (GT911, FT6336U, FT5x06) associati alle schede con pannello RGB: orientamento regolato in modo indipendente dal display |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Livello UI LVGL che utilizza la risoluzione logica prodotta dalla configurazione di questo modulo |
