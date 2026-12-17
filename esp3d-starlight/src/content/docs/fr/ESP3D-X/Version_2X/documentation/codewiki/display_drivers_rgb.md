---
title: "Pilotes d'affichages parallèles RGB — Documentation technique"
---

# Pilotes d'affichages parallèles RGB — Documentation technique

> **Module :** `bsp_display_drivers_rgb`
> **Chemin source :** `hardware/drivers_video_rgb/`
> **Composants :** `disp_ek9716_config_t`, `disp_ili9485_config_t`, `disp_st7262_config_t`
> **Objectif :** Couche de configuration pour les trois contrôleurs de panneaux parallèles RGB (DPI) pris en charge par le firmware. Chaque pilote expose une structure de configuration typée et une énumération d'orientation qui abstraient les appels bruts `esp_lcd_rgb_panel_config_t` + `swap_xy`/`mirror` d'ESP-IDF derrière une API destinée aux cartes.

---

## Table des matières

1. [Introduction](#introduction)
2. [Aperçu de l'architecture](#aperçu-de-larchitecture)
3. [Inventaire des pilotes](#inventaire-des-pilotes)
4. [Structures de configuration](#structures-de-configuration)
   - [Champs communs](#champs-communs)
   - [disp_st7262_config_t](#disp_st7262_config_t)
   - [disp_ek9716_config_t](#disp_ek9716_config_t)
   - [disp_ili9485_config_t](#disp_ili9485_config_t)
5. [Énumérations d'orientation](#énumérations-dorientation)
   - [ST7262 et EK9716 (portrait natif)](#st7262-et-ek9716-portrait-natif)
   - [ILI9485 (paysage natif — la correspondance d'orientation diffère)](#ili9485-paysage-natif--la-correspondance-dorientation-diffère)
6. [Pilotes parallèles RGB vs. SPI/I80](#pilotes-parallèles-rgb-vs-spii80)
7. [Résolution physique vs. logique](#résolution-physique-et-résolution-logique)
8. [Synchronisation VSync et chemin de flush LVGL](#synchronisation-vsync-et-chemin-de-flush-lvgl)
9. [Contrainte de bus partagé de la carte SD](#contrainte-de-bus-partagé-avec-la-carte-sd)
10. [Matrice de compatibilité des cartes](#matrice-de-compatibilité-des-cartes)
11. [Intégration avec la couche BSP](#intégration-avec-la-couche-bsp)
12. [Diagramme de flux de données](#diagramme-du-flux-de-données)
13. [Diagramme d'interaction des composants](#diagramme-dinteraction-des-composants)
14. [Contraintes et pièges principaux](#contraintes-et-pièges-importants)
15. [Documentation associée](#documentation-associée)

---

## Introduction

Le module `display_drivers_rgb` fournit la couche de configuration matérielle pour les affichages pilotés via l'interface **parallèle RGB (DPI)**. Contrairement aux contrôleurs de panneaux SPI ou Intel 8080 (i80) — qui possèdent leur propre RAM de frame-buffer intégrée (GRAM) et acceptent les données de pixels sur un bus de données série ou 8/16 bits — les panneaux parallèles RGB **n'ont aucun frame buffer intégré**. La PSRAM de l'ESP32-S3 sert de framebuffer ; un moteur GDMA la transmet en continu à la dalle, en synchronisation avec les signaux matériels HSYNC/VSYNC/DE/PCLK.

Cette différence structurelle rend le module de pilote RGB nettement plus simple au niveau de l'API C (il s'agit uniquement d'une *configuration*, pas d'un pilote de commandes de panneau), tout en exigeant une intégration système plus soigneuse : l'allocation de la PSRAM, la synchronisation par sémaphores VSync dans le BSP et la répartition du budget de fréquence PCLK sont tous des points de correctness critiques qui n'existent pas pour les panneaux SPI.

Les trois pilotes de ce module partagent une structure identique :

```
esp_lcd_rgb_panel_config_t  ←  physical timing/wiring (fixed by glass)
orientation enum             ←  logical orientation for the mounted board
hor_res / ver_res            ←  logical (LVGL-facing) resolution
```

Pour le calcul d'orientation, l'état de validation et les implications au niveau de la couche UI de ces choix, voir [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md), qui constitue la référence inter-familles faisant foi.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Couche applicative (Core 1)"
        LVGL["LVGL\n(lv_display_t)"]
    end

    subgraph "Couche BSP - board_init.c par carte"
        FLUSH["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()\n(ISR)"]
        SEM["Sémaphores VSync\nsem_gui_ready\nsem_vsync_end"]
        INIT["init_lvgl()\ninit_display_panel()"]
    end

    subgraph "Pilote RGB ESP-IDF"
        RGB["esp_lcd_rgb_panel\nesp_lcd_panel_draw_bitmap()"]
        GDMA["Moteur GDMA\n(flux continu)"]
    end

    subgraph "Module display_drivers_rgb"
        ST7262["disp_st7262_config_t\nhardware/drivers_video_rgb/disp_st7262/"]
        EK9716["disp_ek9716_config_t\nhardware/drivers_video_rgb/disp_ek9716/"]
        ILI9485["disp_ili9485_config_t\nhardware/drivers_video_rgb/disp_ili9485/"]
    end

    subgraph "Matériel"
        PSRAM["ESP32-S3 PSRAM\n(framebuffer)"]
        GLASS["Vitre du panneau RGB\n(HSYNC/VSYNC/DE/PCLK\n+ 16 lignes de données)"]
    end

    LVGL -->|"demande de vidange"| FLUSH
    FLUSH -->|"sem_give(gui_ready)\nsem_take(vsync_end)"| SEM
    VSYNC -->|"échange de sémaphores ISR"| SEM
    FLUSH -->|"draw_bitmap()"| RGB
    RGB -->|"transformation de pixels\n(swap_xy/miroir)"| PSRAM
    GDMA -->|"flux DMA continu"| GLASS
    PSRAM --> GDMA
    RGB --> GDMA

    INIT -->|"enregistre on_vsync"| RGB
    ST7262 -->|"panel_config transmis à\nesp_lcd_new_rgb_panel()"| RGB
    EK9716 -->|"panel_config transmis à\nesp_lcd_new_rgb_panel()"| RGB
    ILI9485 -->|"panel_config transmis à\nesp_lcd_new_rgb_panel()"| RGB

    style ST7262 fill:#2d6a9f,color:#fff
    style EK9716 fill:#2d6a9f,color:#fff
    style ILI9485 fill:#2d6a9f,color:#fff
```

---

## Inventaire des pilotes

| Pilote | En-tête de configuration | Énumération d'orientation | Carte / taille de panneau typique |
|---|---|---|---|
| **ST7262** | `disp_st7262/disp_st7262_config.h` | `disp_st7262_orientation_t` | esp32s3_8048s043c, esp32s3_8048s050c (800×480) |
| **EK9716** | `disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_orientation_t` | esp32s3_8048s070c, esp32s3_8048_touch_lcd_7 (800×480 / 1024×600) |
| **ILI9485** | `disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_orientation_t` | esp32s3_4827s043c (480×272 natif, monté à 90°) |

Les trois pilotes délèguent entièrement l'initialisation du panneau au composant `esp_lcd_rgb_panel` d'ESP-IDF (`esp_lcd_new_rgb_panel()`). La structure de configuration est la seule sortie de ce module — elle alimente le `board_init.c` de la couche BSP, qui appelle l'API ESP-IDF.

---

## Structures de configuration

### Champs communs

Chaque structure de configuration RGB contient les mêmes champs :

| Champ | Type | Description |
|---|---|---|
| `panel_config` | `esp_lcd_rgb_panel_config_t` | Configuration du panneau RGB d'ESP-IDF : gestionnaire PSRAM, réglages GDMA, fréquence PCLK, polarité HSYNC/VSYNC/DE, temporisations de front/back porch, affectation des 16 broches de données parallèles, et `h_res`/`v_res` **physiques** (nombre de pixels de la dalle — fixé par le câblage, jamais virtuel). |
| `orientation` | `disp_<panel>_orientation_t` | Orientation logique pour la carte montée. Correspond directement à une séquence d'appels `esp_lcd_panel_swap_xy()` + `esp_lcd_panel_mirror()` à l'initialisation. |
| `hor_res` | `uint16_t` | Résolution horizontale **logique** en pixels, du point de vue de LVGL. Égale à `DISPLAY_WIDTH_PX`. Peut différer de `panel_config.timings.h_res` lorsque la carte est tournée de 90°/270°. |
| `ver_res` | `uint16_t` | Résolution verticale **logique** en pixels, du point de vue de LVGL. Égale à `DISPLAY_HEIGHT_PX`. Peut différer de `panel_config.timings.v_res` lorsque la carte est tournée de 90°/270°. |

> **Important :** `panel_config.timings.h_res` et `v_res` doivent **toujours** être égaux à la taille de la matrice de pixels physique de la dalle. Ils sont fixés par le câblage matériel et ne peuvent pas être virtualisés. Les champs logiques `hor_res`/`ver_res` portent la forme corrigée selon l'orientation de la carte, sur laquelle LVGL travaille.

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

Le ST7262 est un contrôleur RGB 800×480 nativement en paysage. Son énumération d'orientation utilise une correspondance directe 0°/90°/180°/270° (voir [Énumérations d'orientation](#énumérations-dorientation) ci-dessous).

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

L'EK9716 est un autre contrôleur RGB nativement en paysage. Son énumération d'orientation suit la même correspondance 0°/90°/180°/270° que le ST7262.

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

L'ILI9485 utilisé dans cette base de code est câblé en **mode parallèle RGB565** (et non en mode interface de commandes SPI). L'orientation native de sa dalle est le **paysage** (480×272), mais la carte de référence (`esp32s3_4827s043c`) le monte dans un boîtier tourné de 90°. Par conséquent, ses valeurs d'énumération d'orientation ont une sémantique `swap_xy`/`mirror` différente de celle des deux autres pilotes — voir la section ci-dessous.

---

## Énumérations d'orientation

### ST7262 et EK9716 (portrait natif)

Les énumérations d'orientation du ST7262 et de l'EK9716 suivent la même correspondance directe :

| Valeur d'énumération | Rotation en degrés | `swap_xy` | `mirror_x` | `mirror_y` | Déterminant |
|---|---|---|---|---|---|
| `PORTRAIT` | 0° | — | — | — | +1 ✅ |
| `LANDSCAPE` | 90° | ✓ | ✓ | — | +1 ✅ |
| `PORTRAIT_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ |
| `LANDSCAPE_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ |

> **Note :** La variante `PORTRAIT` correspond à 0° avec l'orientation native de la dalle de ces panneaux.

---

### ILI9485 (paysage natif — la correspondance d'orientation diffère)

La dalle native de l'ILI9485 est en **paysage** (480×272). La carte `esp32s3_4827s043c` la monte tournée de 90° à l'intérieur du boîtier de commande, de sorte que sa valeur d'énumération `PORTRAIT` ne signifie **pas** 0° — elle signifie une présentation tournée de 90°. La correspondance a été corrigée en 2026-08 pour résoudre un bug de réflexion (voir [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)) :

| Valeur d'énumération | Orientation logique | `swap_xy` | `mirror_x` | `mirror_y` | Déterminant | Commentaire |
|---|---|---|---|---|---|---|
| `LANDSCAPE` | 0° (natif) | — | — | — | +1 ✅ | Aucune transformation |
| `LANDSCAPE_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ | Réflexion ponctuelle |
| `PORTRAIT` | 90° | ✓ | ✓ | — | +1 ✅ | swap + miroir X |
| `PORTRAIT_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ | swap + miroir Y |

> ⚠️ **Règle critique :** `swap_xy` seul a un déterminant de matrice de transformation de −1 (une réflexion, et non une rotation — le texte s'affiche en miroir/à l'envers sur le matériel). `swap_xy` exige toujours exactement **un** axe miroir associé pour produire une rotation véritable (déterminant +1). Il s'agissait d'un bug matériel confirmé dans une révision antérieure. Voir [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) pour la démonstration complète.

---

## Pilotes parallèles RGB vs. SPI/I80

```mermaid
graph LR
    subgraph "Contrôleurs de panneaux SPI / I80"
        S1["ILI9341, ST7796\nILI9488"]
        S2["GRAM intégré\n(tampon d'image dans la\npuce du contrôleur)"]
        S3["Registre MADCTL 0x36\nremappage matériel\ncoût CPU nul"]
        S4["esp_lcd_panel_io_spi\nou esp_lcd_panel_io_i80"]
        S1 --> S2
        S2 --> S3
        S1 --> S4
    end

subgraph "Panneaux RGB parallèles - ce module"
        R1["ILI9485, ST7262\nEK9716"]
        R2["Pas de GRAM - ESP32-S3\nla PSRAM sert de framebuffer"]
        R3["swap_xy + miroir\ntransformation des pixels\ncôté CPU\nCoût réel : PCLK réduit\nsi du tearing apparaît"]
        R4["esp_lcd_rgb_panel\n+ flux continu GDMA"]
        R1 --> R2
        R2 --> R3
        R1 --> R4
    end

    subgraph "I80 parallèle - module séparé"
        I1["RM68120, ST7796-i80"]
        I2["GRAM intégré + bus de\ndonnées 8/16 bits (pas DPI)"]
        I3["notify_flush_ready()\nou i80_flush_ready_cb()"]
        I1 --> I2
        I2 --> I3
    end
```

Pour les détails du pilote SPI, voir [display_drivers_spi.md](display_drivers_spi.md). Pour les détails du pilote I80, voir [display_drivers_i80.md](display_drivers_i80.md).

| Caractéristique | SPI (MADCTL) | Parallèle RGB (ce module) | Parallèle I80 |
|---|---|---|---|
| Emplacement du framebuffer | GRAM du contrôleur | PSRAM ESP32 | GRAM du contrôleur |
| Coût de l'orientation | Gratuit (écriture registre) | Transformation de pixels par le CPU (coût réel) | Gratuit (écriture registre) |
| VSync requis | Non | **Oui** (paire de sémaphores) | Non — callback `notify_flush_ready` |
| Style de callback de flush | `notify_lvgl_flush_ready()` | Verrou de sémaphore VSync | `i80_flush_ready_cb()` |
| PCLK / horloge de pixels | N/A (horloge SPI) | Critique — à réduire en cas de tearing | N/A (strobe WR i80) |
| PSRAM requise | Non | **Oui** (buffers de dessin) | Non |

---

## Résolution physique et résolution logique

Comme les panneaux parallèles RGB ne peuvent pas remapper leur résolution de balayage physique, **deux paires de résolutions distinctes** existent pour toute carte avec un montage tourné :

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
    subgraph "Carte avec montage tourné - par ex. esp32s3_4827s043c"
        P["Matrice physique de la dalle\n480 colonnes x 272 lignes\npanel_config.timings.h_res = 480\npanel_config.timings.v_res = 272"]
        T["swap_xy + mirror_y\nDISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED\nfait le lien entre physique et logique"]
        L["Canvas LVGL logique\n272 de large x 480 de haut\nhor_res = 272  ver_res = 480\nDISPLAY_WIDTH_PX = 272\nDISPLAY_HEIGHT_PX = 480"]
        P -->|"balayage physique"| T
        T -->|"canvas logique"| L
    end

    subgraph "Carte avec orientation native - par ex. esp32s3_8048s043c"
        P2["Dalle physique\n800 x 480\ntimings.h_res = 800\ntimings.v_res = 480"]
        L2["Canvas logique\n800 x 480\nhor_res = 800  ver_res = 480\naucune transformation nécessaire"]
        P2 -->|"identité"| L2
    end
```

> **Définissez les deux paires de macros pour chaque carte RGB**, même si les résolutions physique et logique sont identiques. Cela rend les cartes à montage tourné auto-documentées et évite une divergence silencieuse si l'orientation est modifiée ultérieurement.

L'application Factory utilise la même convention sous des noms de macros différents :
- `SCREEN_WIDTH` / `SCREEN_HEIGHT` — logique
- `TFT_PANEL_PHYSICAL_WIDTH` / `TFT_PANEL_PHYSICAL_HEIGHT` — physique

---

## Synchronisation VSync et chemin de flush LVGL

Les panneaux parallèles RGB exigent une synchronisation VSync explicite pour empêcher le tearing de l'écran. Comme le moteur GDMA transmet le framebuffer au verre en continu, écrire des pixels à un moment arbitraire produira des artefacts de trame partielle. La couche BSP met en œuvre un protocole à deux sémaphores :

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Cœur 1)
    participant FLUSH as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]
    participant EDMA as esp_lcd_panel_draw_bitmap()

    LVGL->>FLUSH: demande de vidage (zone modifiée)
    Note over FLUSH: facultatif : lv_draw_sw_rgb565_swap()<br/>(si DISPLAY_SWAP_COLOR_FLAG)
    FLUSH->>ISR: sem_give(sem_gui_ready)
    ISR-->>FLUSH: sem_give(sem_vsync_end) à la prochaine impulsion VSync
    FLUSH->>FLUSH: sem_take(sem_vsync_end, portMAX_DELAY)
    FLUSH->>EDMA: esp_lcd_panel_draw_bitmap(x1,y1,x2+1,y2+1,px_map)
    Note over EDMA: transformation de pixels (swap_xy/miroir)<br/>écrite dans le framebuffer PSRAM
    FLUSH->>LVGL: lv_display_flush_ready()
```

**Points clés:**
- `sem_gui_ready` et `sem_vsync_end` sont des sémaphores binaires FreeRTOS créés dans `init_lvgl()`.
- L'ISR VSync (`disp_on_vsync_event`) est enregistré via `esp_lcd_rgb_panel_register_event_callbacks()`.
- Le callback de flush **bloque** sur `sem_vsync_end` — il ne doit jamais être appelé depuis un contexte ISR ni depuis une tâche de haute priorité qui ne peut pas se permettre de bloquer.
- Les buffers de dessin LVGL sont alloués depuis la PSRAM (`MALLOC_CAP_SPIRAM`) car la SRAM interne est insuffisante pour les tailles de buffer des panneaux RGB.
- Le drapeau optionnel `DISPLAY_SWAP_COLOR_FLAG` permute les octets du buffer de pixels **avant** l'attente du VSync — jamais en place si le buffer est réutilisé sur plusieurs appels de flush (voir [Contraintes principales](#contraintes-et-pièges-importants)).

---

## Contrainte de bus partagé avec la carte SD

Plusieurs cartes RGB partagent des broches GPIO entre le bus de données parallèle RGB et le bus SPI/SDIO de la carte SD. La couche BSP des cartes concernées expose :

```c
esp_err_t bsp_accessFs(void);   // Pause RGB panel DMA, reconfigure shared pins for SD
esp_err_t bsp_releaseFs(void);  // Restore shared pins to RGB panel, resume DMA
```

Ces gardes apparaissent dans `board_init.c` pour : `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` et `esp32s3_8048_touch_lcd_7`.

```mermaid
sequenceDiagram
    participant APP as Application
    participant BSP as BSP board_init.c
    participant SD as Pilote de carte SD
    participant RGB as Panneau RGB DMA

    APP->>BSP: bsp_accessFs()
    BSP->>RGB: Pause / suspension DMA
    BSP->>SD: Reconfiguration des broches GPIO partagées pour la SD
    APP->>SD: Opérations de lecture/écriture SD
    APP->>BSP: bsp_releaseFs()
    BSP->>SD: Libération des broches GPIO partagées
    BSP->>RGB: Reprise DMA, restauration de la config des broches RGB
```

> **Toutes les cartes RGB n'ont pas cette contrainte.** `esp32s3_4827s043c` n'expose pas `bsp_accessFs`/`bsp_releaseFs` car sa carte SD utilise des broches dédiées. Vérifiez le `board_init.c` de la carte concernée avant d'accéder au système de fichiers sur une carte RGB.

Voir [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) pour le protocole complet de partage de la carte SD.

---

## Matrice de compatibilité des cartes

| Carte | Structure de configuration du pilote | Résolution physique | Résolution logique | Orientation par défaut | `bsp_accessFs` ? |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | `disp_ili9485_config_t` | 480×272 | 272×480 (portrait) | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` | Non |
| `esp32s3_8048s043c` | `disp_st7262_config_t` | 800×480 | 800×480 (paysage) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Oui** |
| `esp32s3_8048s050c` | `disp_st7262_config_t` | 800×480 | 800×480 (paysage) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Oui** |
| `esp32s3_8048s070c` | `disp_ek9716_config_t` | 800×480 | 800×480 (paysage) | À définir — pas encore porté | **Oui** |
| `esp32s3_8048_touch_lcd_7` | `disp_ek9716_config_t` | 1024×600 | 1024×600 (paysage) | À définir — pas encore porté | **Oui** |

> Entrées **« pas encore porté »** : l'orientation, la fréquence PCLK et le calibrage du tactile doivent être confirmés matériellement sur chaque carte avant d'être marqués comme terminés. Ne supposez pas que les valeurs se transfèrent depuis une carte sœur — voir [display_drivers.md §Common pitfalls](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#common-pitfalls).

---

## Intégration avec la couche BSP

Les structures de configuration RGB sont utilisées exclusivement par le `board_init.c` de chaque carte, à l'intérieur du composant BSP. La chaîne d'appels typique au démarrage :

```mermaid
flowchart TD
    A["board_init()"] --> B["init_display_panel()"]
    B --> C["Remplir disp_panel_config_t\naffectations des broches, temporisations, orientation"]
    C --> D["esp_lcd_new_rgb_panel\npanel_config, disp_panel"]
    D --> E["esp_lcd_panel_reset()"]
    E --> F["esp_lcd_panel_init()"]
    F --> G{"orientation != 0 degré ?"}
    G -->|Oui| H["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()"]
    G -->|Non| I["ignorer les appels de transformation"]
    H --> J["init_lvgl()"]
    I --> J
    J --> K["Créer sem_gui_ready\nsem_vsync_end"]
    K --> L["esp_lcd_rgb_panel_register_event_callbacks\non_vsync = disp_on_vsync_event"]
    L --> M["lv_display_create\nhor_res, ver_res"]
    M --> N["Allouer le(s) tampon(s) de dessin PSRAM\nMALLOC_CAP_SPIRAM"]
    N --> O["lv_display_set_flush_cb\nlvgl_flush_cb"]
    O --> P["Démarrer la minuterie de tick LVGL"]
```

Le champ `orientation` de la structure de configuration pilote la séquence d'appels `swap_xy`/`mirror` — il constitue la **source unique faisant autorité** pour l'orientation physique de l'affichage. Les champs `hor_res`/`ver_res` sont transmis directement à `lv_display_create()` comme taille logique du canevas LVGL.

Sur les cartes qui lient `DEFAULT_ORIENTATION` depuis CMake (par ex. `esp32s3_4827s043c`), le champ `orientation` est dérivé de la macro CMake `ESP3D_ORIENTATION_*` — l'orientation physique du pilote et la sélection d'orientation de la couche UI partagent la même source de vérité. Voir [display_drivers.md §UI-layer orientation](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation) pour la conception complète de l'unification.

---

## Diagramme du flux de données

```mermaid
flowchart LR
    subgraph "Cœur LVGL 1"
        LV1["lv_timer_handler()"]
        LV2["Rendu des régions modifiées\ndans le tampon de dessin\nPSRAM"]
        LV3["lvgl_flush_cb()\napelé par région modifiée"]
    end

    subgraph "Chemin de flush BSP"
        F1["Inversion d'octets RGB565\nfacultative\nDISPLAY_SWAP_COLOR_FLAG"]
        F2["sem_give(sem_gui_ready)"]
        F3["sem_take(sem_vsync_end)\nbloque jusqu'à l'ISR VSync"]
        F4["esp_lcd_panel_draw_bitmap()\ntransformation des pixels vers\nle framebuffer PSRAM"]
        F5["lv_display_flush_ready()"]
    end

    subgraph "Chemin matériel"
        H1["VSync ISR\ndisp_on_vsync_event()"]
        H2["GDMA : flux du framebuffer\nPSRAM vers la dalle"]
        H3["Dalle de panneau RGB\nbalayage raster continu"]
    end

    LV1 --> LV2 --> LV3
    LV3 --> F1 --> F2 --> F3
    H1 -->|"sem_give(sem_vsync_end)"| F3
    F3 --> F4 --> F5 --> LV1
    F4 -->|"écriture dans le framebuffer PSRAM"| H2
    H2 --> H3
    H3 -->|"impulsion VSYNC"| H1
```

---

## Diagramme d'interaction des composants

```mermaid
graph TD
    subgraph "module display_drivers_rgb"
        C1["disp_st7262_config.h\ndisp_st7262_config_t\ndisp_st7262_orientation_t"]
        C2["disp_ek9716_config.h\ndisp_ek9716_config_t\ndisp_ek9716_orientation_t"]
        C3["disp_ili9485_config.h\ndisp_ili9485_config_t\ndisp_ili9485_orientation_t"]
    end

    subgraph "Couche BSP - board_init.c par carte"
        B1["esp32s3_8048s043c\nboard_init.c"]
        B2["esp32s3_8048s050c\nboard_init.c"]
        B3["esp32s3_8048s070c\nboard_init.c"]
        B4["esp32s3_8048_touch_lcd_7\nboard_init.c"]
        B5["esp32s3_4827s043c\nboard_init.c"]
    end

    subgraph "Application Factory - par carte"
        FA1["esp32s3_8048s043c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
        FA2["esp32s3_8048s050c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
    end

    subgraph "ESP-IDF"
        E1["esp_lcd_panel_rgb.h\nesp_lcd_rgb_panel_config_t\nesp_lcd_new_rgb_panel()"]
    end

    subgraph "Contrôleurs tactiles - module voisin"
        T1["touch_gt911 GT911\nI2C - grands panneaux RGB"]
        T2["touch_ft5x06 / ft6336u\nalternatives I2C"]
    end

C1 -->|"consommé par"| B1
    C1 -->|"consommé par"| B2
    C2 -->|"consommé par"| B3
    C2 -->|"consommé par"| B4
    C3 -->|"consommé par"| B5
    C1 -->|"intègre"| E1
    C2 -->|"intègre"| E1
    C3 -->|"intègre"| E1

    B1 --> T1
    B2 --> T1
    B3 --> T1
    B4 --> T1
    B5 --> T2

    FA1 -->|"pilote autonome\naucune structure de configuration utilisée"| E1
    FA2 -->|"pilote autonome\naucune structure de configuration utilisée"| E1

    style C1 fill:#2d6a9f,color:#fff
    style C2 fill:#2d6a9f,color:#fff
    style C3 fill:#2d6a9f,color:#fff
```

> **Note sur l'application Factory :** L'application Factory (`boards/*/Factory/main/st7262.c`) implémente sa propre version minimale de `st7262_init()` / `st7262_flush()` sans utiliser la structure `disp_st7262_config_t`. Elle appelle `esp_lcd_new_rgb_panel()` directement avec des valeurs de configuration codées en dur. Les deux chemins de code sont **indépendants** — les modifications de la structure de configuration du pilote BSP ne se propagent pas automatiquement à l'application Factory.

---

## Contraintes et pièges importants

### Fréquence PCLK et coût CPU de `swap_xy`

Le `esp_lcd_rgb_panel` d'ESP-IDF implémente `swap_xy` sous forme de calcul d'index par pixel (`rgb_lcd_rotation_sw.h`) au lieu du simple `memcpy` utilisé pour les dalles non pivotées. Cela augmente de façon mesurable la charge CPU à chaque appel de `draw_bitmap()`.

> **Si une carte RGB pivotée présente un tearing ou une dérive de l'image qu'une carte non pivotée de la même famille ne présente pas :** réduisez d'abord `DISPLAY_PCLK_FREQ_HZ` (par exemple, 14 MHz → 8 MHz a été nécessaire pour `esp32s3_4827s043c`). Ne supposez pas qu'il s'agit du même problème de bande passante flash/PSRAM documenté dans [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — les symptômes se ressemblent, mais les causes racines sont différentes.

### Le calibrage du tactile est indépendant

Les contrôleurs tactiles (GT911, FT5x06, FT6336U) possèdent leurs propres réglages `swap_xy`/`invert_x`/`invert_y`, physiquement indépendants de l'orientation du pilote d'affichage. Chaque fois que l'orientation de l'affichage change, y compris entre les variantes `PORTRAIT` et `PORTRAIT_INVERTED`, ils **doivent être recalculés ex nihilo** sur le matériel réel. Aucune formule ne permet de faire correspondre les bits `swap_xy`/`mirror` de l'affichage aux bits de configuration du tactile. Voir [display_drivers.md §Réglage des axes tactiles](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#touch-axis-tuning).

### Ne jamais échanger les octets en place dans un tampon réutilisé

Si `DISPLAY_SWAP_COLOR_FLAG` est défini, l'opération d'échange d'octets doit cibler un **tampon intermédiaire séparé**, et non le pixel map de l'appelant. Le BSP appelle `lv_draw_sw_rgb565_swap()` sur le pointeur `px_map` avant l'attente du VSync ; si LVGL réutilise le même tampon sur plusieurs appels de `lvgl_flush_cb()` (par exemple pour des remplissages multi-lignes), un échange en place corrompra un appel sur deux. Voir [display_drivers.md §Convention de comptage des pixels de gfx.c](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#gfxcs-pixel-count-convention) pour la remarque associée sur l'ordre des octets dans `gfx.c`.

### Isolation de l'orientation : CMake → pilote → interface doit rester synchronisé

Sur les cartes qui font passer `DEFAULT_ORIENTATION` par CMake (par exemple `esp32s3_4827s043c`), le champ `orientation` de la structure de configuration est dérivé d'une chaîne de macros CMake. Si la valeur côté CMake et la valeur C codée en dur sont laissées diverger, la dalle balayera dans une direction tandis que LVGL affichera dans l'autre — un mode de défaillance qui compile silencieusement. Faites toujours dériver l'orientation d'une source de vérité unique côté CMake. Voir [display_drivers.md §Orientation de la couche UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation).

### La résolution physique dans `panel_config.timings` doit correspondre à la dalle

`panel_config.timings.h_res` et `v_res` ne sont pas des tailles de fenêtre configurables par logiciel — ce sont les nombres de pixels de la matrice matérielle de la dalle physique. Les régler sur la résolution *logique* (pivotée) produira un timing GDMA incorrect et une image corrompue. Pour un montage pivoté de 90°, `timings.h_res` = largeur physique (colonnes), `timings.v_res` = hauteur physique (lignes) — ces valeurs sont inversées par rapport au `hor_res`/`ver_res` logique.

### L'allocation en PSRAM peut échouer en cas de fragmentation

Les tampons de dessin des dalles RGB sont volumineux (un tampon RGB565 de 800×480 fait ~768 Ko). Ils doivent être alloués dans la PSRAM (`MALLOC_CAP_SPIRAM`). L'allocation est effectuée dans `init_lvgl()` avec une voie d'échec journalisée — vérifiez toujours le journal et le plus grand bloc PSRAM libre avant de conclure qu'« il y a suffisamment de mémoire ». Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentation associée

| Document | Pertinence |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Référence principale inter-familles :** comparaison SPI vs RGB vs I80, calcul d'orientation (preuve par le déterminant), résolution physique vs logique, coût du PCLK, réglage du tactile, convention de comptage des pixels de `gfx.c`, orientation de la couche UI (`ESP3D_DYNAMIC_ROTATION_FEATURE`), tableau de référence des cartes |
| [display_drivers_spi.md](display_drivers_spi.md) | Détails du pilote de dalle SPI (ILI9341, ST7796) — MADCTL, GRAM, orientation sans coût |
| [display_drivers_i80.md](display_drivers_i80.md) | Détails du pilote parallèle Intel 8080 (RM68120, ST7796-i80) — `notify_flush_ready`, `i80_flush_ready_cb` |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Protocole de bus partagé de la carte SD pour les cartes RGB avec SD en pin-mux (`bsp_accessFs`/`bsp_releaseFs`) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Système d'écrans LVGL qui consomme l'affichage initialisé par ce module |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentation de la PSRAM, contraintes de tas, stratégie d'allocation des tampons de dessin |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Comment porter une nouvelle carte, y compris la checklist de mise en service de l'orientation des dalles RGB |
