---
title: "Pilotes BSP d'écran — Module de panneau RGB parallèle (DPI)"
---

# Pilotes BSP d'écran — Module de panneau RGB parallèle (DPI)

> **Module :** `bsp_display_drivers_rgb`
> **Chemin :** `hardware/drivers_video_rgb/`
> **Périmètre :** Structures de configuration et identités des panneaux pour tous les contrôleurs
> d'affichage RGB parallèle (DPI) pris en charge par ce firmware.
> **Lié :** Voir [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour la référence
> d'architecture inter-familles faisant autorité (SPI vs RGB vs i80, calcul d'orientation, coût du
> PCLK, conventions de `gfx.c`).

---

## Table des matières

1. [Objet et périmètre](#1-objet-et-périmètre)
2. [Aperçu de l'architecture](#2-aperçu-de-larchitecture)
3. [RGB parallèle vs autres familles d'affichage](#3-rgb-parallèle-vs-autres-familles-daffichage)
4. [Pilotes de panneau pris en charge](#4-pilotes-de-panneau-pris-en-charge)
   - 4.1 [ST7262](#41-st7262)
   - 4.2 [EK9716](#42-ek9716)
   - 4.3 [ILI9485](#43-ili9485)
5. [Anatomie de la structure de configuration](#5-anatomie-de-la-structure-de-configuration)
6. [Énumérations d'orientation](#6-énumérations-dorientation)
7. [Résolution physique vs logique](#7-résolution-physique-vs-logique)
8. [Intégration BSP — flux de flush et de vsync](#8-intégration-au-bsp--flux-de-flush-et-de-vsync)
9. [Matrice de compatibilité des cartes](#9-matrice-de-compatibilité-des-cartes)
10. [Porter un nouveau panneau RGB](#10-portage-dun-nouveau-panneau-rgb)
11. [Contraintes critiques et pièges](#11-contraintes-critiques-et-pièges)
12. [Modules liés](#12-modules-associés)

---

## 1. Objet et périmètre

Le module `bsp_display_drivers_rgb` fournit la **couche de configuration** des panneaux d'affichage
RGB parallèle (DPI). Il ne contient aucun code de contrôle du panneau à l'exécution ; son rôle est
de définir les structures de configuration typées que le BSP de chaque carte (`board_init.c`)
remplit et transmet à la fonction d'initialisation sous-jacente `disp_<panel>_configure()`.

Chaque panneau pris en charge apporte :

| Fichier | Contenu |
|---|---|
| `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` | `disp_st7262_config_t`, `disp_st7262_orientation_t` |
| `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_config_t`, `disp_ek9716_orientation_t` |
| `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_config_t`, `disp_ili9485_orientation_t` |

Les trois structures partagent une disposition mémoire identique : un
`esp_lcd_rgb_panel_config_t` imbriqué (le descripteur de bus/de temporisation RGB d'ESP-IDF), suivi
d'une énumération d'orientation, d'une résolution horizontale logique et d'une résolution verticale
logique.

---

## 2. Aperçu de l'architecture

```mermaid
graph TD
    subgraph BSP["Couche BSP - board_init.c"]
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

    subgraph MEMORY["Mémoire"]
        PSRAM["Tampon d'image PSRAM\n(transféré par DMA vers la vitre)"]
    end

    subgraph LVGL_LAYER["Couche UI - LVGL (Cœur 1)"]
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

    LVGL -->|"callback de flush"| FLUSH
    FLUSH -->|"sem_gui_ready / sem_vsync_end"| VSYNC
    FLUSH --> DRAW_BMP
    VSYNC -->|"interruption RGB VSYNC"| FLUSH
```

---

## 3. RGB parallèle vs autres familles d'affichage

Les panneaux RGB parallèle sont architecturalement distincts des panneaux SPI et i80 utilisés sur
d'autres cartes. Il est essentiel de comprendre la différence avant de modifier un pilote RGB.

| Propriété | Contrôleur de panneau SPI | i80 parallèle | **RGB parallèle (ce module)** |
|---|---|---|---|
| Puces exemple | ILI9341, ST7796 | RM68120, ST7796-i80 | **ST7262, EK9716, ILI9485** |
| Frame buffer intégré à la puce (GRAM) ? | **Oui** — le contrôleur détient la trame complète | **Oui** | **Non** — la PSRAM de l'ESP32-S3 sert de frame buffer |
| Transport des pixels | DMA SPI par région modifiée | DMA i80 par région modifiée | Flux GDMA continu HSYNC/VSYNC/PCLK |
| Coût d'un changement d'orientation | Gratuit — une seule écriture dans le registre MADCTL | Gratuit — une seule écriture dans un registre | **Transformation logicielle des pixels côté CPU** (voir §6 et §11) |
| Pilote ESP-IDF | `esp_lcd_panel_io_spi` + pilote constructeur | `esp_lcd_panel_io_i80` + pilote constructeur | **`esp_lcd_rgb_panel`** |
| Mécanisme de synchronisation du flush | callback `notify_lvgl_flush_ready` | callback `i80_flush_ready_cb` | **ISR VSYNC `disp_on_vsync_event` + paire de sémaphores** |
| PSRAM requise ? | Non | Non | **Oui** (le frame buffer se trouve dans la PSRAM) |

Pour la discussion complète de l'architecture des deux familles, voir
[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## 4. Pilotes de panneau pris en charge

### 4.1 ST7262

| Propriété | Valeur |
|---|---|
| En-tête de configuration | `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` |
| Type de configuration | `disp_st7262_config_t` |
| Énumération d'orientation | `disp_st7262_orientation_t` |
| Orientation de base native | `PORTRAIT` = 0° |
| Taille typique de la dalle | 800×480 (4,3" et 5,0") |
| Cartes qui l'utilisent | `esp32s3_8048s043c`, `esp32s3_8048s050c` |

Le ST7262 est une puce pont d'interface RGB courante, présente sur les cartes 800×480. Elle transmet
les signaux de temporisation directement à la dalle LCD avec une initialisation minimale. Son
énumération d'orientation commence à `PORTRAIT` = 0° (identité), ce qui rend sa correspondance à
4 voies cohérente avec celle de l'EK9716.

### 4.2 EK9716

| Propriété | Valeur |
|---|---|
| En-tête de configuration | `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` |
| Type de configuration | `disp_ek9716_config_t` |
| Énumération d'orientation | `disp_ek9716_orientation_t` |
| Orientation de base native | `PORTRAIT` = 0° |
| Taille typique de la dalle | 800×480 (7,0") |
| Cartes qui l'utilisent | `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

L'EK9716 pilote des panneaux RGB plus grands, de 7". Comme le ST7262, son orientation `PORTRAIT` est
définie à 0° (pas de swap, pas de mirror). Les deux puces sont interchangeables au niveau de la
structure de configuration.

### 4.3 ILI9485

| Propriété | Valeur |
|---|---|
| En-tête de configuration | `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` |
| Type de configuration | `disp_ili9485_config_t` |
| Énumération d'orientation | `disp_ili9485_orientation_t` |
| Orientation de base native | **`LANDSCAPE` = 0°** (diffère du ST7262/EK9716 — voir §6) |
| Taille typique de la dalle | 480×272 (4,3") — physiquement en paysage |
| Cartes qui l'utilisent | `esp32s3_4827s043c` |

L'énumération d'orientation de l'ILI9485 est volontairement décalée par rapport aux deux autres :
sa dalle étant nativement au format paysage (480 de large × 272 de haut), `LANDSCAPE` correspond à
0° / identité et `PORTRAIT` correspond à la rotation de 90° nécessaire pour une application montée
en portrait. Cela diffère du ST7262/EK9716, où `PORTRAIT` est l'identité. Voir §6 pour le calcul
d'orientation complet.

---

## 5. Anatomie de la structure de configuration

Les trois structures de configuration partagent le même schéma de disposition :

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

    disp_st7262_config_t *-- esp_lcd_rgb_panel_config_t : contient
    disp_ek9716_config_t *-- esp_lcd_rgb_panel_config_t : contient
    disp_ili9485_config_t *-- esp_lcd_rgb_panel_config_t : contient
```

### Champs clés de `esp_lcd_rgb_panel_config_t`

| Champ | Objet |
|---|---|
| `timings.h_res` / `timings.v_res` | Résolution de balayage **physique** — doit correspondre exactement au câblage de la dalle |
| `timings.pclk_hz` | Fréquence de l'horloge de pixels — à réduire si un panneau tourné présente une dérive (voir §11) |
| `timings.hsync_pulse_width` / `timings.vsync_pulse_width` | Paramètres de temporisation propres à la dalle, issus de la fiche technique du panneau |
| `data_width` | Bits par pixel sur le bus parallèle (généralement 16 pour RGB565) |
| `hsync_gpio_num`, `vsync_gpio_num`, `de_gpio_num`, `pclk_gpio_num` | Affectations des GPIO des signaux de temporisation |
| `data_gpio_nums[]` | 16 affectations de GPIO de données parallèles |
| `on_frame_trans_done` | Callback de fin de VSYNC — relié à `disp_on_vsync_event` par le BSP |

---

## 6. Énumérations d'orientation

### ST7262 et EK9716 (sémantique identique)

```c
typedef enum {
    DISP_ST7262_ORIENTATION_PORTRAIT          = 0, // 0°   — identity (no swap, no mirror)
    DISP_ST7262_ORIENTATION_LANDSCAPE         = 1, // 90°  — swap_xy + mirror_x
    DISP_ST7262_ORIENTATION_PORTRAIT_INVERTED = 2, // 180° — mirror_x + mirror_y
    DISP_ST7262_ORIENTATION_LANDSCAPE_INVERTED = 3,// 270° — swap_xy + mirror_y
} disp_st7262_orientation_t;
```

### ILI9485 (LANDSCAPE en premier, car la dalle est physiquement plus large que haute)

```c
typedef enum {
    DISP_ILI9485_ORIENTATION_PORTRAIT          = 0, // 90°  — swap_xy + mirror_x
    DISP_ILI9485_ORIENTATION_LANDSCAPE         = 1, // 0°   — identity (no swap, no mirror)
    DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED = 2, // 270° — swap_xy + mirror_y
    DISP_ILI9485_ORIENTATION_LANDSCAPE_INVERTED = 3,// 180° — mirror_x + mirror_y
} disp_ili9485_orientation_t;
```

### Correspondance rotation → transformation (les trois panneaux)

| Rotation | `swap_xy` | `mirror_x` | `mirror_y` | Déterminant | Rotation valide ? |
|---|---|---|---|---|---|
| 0° (identité) | false | false | false | +1 | ✅ |
| 90° | true | true | false | +1 | ✅ |
| 180° | false | true | true | +1 | ✅ |
| 270° | true | false | true | +1 | ✅ |
| `swap_xy` seul *(invalide)* | true | false | false | **−1** | ❌ Réflexion, pas une rotation |
| `swap_xy` + les deux mirrors *(invalide)* | true | true | true | **−1** | ❌ Réflexion, pas une rotation |

> ⚠️ **Règle critique :** `swap_xy` seul a un déterminant de matrice de −1 — c'est une réflexion par
> rapport à la diagonale, **et non une rotation**. Le texte s'affichera à l'envers. `swap_xy`
> **nécessite toujours** exactement un axe miroir associé pour former une véritable rotation de 90°
> ou 270°.
>
> Il s'agissait d'un vrai bug découvert et corrigé dans `disp_ili9485.c` lors de la mise en service
> de `esp32s3_4827s043c` (2026-08-05). Voir
> [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §5 pour la démonstration
> mathématique complète et l'historique des corrections.

### Lien avec `ESP3D_DEFAULT_ORIENTATION`

Le fichier `disp_<panel>_def.h` propre à chaque carte du BSP fait correspondre directement la macro
`ESP3D_ORIENTATION_*` de niveau CMake à l'enum d'orientation du pilote au moyen d'une chaîne `#if` à
4 branches. Cela garantit que l'orientation physique du pilote suit toujours le réglage d'orientation
de la couche UI et ne peut pas dériver silencieusement.
Voir [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §9 pour l'architecture complète
d'unification de `ESP3D_DEFAULT_ORIENTATION`.

---

## 7. Résolution physique vs. logique

Les panneaux RGB ne peuvent pas remapper leur résolution de balayage physique comme le permet un
registre MADCTL SPI. La résolution physique est déterminée par le nombre de colonnes/lignes de la
vitre et **doit** être fournie exactement à `esp_lcd_rgb_panel_config_t.timings.h_res/v_res`.

Pour les cartes où le panneau est monté en rotation (par exemple la vitre 480×272 de
`esp32s3_4827s043c` montée à 90° pour présenter une UI en portrait), deux paires de résolutions
distinctes sont requises dans `board_config.h` :

```c
// Logical, portrait, LVGL-facing
#define DISPLAY_WIDTH_PX                  272
#define DISPLAY_HEIGHT_PX                 480

// Physical RGB scan — fixed by the glass wiring.
// These feed panel_config.timings.h_res / v_res only.
#define DISPLAY_PANEL_PHYSICAL_WIDTH_PX   480
#define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX  272
```

`disp_<panel>_config_t` transporte les deux :
- **`panel_config.timings.h_res / v_res`** — physique (câblage de la vitre, ce que la GDMA transmet)
- **`hor_res / ver_res`** — logique (transmis à l'enregistrement du pilote d'affichage de LVGL)

```mermaid
flowchart LR
    subgraph HW["Matériel (figé par le câblage de la dalle)"]
        GLASS["Dalle : 480 x 272 px\n(paysage physique)"]
    end

    subgraph CFG["disp_ili9485_config_t"]
        PC["panel_config.timings\nh_res=480, v_res=272"]
        LR["hor_res=272, ver_res=480\n(portrait logique)"]
    end

    subgraph SW["Logiciel"]
        LVGL_D["Affichage LVGL\nwidth=272, height=480"]
        SW_ROT["swap_xy=true + mirror_y=true\n(PORTRAIT_INVERTED = 270 degrés)"]
    end

    GLASS -- "timing de balayage" --> PC
    PC -- "dims physiques" --> SW_ROT
    LR -- "dims logiques" --> LVGL_D
    SW_ROT -- "remappe les coordonnées de pixels dans la PSRAM" --> GLASS
```

> Pour les cartes non tournées (par exemple `esp32s3_8048s043c` avec un ST7262 en 800×480 paysage
> natif), les résolutions physique et logique sont identiques. Définissez quand même les deux paires
> de macros afin d'indiquer explicitement si la carte a un montage tourné, et d'éviter de réauditer
> les points d'appel si une rotation est ajoutée plus tard.

---

## 8. Intégration au BSP — flux de flush et de vsync

Les panneaux RGB parallèles utilisent un schéma de **flush synchronisé sur le VSYNC** fondamentalement
différent du callback `notify_lvgl_flush_ready` utilisé par les panneaux SPI et i80. La raison : le
frame buffer en PSRAM étant transmis en continu par DMA, toute écriture en milieu de frame provoque
un tearing visible. L'interruption VSYNC signale la fenêtre où il est sûr d'écrire.

### Composants de synchronisation

| Symbole | Emplacement | Rôle |
|---|---|---|
| `sem_gui_ready` | `board_init.c` (statique) | Sémaphore binaire : LVGL signale qu'une frame est prête à être envoyée |
| `sem_vsync_end` | `board_init.c` (statique) | Sémaphore binaire : l'ISR du VSYNC signale la fin du balayage de la frame précédente |
| `disp_on_vsync_event` | `board_init.c` | Enregistré comme `panel_config.on_frame_trans_done` ; s'exécute dans le contexte de l'ISR |
| `lvgl_flush_cb` | `board_init.c` | Enregistré comme `flush_cb` de LVGL ; s'exécute dans la tâche LVGL (Core 1) |

### Séquence de flush

```mermaid
sequenceDiagram
    participant LVGL as Tâche LVGL (cœur 1)
    participant FLUSH as lvgl_flush_cb
    participant SEM as Sémaphores
    participant ISR as disp_on_vsync_event (ISR)
    participant DRV as esp_lcd_panel_draw_bitmap
    participant PSRAM as Tampon d'images PSRAM
    participant GDMA as GDMA vers la dalle

    LVGL->>FLUSH: zone modifiée prête (px_map)
    opt DISPLAY_SWAP_COLOR_FLAG
        FLUSH->>FLUSH: lv_draw_sw_rgb565_swap(px_map, pixel_count)
    end
    FLUSH->>SEM: xSemaphoreGive(sem_gui_ready)
    FLUSH->>SEM: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)

    Note over GDMA,ISR: L'interruption VSYNC se déclenche - fin du balayage de l'image
    ISR->>SEM: xSemaphoreTakeFromISR(sem_gui_ready)
    ISR->>SEM: xSemaphoreGiveFromISR(sem_vsync_end)

    FLUSH->>DRV: esp_lcd_panel_draw_bitmap(panel, x1, y1, x2+1, y2+1, px_map)
    DRV->>PSRAM: écriture des pixels (avec rotation/miroir logiciel si swap_xy est actif)
    PSRAM-->>GDMA: flux DMA continu vers la dalle
    FLUSH->>LVGL: lv_display_flush_ready(disp)
```

### Pourquoi cela diffère de SPI/i80

Les contrôleurs de panneaux SPI et i80 possèdent leur propre GRAM. Le signal de fin de flush émis par
ces contrôleurs (`notify_lvgl_flush_ready` / `i80_flush_ready_cb`) signifie « la transcription DMA
vers le GRAM interne du contrôleur est terminée » — le contrôleur pilote alors la vitre de manière
indépendante. Pour les panneaux RGB, il n'y a pas de GRAM dans le contrôleur : `disp_on_vsync_event`
signale que la vitre a terminé le balayage de la frame précédente depuis la PSRAM et qu'il est sûr de
réécrire le tampon sans tearing. Le CPU doit **attendre** ce signal avant d'écrire, alors que les
cartes SPI/i80 lancent une DMA et reçoivent une interruption « done ».

---

## 9. Matrice de compatibilité des cartes

| Carte | Pilote de panneau | Résolution physique | Résolution logique | Montage | Valeur de l'enum d'orientation |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | ILI9485 | 480×272 (paysage) | 272×480 (portrait) | Tourné de 90° | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` (swap_xy + mirror_y = 270°) |
| `esp32s3_8048s043c` | ST7262 | 800×480 | 800×480 | Paysage natif | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s050c` | ST7262 | 800×480 | 800×480 | Paysage natif | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s070c` | EK9716 | 800×480 | 800×480 | Paysage natif | `DISP_EK9716_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048_touch_lcd_7` | EK9716 | 800×480 | 800×480 | Paysage natif | `DISP_EK9716_ORIENTATION_LANDSCAPE` |

> ⚠️ Les valeurs d'orientation des cartes 800×480 sont indiquées comme valeurs attendues, sur la base
> de leur vitre en paysage natif. **À confirmer sur le matériel avant expédition.** L'orientation
> tactile doit toujours être redéterminée indépendamment sur le matériel réel après tout changement
> d'orientation de l'affichage.
> Voir le tableau de statut des confirmations matériel dans
> [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §11.

---

## 10. Portage d'un nouveau panneau RGB

```mermaid
flowchart TD
    A["1. Créer disp_panel_config.h sous\nhardware/drivers_video_rgb/disp_panel/"]
    B["2. Définir l'énumération d'orientation\nAssocier 0 degré à la forme native de la dalle :\nPORTRAIT=0 si la dalle est plus haute que large\nLANDSCAPE=0 si la dalle est plus large que haute"]
    C["3. Définir la structure de configuration\navec panel_config, orientation, hor_res, ver_res"]
    D["4. Implémenter disp_panel_configure() dans le fichier .c\n- esp_lcd_new_rgb_panel\n- Appliquer swap_xy/mirror selon l'orientation\n- Enregistrer disp_on_vsync_event comme\n  panel_config.on_frame_trans_done"]
    E["5. Dans board_init.c :\n- Instancier la structure de configuration\n- Relier l'orientation à ESP3D_DEFAULT_ORIENTATION\n  via une chaîne #if à 4 branches\n- Définir panel_config.timings sur la résolution physique\n- Définir hor_res/ver_res sur la résolution logique (LVGL)"]
    F["6. Dans board_config.h :\nDéfinir DISPLAY_PANEL_PHYSICAL_WIDTH/HEIGHT_PX\nsi le montage est tourné (toujours définir les deux paires)"]
    G["7. Vérification matérielle :\n- Flasher et vérifier que le texte s'affiche correctement\n- Si l'image est en miroir : inverser la valeur de l'énumération d'orientation\n- Recalculer indépendamment le calibrage tactile"]
    H["8. Si déchirement d'image ou dérive après rotation :\nRéduire DISPLAY_PCLK_FREQ_HZ\n(swap_xy a un coût CPU mesurable sur\nle chemin de copie des pixels RGB par DMA)"]

    A --> B --> C --> D --> E --> F --> G --> H
```

### Règles de rédaction des enums d'orientation

1. Identifiez la **forme native de la vitre** : plus large que haute (paysage natif) ou plus haute
   que large (portrait natif).
2. Faites correspondre `LANDSCAPE` (plus large) ou `PORTRAIT` (plus haute) à **0° / identité** —
   aucun swap, aucun miroir.
3. Pour les valeurs 90° et 270° : **`swap_xy` doit être associé à exactement un axe en miroir.**
   N'utilisez jamais `swap_xy` seul.
4. 180° correspond toujours à `mirror_x + mirror_y`, sans swap.
5. Il est impossible de calculer lequel de `PORTRAIT` ou `PORTRAIT_INVERTED` (90° vs 270°) est
   physiquement correct pour un montage tourné — prévoyez une itération matérielle par nouvelle carte
   à montage tourné.

---

## 11. Contraintes critiques et pièges

### La PSRAM est obligatoire

Toutes les cartes de ce module embarquent un ESP32-S3 avec 8 Mo ou 16 Mo de PSRAM octal-SPI.
`esp_lcd_rgb_panel` alloue le frame buffer dans la PSRAM à l'initialisation. N'essayez pas de porter
un pilote de panneau RGB sur un ESP32 simple (sans PSRAM) — l'allocation échouera à l'exécution, sans
aucun avertissement à la compilation.

### `swap_xy` a un coût CPU mesurable

Lorsque `swap_xy=true` est actif, `esp_lcd_rgb_panel` passe de son chemin rapide par `memcpy` ligne à
ligne à une copie calculée index par index (`components/esp_lcd/rgb/rgb_lcd_rotation_sw.h` dans
ESP-IDF). C'est nettement plus lent pendant `esp_lcd_panel_draw_bitmap()` et cela peut réintroduire
du tearing ou de la dérive sur les panneaux dont le timing est marginal, même lorsque le panneau est
stable en orientation 0°/180°.
**Baissez d'abord `DISPLAY_PCLK_FREQ_HZ`** si une carte RGB tournée présente une dérive qu'une carte
sœur non tournée ne présente pas. `esp32s3_4827s043c` a nécessité de passer de 14 MHz à 8 MHz
précisément à cause de ce coût.

### Ne permutez pas les octets d'un tampon qui est flushé plus d'une fois

`DISPLAY_SWAP_COLOR_FLAG` dans `lvgl_flush_cb()` déclenche `lv_draw_sw_rgb565_swap()`. Le `gfx.c` de
l'application Factory peut appeler `_flush()` plusieurs fois avec le même tampon (un appel par ligne,
par souci d'efficacité). Un swap en place inverse l'ordre des octets au premier appel puis le rétablit
au second, corrompant silencieusement une ligne sur deux. Si un byte-swap est nécessaire, effectuez-le
toujours dans un **tampon intermédiaire distinct**. Voir
[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §8 pour la convention de
nombre de pixels de `gfx.c` et la règle du tampon intermédiaire.

### L'orientation tactile est toujours réglée indépendamment

Les contrôleurs tactiles associés aux cartes à panneau RGB (GT911, FT6336U, FT5x06) ont leurs propres
réglages `swap_xy`, `invert_x`, `invert_y`, totalement indépendants de la configuration
`swap_xy`/miroir de l'affichage. **Après toute modification de l'enum d'orientation de l'affichage, la
calibration tactile doit être redéterminée sur le matériel réel** — aucune formule ne relie les bits
de swap/miroir de l'affichage au mapping des axes tactiles.
Voir [bsp_touch_controllers.md](bsp_touch_controllers.md) pour l'API du pilote tactile.

### `hor_res` / `ver_res` sont logiques, pas physiques

`disp_<panel>_config_t.hor_res` / `ver_res` sont les valeurs transmises à LVGL et doivent refléter
l'espace de coordonnées **logique** (après rotation). Pour une carte avec une vitre 480×272 tournée de
90°, `hor_res=272` et `ver_res=480`. Ne copiez **pas** les valeurs physiques
`panel_config.timings.h_res` / `v_res` dans ces champs pour une carte à montage tourné — le résultat
est un affichage LVGL enregistré avec un rapport d'aspect incorrect, sans aucune erreur à la
compilation.

---

## 12. Modules associés

| Module / Document | Relation |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Référence d'architecture principale** : familles SPI vs RGB vs i80, calcul d'orientation (preuve par le déterminant de swap_xy), coût du PCLK, convention de comptage des pixels de `gfx.c`, résolution physique vs logique, architecture `ESP3D_DEFAULT_ORIENTATION` / `ESP3D_FIXED_UI`, tableau de l'état de confirmation matérielle des cartes |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | Pilotes de panneaux SPI (ILI9341, ST7796) — même structure de configuration, transport SPI ; l'orientation basée sur MADCTL est gratuite (aucun coût CPU) |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Pilotes de panneaux parallèles i80 (RM68120, ST7796-i80) — transport DMA ; synchronisation `notify_flush_ready` au lieu du sémaphore VSYNC |
| [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) | Où `disp_<panel>_configure()` est appelé, où les sémaphores sont créés et où `disp_on_vsync_event` / `lvgl_flush_cb` sont reliés à LVGL |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Pilotes tactiles (GT911, FT6336U, FT5x06) associés aux cartes à panneau RGB — orientation réglée indépendamment de l'affichage |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Couche d'interface utilisateur LVGL qui consomme la résolution logique produite par la configuration de ce module |
