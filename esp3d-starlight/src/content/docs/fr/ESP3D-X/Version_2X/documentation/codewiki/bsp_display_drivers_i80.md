---
title: "Pilotes d'affichage BSP — Bus parallèle Intel 8080 (i80)"
---

# Pilotes d'affichage BSP — Bus parallèle Intel 8080 (i80)

## Introduction

Le module `bsp_display_drivers_i80` fournit des pilotes de panneau LCD spécifiques au fabricant pour les écrans connectés via le **bus parallèle Intel 8080 (i80) 8 ou 16 bits**, également appelé interface parallèle 8080. Ces pilotes sont utilisés sur les cartes ESP32-S3 dont les besoins en bande passante d'affichage dépassent ce que le SPI peut fournir, mais où l'interface parallèle RGB, plus exigeante, n'est pas disponible ou nécessaire.

Deux familles de contrôleurs sont prises en charge :

| Pilote | Contrôleur | Carte |
|--------|-----------|-------|
| `disp_rm68120` | RM68120 (encodage de commande i80 16 bits) | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | ST7796 (i80 8 bits standard) | `esp32s3_zx3d50ce02s_usrc_4832` |

Ces deux pilotes s'inscrivent dans la [couche d'abstraction matérielle BSP](bsp_bsp_board_initialization.md) et encapsulent le framework `esp_lcd` d'ESP-IDF. Les équivalents basés sur SPI de ces pilotes sont documentés dans [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md). Les pilotes de panneaux parallèles RGB se trouvent dans [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md).

---

## Architecture

### Modèle de couches

Chaque pilote i80 est découpé en deux couches :

```mermaid
graph TD
    subgraph BSP["Couche BSP (board_init.c)"]
        BI[board_init] --> DC[disp_xxx_configure]
        BI --> IL[init_lvgl]
        IL --> FCB[lvgl_flush_cb]
        FCB -->|esp_lcd_panel_draw_bitmap| PH[Poignée de panneau]
    end

    subgraph WRAPPER["Couche d'encapsulation (disp_rm68120.c / disp_st7796_i80.c)"]
        DC --> BUS[esp_lcd_new_i80_bus]
        BUS --> PIO[esp_lcd_new_panel_io_i80]
        PIO --> NP[esp_lcd_new_panel_xxx]
        NP --> PH
        ISR[on_color_trans_done ISR] -->|flush_ready_cb| FCready[i80_flush_ready_cb]
        FCready -->|lv_display_flush_ready| LVGL
    end

    subgraph PANEL["Couche panneau (rm68120_panel.c / st7796_i80_panel.c)"]
        PH --> INIT[panel_init]
        PH --> DRAW[panel_draw_bitmap]
        PH --> RESET[panel_reset]
        PH --> MIRROR[panel_mirror / swap_xy]
        PH --> DEL[panel_del]
    end
```

- **Couche wrapper** — Crée le bus i80, le IO du panneau et les objets du panneau. Installe le callback d'ISR qui achemine l'interruption de fin de transfert DMA vers le signal flush-ready de LVGL. Expose les accesseurs `_get_panel_handle()` et `_get_io_handle()` pour la fonction BSP `init_lvgl`.
- **Couche panneau** — Implémente l'interface de dispatch virtuel standard `esp_lcd_panel_t` (`init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `set_gap`, `invert_color`, `disp_on_off`, `del`). Chaque fonction envoie les commandes appropriées au contrôleur via le handle IO i80.

---

### Carte des composants

```mermaid
graph LR
    subgraph RM68120
        RM_CFG["disp_rm68120_config.h\ndisp_rm68120_config_t\ndisp_rm68120_orientation_t\ndisp_rm68120_flush_ready_cb_t"]
        RM_WRAP["disp_rm68120.c\ndisp_rm68120_configure()\ndisp_rm68120_get_io_handle()\ndisp_rm68120_get_panel_handle()"]
        RM_PANEL["rm68120_panel.c\nrm68120_panel_t\nesp_lcd_new_panel_rm68120()\npanel_rm68120_*()"]
        RM_CFG --> RM_WRAP
        RM_CFG --> RM_PANEL
        RM_WRAP --> RM_PANEL
    end

    subgraph ST7796_I80
        ST_CFG["disp_st7796_i80_config.h\ndisp_st7796_i80_config_t\ndisp_st7796_i80_orientation_t\ndisp_st7796_i80_flush_ready_cb_t"]
        ST_WRAP["disp_st7796_i80.c\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_io_handle()\ndisp_st7796_i80_get_panel_handle()"]
        ST_PANEL["st7796_i80_panel.c\nst7796_i80_panel_t\nesp_lcd_new_panel_st7796_i80()\npanel_st7796_i80_*()"]
        ST_CFG --> ST_WRAP
        ST_CFG --> ST_PANEL
        ST_WRAP --> ST_PANEL
    end

    HMI["esp32s3_hmi43v3\nboard_init.c"] --> RM_WRAP
    ZX["esp32s3_zx3d50ce02s_usrc_4832\nboard_init.c"] --> ST_WRAP
```

---

## Structures de configuration

Les deux pilotes utilisent des structures de configuration qui regroupent les trois sous-structures de configuration natives d'ESP-IDF `esp_lcd`. Les affectations de broches **ne sont pas** stockées ici — elles proviennent de constantes spécifiques à la carte définies dans `board_init.c` et transmises lors de l'initialisation.

### `disp_rm68120_config_t`

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data pins, clock frequency, data width
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC, command bits, color space
    esp_lcd_panel_dev_config_t    panel_config;  // Reset GPIO, RGB order, bits-per-pixel
    disp_rm68120_orientation_t    orientation;   // PORTRAIT / LANDSCAPE / *_INVERTED
    uint16_t                      hor_res;       // Horizontal resolution (pixels)
    uint16_t                      ver_res;       // Vertical resolution (pixels)
} disp_rm68120_config_t;

typedef void (*disp_rm68120_flush_ready_cb_t)(void);  // ISR-safe flush-complete signal
```

### `disp_st7796_i80_config_t`

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;
    esp_lcd_panel_io_i80_config_t io_config;
    esp_lcd_panel_dev_config_t    panel_config;
    disp_st7796_i80_orientation_t orientation;
    uint16_t                      hor_res;
    uint16_t                      ver_res;
} disp_st7796_i80_config_t;

typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

Les deux structures sont **de forme identique** et ne diffèrent que par le type d'énumération d'orientation, ce qui permet aux auteurs de cartes de suivre le même schéma lors du portage vers une nouvelle carte i80.

### Orientations prises en charge

| Valeur d'énumération | Rotation | MADCTL `MV` | Notes |
|---|---|---|---|
| `*_ORIENTATION_PORTRAIT` | 0° | — | Orientation native du panneau |
| `*_ORIENTATION_LANDSCAPE` | 90° | défini | Échange Largeur ↔ Hauteur |
| `*_ORIENTATION_PORTRAIT_INVERTED` | 180° | — | MY + MX définis |
| `*_ORIENTATION_LANDSCAPE_INVERTED` | 270° | défini | MY + MX + MV |

---

## API de la couche wrapper

Les deux wrappers exposent une API publique à trois fonctions suivant la même convention.

### RM68120

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120.c

esp_err_t disp_rm68120_configure(
    const disp_rm68120_config_t *config,
    disp_rm68120_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_rm68120_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### ST7796 i80

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80.c

esp_err_t disp_st7796_i80_configure(
    const disp_st7796_i80_config_t *config,
    disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_st7796_i80_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

La fonction `configure` est appelée **une seule fois** lors de `board_init`. Un second appel renvoie immédiatement `ESP_FAIL` — les deux wrappers conservent un pointeur `_panel_handle` statique et se protègent contre une réinitialisation. Les deux fonctions `get_*` renvoient les handles stockés statiquement et journalisent une erreur si elles sont appelées avant `configure`.

---

## Couche panneau — Structures internes

### `rm68120_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;          // Must be first — vtable pointer
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    uint16_t                  width;         // Logical width after orientation mapping
    uint16_t                  height;        // Logical height after orientation mapping
    uint8_t                   dir;           // scr_dir_t — one of 8 scan directions
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (0x3600)
    uint8_t                   colmod_cal;    // COLMOD register (0x3A00)
} rm68120_panel_t;
```

Le champ `dir` suit l'une des huit directions de balayage `scr_dir_t` (par ex. `SCR_DIR_LRTB`, `SCR_DIR_TBLR`) dérivées de l'orientation choisie au moment de la construction. Il s'agit d'une notion propre au RM68120 : la direction de balayage du contrôleur et le registre MADCTL sont définis ensemble afin de produire un ordre de pixels correct pour chaque rotation, avec `width` et `height` inversés pour les orientations paysage.

### `st7796_i80_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (LCD_CMD_MADCTL)
    uint8_t                   colmod_cal;    // COLMOD register (LCD_CMD_COLMOD)
} st7796_i80_panel_t;
```

La structure ST7796 est plus simple — l'orientation est appliquée par la couche wrapper via `esp_lcd_panel_swap_xy` après `panel_init`, au lieu d'être encodée dans la structure du panneau au moment de la construction.

---

## Flux de données : du flush LVGL à l'affichage

Le cycle de flush est le chemin temps réel critique. Il doit se terminer rapidement pour empêcher le timer de tick de LVGL de bloquer la tâche UI sur le Core 1.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (cœur 1)
    participant BSP  as lvgl_flush_cb (BSP)
    participant DRV  as panel_draw_bitmap
    participant DMA  as Moteur DMA I80
    participant ISR  as on_color_trans_done (ISR)
    participant CB   as i80_flush_ready_cb

    LVGL->>BSP: Rendu terminé, lv_area_t modifiée
    BSP->>BSP: Inversion d'octets RGB565 facultative (DISPLAY_SWAP_COLOR_FLAG)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    DRV->>DRV: Envoi des registres de fenêtre CASET / RASET
    DRV->>DMA: esp_lcd_panel_io_tx_color(RAMWR, buf, len)
    DMA-->>ISR: Interruption de fin de transfert DMA
    ISR->>CB: flush_ready_cb() via user_ctx
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: Écran marqué comme prêt, la trame suivante peut commencer
```

**Points clés :**
- `on_color_trans_done` est déclenché depuis le **contexte d'ISR** (interruption DMA du bus i80). Le `flush_ready_cb` stocké doit être sûr pour une ISR. `lv_display_flush_ready` est sûr pour une ISR dans LVGL v9.
- `esp_lcd_panel_draw_bitmap` bloque pendant l'envoi des paramètres de commande CASET/RASET, puis démarre de façon asynchrone le transfert DMA des pixels et revient.
- LVGL ne doit **pas** modifier `px_map` tant que `lv_display_flush_ready` n'a pas été reçu.
- Lorsque la fonctionnalité snapshot est activée, `lvgl_flush_cb` intercepte `px_map` avant l'appel de dessin afin de capturer les données de pixels brutes dans un fichier du système de fichiers.

---

## Différences d'encodage des commandes

Les deux contrôleurs diffèrent fondamentalement dans la façon dont les commandes sont adressées sur le bus i80 :

### RM68120 — encodage d'adresse 16 bits

Le RM68120 utilise un **mot de commande de 16 bits** dans lequel l'octet de poids fort est l'adresse du registre et l'octet de poids faible le sous-index des registres multi-octets. Les commandes sont construites avec le motif de décalage `<< 8` :

```c
// CASET split into 4 separate single-byte writes (MSB first)
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 0, (uint16_t[]){(x_start >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 1, (uint16_t[]){x_start & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 2, (uint16_t[]){((x_end-1) >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 3, (uint16_t[]){(x_end-1) & 0xFF}, 2);
// Pixel data
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR << 8, color_data, len);
```

Cet encodage 16 bits impose que `bus_config` soit configuré pour une largeur de données de 16 bits et que `io_config.lcd_cmd_bits` corresponde au modèle d'adressage du contrôleur.

### ST7796 i80 — commandes 8 bits standard

Le ST7796 utilise des commandes LCD standard d'un octet, cohérentes avec la variante SPI du même contrôleur. Les adresses de colonnes et de lignes sont regroupées dans une seule transaction de paramètre de 4 octets :

```c
// CASET as a single 4-byte parameter block
esp_lcd_panel_io_tx_param(io, LCD_CMD_CASET,
    (uint8_t[]){
        (x_start >> 8) & 0xFF, x_start & 0xFF,
        ((x_end - 1) >> 8) & 0xFF, (x_end - 1) & 0xFF,
    }, 4);
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR, color_data, len);
```

---

## Séquences d'initialisation

### Initialisation du RM68120

Le RM68120 nécessite une longue séquence de registres spécifique au constructeur dans `rm68120_reg_config()` avant que le panneau ne puisse être utilisé :

```mermaid
flowchart TD
    A[esp_lcd_new_panel_rm68120] --> B[Allouer rm68120_panel_t]
    B --> C[Configurer le GPIO de reset]
    C --> D[Associer l'orientation à dir + madctl_val + échange largeur/hauteur]
    D --> E[Définir colmod_cal à partir de bits_per_pixel]
    E --> F[Brancher les pointeurs de fonctions de la vtable]
    F --> G[Retourner le handle du panneau]
    G --> H[panel_rm68120_reset]
    H --> I[Bascule GPIO 20ms par front\nou SWRESET logiciel + 20ms]
    I --> J[panel_rm68120_init]
    J --> K[rm68120_reg_config\nactivation de page + tables gamma\n+ alimentation + VCOM + timing]
    K --> L[SLPOUT + attente de 100ms]
    L --> M[MADCTL - sens de balayage]
    M --> N[COLMOD - format de pixel]
    N --> O[DISPON]
```

`rm68120_reg_config` envoie environ 200 écritures de registres réparties sur plusieurs pages constructeur :

| Plage de registres | Objectif |
|---|---|
| `F000–F004` | Activation de page (déverrouillage des registres constructeur) |
| `D1xx–D6xx` | Courbes de correction gamma 6 canaux (52 points chacune, R/G/B positif et négatif) |
| `B0xx–B2xx` | Réglage de la tension AVDD |
| `B1xx` | Réglage de la tension AVEE |
| `B6xx–B9xx` | Boost AVDD / AVEE / VCL |
| `BAxx` | Tension VGLX |
| `BCxx–BDxx` | Tensions de référence gamma (VGMP / VGMN) |
| `BE01` | Niveau VCOM |
| `B700, C80x` | Contrôle Gate EQ et timing d'affichage |
| `3500` | Activation du signal TE (tearing effect) |
| `3A00` | COLMOD (format de pixel) |
| `3600` | Memory Data Access Control (MADCTL) |

### Initialisation du ST7796 i80

Le ST7796 utilise une séquence minimale, de structure identique à son homologue SPI :

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796_i80] --> B[Allouer st7796_i80_panel_t]
    B --> C[Configurer le GPIO de reset]
    C --> D[Associer l'ordre RGB à madctl_val]
    D --> E[Définir colmod_cal à partir de bits_per_pixel]
    E --> F[Relier les pointeurs de fonctions de la vtable]
    F --> G[Retourner le handle du panel]
    G --> H[panel_st7796_i80_reset]
    H --> I[Bascule GPIO 10ms par front\nou SW SWRESET + 20ms]
    I --> J[panel_st7796_i80_init]
    J --> K[SLPOUT + 100ms]
    K --> L[MADCTL]
    L --> M[COLMOD]
    M --> N[DISPON]
    N --> O[Wrapper : invert_color true]
    O --> P[Wrapper : swap_xy si paysage]
```

---

## Référence des opérations du panneau

Toutes les opérations suivent le contrat de la vtable `esp_lcd_panel_t`. Les deux pilotes implémentent l'ensemble complet :

| Opération | Fonction RM68120 | Fonction ST7796 i80 | Remarques |
|-----------|-----------------|---------------------|-------|
| Suppression | `panel_rm68120_del` | `panel_st7796_i80_del` | Libère le GPIO de reset, libère la structure |
| Reset | `panel_rm68120_reset` | `panel_st7796_i80_reset` | HW (GPIO) ou SW (SWRESET) |
| Initialisation | `panel_rm68120_init` | `panel_st7796_i80_init` | Envoie la séquence d'initialisation constructeur |
| Dessin de bitmap | `panel_rm68120_draw_bitmap` | `panel_st7796_i80_draw_bitmap` | CASET → RASET → RAMWR |
| Inversion des couleurs | `panel_rm68120_invert_color` | `panel_st7796_i80_invert_color` | INVON / INVOFF |
| Miroir | `panel_rm68120_mirror` | `panel_st7796_i80_mirror` | Bits MX / MY dans MADCTL |
| Échange XY | `panel_rm68120_swap_xy` | `panel_st7796_i80_swap_xy` | Bit MV dans MADCTL |
| Définition de l'écart | `panel_rm68120_set_gap` | `panel_st7796_i80_set_gap` | Décalage de coordonnées (x_gap, y_gap) |
| Affichage marche/arrêt | `panel_rm68120_disp_off` | `panel_st7796_i80_disp_off` | DISPON / DISPOFF |

### Dessin de bitmap — Calcul de l'adresse de la fenêtre

Les deux pilotes appliquent le décalage `x_gap`/`y_gap` avant d'envoyer l'adresse de la fenêtre :

```
effective_x_start = x_start + x_gap
effective_y_start = y_start + y_gap
effective_x_end   = x_end   + x_gap   (stored as x_end - 1 in CASET register)
effective_y_end   = y_end   + y_gap   (stored as y_end - 1 in RASET register)
transfer_bytes    = (x_end - x_start) × (y_end - y_start) × bits_per_pixel / 8
```

Le mécanisme d'écart gère les décalages entre résolution physique et logique lorsque la zone active d'un panneau ne commence pas à l'adresse 0,0 du contrôleur. Voir [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour le contexte plus large de la conception de l'orientation et de l'écart.

---

## Intégration à la carte

### `esp32s3_hmi43v3` — RM68120

```
board_init()
 ├── activity_manager_init()
 ├── init_io_expander()                    ← TCA9554/CH422G: reset/power-enable lines
 ├── disp_rm68120_configure(               ← create i80 bus + RM68120 panel
 │       &disp_rm68120_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()               ← see bsp_touch_controllers.md
 └── init_lvgl()
      ├── lv_init()
      ├── disp_rm68120_get_panel_handle()  ← retrieve handle for LVGL user_data
      ├── lv_display_create(WIDTH, HEIGHT)
      ├── heap_caps_malloc(DMA) × 1 or 2  ← DMA-capable SRAM draw buffers
      ├── lv_display_set_flush_cb(lvgl_flush_cb)
      └── esp_timer periodic (LVGL tick)
```

L'extenseur d'E/S (`init_io_expander`) de cette carte contrôle les lignes d'activation d'alimentation et de reset du RM68120. Les broches du bus de données i80 sont reliées directement à la matrice GPIO de l'ESP32-S3. Voir [bsp_io_expanders.md](bsp_io_expanders.md) pour le pilote d'extenseur d'E/S.

### `esp32s3_zx3d50ce02s_usrc_4832` — ST7796 i80

```
board_init()
 ├── activity_manager_init()
 ├── backlight_configure()                     ← PWM backlight (optional)
 │   backlight_set(0)                          ← start dark, avoid flash on boot
 ├── disp_st7796_i80_configure(                ← create i80 bus + ST7796 panel
 │       &disp_st7796_i80_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()
 └── init_lvgl()
      ├── lv_init()
      ├── disp_st7796_i80_get_panel_handle()
      └── ... (identical LVGL setup pattern)
```

---

## Diagramme de dépendances

```mermaid
graph TD
    BSP_BOARD[bsp_bsp_board_initialization] -->|appelle configure| I80[bsp_display_drivers_i80]

    I80 -->|esp_lcd_new_i80_bus\nesp_lcd_new_panel_io_i80| ESP_LCD[ESP-IDF esp_lcd]
    I80 -->|lv_display_flush_ready| LVGL[LVGL v9]
    I80 -->|esp3d_log_e / esp3d_log| LOG[esp3d_log]
    I80 -->|gpio_config / gpio_set_level| IDF_GPIO[ESP-IDF GPIO]
    I80 -->|vTaskDelay| FREERTOS[FreeRTOS]

    BSP_BOARD -->|lignes IO / reset| IO_EXP[bsp_io_expanders]
    BSP_BOARD -->|PWM du rétroéclairage| BACKLIGHT[disp_backlight]
    BSP_BOARD -->|lecture tactile| TOUCH[bsp_touch_controllers]
```

---

## Considérations sur la mémoire et le timing

### Tampons DMA

Les tampons de dessin de LVGL doivent être alloués avec `MALLOC_CAP_DMA` car le moteur DMA i80 lit directement dedans :

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
```

Sur ESP32-S3, la mémoire compatible DMA est la SRAM interne. Un mode de rendu partiel (`LV_DISPLAY_RENDER_MODE_PARTIAL`) est utilisé sur les deux cartes pour garder une taille de tampon maîtrisable compte tenu des contraintes de SRAM de l'ESP32. Le double buffering (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) peut être activé pour permettre à LVGL de dessiner dans un tampon pendant que le moteur DMA transfère l'autre.

### Contraintes des ISR

`i80_flush_ready_cb` s'exécute en **contexte d'interruption** :

```c
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // ISR-safe in LVGL v9
}
```

Le shim interne `disp_*_notify_flush_ready`, enregistré comme `on_color_trans_done` dans `esp_lcd_panel_io_i80_config_t.user_ctx`, reconvertit le pointeur de contexte en `disp_*_flush_ready_cb_t` et l'appelle. Cette fonction ne doit invoquer aucune API FreeRTOS bloquante (pas de `xQueueSend`, `vTaskDelay`, `xSemaphoreTake`, etc.).

### Échange d'octets des couleurs

Les deux cartes appliquent de manière conditionnelle un échange d'octets sur les données de pixels RGB565 avant d'appeler `esp_lcd_panel_draw_bitmap` :

```c
if (DISPLAY_SWAP_COLOR_FLAG) {
    lv_draw_sw_rgb565_swap(px_map, pixel_count);
}
```

Cela compense les différences d'endianness entre la représentation interne des couleurs de LVGL et ce que le contrôleur i80 attend. La nécessité de l'échange dépend du câblage de la carte et de la configuration du contrôleur.

---

## Récapitulatif de la comparaison des pilotes

| Aspect | RM68120 | ST7796 i80 |
|--------|---------|-----------|
| Largeur du mot de commande | 16 bits (`cmd << 8`) | 8 bits (standard) |
| Longueur de la séquence d'initialisation | ~200 écritures de registres (tables gamma + alimentation) | ~5 commandes |
| Gestion de l'orientation | Interne (champ `dir`, 8 sens de balayage, MADCTL par orientation) | `swap_xy` / `mirror` appliqués par le wrapper après l'initialisation |
| Inversion des couleurs | INVON / INVOFF explicites | Le wrapper appelle `invert_color(true)` après l'initialisation |
| Bits par pixel | 16 / 18 / 24 | 16 / 18 / 24 |
| Ordre des éléments RGB | RGB ou BGR via `madctl_val` | RGB ou BGR via `madctl_val` |
| Largeur de l'impulsion de reset | 20 ms par front | 10 ms par front |
| Utilisé sur la carte | `esp32s3_hmi43v3` | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Documentation associée

- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) — pilotes de panneaux SPI (ILI9341, ST7796 SPI)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) — pilotes de panneaux parallèles RGB (EK9716, ILI9485, ST7262)
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — séquence d'initialisation complète de la carte et drapeaux de fonctionnalités d'affichage
- [bsp_io_expanders.md](bsp_io_expanders.md) — extenseurs d'E/S TCA9554 / CH422G utilisés pour le reset/l'alimentation du panneau sur HMI43v3
- [bsp_touch_controllers.md](bsp_touch_controllers.md) — pilotes de contrôleurs tactiles associés à ces écrans
- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — architecture de haut niveau des pilotes d'affichage : SPI vs. i80 vs. RGB, résolution physique/logique, calcul de rotation
