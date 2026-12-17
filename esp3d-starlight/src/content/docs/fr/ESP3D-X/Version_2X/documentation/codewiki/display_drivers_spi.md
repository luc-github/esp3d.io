---
title: "Pilotes d'affichage — SPI (`display_drivers_spi`)"
---

# Pilotes d'affichage — SPI (`display_drivers_spi`)

## Introduction

Le module `display_drivers_spi` est la couche de pilotes de contrôleurs de panneau SPI de la couche d'abstraction matérielle (Hardware Abstraction Layer, HAL). Il fournit deux pilotes de panneau LCD personnalisés compatibles ESP-IDF — l'un pour le contrôleur **ILI9341** et l'autre pour le **ST7796S** — ainsi qu'un type de configuration de rétroéclairage partagé. Les deux pilotes implémentent l'interface standard des fonctions virtuelles `esp_lcd_panel_t`, ce qui permet à tout le code de plus haut niveau (BSP, LVGL) de piloter l'un ou l'autre contrôleur d'affichage au moyen de la même API uniforme.

**Ce dont ce module est responsable :**

- Allouer, initialiser et détenir la poignée `esp_lcd_panel_t` de chaque contrôleur SPI pris en charge
- Gérer le bus SPI et le pipeline DMA pour le transfert des pixels
- Implémenter l'orientation basée sur MADCTL (0°/90°/180°/270°) sans aucun coût CPU par image
- Fournir le crochet de rappel d'ISR `on_color_trans_done` qui libère le tampon de rendu de LVGL une fois le transfert DMA terminé
- Exposer un type `backlight_config_t` pour le contrôle du rétroéclairage par GPIO ou PWM

**Ce dont ce module n'est pas responsable :**

- Pilotes de panneaux parallèles RGB → voir [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Pilotes de panneaux parallèles Intel 8080 (i80) → voir [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- Configuration des contrôleurs tactiles → voir [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- Affectation des broches par carte et câblage du rappel de vidage LVGL → voir [`bsp_board_initialization.md`](bsp_board_initialization.md)
- Calculs d'orientation, comparaison des familles de panneaux SPI et RGB, convention de comptage des pixels de `gfx.c` → voir [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## Position du module dans le HAL

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp"]
    CURRENT["display_drivers_spi ← module actuel"]
    I80["display_drivers_i80"]
    RGB["display_drivers_rgb"]
    TOUCH["touch_controllers"]
    BOARD_INIT["bsp_board_initialization"]
    IO_EXP["io_expanders"]
    BUS["bus_drivers"]
    PHYS["physical_inputs"]

    HAL --> BSP
    HAL --> CURRENT
    HAL --> I80
    HAL --> RGB
    HAL --> TOUCH
    HAL --> BOARD_INIT
    HAL --> IO_EXP
    HAL --> BUS
    HAL --> PHYS

    BOARD_INIT -->|"appelle configure / get_panel_handle\nraccorde lvgl_flush_cb"| CURRENT
    CURRENT -->|"peut partager le bus SPI avec"| TOUCH
```

---

## Carte des fichiers

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h    spi_ili9341_config_t, spi_ili9341_orientation_t
│   └── disp_ili9341_spi.c       ILI9341 panel driver + ili9341_spi_configure() entry point
├── disp_st7796/
│   ├── disp_st7796_config.h     spi_st7796_config_t, spi_st7796_orientation_t (modern API)
│   ├── st7796.h                 esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                 ST7796S panel driver + esp_lcd_new_panel_st7796()
└── disp_backlight/
    └── disp_backlight_config.h  backlight_config_t (GPIO or LEDC PWM)
```

---

## Architecture des composants

```mermaid
graph LR
    subgraph display_drivers_spi["display_drivers_spi"]
        subgraph ILI["ILI9341 (disp_ili9341/)"]
            ILI_CFG["spi_ili9341_config_t\n(disp_ili9341_config.h)"]
            ILI_CMD["ili9341_init_cmd_t\n(table de commandes d'init)"]
            ILI_PANEL["ili9341_panel_t\n(état interne)"]
            ILI_CONF["ili9341_spi_configure()\n(point d'entrée public)"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n(état interne)"]
            ST_NEW["esp_lcd_new_panel_st7796()\n(point d'entrée public)"]
        end

        BL_CFG["backlight_config_t\n(disp_backlight_config.h)"]
    end

    ILI_CFG --> ILI_CONF
    ILI_CMD --> ILI_CONF
    ILI_CONF --> ILI_PANEL
    ILI_CONF --> ILI_GET

    ST_CFG1 --> ST_NEW
    ST_CFG2 --> ST_NEW
    ST_NEW --> ST_PANEL
```

`ili9341_panel_t` et `lcd_panel_t` (la structure interne du ST7796) sont toutes deux des allocations privées sur le tas qui étendent `esp_lcd_panel_t` comme premier membre, ce qui les rend sûres à convertir via `__containerof`. Toutes les opérations du panneau sont acheminées par la vtable `esp_lcd_panel_t` et jamais appelées directement.

---

## Contrôleurs pris en charge et correspondance avec les cartes

| Contrôleur | Résolution typique | Cartes |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

Notes importantes sur les cartes :

- **`pibot_pendant_v1_0`** — La cible boîtier de commande principale. ILI9341 en orientation portrait. Possède également un pilote ILI9341 autonome dans `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` pour l'application d'usine (indépendant de ce module).
- **`esp32_2432s028r`** — L'ILI9341 partage le bus SPI avec le contrôleur tactile XPT2046 (`spi_bus.is_master = false`).
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S avec une particularité MADCTL (`0x88`) qui contourne l'énumération d'orientation. Documenté dans [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).
- **`esp32s3_bzm_tft35_gt911`** — ST7796S avec tactile GT911 (I²C) ; orientation pas encore vérifiée matériellement.

---

## Flux d'initialisation

### ILI9341 — Pattern de configuration en un seul appel

`ili9341_spi_configure()` gère l'ensemble du cycle de vie : bus SPI, IO du panneau, création du panneau, réinitialisation, initialisation, orientation et rétroéclairage.

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - GPIO du rétroéclairage\nd'abord éteint"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- oui --> BUS["spi_bus_initialize()"]
    IS_MASTER -- non --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\nalloue ili9341_panel_t\nraccorde la vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\nimpulsion GPIO matérielle ou SWRESET logiciel"]
    RESET --> INIT["esp_lcd_panel_init()\nalimentation/synchronisation/table gamma\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\nselon l'énumération d'orientation"]
    ORIENT --> INV{invert_colors?}
    INV -- oui --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- non --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - rétroéclairage allumé"]
    BL_ON --> DONE["return ESP_OK\npanel_handle stocké en statique"]
```

Après cet appel, le BSP récupère la poignée du panneau avec `ili9341_spi_get_panel_handle()` et la transmet à `init_lvgl()`.

### ST7796S — Pattern avec bus géré par l'appelant + création par fabrique

Le BSP doit initialiser le bus SPI et créer la poignée d'IO du panneau avant d'appeler `esp_lcd_new_panel_st7796()`, qui exécute ensuite de manière atomique la réinitialisation, l'initialisation et l'orientation.

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\nvtable câblée"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nCmd2 gamma étendue → DISPON"]
    INIT --> SWAP{landscape ou\nlandscape_invert ?}
    SWAP -- oui --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- non --> MIR
    SXY --> MIR{portrait_invert ou\nlandscape_invert ?}
    MIR -- oui --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- non --> RET
    MIRXY --> RET["return ESP_OK\ngéré via *disp_panel"]
```

---

## Référence de l'orientation MADCTL

Les deux pilotes utilisent le registre MADCTL (0x36) pour définir l'orientation au moyen de trois bits :

| Bit | Masque | Signification |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | Échange ligne/colonne (transposition des axes) |
| MX | `LCD_CMD_MX_BIT` | Miroir X (direction de l'adresse de colonne) |
| MY | `LCD_CMD_MY_BIT` | Miroir Y (direction de l'adresse de ligne) |

**Table d'orientation de l'ILI9341** (appliquée par `ili9341_spi_configure()`) :

| Énumération | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**Table d'orientation du ST7796** (appliquée à l'intérieur de `esp_lcd_new_panel_st7796()`) :

| Énumération | swap_xy | mirror (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ `swap_xy` sans aucun miroir constitue une **réflexion**, et non une rotation — le cas `landscape` du ST7796 peut nécessiter une substitution MADCTL propre à la carte. Voir [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) pour la démonstration et les valeurs de contournement par carte.

---

## Pipeline de vidage LVGL

Les contrôleurs de panneau SPI possèdent leur propre GRAM, de sorte que le MCU n'a besoin que d'envoyer par DMA les rectangles de pixels modifiés. Le panneau lit ensuite de manière autonome son GRAM vers la vitre, indépendamment de l'activité SPI.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Cœur 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant DRV as panel_*_draw_bitmap()
    participant DMA as SPI DMA
    participant ISR as on_color_trans_done (ISR)
    participant NOTIFY as notify_lvgl_flush_ready (BSP)

    LVGL->>BSP: flush_cb(drv, area, color_map)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(panel, x0,y0,x1,y1, data)
    DRV->>DMA: CASET (0x2A) + RASET (0x2B) + RAMWR (0x2C) + données de pixels
    Note over DMA: Transfert DMA asynchrone en cours
    DMA->>ISR: Interruption de fin de transaction
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: Tampon de rendu libéré - la trame suivante peut commencer
```

**Modèles de signalisation du vidage sur les cartes SPI :**

| Modèle | Cartes | Mécanisme |
|---|---|---|
| **Asynchrone (préféré)** | Toutes les cartes SPI de ce dépôt | Rappel `on_color_trans_done` dans la configuration d'IO du panneau → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **Synchrone** | Cartes anciennes / simples | `lv_disp_flush_ready()` appelé directement à la fin de `lvgl_flush_cb()`, en blocage jusqu'à la fin du transfert SPI |

> Le modèle asynchrone permet à LVGL de préparer le tampon de rendu suivant pendant que le DMA vide le tampon actuel — essentiel pour maintenir des 30+ FPS fluides avec une horloge SPI contrainte.

**⚠️ Contrainte de thread LVGL :** `lv_disp_flush_ready()` ne doit être appelé que depuis la tâche LVGL (Core 1) ou via un encapsuleur sûr pour ISR. Ne l'appelez jamais directement depuis une ISR SPI sans l'indirection `notify_lvgl_flush_ready()`.

---

## Configuration du rétroéclairage

`backlight_config_t` (provenant de `disp_backlight_config.h`) est le type partagé de contrôle du rétroéclairage utilisé par toutes les cartes SPI. Il prend en charge à la fois le GPIO simple et la variation d'intensité PWM via LEDC.

| Champ | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ utilisé | ✓ utilisé |
| `output_invert` | ✓ utilisé | ✓ utilisé |
| `timer_idx`, `channel_idx` | ignoré | ✓ utilisé |
| `duty`, `freq_hz`, `resolution_bits` | ignoré | ✓ utilisé |

Le pilote ILI9341 gère son propre rétroéclairage en interne (simple `gpio_set_level()`) à l'aide de la sous-structure `backlight` de `spi_ili9341_config_t`. `backlight_config_t` est disponible pour les BSP qui gèrent le rétroéclairage indépendamment du pilote de panneau.

---

## Récapitulatif des opérations du panneau

Les deux pilotes implémentent la vtable `esp_lcd_panel_t` identique :

| Opération | Fonction ILI9341 | Fonction ST7796 | Commande(s) SPI |
|---|---|---|---|
| Suppression | `panel_ili9341_del` | `lcd_panel_del` | — (libéré uniquement) |
| Réinitialisation | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01` (SW) |
| Initialisation | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| Dessin de bitmap | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| Miroir | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| Inversion XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| Inversion des couleurs | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| Réglage de l'écart | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | — (stocké, utilisé dans le dessin) |
| Affichage marche/arrêt | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## Référence détaillée des composants

Pour la documentation par fonction, la description des champs de configuration, le détail du tableau des commandes d'initialisation et les signatures de l'API publique, voir :

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — référence complète des composants pour les trois pilotes de ce module

---

## Documentation associée

| Document | Contenu |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Comparaison des familles de panneaux SPI et RGB ; calculs d'orientation/rotation ; coût PCLK de `swap_xy` ; convention de comptage des pixels de `gfx.c` ; `ESP3D_DYNAMIC_ROTATION_FEATURE` ; tableau de référence complet des cartes |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Référence des composants par pilote : structures de configuration, structures de panneau, tableaux d'opérations, diagrammes de flux d'initialisation, API publique |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Pilotes de bus parallèle I80 (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Pilotes parallèles RGB (EK9716, ILI9485, ST7262) |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | `board_init.c` par carte — appelle ces pilotes et relie `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | Initialisation BSP spécifique à l'affichage : callbacks de vidage, événements vsync, signalisation de vidage prêt |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Contrôleurs tactiles — l'orientation doit être calibrée indépendamment de l'affichage |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Étapes de portage pour les nouvelles cartes SPI |
