---
title: "esp32s3_8048s070c_factory_app_display"
---

# esp32s3_8048s070c_factory_app_display

Sous-système d'affichage de l'application Factory de la carte ESP32-S3 8048S070C. Fournit une API graphique logicielle légère (`gfx.c`) appuyée sur un pilote d'écran EK9716 RGB parallèle minimal (`ek9716.c`), qui pilote un écran capacitif tactile de 7 pouces 800×480 pendant les tests en usine, le flashage du firmware et les opérations de mise à jour par carte SD.

---

## Table des matières

1. [Aperçu du module](#aperçu-du-module)
2. [Architecture](#architecture)
3. [Description des composants](#description-des-composants)
   - [gfx — API graphique](#gfx--api-graphique)
   - [ek9716 — Enveloppe du pilote d'écran RGB](#ek9716--enveloppe-du-pilote-décran-rgb)
   - [font12x24 — Police bitmap](#font12x24--police-bitmap)
   - [hw_config — Constantes matérielles](#hw_config--constantes-matérielles)
4. [Flux de données](#flux-de-données)
5. [Pipeline de couleurs et convention d'échange d'octets](#pipeline-de-couleurs-et-convention-déchange-doctets)
6. [Fonctionnalité snapshot](#fonctionnalité-snapshot)
7. [Référence de l'API](#référence-de-lapi)
8. [Décisions de conception clés](#décisions-de-conception-clés)
9. [Dépendances et modules liés](#dépendances-et-modules-associés)

---

## Aperçu du module

Ce module couvre deux fichiers source et leurs en-têtes :

| Fichier | Rôle |
|------|------|
| `Factory/main/gfx.c` + `gfx.h` | API de dessin publique : effacement, texte, lignes, rectangles, snapshot |
| `Factory/main/ek9716.c` + `ek9716.h` | Pilote d'écran RGB parallèle : init, rétroéclairage, vidage des pixels |
| `Factory/main/font12x24.c` + `font12x24.h` | Police bitmap 12×24 générée automatiquement (ASCII 0x20–0x7E) |
| `Factory/main/hw_config.h` | Définitions des broches spécifiques à la carte et dimensions de l'écran |

**Cible matérielle :** ESP32-S3, écran EK9716 RGB 800×480 (paysage natif, parallèle 16 bits), tactile capacitif GT911 (I²C), carte SD (SPI).

**Contexte :** L'application Factory est une application ESP-IDF autonome flashée dans une partition d'usine dédiée. Elle s'exécute avant le firmware principal du boîtier de commande et fournit un menu de récupération/mise à jour. Ce module d'affichage rend ce menu entièrement en C, sans dépendance à LVGL — voir [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) pour la logique du menu qui appelle ces fonctions.

---

## Architecture

```mermaid
graph TD
    A["esp32s3_8048s070c_factory_app_main\n(main.c - menu, actions)"]
    B["gfx.c\n(API de dessin)"]
    C["ek9716.c\n(Enveloppe du pilote de panneau RGB)"]
    D["disp_ek9716\n(Composant de pilote matériel partagé)"]
    E["esp_lcd_rgb_panel\n(ESP-IDF, framebuffer PSRAM)"]
    F["font12x24.c\n(Police bitmap)"]
    G["hw_config.h\n(Broches, SCREEN_WIDTH/HEIGHT)"]
    H["Carte SD\n(fichiers .raw d'instantané)"]

    A -->|"gfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\ngfx_snapshot_begin/end"| B
    B -->|"gfx_flush()\n(enveloppe interne)"| C
    B -->|"font12x24_get_glyph()"| F
    B -->|"SCREEN_WIDTH / SCREEN_HEIGHT"| G
    C -->|"disp_ek9716_configure()\nesp_lcd_panel_draw_bitmap()"| D
    D --> E
    C -->|"gpio_set_level(TFT_LED)"| G
    B -.->|"ENABLE_SNAPSHOT\nsnap_write()"| H

    style H stroke-dasharray: 5 5
```

---

## Description des composants

### gfx — API graphique

**Fichier :** `boards/esp32s3_8048s070c/Factory/main/gfx.c`

La surface de dessin publique de l'application Factory. Tous les appels de dessin suivent le même schéma :

1. Appliquer le recadrage de l'écran.
2. Construire une ligne de pixels RGB565 big-endian dans un tampon de ligne statique de 800 pixels.
3. Appeler l'enveloppe interne `gfx_flush()`, qui transmet l'appel à `ek9716_flush()` et, lorsque la capture snapshot est active, appelle aussi `snap_write()`.

**Ressources statiques :**

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* 800 × 2 = 1 600 bytes, reused per row */
static FILE    *s_snap_file = NULL;       /* NULL when not capturing (ENABLE_SNAPSHOT only) */
```

`gfx_init()` est volontairement vide — l'initialisation est assurée par le pilote d'écran (`ek9716_init()`), appelé depuis `main.c` avant `gfx_init()`.

---

### ek9716 — Enveloppe du pilote d'écran RGB

**Fichier :** `boards/esp32s3_8048s070c/Factory/main/ek9716.c`

Une enveloppe légère au-dessus du composant partagé `hardware/drivers_video_rgb/disp_ek9716` (le même pilote utilisé par le firmware principal du boîtier de commande). Responsabilités principales :

- Configurer `esp_lcd_rgb_panel` avec les paramètres de synchronisation exacts de la carte (HSYNC, VSYNC, DE, PCLK, 16 broches de données).
- Contrôler la broche GPIO du rétroéclairage (marche/arrêt uniquement — aucun gradage PWM nécessaire pour un menu de récupération).
- Recevoir les données de pixels RGB565 big-endian provenant de `gfx.c`, les échanger en octets vers l'ordre natif, puis les écrire dans le framebuffer en PSRAM via `esp_lcd_panel_draw_bitmap()`.

**Ressources statiques :**

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static uint16_t scratch[SCREEN_WIDTH];    /* byte-swap scratch buffer, prevents in-place aliasing */
```

**Paramètres de synchronisation clés pour l'écran EK9716 de 7" :**

| Paramètre | Valeur |
|-----------|-------|
| Horloge de pixels | 12 MHz |
| Résolution | 800 × 480 |
| Impulsion HSYNC / back porch / front porch | 30 / 16 / 210 |
| Impulsion VSYNC / back porch / front porch | 13 / 10 / 22 |
| Front actif PCLK | Négatif |
| Emplacement du framebuffer | PSRAM (`fb_in_psram = true`) |

> **Note sur l'horloge de pixels :** Le commentaire dans `hw_config.h` signale 12 MHz comme une valeur de premier passage. Si un symptôme de « décalage horizontal net de l'écran » apparaît après le flashage initial, abaissez l'horloge (par exemple à 11 MHz ou 10 MHz) — c'est le même schéma de diagnostic observé sur `esp32s3_8048s050c`. Voir [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour la méthodologie générale de diagnostic de l'orientation et de la synchronisation.

---

### font12x24 — Police bitmap

**Fichier :** `boards/esp32s3_8048s070c/Factory/main/font12x24.c` (généré automatiquement)

| Propriété | Valeur |
|----------|-------|
| Taille du glyphe | 12 × 24 pixels |
| Octets par glyphe | 48 (24 lignes × 2 octets/ligne) |
| Plage de caractères | ASCII 0x20 (espace) – 0x7E (`~`) |
| Ordre des bits | MSB en premier dans chaque octet |

Les caractères situés hors de la plage imprimable sont remplacés par `?` par `gfx_draw_char()`. Les données de la police sont compilées dans la flash du firmware et non chargées depuis la carte SD. Régénérez-les avec `Factory/tools/generate_font/generate_font.py` (voir [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)).

---

### hw_config — Constantes matérielles

**Fichier :** `boards/esp32s3_8048s070c/Factory/main/hw_config.h`

Définit toute la configuration matérielle spécifique à la carte, utilisée par `gfx.c`, `ek9716.c`, `touch.c`, `sdcard.c`, `buttons.c` et `buzzer.c`.

**Constantes d'écran (utilisées par gfx.c) :**

```c
#define SCREEN_WIDTH   800
#define SCREEN_HEIGHT  480
```

Contrairement à la carte 4827s043c (dont le montage de l'écran est tourné de 90°, ce qui nécessite des constantes de dimensions physiques/logiques distinctes), cet écran est en paysage natif. Les dimensions physiques et logiques sont identiques — `DISP_EK9716_ORIENTATION_LANDSCAPE` est un simple passage direct, sans transformation `swap_xy` ni miroir.

**Résumé des broches périphériques :**

| Périphérique | Notes |
|------------|-------|
| Écran RGB | 16 broches de données (GPIO 1–48), HSYNC(39)/VSYNC(40)/DE(41)/PCLK(42), rétroéclairage GPIO 2 |
| Tactile (GT911) | I²C0, SDA=19, SCL=20, RST=38, INT=NC (broche d'interruption non connectée par défaut) |
| Carte SD | SPI2, MISO=13, MOSI=11, CLK=12, CS=10, 20 MHz |
| Boutons | Non peuplés (GPIO_NUM_NC) |
| Buzzer | Non peuplé (GPIO_NUM_NC) |
| Encodeur | Non peuplé (GPIO_NUM_NC) |

---

## Flux de données

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant E as ek9716.c
    participant P as esp_lcd_rgb_panel<br/>(PSRAM FB)
    participant S as Carte SD<br/>(instantané)

    M->>G: gfx_clear(COLOR_BLACK)
    loop pour chaque ligne y = 0..479
        G->>G: remplir line_buf[800] avec la couleur intervertie en big-endian
        G->>E: gfx_flush(0, y, 799, y, line_buf, 800)
        E->>E: inversion des octets de line_buf → scratch[800]
        E->>P: esp_lcd_panel_draw_bitmap(x0,y0, x1+1,y1+1, scratch)
    end

    M->>G: gfx_draw_string(x, y, "Mise à jour ?", WHITE, BLACK)
    loop pour chaque caractère c
        G->>G: font12x24_get_glyph(c) → bitmap de 48 octets
        G->>G: étendre le glyphe dans char_buf[288 pixels]
        G->>E: gfx_flush(x, y, x+11, y+23, char_buf, 288)
        E->>E: inversion des octets vers scratch, draw_bitmap
        E->>P: esp_lcd_panel_draw_bitmap(...)
    end

    Note over M,S: Capture d'un instantané (ENABLE_SNAPSHOT)
    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>S: fopen → écriture de l'en-tête de 8 octets → pré-remplissage de 768000 octets à zéro
    M->>G: gfx_fill_rect(...) [redessin complet]
    G->>E: gfx_flush(...)
    G->>S: snap_write() - inversion des octets vers le format natif, fseek+fwrite par ligne
    M->>G: gfx_snapshot_end()
    G->>S: fclose
```

---

## Pipeline de couleurs et convention d'échange d'octets

Deux opérations d'échange d'octets traversent toute la pile. Elles se compensent pour le chemin d'affichage, mais chacune remplit un rôle architectural distinct :

```mermaid
graph LR
    A["gfx.c - appelant\nRGB565 natif\np. ex. COLOR_WHITE = 0xFFFF"]
    B["gfx.c - line_buf\nÉchange big-endian appliqué\n(convention SPI, partagée\nentre toutes les cartes)"]
    C["ek9716.c - tampon\nEndian natif restauré\n(le panneau RGB a besoin du natif)"]
    D["Framebuffer PSRAM\nRGB565 natif"]
    E["Panneau physique EK9716\nBus parallèle 16 bits"]

    A -->|"swapped = (color>>8)|(color<<8)"| B
    B -->|"native = (sw>>8)|(sw<<8)\ndans ek9716_flush()"| C
    C --> D
    D --> E
```

**Pourquoi du big-endian dans `gfx.c` ?** Le fichier `gfx.c` repose sur une convention partagée utilisée par toutes les cartes de ce dépôt. Les écrans de type SPI (ILI9341, ST7796, etc.) transmettent les octets MSB en premier et leurs contrôleurs attendent du RGB565 big-endian — ainsi `gfx.c` applique l'échange une seule fois et tous les pilotes de cartes basés SPI reçoivent l'ordre des octets correct de manière transparente. Pour cette carte RGB parallèle, `ek9716.c` annule l'échange avant d'appeler `esp_lcd_panel_draw_bitmap()`.

**Pourquoi un tampon scratch distinct dans `ek9716.c` ?** `gfx_hline()`, `gfx_fill_rect()` et `gfx_clear()` remplissent `line_buf` une seule fois puis appellent `gfx_flush()` une fois par ligne avec le *même pointeur de tampon*. Si `ek9716_flush()` échangeait les octets en place, l'appel de la seconde ligne recevrait des données déjà échangées et les échangerait de nouveau — ce qui produirait des lignes de couleurs incorrectes en alternance. Le `scratch[SCREEN_WIDTH]` statique dans `ek9716.c` écrit dans un tampon distinct, laissant `line_buf` inchangé entre les lignes. Ce problème a d'abord été identifié dans l'implémentation `ili9485.c` de la carte `esp32s3_4827s043c`.

**Échange d'octets du snapshot :** `snap_write()` dans `gfx.c` reçoit les données big-endian du tampon de ligne propre à `gfx.c` et annule l'échange avant de les écrire dans le fichier :

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

Cela garantit que le fichier snapshot `.raw` contient du RGB565 en endian natif, comme attendu par `snap2png.py`.

---

## Fonctionnalité snapshot

Le système de snapshot capture une capture d'écran binaire sur la carte SD pendant un cycle de redessin complet de l'écran. Il est compilé conditionnellement grâce à l'indicateur de préprocesseur `ENABLE_SNAPSHOT`.

### Format du fichier

```
Offset    Size    Content
------    ----    -------
0         4       Width  (uint32_t, little-endian) — always 800
4         4       Height (uint32_t, little-endian) — always 480
8         N×2     Raw RGB565 pixels (native/little-endian, row-major)
                  N = 800 × 480 = 384 000 pixels → 768 000 bytes
Total             768 008 bytes per snapshot
```

### Cycle de vie de la capture

```mermaid
stateDiagram-v2
    [*] --> Idle : s_snap_file == NULL
    Idle --> Capturing : gfx_snapshot_begin(filepath)\nfopen → écriture de l'en-tête de 8 octets\n→ pré-remplissage de 768 000 octets nuls
    Capturing --> Capturing : Chaque appel à gfx_flush() invoque snap_write()\n(pixels écrits au décalage de fichier calculé par ligne)
    Capturing --> Idle : gfx_snapshot_end() → fclose
    Idle --> [*]
```

**Schéma d'utilisation prévu** (orchestré par `main.c`) :
1. Monter la carte SD (via `sdcard_mount()`).
2. Trouver le nom de fichier snapshot disponible suivant (`snap_find_next_number()` dans `main.c`).
3. Appeler `gfx_snapshot_begin("/sdcard/snap000.raw")`.
4. Effectuer un **redessin complet** de l'état d'écran souhaité — les zéros pré-remplis signifient que toute région non redessinée pendant cette fenêtre apparaîtra en noir.
5. Appeler `gfx_snapshot_end()`.
6. Le fichier est immédiatement lisible sur la carte SD.

`gfx_snapshot_is_capturing()` permet aux appelants de vérifier l'état de la capture sans accéder au pointeur interne `s_snap_file` — utilisé dans `main.c` pour protéger les fonctions `snapshot_check()` / `snapshot_take()`.

### Conversion en PNG

Outil : `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`

```bash
# Single file
python snap2png.py snap000.raw

# Batch — all .raw files in current directory
python snap2png.py snap*.raw

# Custom output path
python snap2png.py snap000.raw -o screenshot.png
```

Requiert : `pip install Pillow`

L'outil décode chaque pixel du RGB565 en boutisme natif vers le RGB888 (avec expansion des canaux sur 5 et 6 bits) et enregistre un PNG standard. Voir [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) pour l'inventaire complet des outils.

---

## Référence de l'API

### gfx.h — API publique de dessin

Toutes les coordonnées sont en pixels. L'origine (0, 0) est le coin supérieur gauche. Toutes les fonctions découpent silencieusement au-delà des limites de l'écran (0–799 × 0–479). Les couleurs sont des valeurs RGB565 exprimées dans l'ordre natif naturel de l'appelant.

**Aides couleur :**

```c
/* Compose an RGB565 value from 8-bit R, G, B components */
#define GFX_RGB565(r, g, b)  ((uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)))

/* Predefined constants */
#define COLOR_BLACK     0x0000
#define COLOR_WHITE     0xFFFF
#define COLOR_RED       GFX_RGB565(255,   0,   0)
#define COLOR_GREEN     GFX_RGB565(  0, 255,   0)
#define COLOR_BLUE      GFX_RGB565(  0,   0, 255)
#define COLOR_YELLOW    GFX_RGB565(255, 255,   0)
#define COLOR_CYAN      GFX_RGB565(  0, 255, 255)
#define COLOR_GRAY      GFX_RGB565(128, 128, 128)
#define COLOR_DARKGRAY  GFX_RGB565( 64,  64,  64)
```

**Référence des fonctions :**

| Fonction | Signature | Description |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Espace réservé sans effet (no-op). Doit être appelé après `ek9716_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Remplit tout l'écran 800×480. Envoie 480 appels de flush (un par ligne). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Dessine un caractère ASCII de 12×24 px. Un `c` hors plage est dessiné comme `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Dessine une chaîne terminée par un caractère nul de gauche à droite ; s'arrête au bord droit de l'écran. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Ligne horizontale de `w` pixels commençant en (`x`, `y`). |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Ligne verticale de `h` pixels. **Un `gfx_flush()` par ligne de pixels** — évitez les lignes très hautes dans les chemins critiques en performance. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Rectangle creux (contour) ; composé de 2 hlines + 2 vlines. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Rectangle plein ; envoie `h` appels de flush sur toute la largeur. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(ENABLE_SNAPSHOT)* Ouvre le fichier de capture, écrit l'en-tête, pré-remplit en noir. Retourne `false` si le fichier ne peut pas être créé ou si la capture est déjà active. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(ENABLE_SNAPSHOT)* Ferme le fichier de capture. Retourne `false` s'il n'y a pas de capture en cours. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(ENABLE_SNAPSHOT)* Retourne `true` tant que le fichier de capture est ouvert. |

### ek9716.h — API du pilote de panneau

```c
esp_err_t ek9716_init(void);
void      ek9716_backlight(bool on);
void      ek9716_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`ek9716_init()` doit être appelé depuis `app_main()` avant tout appel à `gfx_*`. `ek9716_flush()` est un détail d'implémentation interne appelé uniquement par `gfx.c` ; il n'est pas destiné à être appelé directement depuis `main.c`. Le paramètre `len` est un **nombre de pixels**, et non un nombre d'octets.

---

## Décisions de conception clés

### Paysage natif — aucune distinction physique/logique

Le panneau EK9716 est monté dans son orientation paysage naturelle. `SCREEN_WIDTH` = `TFT_PANEL_PHYSICAL_WIDTH` = 800 et `SCREEN_HEIGHT` = `TFT_PANEL_PHYSICAL_HEIGHT` = 480. `DISP_EK9716_ORIENTATION_LANDSCAPE` n'applique ni `swap_xy` ni miroir — c'est un pur passthrough. Cela contraste avec `esp32s3_4827s043c`, où le panneau 4,3" est tourné de 90° sur le PCB et nécessite une distinction entre dimensions physiques et logiques. Voir [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour le modèle mathématique complet d'orientation et de rotation.

### Framebuffer PSRAM (interface parallèle RGB)

`esp_lcd_rgb_panel` nécessite un framebuffer persistant en PSRAM (`fb_in_psram = true`). Le moteur DMA scanne en continu ce tampon pour alimenter le bus parallèle RGB — il n'existe pas de commande « send region » comme avec les panneaux SPI. `esp_lcd_panel_draw_bitmap()` copie les nouveaux pixels dans le tampon PSRAM, et l'affichage prend en compte les modifications lors du scan de trame suivant. Cela signifie aussi qu'un seul framebuffer (pas de double buffering) est utilisé pour maintenir la consommation de PSRAM dans des limites raisonnable.

### Convention `gfx.c` partagée entre toutes les cartes

L'API `gfx.c` et sa convention interne big-endian sont identiques octet pour octet sur toutes les cartes de ce dépôt possédant un module d'affichage d'application factory (pibot_pendant_v1_0, esp32s3_4827s043c, esp32s3_8048s043c, esp32s3_8048s050c, etc.). La seule partie spécifique à la carte est le backend `*_flush()` (`ek9716_flush()` ici contre `st7262_flush()`, `ili9341_flush()`, etc. ailleurs). Cette portabilité est intentionnelle et doit être préservée lors du portage vers de nouvelles cartes.

### Aucune dépendance à LVGL

L'application Factory affiche l'intégralité de son menu en utilisant uniquement cette API `gfx` bas niveau. Cela élimine la surcharge d'initialisation de LVGL, maintient une taille binaire minimale pour la partition factory et évite les contraintes de tâches FreeRTOS (LVGL est mono-thread sur le Core 1 dans le firmware principal). Le composant BSP (`esp32s3_8048s070c_bsp`) qui configure LVGL pour le firmware principal est un composant entièrement distinct, non lié au binaire de l'application Factory.

---

## Dépendances et modules associés

```mermaid
graph LR
    THIS["esp32s3_8048s070c_factory_app_display\ngfx.c + ek9716.c"]

    MAIN["esp32s3_8048s070c_factory_app_main\nmain.c - logique du menu & des actions"]
    STOR["esp32s3_8048s070c_factory_app_storage\nsdcard.c - montage/démontage SD"]
    INPUT["esp32s3_8048s070c_factory_app_input\ntactile, boutons, encodeur, buzzer"]
    TOOLS["esp32s3_8048s070c_factory_app_tools\nsnap2png.py, scripts de flash"]
    RGBDRV["display_rgb_drivers\ndisp_ek9716, composant partagé"]
    BSP["esp32s3_8048s070c_bsp\nboard_init + LVGL (firmware principal uniquement)"]
    PIBOT["pibot_pendant_v1_0_factory_app_display\nModule analogue, écran ILI9341 SPI"]

    MAIN -->|"appelle toutes les fonctions gfx_*"| THIS
    THIS -->|"ek9716_flush → disp_ek9716_configure\n+ esp_lcd_panel_draw_bitmap"| RGBDRV
    THIS -.->|"ENABLE_SNAPSHOT :\nsnap_write vers /sdcard"| STOR
    TOOLS -.->|"snap2png.py convertit .raw → .png\ngenerate_font.py régénère la police"| THIS
    BSP -.-|"partage le pilote matériel EK9716 mais\napp & contexte LVGL indépendants"| THIS
    INPUT -->|"les événements tactiles déclenchent des redessins\norchestrés via main.c"| MAIN
    PIBOT -.-|"même contrat d'API gfx.c\nbackend LCD différent"| THIS

    style STOR stroke-dasharray: 5 5
    style TOOLS stroke-dasharray: 5 5
    style BSP stroke-dasharray: 5 5
    style PIBOT stroke-dasharray: 5 5
```

| Module | Relation |
|--------|-------------|
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | **Consommateur.** Appelle toutes les fonctions `gfx_*` pour afficher le menu de récupération factory, les barres de progression et les messages d'état. |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | **Dépendance d'exécution (conditionnelle).** Lorsque `ENABLE_SNAPSHOT` est actif, la carte SD doit être montée avant l'appel à `gfx_snapshot_begin()`. |
| [esp32s3_8048s070c_factory_app_input](esp32s3_8048s070c_factory_app_input.md) | **Pair.** Les événements tactiles pilotent la sélection dans le menu et les demandes de redessin dans `main.c`, et non directement dans ce module. |
| [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) | **Outils de développement.** `snap2png.py` convertit les fichiers de capture `.raw` en PNG ; `generate_font.py` régénère `font12x24.c`. |
| [display_rgb_drivers](display_rgb_drivers.md) | **Pilote matériel.** Fournit le composant partagé `disp_ek9716` (configuration du panneau RGB + init `esp_lcd_rgb_panel`) utilisé par `ek9716.c`. |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | **Matériel partagé, contexte différent.** Le BSP configure le même panneau EK9716 pour une utilisation avec LVGL dans le firmware principal ; l'application factory n'utilise pas le BSP. |
| [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | **Module analogue.** Affichage factory du PiBot Pendant v1.0 (ILI9341 SPI, 240×320). Même contrat d'API `gfx.c` ; backend `ili9341.c` et dimensions d'écran différents. |
