---
title: "Pilots d'afficheur — Bus parallèle Intel 8080 (i80)"
---

# Pilots d'afficheur — Bus parallèle Intel 8080 (i80)

## Introduction

Le module `display_drivers_i80` fournit des pilots de panneau LCD compatibles ESP-IDF pour le **bus parallèle Intel 8080 (i80)**, également connu sous le nom d'interface « MCU compatible 8080 » ou d'interface « parallèle 8/16 bits ». Contrairement aux interfaces SPI (série) ou aux interfaces de flux RGB, le bus i80 transfère les données de pixels sur un bus de données parallèle large (8 ou 16 lignes de données), ce qui lui offre une bande passante nettement supérieure à celle de SPI tout en conservant un timing contrôlé par le MCU — un avantage majeur pour les afficheurs de taille moyenne à grande sur ESP32-S3.

Ce module se situe dans la couche d'abstraction matérielle (HAL), au même niveau que [display_drivers_spi.md](display_drivers_spi.md) et [display_drivers_rgb.md](display_drivers_rgb.md). Il est utilisé exclusivement par le code BSP propre à chaque carte ; la couche applicative (LVGL, UI Manager) ne l'appelle jamais directement.

Deux familles de contrôleurs sont prises en charge :

| Sous-pilote | Contrôleur | Bus | Carte typique |
|---|---|---|---|
| `disp_rm68120` | Raydium RM68120 | i80 16 bits | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | Sitronix ST7796 (mode i80) | i80 8/16 bits | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Aperçu de l'architecture

Chaque sous-pilote est composé de trois fichiers formant deux couches distinctes:

```
┌─────────────────────────────────────────────────┐
│              BSP  (board_init.c)                │  ← board-specific pin config + lifecycle
├─────────────────────────────────────────────────┤
│  WRAPPER LAYER   disp_<ic>.c / disp_<ic>.h      │  ← bus/IO init, flush-ready plumbing
├─────────────────────────────────────────────────┤
│  PANEL LAYER     <ic>_panel.c / <ic>_panel.h    │  ← esp_lcd_panel_t vtable implementation
├─────────────────────────────────────────────────┤
│  ESP-IDF esp_lcd  (esp_lcd_panel_io / ops)      │  ← IDF i80 bus + DMA engine
└─────────────────────────────────────────────────┘
```

### Responsabilités des couches

| Couche | Fichiers | Responsabilité |
|---|---|---|
| BSP | `boards/<board>/components/bsp/board_init.c` | Mappage des broches, structures de configuration, appelle `disp_<ic>_configure()`, relie la chaîne de flush LVGL |
| Wrapper | `disp_<ic>.c`, `disp_<ic>.h` | Crée les handles du bus i80 et de l'IO du panneau, stocke les handles statiques, injecte le hook ISR `on_color_trans_done`, expose `get_panel_handle()` / `get_io_handle()` |
| Panneau | `<ic>_panel.c`, `<ic>_panel.h` | Implémente la vtable `esp_lcd_panel_t` complète : `init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `invert_color`, `set_gap`, `disp_on_off`, `del` |

---

## Diagramme des composants

```mermaid
graph TD
    subgraph BSP["BSP - board_init.c"]
        BI[board_init]
        ILCD["disp_rm68120_configure\nou disp_st7796_i80_configure"]
        ILVGL[init_lvgl]
        LCB[lvgl_flush_cb]
        IRCB[i80_flush_ready_cb]
    end

    subgraph WRP_RM["Wrapper - disp_rm68120"]
        WCfg_RM[disp_rm68120_configure]
        WIO_RM[disp_rm68120_get_io_handle]
        WPH_RM[disp_rm68120_get_panel_handle]
        WISR_RM["disp_rm68120_notify_flush_ready\n★ Contexte ISR"]
    end

    subgraph PNL_RM["Panneau - rm68120_panel"]
        PNEW_RM[esp_lcd_new_panel_rm68120]
        PT_RM[rm68120_panel_t vtable]
    end

    subgraph WRP_ST["Wrapper - disp_st7796_i80"]
        WCfg_ST[disp_st7796_i80_configure]
        WIO_ST[disp_st7796_i80_get_io_handle]
        WPH_ST[disp_st7796_i80_get_panel_handle]
        WISR_ST["disp_st7796_i80_notify_flush_ready\n★ Contexte ISR"]
    end

    subgraph PNL_ST["Panneau - st7796_i80_panel"]
        PNEW_ST[esp_lcd_new_panel_st7796_i80]
        PT_ST[st7796_i80_panel_t vtable]
    end

    subgraph IDF["ESP-IDF esp_lcd"]
        BUS[esp_lcd_i80_bus]
        PIO[esp_lcd_panel_io_i80]
        DMA[Moteur DMA / ISR]
    end

    subgraph LVGL["LVGL"]
        LVD[lv_display_t]
        LFR[lv_display_flush_ready]
    end

    BI --> ILCD
    BI --> ILVGL
    ILVGL --> LVD
    ILVGL --> LCB
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_RM
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_ST

    ILCD --> WCfg_RM
    ILCD --> WCfg_ST

    WCfg_RM --> BUS
    WCfg_RM --> PIO
    WCfg_RM --> PNEW_RM
    PNEW_RM --> PT_RM
    PT_RM --> DMA
    DMA -- on_color_trans_done --> WISR_RM
    WISR_RM --> IRCB
    IRCB --> LFR

    WCfg_ST --> BUS
    WCfg_ST --> PIO
    WCfg_ST --> PNEW_ST
    PNEW_ST --> PT_ST
    PT_ST --> DMA
    DMA -- on_color_trans_done --> WISR_ST
    WISR_ST --> IRCB
    IRCB --> LFR

    WIO_RM -.-> PIO
    WPH_RM -.-> PT_RM
    WIO_ST -.-> PIO
    WPH_ST -.-> PT_ST
```

---

## Structure des fichiers

```
hardware/drivers_video_i80/
├── disp_rm68120/
│   ├── disp_rm68120.h          # Public API — configure, get_panel/io_handle
│   ├── disp_rm68120.c          # Wrapper: bus/IO creation, ISR routing
│   ├── disp_rm68120_config.h   # disp_rm68120_config_t, orientation enum, callback typedef
│   ├── rm68120_panel.h         # esp_lcd_new_panel_rm68120() declaration
│   └── rm68120_panel.c         # Panel vtable implementation + init register sequence
└── disp_st7796_i80/
    ├── disp_st7796_i80.h       # Public API — configure, get_panel/io_handle
    ├── disp_st7796_i80.c       # Wrapper: bus/IO creation, ISR routing
    ├── disp_st7796_i80_config.h# disp_st7796_i80_config_t, orientation enum, callback typedef
    ├── st7796_i80_panel.h      # esp_lcd_new_panel_st7796_i80() declaration
    └── st7796_i80_panel.c      # Panel vtable implementation + init register sequence
```

---

## Sous-pilote : RM68120 (`disp_rm68120`)

### Vue d'ensemble

Le RM68120 est un contrôleur LCD TFT Raydium prenant en charge une résolution allant jusqu'à 480×800 sur un bus parallèle i80 16 bits. Il est utilisé sur la **carte ESP32-S3 HMI 4.3″** (`esp32s3_hmi43v3`).

La séquence d'initialisation du RM68120 est très étendue : elle programme trois courbes gamma complètes par canal (rouge D100h–D134h, vert D200h–D234h, bleu D300h–D334h, plus D400h–D634h pour le second jeu de canaux), les régulateurs de tension AVDD/AVEE/VCL/VGLX (B000h–BA02h), les contrôles de timing d'affichage (C80xh) et la sortie anti-tearing, avant d'émettre SLEEP OUT, MADCTL, COLMOD et DISPON.

### Structure de configuration

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h

typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC/RS, pclk_hz, lcd_cmd_bits (16-bit)
    esp_lcd_panel_dev_config_t    panel_config;  // RST GPIO, bits_per_pixel, RGB element order
    disp_rm68120_orientation_t    orientation;   // Portrait / Landscape / inverted variants
    uint16_t                      hor_res;       // Native horizontal resolution (pixels)
    uint16_t                      ver_res;       // Native vertical resolution (pixels)
} disp_rm68120_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_rm68120_flush_ready_cb_t)(void);
```

#### Énumération d'orientation

| Valeur | Degrés | Octet MADCTL | Inversion largeur/hauteur |
|---|---|---|---|
| `DISP_RM68120_ORIENTATION_PORTRAIT` | 0° | `0x00` | Non |
| `DISP_RM68120_ORIENTATION_LANDSCAPE` | 90° | `0x60` | Oui |
| `DISP_RM68120_ORIENTATION_PORTRAIT_INVERTED` | 180° | `0xC0` | Non |
| `DISP_RM68120_ORIENTATION_LANDSCAPE_INVERTED` | 270° | `0xA0` | Oui |

La structure du panneau stocke également une valeur de direction `scr_dir_t` (`SCR_DIR_LRTB`, `SCR_DIR_TBLR`, etc.) dérivée de l'orientation, qui encode la direction physique de balayage du frame buffer.

### API publique

```c
// Initialize the i80 bus, panel IO, and RM68120 panel.
// flush_ready_cb is called from the DMA ISR when a pixel transfer completes.
esp_err_t disp_rm68120_configure(const disp_rm68120_config_t *config,
                                  disp_rm68120_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for use with esp_lcd_panel_* ops and LVGL user data.
esp_lcd_panel_handle_t disp_rm68120_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### Structure interne du panneau (`rm68120_panel_t`)

```c
typedef struct {
    esp_lcd_panel_t          base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                      reset_gpio_num;
    bool                     reset_level;
    uint16_t                 width;          // effective after orientation swap
    uint16_t                 height;
    uint8_t                  dir;            // scr_dir_t scan direction
    int                      x_gap;
    int                      y_gap;
    unsigned int             bits_per_pixel;
    uint8_t                  madctl_val;     // current MADCTL register value (3600h)
    uint8_t                  colmod_cal;     // current COLMOD register value (3A00h)
} rm68120_panel_t;
```

### Opérations de la vtable du panneau

| Fonction | Description |
|---|---|
| `panel_rm68120_reset` | Réinitialisation GPIO matérielle (20 ms d'activation + 20 ms de désactivation) ou logicielle via `SWRESET` |
| `panel_rm68120_init` | Exécute `rm68120_reg_config()`, puis SLEEP OUT → MADCTL → COLMOD → DISPON |
| `panel_rm68120_draw_bitmap` | Définit la fenêtre de colonnes via 4 écritures distinctes de 8 bits dans CASET, la fenêtre de lignes via 4 écritures dans RASET, puis `RAMWR` + rafale de couleurs DMA |
| `panel_rm68120_mirror` | Met à jour les bits `MX` / `MY` du registre MADCTL actif |
| `panel_rm68120_swap_xy` | Met à jour le bit `MV` du registre MADCTL actif |
| `panel_rm68120_invert_color` | Envoie `INVON` ou `INVOFF` |
| `panel_rm68120_set_gap` | Stocke les décalages en pixels x/y appliqués à chaque `draw_bitmap` |
| `panel_rm68120_disp_off` | Envoie `DISPOFF` ou `DISPON` |
| `panel_rm68120_del` | Réinitialise la GPIO RST et libère la structure du panneau |

> **Note sur le protocole de registre du RM68120 :** Contrairement au MIPI DCS standard, où une commande est suivie d'une charge utile de données au sein d'une seule transaction, le RM68120 encode chaque octet de commande et son index d'octet séquentiel dans un mot de 16 bits sur le bus i80. Par exemple, le premier octet de CASET est envoyé sous la forme `(LCD_CMD_CASET << 8) + 0`, le second sous la forme `(LCD_CMD_CASET << 8) + 1`, etc. C'est pourquoi `draw_bitmap` émet **huit appels `tx_param` distincts** (quatre pour CASET, quatre pour RASET) au lieu de deux charges utiles de 4 octets.

---

## Sous-pilote : ST7796 i80 (`disp_st7796_i80`)

### Vue d'ensemble

Le ST7796 est un contrôleur LCD TFT Sitronix proposant à la fois des modes d'interface SPI et parallèle. Ce sous-pilote couvre la **variante i80 (parallèle)** utilisée sur la **carte ZX3D50CE02S** (`esp32s3_zx3d50ce02s_usrc_4832`). La variante SPI du même contrôleur est décrite dans [display_drivers_spi.md](display_drivers_spi.md).

Contrairement au RM68120, le panneau ST7796 i80 utilise le cadrage de commandes MIPI DCS standard : CASET/RASET sont envoyés sous forme de transactions à charge utile unique de 4 octets. L'inversion des couleurs (`INVON`) est appliquée par défaut dans `disp_st7796_i80_configure()` juste après `panel.init()`. Si l'orientation est paysage, `swap_xy` est également appliqué automatiquement lors de la configuration.

### Structure de configuration

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h

typedef struct {
    esp_lcd_i80_bus_config_t       bus_config;   // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t  io_config;    // CS, DC, pclk_hz, lcd_cmd_bits
    esp_lcd_panel_dev_config_t     panel_config; // RST GPIO, bits_per_pixel, RGB element order
    disp_st7796_i80_orientation_t  orientation;  // Portrait / Landscape / inverted
    uint16_t                       hor_res;      // Horizontal resolution (pixels)
    uint16_t                       ver_res;      // Vertical resolution (pixels)
} disp_st7796_i80_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

#### Énumération d'orientation

| Valeur | Degrés |
|---|---|
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT` | 0° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE` | 90° |
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT_INVERTED` | 180° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE_INVERTED` | 270° |

### API publique

```c
// Initialize the i80 bus, panel IO, and ST7796 panel.
// Also applies invert_color and swap_xy post-init when landscape orientation is selected.
esp_err_t disp_st7796_i80_configure(const disp_st7796_i80_config_t *config,
                                     disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for LVGL / esp_lcd_panel_* calls.
esp_lcd_panel_handle_t disp_st7796_i80_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

### Structure interne du panneau (`st7796_i80_panel_t`)

```c
typedef struct {
    esp_lcd_panel_t           base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;     // current MADCTL register value
    uint8_t                   colmod_cal;     // current COLMOD register value
} st7796_i80_panel_t;
```

### Opérations de la vtable du panneau

| Fonction | Description |
|---|---|
| `panel_st7796_i80_reset` | Réinitialisation GPIO matérielle (impulsion de 10 ms) ou logicielle `SWRESET` (attente de 20 ms) |
| `panel_st7796_i80_init` | SLEEP OUT (100 ms) → MADCTL → COLMOD → DISPON |
| `panel_st7796_i80_draw_bitmap` | CASET (charge utile de 4 octets), RASET (charge utile de 4 octets), `RAMWR` + rafale DMA de couleurs |
| `panel_st7796_i80_mirror` | Met à jour les bits `MX` / `MY` du registre MADCTL actif |
| `panel_st7796_i80_swap_xy` | Met à jour le bit `MV` du registre MADCTL actif |
| `panel_st7796_i80_invert_color` | Envoie `INVON` ou `INVOFF` |
| `panel_st7796_i80_set_gap` | Stocke les décalages en pixels x/y |
| `panel_st7796_i80_disp_off` | Envoie `DISPOFF` ou `DISPON` |
| `panel_st7796_i80_del` | Réinitialise le GPIO RST et libère la structure du panneau |

---

## Flux de données : LVGL → DMA → Flush Ready

Le chemin de flush i80 est entièrement asynchrone et piloté par DMA. La tâche LVGL soumet un tampon de pixels et revient immédiatement ; LVGL ne peut rendre la trame suivante qu'après que l'ISR a signalé la fin du transfert.

```mermaid
sequenceDiagram
    participant LVGL as Tâche LVGL (cœur 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant Panel as panel draw_bitmap
    participant IDF as esp_lcd i80 DMA
    participant ISR as ISR de fin de DMA
    participant Wrapper as notify_flush_ready (contexte ISR)
    participant CB as i80_flush_ready_cb (BSP)

    LVGL->>BSP: lvgl_flush_cb(disp, area, px_map)
    BSP->>BSP: inversion des couleurs facultative (lv_draw_sw_rgb565_swap)
    BSP->>Panel: esp_lcd_panel_draw_bitmap(handle, x1, y1, x2+1, y2+1, px_map)
    Panel->>IDF: tx_param(CASET) - définit la fenêtre de colonnes
    Panel->>IDF: tx_param(RASET) - définit la fenêtre de lignes
    Panel->>IDF: tx_color(RAMWR, px_map, len) - démarre la rafale DMA
    note over IDF: transfert DMA en cours (non bloquant)
    IDF-->>ISR: le callback on_color_trans_done est déclenché
    ISR->>Wrapper: disp_<ic>_notify_flush_ready(panel_io, edata, user_ctx)
    Wrapper->>CB: flush_ready_cb() [= i80_flush_ready_cb dans le BSP]
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: dessine la prochaine zone modifiée (s'il y en a)
```

### Règles critiques pour ce flux

- **`notify_flush_ready` s'exécute dans le contexte de l'ISR.** Il appelle le callback utilisateur via le pointeur `user_ctx` stocké lors de la configuration — aucune allocation dans le tas, aucun blocage, aucun appel à l'API FreeRTOS.
- **`i80_flush_ready_cb` doit tenir sur une seule ligne.** Dans tous les BSP des cartes i80, il contient exactement : `lv_display_flush_ready(lvgl_display);`.
- **`lvgl_flush_cb` ne doit pas bloquer après avoir soumis le bitmap.** Il appelle `esp_lcd_panel_draw_bitmap()` puis revient ; LVGL ne reprend que lorsque l'ISR se déclenche.
- **Le champ `on_color_trans_done` est toujours injecté par le wrapper** — le BSP ne le définit jamais dans `io_config`. Le wrapper écrase ce champ avant d'appeler `esp_lcd_new_panel_io_i80`, acheminant le callback via `user_ctx`.

---

## Séquence d'initialisation de la carte

```mermaid
flowchart TD
    START([board_init]) --> ACT[activity_manager_init]
    ACT --> OPT_BL{Contrôle\nrétroéclairage ?}
    OPT_BL -- oui --> BLINIT["backlight_configure()\nbacklight_set(0)"]
    OPT_BL -- non --> OPT_IO
    BLINIT --> OPT_IO

    OPT_IO{Extenseur E/S\nrequis ?}
    OPT_IO -- oui --> IOINIT[init_io_expander\np. ex. CH422G sur hmi43v3]
    OPT_IO -- non --> DCFG
    IOINIT --> DCFG

    DCFG["disp_rm68120_configure()\nou disp_st7796_i80_configure()"]
    DCFG --> BUS[esp_lcd_new_i80_bus\nAllouer le handle du bus i80]
    BUS --> PIO["esp_lcd_new_panel_io_i80\nInjecte on_color_trans_done → notify_flush_ready"]
    PIO --> PNEW["esp_lcd_new_panel_<ic>()\nAlloue la structure panel, remplit la vtable"]
    PNEW --> RST["panel.reset()\nRéinitialisation matérielle ou logicielle"]
    RST --> INIT["panel.init()\nÉcrit les registres, tables gamma, timing"]
    INIT --> OPT_POST{Ajustements\npost-init ?}
    OPT_POST -- "ST7796 : invert_color + swap_xy paysage" --> ISWAP["esp_lcd_panel_invert_color()\nesp_lcd_panel_swap_xy()"]
    OPT_POST -- RM68120 : orientation gérée dans l'init --> SKIP[ ]
    ISWAP --> TOUCH
    SKIP --> TOUCH

    TOUCH{Fonctionnalité\ntactile activée ?}
    TOUCH -- oui --> TCHINI[init_touch_controller]
    TOUCH -- non --> LVGL
    TCHINI --> LVGL

    LVGL[init_lvgl]
    LVGL --> LVINIT[lv_init]
    LVINIT --> LVD["lv_display_create(DISPLAY_WIDTH_PX, DISPLAY_HEIGHT_PX)"]
    LVD --> DBUF["heap_caps_malloc(MALLOC_CAP_DMA)\nBuffer de dessin simple ou double"]
    DBUF --> LVCB["lv_display_set_flush_cb → lvgl_flush_cb\nlv_display_set_user_data → panel_handle"]
    LVCB --> LVTICK["esp_timer_start_periodic → increase_lvgl_tick"]
    LVTICK --> LVTOUCH{Indev tactile\nenregistré ?}
    LVTOUCH -- oui --> LTINDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\nlv_indev_set_read_cb → touch_read_cb"]
    LVTOUCH -- non --> DONE
    LTINDEV --> DONE([Carte prête])
```

---

## Modèle d'intégration BSP

Les deux cartes i80 suivent le même modèle d'intégration en trois parties. Voici sa forme canonique :

```c
// ── 1. Static board config (pin numbers are board-specific) ──────────────
static const disp_rm68120_config_t disp_rm68120_default_config = {
    .bus_config = {
        .dc_gpio_num     = PIN_DC,
        .wr_gpio_num     = PIN_WR,
        .clk_src         = LCD_CLK_SRC_DEFAULT,
        .data_gpio_nums  = { PIN_D0, PIN_D1, ... PIN_D15 },
        .bus_width       = 16,
        .max_transfer_bytes = DISPLAY_WIDTH_PX * DISPLAY_HEIGHT_PX * 2 + 8,
    },
    .io_config = {
        .cs_gpio_num     = PIN_CS,
        .pclk_hz         = 10 * 1000 * 1000,
        .lcd_cmd_bits    = 16,
        .lcd_param_bits  = 16,
        /* on_color_trans_done is left 0 here — wrapper injects it */
    },
    .panel_config = {
        .reset_gpio_num  = PIN_RST,
        .bits_per_pixel  = 16,
        .rgb_ele_order   = LCD_RGB_ELEMENT_ORDER_RGB,
    },
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
    .hor_res = 480,
    .ver_res = 800,
};

// ── 2. ISR-context flush-ready callback — must stay minimal ─────────────
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // single safe call, no blocking
}

// ── 3. LVGL flush callback — runs on LVGL task (Core 1) ─────────────────
static void lvgl_flush_cb(lv_display_t *disp,
                           const lv_area_t *area,
                           uint8_t *px_map) {
    esp_lcd_panel_handle_t panel = lv_display_get_user_data(disp);
    if (DISPLAY_SWAP_COLOR_FLAG) {
        lv_draw_sw_rgb565_swap(
            px_map,
            (area->x2 + 1 - area->x1) * (area->y2 + 1 - area->y1));
    }
    // Submit to DMA — returns immediately, ISR fires lv_display_flush_ready later
    esp_lcd_panel_draw_bitmap(panel,
                              area->x1, area->y1,
                              area->x2 + 1, area->y2 + 1,
                              px_map);
}

// ── 4. board_init wires everything together ──────────────────────────────
ret = disp_rm68120_configure(&disp_rm68120_default_config, i80_flush_ready_cb);
// init_lvgl() retrieves the panel handle via disp_rm68120_get_panel_handle()
```

---

## Matrice de support des cartes

| Carte | Pilote | Contrôleur | Bits/px | Orientation | Extenseur d'E/S | Tactile |
|---|---|---|---|---|---|---|
| `esp32s3_hmi43v3` | `disp_rm68120` | RM68120 | 16 | Paysage | CH422G | FT5x06 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `disp_st7796_i80` | ST7796 | 16 | Paysage | — | FT6336U |

Les deux cartes sont également livrées avec des applications de test d'usine qui incluent un callback de flush-ready autonome et minimal :
- `boards/esp32s3_hmi43v3/Factory/main/rm68120.c` — `rm68120_flush_ready_cb()`
- `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` — `st7796_i80_flush_ready_cb()`

> La carte `esp32s3_hmi43v3` nécessite l'extenseur d'E/S CH422G pour piloter la ligne de réinitialisation du RM68120 et contrôler le GPIO du rétroéclairage. Voir [bsp.md](bsp.md) pour les détails du pilote d'extenseur d'E/S.

---

## Différences entre RM68120 et ST7796-i80

| Aspect | RM68120 | ST7796 i80 |
|---|---|---|
| Protocole des registres | Étendu : `(cmd << 8) + byte_index` par mot de 16 bits | MIPI DCS standard : `cmd` + charge utile de données contiguë |
| CASET / RASET | 8 appels `tx_param` distincts (un octet chacun) | 2 appels `tx_param` (charge utile de 4 octets chacun) |
| Tables gamma | Entièrement programmées dans `rm68120_reg_config()` au démarrage | Gamma par défaut du silicium ; aucun gamma personnalisé au démarrage |
| Séquence de déverrouillage des pages | Requise : séquence F000h–F004h avant les groupes de registres | Non requise |
| Inversion par défaut | Non inversée (le pilote applique uniquement le MADCTL d'orientation) | Inversée par défaut — `INVON` toujours appliqué dans `configure()` |
| Gestion de l'orientation | Entièrement résolue dans `esp_lcd_new_panel_rm68120()` à l'aide de `scr_dir_t` | `swap_xy` appliqué par le wrapper dans `disp_st7796_i80_configure()` pour le mode paysage |
| Ordre des couleurs | Configurable via `rgb_ele_order` (`LCD_RGB_ELEMENT_ORDER_RGB/BGR`) | Configurable via `rgb_ele_order` |
| Format de couleur des pixels | 16/18/24 bpp via COLMOD (0x55/0x66/0x77) | 16/18/24 bpp via COLMOD (0x55/0x66/0x77) |

---

## Comparaison avec d'autres types de bus d'affichage

```mermaid
graph LR
    subgraph i80["i80 - Ce module"]
        I1[8 ou 16 lignes de données parallèles]
        I2[WR / CS / DC contrôlés par le MCU]
        I3[Rafale DMA → ISR prêt à vider]
        I4[RM68120 · ST7796-i80]
    end
    subgraph SPI["SPI - display_drivers_spi.md"]
        S1[1 ligne série MOSI]
        S2[CS / DC GPIO]
        S3[ISR SPI prêt à vider]
        S4[ILI9341 · ST7796-SPI]
    end
    subgraph RGB["RGB - display_drivers_rgb.md"]
        R1[Flux RGB565 · 16 lignes]
        R2[Synchronisation VSYNC / HSYNC / DE]
        R3[Événement VSync déclenche le vidage]
        R4[EK9716 · ILI9485 · ST7262]
    end
```

| Propriété | i80 (ce module) | SPI | RGB |
|---|---|---|---|
| Lignes de données | 8 ou 16 | 1 (MOSI) | 16 (RGB565) |
| Contrôle du timing | MCU (impulsion WR) | MCU (front CLK) | Panneau (VSYNC/HSYNC) |
| Déclenchement du flush | ISR DMA `on_color_trans_done` | ISR DMA / `notify_flush_ready` | `disp_on_vsync_event` |
| Tampon de trame | Partiel — dans la RAM interne de l'MCU compatible DMA | Partiel — dans la RAM de l'MCU | Trame complète — généralement en PSRAM |
| Taille typique du panneau | 3.5–5″ | ≤ 3.5″ | 4.3–7″ |
| Nombre de GPIO | Élevé (8–16 données + contrôle) | Faible (≤ 4) | Très élevé (16 données + synchro) |

---

## Considérations relatives à la mémoire

Les pilotes i80 eux-mêmes n'allouent qu'une seule petite structure par panneau (`calloc(1, sizeof(<panel>_t))`). Toute la mémoire substantielle appartient au BSP :

- **Tampon(s) de dessin :** Alloué(s) dans `init_lvgl()` via `heap_caps_malloc(..., MALLOC_CAP_DMA)`. **Une DRAM interne compatible DMA est requise** — le moteur DMA i80 de l'ESP32-S3 ne peut pas accéder à la PSRAM sans configuration spéciale.
- **Tampon simple ou double :** Contrôlé par carte au moyen du drapeau de compilation `DISPLAY_USE_DOUBLE_BUFFER_FLAG`. Le double tamponnage élimine le tearing au prix d'une allocation de tampon DMA doublée.
- **Le chemin de flush est sans allocation :** Le gestionnaire d'ISR `notify_flush_ready` n'effectue aucune opération dans le tas.
- **Fonctionnalité Snapshot :** Lorsque `ESP3D_SNAPSHOT_FEATURE` est activée, `lvgl_flush_cb` écrit des blocs de pixels dans un fichier pendant le flush. La taille des blocs est fixée à 120 octets pour éviter la pression sur la pile.

Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour l'analyse du budget mémoire (heap) selon les configurations d'affichage.

---

## Documentation associée

| Document | Sujet |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architecture de plus haut niveau : SPI vs i80 vs RGB, résolution physique/logique, calculs d'orientation |
| [display_drivers_spi.md](display_drivers_spi.md) | Pilotes de bus SPI : ILI9341, variante SPI du ST7796 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Pilotes de flux parallèle RGB : EK9716, ILI9485, ST7262 |
| [bsp.md](bsp.md) | Board Support Package : board_init, contrôleurs tactiles, expandeurs d'E/S, événements de contrôle |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Budgets de heap, dimensionnement des tampons DMA, recommandations sur la fragmentation |
