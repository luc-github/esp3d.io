---
title: "Module Factory Graphics"
---

# Module Factory Graphics

Le module `factory_graphics` est une bibliothèque graphique 2D minimale et autonome, utilisée exclusivement par l'**Application Factory**. Elle fournit des primitives de dessin brutes au niveau du pixel qui écrivent directement dans le contrôleur LCD — en contournant complètement LVGL et la pile d'interface du firmware principal — ce qui la rend adaptée aux tests d'usine avant démarrage, aux interfaces de programmation du firmware et à la capture d'instantanés pendant la vérification en production.

Chaque carte prise en charge possède sa propre copie de `gfx.c` qui adapte l'API publique unifiée au pilote LCD et à la taille de police propres à la carte. Le contrat d'API est identique pour toutes les variantes.

> **Modules associés :**
> - [factory_app.md](factory_app.md) — point d'entrée et orchestration de l'Application Factory
> - [factory_lcd_drivers.md](factory_lcd_drivers.md) — fonctions de vidage du pilote LCD propres à la carte, encapsulées par `gfx.c`
> - [factory_core.md](factory_core.md) — couche d'interface qui appelle les helpers `draw_*` qui délèguent à ce module
> - [factory_tools.md](factory_app.md) — outil `snap2png.py` qui convertit les fichiers d'instantanés bruts en images PNG

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Application Factory"
        MAIN["factory_core<br/>(main.c)<br/>draw_header / draw_menu<br/>draw_progress / ..."]
    end

    subgraph "factory_graphics (gfx.c)"
        API["API publique<br/>gfx_init · gfx_clear<br/>gfx_draw_char · gfx_draw_string<br/>gfx_hline · gfx_vline<br/>gfx_rect · gfx_fill_rect"]
        FLUSH["Wrapper gfx_flush()<br/>(interne)"]
        SNAP["Sous-système de capture<br/>gfx_snapshot_begin/end<br/>gfx_snapshot_is_capturing<br/>snap_write() (interne)"]
        LINEBUF["line_buf[SCREEN_WIDTH] statique<br/>uint16_t - aucune allocation sur le tas"]
    end

    subgraph "factory_lcd_drivers"
        ST7796["st7796_flush()<br/>(SPI)"]
        ILI9341["ili9341_flush()<br/>(SPI)"]
        ILI9485["ili9485_flush()<br/>(RGB)"]
        ST7262["st7262_flush()<br/>(RGB parallèle)"]
        RM68120["rm68120_flush()<br/>(I80)"]
        ST7796I80["st7796_i80_flush()<br/>(I80)"]
    end

    subgraph "Polices (à la compilation, par carte)"
        F8["font8x16<br/>(cartes 480x272)"]
        F11["font11x21<br/>(cartes 320x480)"]
        F12["font12x24<br/>(cartes 800x480)"]
    end

    subgraph "Sortie de capture"
        RAWFILE["Fichier .snap brut<br/>sur la carte SD<br/>(RGB565, ordre par lignes)"]
        SNAP2PNG["snap2png.py<br/>(factory_tools)"]
        PNG["Image d'aperçu PNG"]
    end

    MAIN -->|appelle| API
    API --> FLUSH
    API --> LINEBUF
    FLUSH -->|spécifique à la carte| ST7796
    FLUSH -->|spécifique à la carte| ILI9341
    FLUSH -->|spécifique à la carte| ILI9485
    FLUSH -->|spécifique à la carte| ST7262
    FLUSH -->|spécifique à la carte| RM68120
    FLUSH -->|spécifique à la carte| ST7796I80
    FLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    SNAP --> RAWFILE
    RAWFILE --> SNAP2PNG --> PNG
    API -->|recherche de glyphe| F8
    API -->|recherche de glyphe| F11
    API -->|recherche de glyphe| F12
```

---

## Matrice des variantes de carte

Chaque carte possède son propre `gfx.c` sous `boards/<board>/Factory/main/`. L'implémentation est identique dans sa structure ; seuls l'en-tête du pilote LCD et l'en-tête de police inclus diffèrent.

| Carte | Pilote LCD (fonction flush) | Bus | Police | Taille d'écran |
|---|---|---|---|---|
| `esp32_3248s035c` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32_3248s035r` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_4827s043c` | `ili9485_flush()` | RGB | `font8x16` | 480 x 272 |
| `esp32s3_8048_touch_lcd_7` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_8048s043c` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_8048s050c` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_8048s070c` | `st7262_flush()` | RGB parallel | `font12x24` | 800 x 480 |
| `esp32s3_bzm_tft35_gt911` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_hmi43v3` | `rm68120_flush()` | I80 | spécifique à la carte | spécifique à la carte |
| `esp32s3_zx3d50ce02s_usrc_4832` | `st7796_i80_flush()` | I80 | spécifique à la carte | spécifique à la carte |
| `pibot_pendant_v1_0` | `ili9341_flush()` | SPI | board-specific | 240 x 320 |

> **Remarque :** `SCREEN_WIDTH` et `SCREEN_HEIGHT` sont définis dans le `hw_config.h` local à la carte. `gfx.c` ne code jamais en dur les dimensions de l'affichage — toutes les références de taille passent par ces macros.

---

## Relations entre les composants

```mermaid
graph LR
    subgraph "Per-board  boards/board/Factory/main/"
        GFX["gfx.c / gfx.h"]
        LCD["LCD driver .c/.h<br/>(st7796 / ili9341 / st7262 / ...)"]
        FONT["font bitmap .c/.h<br/>(font11x21 / font8x16 / font12x24)"]
        HW["hw_config.h<br/>SCREEN_WIDTH / SCREEN_HEIGHT<br/>FONT_WIDTH / FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
        MAIN_C["main.c<br/>(factory_core)"]
    end

    GFX -->|includes| LCD
    GFX -->|includes| FONT
    GFX -->|includes| HW
    MAIN_C -->|"calls gfx_*()"| GFX
    LCD -->|"SPI / RGB / I80 transfer"| DISPLAY["Physical LCD"]
```

---

## Référence de l'API publique

Toutes les fonctions ci-dessous sont déclarées dans `gfx.h` et ont des signatures identiques pour chaque variante de carte.

### Initialisation

#### `void gfx_init(void)`

Initialise le sous-système graphique. Actuellement un simple placeholder sans effet — la capture d'instantanés est ouverte à la demande via `gfx_snapshot_begin()`. Doit être appelée une fois avant toute autre fonction `gfx_*`.

---

### Dessin des primitives

Toutes les couleurs sont en **RGB565** 16 bits dans l'ordre des octets de l'hôte (natif). Le module gère en interne l'inversion des octets pour les écrans SPI avant l'envoi au matériel.

#### `void gfx_clear(uint16_t color)`

Remplit tout l'écran avec une couleur unie. Utilise le `line_buf` statique et vide une ligne à la fois afin d'éviter de grandes allocations sur la pile.

| Paramètre | Description |
|---|---|
| `color` | Couleur de remplissage RGB565 (ordre des octets de l'hôte) |

---

#### `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)`

Affiche un caractère ASCII unique (0x20-0x7E) à la position en pixels `(x, y)`. Les caractères non imprimables sont remplacés par `?`. Le glyphe est rendu dans un tampon temporaire de la pile (`FONT_WIDTH x FONT_HEIGHT` pixels), puis vidé en un seul appel d'écriture LCD.

| Paramètre | Description |
|---|---|
| `x`, `y` | Coin supérieur gauche de la cellule du caractère, en pixels |
| `c` | Caractère ASCII à afficher |
| `fg` | Couleur de premier plan (encre), RGB565 |
| `bg` | Couleur d'arrière-plan, RGB565 |

**Découpage :** les caractères qui dépasseraient le bord droit ou le bord inférieur sont découpés à la limite de l'écran. Si `x < 0` ou `y < 0`, le caractère est entièrement ignoré.

---

#### `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)`

Affiche une chaîne terminée par un caractère nul en appelant `gfx_draw_char()` pour chaque caractère, en faisant avancer `x` de `FONT_WIDTH` par caractère. S'arrête au bord droit de l'écran sans retour à la ligne.

| Paramètre | Description |
|---|---|
| `x`, `y` | Position de la ligne de base du premier caractère, en pixels |
| `str` | Chaîne ASCII terminée par un caractère nul |
| `fg`, `bg` | Couleurs de premier plan et d'arrière-plan, RGB565 |

---

#### `void gfx_hline(int x, int y, int w, uint16_t color)`

Dessine une ligne horizontale de largeur `w` à partir de `(x, y)`. Remplit `line_buf` avec la couleur et effectue un seul vidage LCD. Découpage aux limites de l'écran.

| Paramètre | Description |
|---|---|
| `x`, `y` | Position de départ |
| `w` | Largeur en pixels |
| `color` | Couleur de la ligne, RGB565 |

---

#### `void gfx_vline(int x, int y, int h, uint16_t color)`

Dessine une ligne verticale de hauteur `h` à partir de `(x, y)`. Effectue un vidage d'un pixel par ligne. Découpage aux limites de l'écran.

| Paramètre | Description |
|---|---|
| `x`, `y` | Position de départ |
| `h` | Hauteur en pixels |
| `color` | Couleur de la ligne, RGB565 |

---

#### `void gfx_rect(int x, int y, int w, int h, uint16_t color)`

Dessine le contour d'un rectangle vide. Composé en interne à partir de quatre appels à `gfx_hline()` et `gfx_vline()` : bord supérieur, bord inférieur, bord gauche, bord droit.

| Paramètre | Description |
|---|---|
| `x`, `y` | Coin supérieur gauche |
| `w`, `h` | Largeur et hauteur en pixels |
| `color` | Couleur du contour, RGB565 |

---

#### `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)`

Dessine un rectangle plein. Remplit `line_buf` avec la couleur une seule fois, puis vide ligne par ligne. Découpage aux limites de l'écran.

| Paramètre | Description |
|---|---|
| `x`, `y` | Coin supérieur gauche |
| `w`, `h` | Largeur et hauteur en pixels |
| `color` | Couleur de remplissage, RGB565 |

---

### API de capture d'instantanés

Le sous-système de capture n'est compilé que si `ENABLE_SNAPSHOT` est défini au moment de la compilation. Lorsque la macro est absente, `gfx_snapshot_begin()` et `gfx_snapshot_end()` renvoient `false` et `gfx_snapshot_is_capturing()` renvoie `false` — toutes les autres fonctions de dessin se comportent normalement.

#### `bool gfx_snapshot_begin(const char *filepath)`

Ouvre un fichier binaire brut à l'emplacement `filepath` (qui doit être un chemin sur un système de fichiers monté, généralement la carte SD) et commence à intercepter tous les appels à `gfx_flush()` afin de recopier les données de pixels dans le fichier en parallèle de la sortie affichée.

Le fichier est immédiatement pré-alloué et mis à zéro à l'ouverture, afin que toute région non redessinée explicitement reste noire au lieu de contenir des données aberrantes.

| Paramètre | Description |
|---|---|
| `filepath` | Chemin complet du fichier de sortie, par ex. `/sdcard/snap0001.snap` |

**Renvoie :** `true` en cas de succès ; `false` si une capture est déjà en cours ou si le fichier ne peut pas être créé (erreur journalisée via `ESP_LOGE`).

**Format de fichier écrit :**
```
Offset  0 : uint32_t  width   (little-endian)
Offset  4 : uint32_t  height  (little-endian)
Offset  8 : uint16_t  pixels[height][width]   native RGB565, row-major
```
Taille totale du fichier : `8 + SCREEN_WIDTH x SCREEN_HEIGHT x 2` octets.

> **Responsabilité de l'appelant :** après avoir appelé `gfx_snapshot_begin()`, l'appelant doit déclencher un redessin complet de l'écran avant d'appeler `gfx_snapshot_end()`. Seules les opérations de dessin effectuées dans cette fenêtre sont capturées.

---

#### `bool gfx_snapshot_end(void)`

Ferme le fichier de capture et arrête l'interception des pixels.

**Renvoie :** `true` en cas de succès ; `false` s'il n'y avait aucune capture en cours.

---

#### `bool gfx_snapshot_is_capturing(void)`

Renvoie `true` si un fichier de capture est actuellement ouvert et que des données de pixels sont en cours de capture.

---

## Flux de données

### Chemin de dessin normal

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as Pilote LCD (st7796 / st7262 / ...)
    participant HW as Écran physique

    APP->>GFX: gfx_draw_string(x, y, "Hello", fg, bg)
    loop par caractère
        GFX->>GFX: gfx_draw_char() - construit char_buf sur la pile
        GFX->>GFX: gfx_flush(x, y, x1, y1, char_buf, count)
        GFX->>LCD: st7796_flush() / st7262_flush() / ...
        LCD->>HW: Transfert de pixels SPI / RGB / I80
    end
```

### Chemin de capture de l'instantané

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as LCD Driver
    participant FILE as SD Card .snap file

    APP->>GFX: gfx_snapshot_begin("/sdcard/snap0001.snap")
    GFX->>FILE: fopen() - write 8-byte header, pre-fill zeros

    note over APP,FILE: Caller triggers a full screen redraw

    APP->>GFX: gfx_clear(BLACK)
    GFX->>GFX: gfx_flush() called per row
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek to row offset, fwrite native RGB565

    APP->>GFX: gfx_draw_string(...)
    GFX->>GFX: gfx_flush() called per character
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek to character region, fwrite

    APP->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()

    note over FILE: .snap file complete on SD card
    note over FILE: factory_tools snap2png.py converts to PNG
```

### Flux d'encodage des couleurs

```mermaid
flowchart LR
    A["Appel d'API<br/>color = RGB565 natif<br/>(ordre des octets de l'hôte)"]
    B["Inversion des octets pour le bus SPI<br/>swapped = (color >> 8) | (color << 8)"]
    C["Stocké dans line_buf / char_buf"]
    D["gfx_flush() vers le pilote LCD<br/>(big-endian sur le bus SPI)"]
    E["snap_write()<br/>inversion inverse vers le format natif<br/>native = (sw >> 8) | (sw << 8)"]
    F["Écrit dans le fichier .snap<br/>(RGB565 natif LE)"]

    A --> B --> C --> D
    C --> E --> F
```

> **Pourquoi deux échanges d'octets ?** Les contrôleurs LCD SPI attendent du RGB565 big-endian sur le fil. Les tampons de rendu contiennent des données déjà échangées, prêtes pour le pilote LCD. L'écrivain de capture reçoit ces mêmes tampons déjà échangés et annule l'échange avant de les stocker sur le disque, ce qui produit du RGB565 little-endian natif que `snap2png.py` peut lire directement, sans aucune transformation supplémentaire.

---

## Notes de conception interne

### Tampon de ligne statique

Un unique `static uint16_t line_buf[SCREEN_WIDTH]` est partagé entre `gfx_clear()`, `gfx_hline()` et `gfx_fill_rect()`. Cela supprime toute allocation sur le tas dans les chemins de rendu critiques et garantit une utilisation de la mémoire prévisible dans l'environnement contraint de l'application d'usine.

Le chemin de dessin des caractères utilise un tampon local sur la **pile** de `FONT_WIDTH x FONT_HEIGHT` pixels (288 octets au maximum pour font12x24). Tous les tampons restent dans les limites d'allocation sûres pour l'environnement d'usine ESP32.

### Aucune dépendance à LVGL

`gfx.c` n'a aucune dépendance à LVGL. C'est volontaire : l'application d'usine démarre avant l'application principale, n'initialise ni l'ordonnanceur ni la tâche LVGL, et a besoin d'une sortie de pixels simple et déterministe avec un surcoût d'initialisation minimal. Pour le système d'interface du firmware principal, voir [display_core.md](ui_core.md).

### Écrêtage

Chaque primitive de dessin valide et écrête les coordonnées avant d'appeler `gfx_flush()`. Les coordonnées qui se trouvent entièrement en dehors de `[0, SCREEN_WIDTH) x [0, SCREEN_HEIGHT)` ne produisent aucune sortie, sans provoquer de plantage.

### Calcul de l'offset d'octet de la capture

```c
long offset = SNAP_HEADER_SIZE + (long)(row * SCREEN_WIDTH + x0) * 2;
fseek(s_snap_file, offset, SEEK_SET);
```

`fseek()` est appelé une fois par ligne mise à jour dans la région dessinée. Ce modèle d'écriture en accès aléatoire permet à chaque appel de dessin (caractères, rectangles) de ne mettre à jour que sa propre région du fichier, sans avoir besoin d'un framebuffer complet en RAM.

### Pré-allocation de la capture

`gfx_snapshot_begin()` écrit toute la zone de pixels `SCREEN_WIDTH x SCREEN_HEIGHT x 2` à zéro, à l'aide d'écritures par blocs de 512 octets. Cela garantit une image complète et valide même si l'appelant ne redessine pas chaque pixel, et évite des données indéfinies dans les régions d'écran non utilisées.

---

## Emplacements des fichiers

```
boards/
├── esp32_3248s035c/Factory/main/gfx.c           ST7796 / font11x21
├── esp32_3248s035r/Factory/main/gfx.c           ST7796 / font11x21
├── esp32s3_4827s043c/Factory/main/gfx.c         ILI9485 / font8x16
├── esp32s3_8048_touch_lcd_7/Factory/main/gfx.c  ST7262  / font12x24
├── esp32s3_8048s043c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s050c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s070c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_bzm_tft35_gt911/Factory/main/gfx.c   ST7796  / font11x21
├── esp32s3_hmi43v3/Factory/main/gfx.c           RM68120 / board-specific font
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c  ST7796 I80 / board-specific font
└── pibot_pendant_v1_0/Factory/main/gfx.c        ILI9341 / board-specific font
```

---

## Résumé des dépendances

```mermaid
graph TD
    GFX["gfx.c"]

    GFX --> GFX_H["gfx.h<br/>déclarations de l'API publique"]
    GFX --> HW_CFG["hw_config.h<br/>SCREEN_WIDTH, SCREEN_HEIGHT<br/>FONT_WIDTH, FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
    GFX --> LCD_DRV["En-tête du pilote LCD de la carte<br/>st7796.h / ili9341.h / st7262.h / ili9485.h / ..."]
    GFX --> FONT_H["En-tête de police<br/>font11x21.h / font8x16.h / font12x24.h<br/>fournit font_get_glyph()"]
    GFX -->|"ENABLE_SNAPSHOT uniquement"| STDIO["stdio.h  errno.h  esp_log.h"]
    GFX --> STRING["string.h - memset pour le pré-remplissage de la capture"]
```

| En-tête / Bibliothèque | Rôle |
|---|---|
| `gfx.h` | Déclarations de l'API publique (incluse par `main.c` et d'autres appelants) |
| `hw_config.h` | Macros de dimensions d'écran et de police (valeurs propres à la carte) |
| `st7796.h` / `ili9341.h` / `st7262.h` / `ili9485.h` | Déclaration de la fonction de vidage du pilote LCD |
| `font11x21.h` / `font8x16.h` / `font12x24.h` | Tables de bitmaps de glyphes et recherche `font*_get_glyph()` |
| `<string.h>` | `memset()` pour le pré-remplissage du fichier de capture |
| `<stdio.h>`, `<errno.h>` | E/S du fichier de capture (`fopen`, `fwrite`, `fseek`, `fclose`) |
| `esp_log.h` | Messages d'état de la capture `ESP_LOGI` / `ESP_LOGE` / `ESP_LOGW` |
