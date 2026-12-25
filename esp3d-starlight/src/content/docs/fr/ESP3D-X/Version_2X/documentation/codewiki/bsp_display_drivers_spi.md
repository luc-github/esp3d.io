---
title: "Pilotes d'affichage BSP — SPI (`bsp_display_drivers_spi`)"
---

# Pilotes d'affichage BSP — SPI (`bsp_display_drivers_spi`)

## Introduction

Le module `bsp_display_drivers_spi` fournit des pilotes matériels de contrôleurs de panneau SPI pour toutes les cartes ESP32 qui raccordent leur écran LCD TFT sur un bus SPI 4 fils. Il constitue la couche la plus basse de la pile d'affichage : il gère le bus SPI, configure le circuit intégré du panneau et expose un `esp_lcd_panel_handle_t` que la couche d'initialisation de la carte BSP utilise pour raccorder le callback de flush de LVGL.

Deux contrôleurs d'affichage sont pris en charge :

| Pilote | IC | Résolution typique | Cartes |
|---|---|---|---|
| `disp_ili9341` | ILI9341 | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| `disp_st7796` | ST7796 | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

Une structure de configuration partagée du rétroéclairage (`disp_backlight`) fait également partie de ce module et est référencée par les deux pilotes.

> **Note sur le périmètre :** Ce module couvre les contrôleurs de panneau en SPI uniquement. Pour les pilotes de bus parallèle Intel 8080 (i80), voir [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md). Pour les pilotes parallèles RGB, voir [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md). Pour les calculs d'orientation/rotation et le modèle de résolution physique-vs-logique partagé par tous les types d'affichage, voir [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph LVGL["LVGL (cœur 1)"]
        LV[lv_display_t]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
    end

    subgraph BSP["Initialisation de la carte BSP (board_init.c)"]
        BINIT[board_init]
        ILVGL[init_lvgl]
        NOTIFY[notify_lvgl_flush_ready]
    end

    subgraph SPI_DRIVERS["bsp_display_drivers_spi"]
        subgraph ILI9341["disp_ili9341"]
            ILI_CFG[spi_ili9341_config_t]
            ILI_CONF[ili9341_spi_configure]
            ILI_PANEL[ili9341_panel_t]
            ILI_IO[ili9341_spi_get_io_handle]
            ILI_PH[ili9341_spi_get_panel_handle]
        end

        subgraph ST7796["disp_st7796"]
            ST_CFG[spi_st7796_config_t\nesp_spi_st7796_config_t]
            ST_CONF[esp_lcd_new_panel_st7796]
            ST_PANEL[lcd_panel_t]
            ST_IO[st7796_spi_get_io_handle]
            ST_PH[st7796_spi_get_panel_handle]
        end

        subgraph BL["disp_backlight"]
            BL_CFG[backlight_config_t]
        end
    end

    subgraph ESP_LCD["ESP-IDF esp_lcd"]
        LCD_IO[esp_lcd_panel_io_handle_t]
        LCD_PANEL[esp_lcd_panel_handle_t]
        SPI_BUS[spi_bus_initialize]
        LCD_OPS[esp_lcd_panel_ops\ndraw_bitmap / mirror / swap_xy / ...]
    end

    BINIT --> ILI_CFG
    BINIT --> ST_CFG
    BINIT --> BL_CFG
    ILI_CFG --> ILI_CONF
    ST_CFG --> ST_CONF
    ILI_CONF --> SPI_BUS
    ST_CONF --> SPI_BUS
    ILI_CONF --> LCD_IO
    ILI_CONF --> LCD_PANEL
    ST_CONF --> LCD_IO
    ST_CONF --> LCD_PANEL
    ILI_PANEL --> LCD_OPS
    ST_PANEL --> LCD_OPS
    ILVGL --> ILI_IO
    ILVGL --> ILI_PH
    ILVGL --> ST_IO
    ILVGL --> ST_PH
    LCD_PANEL --> LV
    LCD_IO --> NOTIFY
    FLUSH --> LCD_OPS
    NOTIFY --> LV
```

---

## Position du module dans le HAL

```mermaid
graph LR
    HAL[Hardware_Abstraction_Layer]
    BSP[bsp]
    SPI[bsp_display_drivers_spi]
    I80[bsp_display_drivers_i80]
    RGB[bsp_display_drivers_rgb]
    TOUCH[bsp_touch_controllers]
    BOARD[bsp_bsp_board_initialization]
    BUS[bsp_bus_drivers]

    HAL --> BSP
    BSP --> SPI
    BSP --> I80
    BSP --> RGB
    BSP --> TOUCH
    BSP --> BOARD
    BSP --> BUS

    BOARD -->|appelle configure + get_handles| SPI
    BOARD -->|appelle configure + get_handles| I80
    BOARD -->|référence les structures de configuration| RGB
    SPI -->|peut partager le bus SPI avec| TOUCH
```

---

## Carte des fichiers

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h   — spi_ili9341_config_t, orientation enum
│   └── disp_ili9341_spi.c      — full ILI9341 panel driver + configure entry point
├── disp_st7796/
│   ├── disp_st7796_config.h    — spi_st7796_config_t, orientation enum (modern API)
│   ├── st7796.h                — esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                — full ST7796 panel driver
└── disp_backlight/
    └── disp_backlight_config.h — backlight_config_t (GPIO or PWM/LEDC)
```

---

## Référence des composants

### 1. Pilote SPI ILI9341 (`disp_ili9341`)

#### 1.1 Configuration — `spi_ili9341_config_t`

**Fichier :** `hardware/common/drivers/disp_ili9341/disp_ili9341_config.h`

Une structure plate unique, organisée en sous-structures nommées, qui regroupe tous les paramètres ajustables de l'affichage ILI9341 :

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_ili9341_orientation_t orientation;
             bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_ili9341_config_t;
```

**Valeurs d'orientation** (`spi_ili9341_orientation_t`) :

| Valeur | Bits MADCTL définis | Résultat physique |
|---|---|---|
| `SPI_ILI9341_ORIENTATION_PORTRAIT` (0) | MX | 0° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE` (1) | MX + MY + MV | 90° — 320 × 240 |
| `SPI_ILI9341_ORIENTATION_PORTRAIT_INVERTED` (2) | MY | 180° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE_INVERTED` (3) | MV | 270° — 320 × 240 |

**Champs principaux :**

| Champ | Rôle |
|---|---|
| `spi_bus.is_master` | Défini à `true` pour que le pilote appelle `spi_bus_initialize()`. Défini à `false` lorsque le bus est partagé (p. ex. partagé avec le tactile XPT2046). |
| `spi_bus.clock_speed_hz` | Valeur typique : 40 MHz pour l'ILI9341. |
| `interface.swap_color_bytes` | Lorsque c'est `true`, sélectionne `LCD_RGB_ELEMENT_ORDER_BGR` et inverse les octets de la sortie RGB565 de LVGL afin de correspondre à l'ordre natif des octets du panneau. |
| `lvgl.enable_callbacks` | Doit être à `true` pour raccorder `on_color_trans_done` → `notify_lvgl_flush_ready`. |
| `backlight.pin` | Défini à `-1` si le rétroéclairage est piloté en PWM par un pilote distinct ou s'il est absent. |

#### 1.2 Structure interne du panneau — `ili9341_panel_t`

**Fichier :** `hardware/common/drivers/disp_ili9341/disp_ili9341_spi.c`

```c
typedef struct {
    esp_lcd_panel_t base;           // must be first — cast target for esp_lcd ops
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap;                      // pixel offset applied to every draw_bitmap call
    int y_gap;
    uint8_t fb_bits_per_pixel;      // 16 (RGB565) or 24 (RGB666)
    uint8_t madctl_val;             // live MADCTL register shadow
    uint8_t colmod_val;             // live COLMOD register shadow
    const ili9341_init_cmd_t *init_cmds;
    uint16_t init_cmds_size;
} ili9341_panel_t;
```

Le champ `madctl_val` est le miroir en temps réel du registre MADCTL (0x36) de l'ILI9341. Toutes les opérations d'orientation (`mirror`, `swap_xy`) mettent à jour ce champ et le réécrivent immédiatement dans le panneau.

#### 1.3 Table des commandes d'initialisation — `ili9341_init_commands[]`

Le pilote fournit une table `ili9341_init_cmd_t` intégrée qui couvre :

- Power Control A/B (0xCB, 0xCF)
- Contrôle du timing du pilote A/B (0xE8, 0xEA)
- Contrôle de la séquence de mise sous tension (0xED)
- Contrôle du ratio de pompe (0xF7)
- Power Control 1 & 2 (0xC0, 0xC1)
- VCOM Control 1 (0xC5) — réglé pour corriger le halo blanc en bordure au démarrage ; VCOM Control 2 volontairement omis pour préserver la valeur d'usine NVM
- Contrôle de la fréquence d'images à 70 Hz (0xB1)
- Contrôle des fonctions d'affichage (0xB6)
- 3-Gamma disable (0xF2)
- Correction gamma positive et négative (0xE0, 0xE1)

La table se termine par une entrée sentinelle avec `data_bytes == 0xFF`. MADCTL, COLMOD, SLPOUT et DISPON sont envoyés après la table, dans un ordre contrôlé.

#### 1.4 Opérations du panneau

Toutes les opérations implémentent la vtable `esp_lcd_panel_t` :

| Fonction | Commande(s) | Remarques |
|---|---|---|
| `panel_ili9341_reset` | Matériel : bascule GPIO ; logiciel : `SWRESET` (0x01) | Délais de 10 ms autour de la bascule matérielle ; 20 ms après une réinitialisation logicielle |
| `panel_ili9341_init` | Table power/timing/gamma → `MADCTL` → `COLMOD` → `SLPOUT` | Délai de 120 ms après `SLPOUT` avant `DISPON` |
| `panel_ili9341_draw_bitmap` | `CASET` (0x2A) → `RASET` (0x2B) → `RAMWR` (0x2C) | Applique les décalages `x_gap`/`y_gap` ; nombre d'octets = `(x_end-x_start) × (y_end-y_start) × fb_bits_per_pixel / 8` |
| `panel_ili9341_mirror` | `MADCTL` (0x36) | Définit/efface `MX_BIT` et `MY_BIT` dans `madctl_val` |
| `panel_ili9341_swap_xy` | `MADCTL` (0x36) | Définit/efface `MV_BIT` dans `madctl_val` |
| `panel_ili9341_invert_color` | `INVON` (0x21) / `INVOFF` (0x20) | |
| `panel_ili9341_set_gap` | — (stocké uniquement) | Décalage appliqué dans `draw_bitmap` |
| `panel_ili9341_disp_on_off` | `DISPON` (0x29) / `DISPOFF` (0x28) | |
| `panel_ili9341_del` | — | Réinitialise le GPIO RST, libère `ili9341_panel_t` |

#### 1.5 Séquence d'initialisation

`ili9341_spi_configure()` est le seul point d'entrée public. Il exécute la séquence d'initialisation complète :

```mermaid
flowchart TD
    A[ili9341_spi_configure] --> B[Configurer le GPIO du rétroéclairage\ninitialement désactivé]
    B --> C{spi_bus.is_master?}
    C -- oui --> D[spi_bus_initialize]
    C -- non --> E[ignorer l'init du bus\nbus déjà partagé]
    D --> F[esp_lcd_new_panel_io_spi\ncrée io_handle]
    E --> F
    F --> G[esp_lcd_new_panel_ili9341\ncrée panel_handle\nmappe la vtable]
    G --> H[esp_lcd_panel_reset\nréinitialisation matérielle ou logicielle]
    H --> I[esp_lcd_panel_init\ncmds alim/séquence/gamma\nMADCTL + COLMOD + SLPOUT]
    I --> J[esp_lcd_panel_swap_xy\nselon l'orientation]
    J --> K[esp_lcd_panel_mirror\nselon l'orientation]
    K --> L{invert_colors?}
    L -- oui --> M[esp_lcd_panel_invert_color]
    L -- non --> N
    M --> N[esp_lcd_panel_disp_on_off true\nDISPON]
    N --> O[GPIO rétroéclairage activé]
    O --> P[retourner ESP_OK\n_is_initialized = true]
```

#### 1.6 API publique

```c
// Configure and fully initialize the ILI9341 panel (call once from board_init.c)
esp_err_t ili9341_spi_configure(const spi_ili9341_config_t *config);

// Retrieve handles for use by init_lvgl()
esp_lcd_panel_handle_t    ili9341_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t ili9341_spi_get_io_handle(void);
```

---

### 2. Pilote SPI ST7796 (`disp_st7796`)

#### 2.1 Structures de configuration

Le pilote ST7796 fournit deux API de configuration parallèles :

**`esp_spi_st7796_config_t` / `esp_spi_bus_st7796_config_t`** — définies dans `st7796.h`, utilisées par les cartes qui appellent `esp_lcd_new_panel_st7796()` directement :

```c
typedef struct {
    uint32_t spi_host_index;
    int16_t pin_miso, pin_mosi, pin_clk;
    bool is_master;
    int16_t max_transfer_sz, dma_channel;
    int16_t quadwp_io_num, quadhd_io_num;
} esp_spi_bus_st7796_config_t;

typedef struct {
    esp_lcd_panel_dev_config_t    panel_dev_config;
    esp_spi_bus_st7796_config_t   spi_bus_config;
    esp_lcd_panel_io_spi_config_t disp_spi_cfg;
    esp_spi_st7796_orientation_t  orientation;
    uint16_t hor_res, ver_res;
} esp_spi_st7796_config_t;
```

**`spi_st7796_config_t`** — définie dans `disp_st7796_config.h`, l'API plus récente à sous-structures nommées qui reprend la forme de `spi_ili9341_config_t` :

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_st7796_orientation_t orientation; bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_st7796_config_t;
```

**Valeurs d'orientation** (`esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t`) :

| Valeur | Résultat physique |
|---|---|
| `orientation_portrait` / `SPI_ST7796_ORIENTATION_PORTRAIT` (0) | 0° — 320 × 480 |
| `orientation_landscape` / `SPI_ST7796_ORIENTATION_LANDSCAPE` (1) | 90° — 480 × 320 |
| `orientation_portrait_invert` / `SPI_ST7796_ORIENTATION_PORTRAIT_INVERTED` (2) | 180° |
| `orientation_landscape_invert` / `SPI_ST7796_ORIENTATION_LANDSCAPE_INVERTED` (3) | 270° |

#### 2.2 Structure interne du panneau — `lcd_panel_t`

**Fichier :** `hardware/common/drivers/disp_st7796/st7796.c`

```c
typedef struct {
    esp_lcd_panel_t base;
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap, y_gap;
    unsigned int bits_per_pixel;  // 16 or 18
    uint8_t madctl_val;           // live MADCTL shadow
    uint8_t colmod_cal;           // live COLMOD shadow
} lcd_panel_t;
```

#### 2.3 Opérations du panneau

| Fonction | Commande(s) | Notes |
|---|---|---|
| `lcd_panel_reset` | HW : bascule GPIO ; SW : `SWRESET` | Même temporisation que l'ILI9341 |
| `lcd_panel_init` | `SLPOUT` → `MADCTL` → `COLMOD` → activation de l'Extension Cmd2 (0xF0=0xC3) → Gamma Positive/Négative (0xE0, 0xE1) → désactivation de l'Extension Cmd2 (0xF0=0x3C) → `DISPON` | `DISPON` est émise dans `init` ; contrairement à l'ILI9341, elle n'est pas émise séparément dans `_configure` |
| `lcd_panel_draw_bitmap` | `CASET` → `RASET` → `RAMWR` | Encodage du flux de pixels identique à l'ILI9341 |
| `lcd_panel_mirror` | `MADCTL` | Bits MX/MY |
| `lcd_panel_swap_xy` | `MADCTL` | Bit MV |
| `lcd_panel_invert_color` | `INVON` / `INVOFF` | |
| `lcd_panel_set_gap` | — | Stocké, appliqué dans `draw_bitmap` |
| `lcd_panel_disp_on_off` | `DISPON` / `DISPOFF` | |
| `lcd_panel_del` | — | Réinitialisation GPIO + `free` |

#### 2.4 Initialisation via `esp_lcd_new_panel_st7796`

Contrairement au pilote ILI9341, qui possède une façade `_configure` distincte, le pilote ST7796 utilise `esp_lcd_new_panel_st7796()` comme usine unique appelant en interne `reset` puis `init` :

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796] --> B[Allouer lcd_panel_t\nconfigurer la GPIO pour la broche RST]
    B --> C[Remplir la vtable :\ndel / reset / init / draw_bitmap\nmirror / swap_xy / set_gap\ninvert_color / disp_on_off]
    C --> D[esp_lcd_panel_reset\nRéinitialisation HW ou SW]
    D --> E[esp_lcd_panel_init\nSLPOUT + MADCTL + COLMOD\nGamma + DISPON]
    E --> F{orientation ?}
    F -- landscape or\nlandscape_invert --> G[esp_lcd_panel_swap_xy true]
    F -- portrait or\nportrait_invert --> H[ignorer swap_xy]
    G --> I{orientation ?}
    H --> I
    I -- portrait_invert or\nlandscape_invert --> J[esp_lcd_panel_mirror true true]
    I -- portrait or\nlandscape --> K[ignorer mirror]
    J --> L[retourner le handle disp_panel]
    K --> L
```

#### 2.5 API publique

```c
// Factory — creates, resets, and inits the ST7796 panel in one call.
// io must be created by the board-init layer before calling this.
esp_err_t esp_lcd_new_panel_st7796(const esp_lcd_panel_io_handle_t io,
                                   const esp_spi_st7796_config_t *panel_cfg,
                                   esp_lcd_panel_handle_t *disp_panel);

// Handle accessors used by init_lvgl() (board-specific wrappers)
esp_lcd_panel_handle_t    st7796_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t st7796_spi_get_io_handle(void);
```

---

### 3. Configuration du rétroéclairage (`disp_backlight`)

**Fichier :** `hardware/common/drivers/disp_backlight/disp_backlight_config.h`

```c
typedef struct {
    bool pwm_control;        // true → LEDC PWM; false → simple GPIO on/off
    bool output_invert;      // invert the logic level
    gpio_num_t gpio_num;
    // PWM-only fields (ignored when pwm_control = false):
    int     timer_idx;       // ledc_timer_t
    int     channel_idx;     // ledc_channel_t
    uint8_t duty;            // 0–255
    uint16_t freq_hz;
    uint8_t resolution_bits;
} backlight_config_t;
```

Lorsque `pwm_control = false`, seuls `gpio_num` et `output_invert` sont utilisés ; le pilote applique un niveau logique fixe. C'est le cas le plus courant pour les cartes TFT SPI, où la luminosité est soit à fond, soit éteinte.

> **Remarque :** Pour les deux pilotes SPI, le contrôle GPIO de base du rétroéclairage (marche/arrêt) est intégré directement dans `spi_ili9341_config_t.backlight` et `spi_st7796_config_t.backlight`, et est entièrement géré dans la fonction de configuration du pilote. `backlight_config_t` est utilisé par les cartes qui gèrent le rétroéclairage indépendamment du pilote de panneau (p. ex. pour une gradation PWM via LEDC).

---

## Intégration LVGL

Les pilotes SPI n'appellent aucune API LVGL directement. La couche d'initialisation de la carte ([`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md)) possède le pont d'intégration via trois fonctions : `init_lvgl`, `lvgl_flush_cb` et `notify_lvgl_flush_ready`.

### Flux de données : du flush LVGL au transfert SPI

```mermaid
sequenceDiagram
    participant LV as LVGL<br/>(Cœur 1)
    participant BSP as board_init.c<br/>lvgl_flush_cb
    participant DRV as Pilote de panneau SPI<br/>(ili9341 / st7796)
    participant HW as Matériel LCD<br/>(bus SPI + CI du panneau)

    LV->>BSP: lvgl_flush_cb(disp, area, px_map)
    note over BSP: facultatif : interception pour la fonctionnalité de capture<br/>(écriture par blocs de px_map vers un fichier SD, 120 B/bloc)
    BSP->>BSP: inversion des octets RGB565 facultative<br/>lv_draw_sw_rgb565_swap()<br/>si DISPLAY_SWAP_COLOR_FLAG
    BSP->>DRV: esp_lcd_panel_draw_bitmap(<br/>panel_handle, x1, y1, x2+1, y2+1, px_map)
    DRV->>HW: CASET - définir la fenêtre de colonnes
    DRV->>HW: RASET - définir la fenêtre de lignes
    DRV->>HW: RAMWR + rafale de pixels DMA
    HW-->>BSP: IRQ on_color_trans_done<br/>(transfert DMA SPI terminé)
    BSP->>LV: lv_display_flush_ready(disp)<br/>via notify_lvgl_flush_ready()
```

### `notify_lvgl_flush_ready` — callback de fin de flush

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);   // unblocks LVGL's render cycle
    return false;
}
```

Ce callback est enregistré dans `init_lvgl()` via :

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

`user_ctx` est le pointeur `lv_display_t *`, le callback n'a donc aucune dépendance vis-à-vis de l'état global. `notify_lvgl_flush_ready` doit être activé au moyen de `lvgl.enable_callbacks = true` dans la configuration du pilote ; lorsque les callbacks sont désactivés, `lvgl_flush_cb` doit appeler `lv_display_flush_ready()` directement (mode synchrone).

> ⚠️ **Contrainte de threads LVGL :** `lv_display_flush_ready()` doit être appelé depuis l'extérieur de la tâche LVGL ou depuis un contexte sûr pour les ISR. Le callback de fin de transfert DMA SPI s'exécute dans un contexte ISR d'ESP-IDF, ce qui satisfait cette exigence. Ne l'appelez jamais depuis `lvgl_flush_cb` lui-même lorsque des callbacks DMA sont utilisés — cela provoque un double notify et corrompt le pipeline de rendu LVGL.

### `init_lvgl` — raccordement de l'affichage à LVGL

La fonction `init_lvgl()` dans le `board_init.c` de chaque carte exécute les étapes suivantes, dans l'ordre :

1. `lv_init()` — initialise les éléments internes de LVGL
2. Récupérer `panel_handle` et `io_handle` depuis le pilote (`ili9341_spi_get_*` / `st7796_spi_get_*`)
3. `lv_display_create(width, height)` — crée l'objet d'affichage LVGL
4. `heap_caps_malloc(..., MALLOC_CAP_DMA)` — alloue un ou deux tampons de dessin capables DMA
5. `lv_display_set_buffers(...)` — enregistre les tampons en `LV_DISPLAY_RENDER_MODE_PARTIAL`
6. `lv_display_set_user_data(lvgl_display, panel_handle)` — stocke le handle du panneau pour `lvgl_flush_cb`
7. `lv_display_set_color_format(lvgl_display, LV_COLOR_FORMAT_RGB565)`
8. `lv_display_set_flush_cb(lvgl_display, lvgl_flush_cb)`
9. Crée et démarre l'`esp_timer` qui appelle périodiquement `increase_lvgl_tick`
10. `esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display)` — raccorde `notify_lvgl_flush_ready`
11. Enregistre les périphériques d'entrée tactiles / boutons / encodeurs / interrupteurs / potentiomètres selon les besoins

### Stratégie de tampons

| Configuration | Tampons | Mode de rendu |
|---|---|---|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × (`DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × 2`) octets | `LV_DISPLAY_RENDER_MODE_PARTIAL` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × la même taille | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

Les deux tampons sont alloués avec `MALLOC_CAP_DMA` afin de permettre des transferts DMA SPI zéro copie. Un échec d'allocation pendant `init_lvgl` renvoie `ESP_ERR_NO_MEM` et remonte comme une erreur fatale d'initialisation de la carte.

### Interaction avec la fonctionnalité Snapshot

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, `lvgl_flush_cb` intercepte chaque flush partiel pour écrire les données de pixels brutes (par blocs de 120 octets) dans un fichier SD ouvert, en utilisant `g_snapshot.mutex` pour la synchronisation. Cela se produit avant le transfert SPI et n'affecte pas la sortie d'affichage normale. Voir `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` pour la structure `snapshot_state_t`.

---

## Correspondance entre cartes et pilotes

```mermaid
graph LR
    subgraph Boards["Cartes utilisant des pilotes SPI"]
        P1[pibot_pendant_v1_0\n240x320]
        P2[esp32_2432s028r\n240x320]
        P3[esp32_3248s035c\n320x480]
        P4[esp32_3248s035r\n320x480]
        P5[esp32s3_bzm_tft35_gt911\n320x480]
        P6[dlc32_max_lcd]
    end

    subgraph Drivers["Pilotes SPI"]
        ILI[disp_ili9341]
        ST[disp_st7796]
    end

    P1 --> ILI
    P2 --> ILI
    P3 --> ST
    P4 --> ST
    P5 --> ST
    P6 --> ST
```

### Notes par carte

| Carte | Pilote | IC tactile | Partage du bus SPI |
|---|---|---|---|
| `pibot_pendant_v1_0` | ILI9341 | XPT2046 | Bus SPI partagé — affichage et tactile sur le même hôte |
| `esp32_2432s028r` | ILI9341 | XPT2046 | Bus SPI partagé |
| `esp32_3248s035c` | ST7796 | Capacitif (I²C) | Affichage sur un bus SPI dédié |
| `esp32_3248s035r` | ST7796 | XPT2046 | Bus SPI partagé |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GT911 (I²C) | Affichage sur un bus SPI dédié |
| `dlc32_max_lcd` | ST7796 | — | — |

Lorsque le XPT2046 (tactile résistif) partage le bus SPI avec l'affichage, `spi_bus.is_master` doit valoir `true` pour le premier périphérique, afin qu'il initialise le bus, et `false` pour les périphériques suivants sur le même hôte. Voir [`bsp_touch_controllers.md`](bsp_touch_controllers.md) pour les détails SPI du XPT2046.

---

## Comparaison ILI9341 vs ST7796

| Critère | ILI9341 | ST7796 |
|---|---|---|
| **Résolution** | 240 × 320 max | 320 × 480 max |
| **Point d'entrée d'init** | Façade `ili9341_spi_configure()` séparée | Usine `esp_lcd_new_panel_st7796()` unique |
| **Placement de `DISPON`** | Après `init`, dans `_configure` via `disp_on_off(true)` | Dans `lcd_panel_init` lui-même |
| **Init gamma** | Gamma positif + négatif complet (0xE0, 0xE1) + réglage approfondi de l'alimentation | Gamma positif + négatif via le bloc Extension Cmd2 (0xF0 conditionné) |
| **Profondeur de couleur** | 16 bits RGB565 ou 18 bits RGB666 | 16 bits ou 18 bits |
| **API d'orientation** | `spi_ili9341_orientation_t` — Portrait/Landscape nommés | `esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t` |
| **Style de structure de configuration** | `spi_ili9341_config_t` (sous-structures imbriquées) | `esp_spi_st7796_config_t` (plate + types `esp_lcd`) **ou** `spi_st7796_config_t` (imbriquée, plus récente) |
| **VCOM Control 2** | Volontairement omis — préserve la valeur d'usine NVM | Non applicable |
| **Accesseurs de handle** | `ili9341_spi_get_panel_handle()` / `ili9341_spi_get_io_handle()` | `st7796_spi_get_panel_handle()` / `st7796_spi_get_io_handle()` |

---

## Orientation et MADCTL

Les deux pilotes utilisent le registre MADCTL (0x36) pour contrôler l'orientation de l'affichage à l'exécution. La même sémantique de bits s'applique aux deux circuits intégrés :

```
MADCTL bit layout (D7–D0):
  MY  MX  MV  ML  BGR MH  —   —
  |   |   |   |   |
  |   |   |   |   └── Color order (0=RGB, 1=BGR)
  |   |   |   └────── LCD vertical refresh direction
  |   |   └────────── Row/Column exchange (swap XY axes)
  |   └────────────── Column address order (mirror X)
  └────────────────── Row address order (mirror Y)
```

**Correspondance orientation → MADCTL (implémentation ILI9341) :**

| Orientation | swap_xy | mirror_x | mirror_y | Bits MADCTL résultants |
|---|---|---|---|---|
| Portrait (0°) | false | true | false | MX |
| Paysage (90°) | true | true | true | MX + MY + MV |
| Portrait inversé (180°) | false | false | true | MY |
| Paysage inversé (270°) | true | false | false | MV |

Les opérations `mirror` et `swap_xy` mettent à jour l'ombre `madctl_val` en direct et émettent immédiatement une écriture MADCTL — il n'y a aucune étape d'application différée.

> Voir [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour la discussion à l'échelle du système sur la sémantique de `swap_xy` + `mirror` et les conventions de résolution physique vs. logique utilisées pour tous les types de pilotes d'affichage.

---

## Contraintes mémoire

Toutes les allocations suivent les règles de mémoire embarquée du projet (ESP32, DRAM contrainte) :

- `ili9341_panel_t` et `lcd_panel_t` sont alloués avec `calloc(1, sizeof(...))` — toujours vérifié contre `NULL` ; renvoie `ESP_ERR_NO_MEM` en cas d'échec.
- La configuration GPIO (`gpio_config()`) utilise des structures `io_conf` locales à la pile.
- Aucune allocation dynamique pendant le chemin de rendu normal (`draw_bitmap`) — les transactions SPI utilisent des descripteurs statiques gérés par le pilote `spi_master` de l'ESP-IDF.
- Les tampons de dessin DMA de LVGL sont alloués dans `init_lvgl()` avec `MALLOC_CAP_DMA` ; le double tamponnement double le besoin et doit être mis en balance avec le tas disponible.
- La table `ili9341_init_commands[]` est `static const` placée en flash (rodata) — aucune empreinte DRAM à l'exécution.

---

## Documentation associée

| Document | Relation |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architecture des pilotes d'affichage au niveau système ; résolution physique vs. logique ; calculs d'orientation/rotation pour tous les types de pilotes |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Pilotes d'affichage sur bus parallèle Intel 8080 (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Pilotes d'affichage sur bus parallèle RGB (EK9716, ILI9485, ST7262) |
| [`bsp_bsp_board_initialization.md`](bsp_bsp_board_initialization.md) | Couche d'init de la carte qui appelle ces pilotes et raccorde LVGL |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Pilotes tactiles — le XPT2046 peut partager le bus SPI avec l'affichage |
| [`features_ui.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) | Matrice interface TFT / LVGL × SKU indiquant quelles cartes utilisent quel pilote d'affichage |
