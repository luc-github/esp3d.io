---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_display

Sous-système d'affichage de l'application d'usine ESP32-S3 ZX3D50CE02S USRC 4832. Ce module possède la pile de rendu complète utilisée pendant le test d'usine et la récupération du firmware : un contrôleur ST7796 piloté sur un bus parallèle Intel 8080 8 bits (i80), devant lequel se trouve une bibliothèque graphique logicielle légère. Il fait partie des quatre modules frères qui forment ensemble l'application d'usine complète pour cette carte — voir [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) pour la logique de récupération/menu qui appelle cette couche.

---

## Table des matières

1. [Vue d'ensemble du module](#1-vue-densemble-du-module)
2. [Architecture](#2-architecture)
3. [Composant : pilote ST7796 I80 (`st7796_i80.c`)](#3-composant--pilote-st7796-i80-st7796_i80c)
4. [Composant : bibliothèque graphique GFX (`gfx.c`)](#4-composant--bibliothèque-graphique-gfx-gfxc)
5. [Flux de données](#5-flux-de-données)
6. [Sous-système de snapshot](#6-sous-système-dinstantanés)
7. [Référence de configuration](#7-référence-de-configuration)
8. [Dépendances entre modules](#8-dépendances-entre-modules)
9. [Comparaison avec les autres modules d'affichage](#9-comparaison-avec-les-autres-modules-daffichage)

---

## 1. Vue d'ensemble du module

| Propriété | Valeur |
|---|---|
| **Carte** | ESP32-S3 · ZX3D50CE02S USRC 4832 |
| **Contrôleur d'affichage** | ST7796 |
| **Interface de bus** | Parallèle Intel 8080 8 bits (i80) |
| **Résolution** | 480 × 320 px (paysage) |
| **Format de couleur** | RGB565, ordre des éléments BGR |
| **Endianness sur le bus** | Big-endian (octets inversés avant le transfert) |
| **Fichiers source** | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` |
| | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c` |
| **Pilote matériel partagé** | `hardware/drivers_video_i80/disp_st7796_i80/` |

### Philosophie de conception

L'application d'usine n'utilise pas LVGL. Elle utilise à la place une pile graphique minimale et autonome, sans aucune allocation dynamique et avec une empreinte RAM très réduite :

- Un **tampon de ligne statique** (`line_buf[SCREEN_WIDTH]`) dans `gfx.c` est réutilisé pour chaque écriture de ligne.
- Un **tampon intermédiaire statique** (`scratch[SCREEN_WIDTH]`) dans `st7796_i80_flush()` conserve la ligne après inversion des octets avant le passage au DMA.
- Un **sémaphore binaire** sérialise les transferts asynchrones consécutifs afin qu'aucun des tampons ne soit écrasé pendant qu'une transaction DMA est en cours.

---

## 2. Architecture

### 2.1 Position du module dans l'application d'usine

```mermaid
graph TD
    subgraph esp32s3_zx3d50ce02s_usrc_4832_factory_app["Application d'usine"]
        RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery\n(main.c - menu, OTA, logique de mise à jour)"]
        DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display\n◀ CE MODULE ▶\n(gfx.c + st7796_i80.c)"]
        INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input\n(buttons.c, encoder.c, touch.c)"]
        FLASH["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools\n(flash_all.py, flash_factory.py)"]
    end

    RECOVERY -->|"appels de dessin gfx_*"| DISPLAY
    RECOVERY -->|"lit les événements"| INPUT
    FLASH -.->|"script de flashage"| RECOVERY
```

### 2.2 Pile interne des composants

```mermaid
graph TD
    GFX["gfx.c\nSoftware graphics library\n─────────────────\ngfx_clear / gfx_fill_rect\ngfx_draw_char / gfx_draw_string\ngfx_hline / gfx_vline / gfx_rect\ngfx_snapshot_begin/end"]

    I80["st7796_i80.c\nI80 bus driver wrapper\n─────────────────\nst7796_i80_init()\nst7796_i80_flush()\nst7796_i80_flush_ready_cb() ← ISR"]

    HW["disp_st7796_i80 (shared hardware component)\nhardware/drivers_video_i80/disp_st7796_i80/\n─────────────────\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]

    ESPIDF["ESP-IDF esp_lcd i80 bus\nesp_lcd_panel_draw_bitmap()"]

    PANEL["ST7796 Panel (hardware)\n480 × 320 · BGR · 8-bit i80"]

    GFX -->|"st7796_i80_flush(x0,y0,x1,y1,data,len)"| I80
    I80 -->|"disp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"| HW
    HW -->|"esp_lcd_new_i80_bus()\nnew_panel_st7796()"| ESPIDF
    ESPIDF -->|"DMA / parallel write"| PANEL
    PANEL -.->|"transfer-done ISR"| I80
```

---

## 3. Composant : pilote ST7796 I80 (`st7796_i80.c`)

### 3.1 Responsabilités

| Préoccupation | Solution |
|---|---|
| Initialisation du bus | Enveloppe `disp_st7796_i80_configure()` avec les constantes de broches et de temporisation propres à la carte, issues de `hw_config.h` |
| Synchronisation des transferts asynchrones | Sémaphore binaire — donné à l'init, pris à chaque entrée de flush, rendu depuis l'ISR |
| Ordre des octets | `gfx.c` produit du RGB565 big-endian ; ce pilote rétablit l'endianness native avant le passage au DMA |
| Poignée de panneau | Obtenue une seule fois après `disp_st7796_i80_configure()` puis mise en cache dans `s_panel` |

### 3.2 Variables d'état

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static SemaphoreHandle_t      s_flush_done_sem = NULL;
```

`s_panel` est valide après un `st7796_i80_init()` réussi. `s_flush_done_sem` est un sémaphore binaire initialisé à l'état *donné*, de sorte que le tout premier flush ne se bloque jamais.

### 3.3 API publique

#### `st7796_i80_init()`

```c
esp_err_t st7796_i80_init(void);
```

Effectue la configuration unique :

1. Crée le sémaphore binaire et le donne à l'avance.
2. Remplit un `disp_st7796_i80_config_t` avec les constantes matérielles de la carte :
   - **Bus de données 8 bits** — broches `TFT_DATA_PIN_0 … TFT_DATA_PIN_7` ; les 8 derniers emplacements de `data_gpio_nums` sont complétés avec `-1`.
   - **Broches de contrôle** — `TFT_DC_PIN`, `TFT_WR_PIN`, `TFT_CS_PIN`, `TFT_RST_PIN`.
   - **Horloge** — `TFT_PCLK_FREQ_HZ` ; `trans_queue_depth = 10`.
   - **Panneau** — ordre des éléments BGR, 16 bpp, reset actif à l'état bas, orientation paysage.
   - `max_transfer_bytes = SCREEN_WIDTH * 2` (une ligne à la fois).
3. Appelle `disp_st7796_i80_configure()` en passant `st7796_i80_flush_ready_cb` comme ISR de fin de transfert.
4. Récupère la poignée de panneau via `disp_st7796_i80_get_panel_handle()`.

Renvoie `ESP_OK` en cas de succès ; `ESP_ERR_NO_MEM` si la création du sémaphore échoue ; `ESP_FAIL` si la poignée de panneau est nulle.

#### `st7796_i80_flush()`

```c
void st7796_i80_flush(uint16_t x0, uint16_t y0,
                       uint16_t x1, uint16_t y1,
                       const uint16_t *data, size_t len);
```

Transfère une région rectangulaire (toujours une ligne en pratique) vers le panneau :

1. **Prend** `s_flush_done_sem` — se bloque jusqu'à la fin du DMA précédent.
2. **Inverse les octets** de jusqu'à `SCREEN_WIDTH` pixels depuis `data` vers le tampon statique `scratch[]` :
   `scratch[i] = (v >> 8) | (v << 8)` — convertit du RGB565 big-endian vers l'endianness native.
3. Appelle `esp_lcd_panel_draw_bitmap()` avec `scratch` comme source.

`len` est un **nombre de pixels**, et non un nombre d'octets. Plafonné à `SCREEN_WIDTH` par mesure de sécurité.

### 3.4 Callback d'ISR

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void);
```

Déclenché par le pilote du bus i80 lorsqu'un transfert DMA se termine. Appelle `xSemaphoreGiveFromISR()` et émet `portYIELD_FROM_ISR()` si une tâche de priorité supérieure a été réveillée. Placé en IRAM (`IRAM_ATTR`) pour respecter les exigences d'emplacement des ISR d'ESP-IDF.

### 3.5 Cycle de vie du sémaphore

```mermaid
sequenceDiagram
    participant INIT  as st7796_i80_init()
    participant FLUSH as st7796_i80_flush()
    participant ISR   as flush_ready_cb (ISR)
    participant SEM   as Sémaphore binaire

    INIT->>SEM: xSemaphoreCreateBinary()
    INIT->>SEM: xSemaphoreGive()  [pré-donné]

    Note over FLUSH,SEM: Premier flush - continue immédiatement
    FLUSH->>SEM: xSemaphoreTake()  [disponible → pris]
    FLUSH->>FLUSH: inversion des octets dans scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()

    Note over FLUSH,SEM: Deuxième flush - attend le DMA
    FLUSH->>SEM: xSemaphoreTake()  [se bloque jusqu'au déclenchement de l'ISR]
    FLUSH->>FLUSH: inversion des octets dans scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()
```

---

## 4. Composant : Bibliothèque graphique GFX (`gfx.c`)

### 4.1 Responsibilities

`gfx.c` est la seule surface de dessin exposée au reste de l'application d'usine. Elle gère le tampon de lignes partagé, effectue tout l'écrêtage, traite l'inversion des octets au niveau du remplissage de couleur, et optionnellement reproduit chaque écriture dans un fichier d'instantané sur la carte SD.

### 4.2 État interne

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* reused across every draw call */
```

Toutes les valeurs de couleur stockées dans `line_buf` et dans le `char_buf` propre à chaque appel sont pré-inversées en big-endian avant d'être passées à `gfx_flush()`.

### 4.3 Enveloppe de flush interne

```c
static void gfx_flush(int x0, int y0, int x1, int y1,
                       const uint16_t *data, int count);
```

C'est le **seul chemin** par lequel les pixels atteignent le matériel :

- Appelle toujours `st7796_i80_flush()`.
- Lorsque `ENABLE_SNAPSHOT` est défini, appelle aussi `snap_write()`.

### 4.4 API publique

Tous les paramètres de couleur sont des valeurs **RGB565 natives** (les appelants n'inversent pas les octets). La bibliothèque gère l'endianness en interne.

#### `gfx_init()`

```c
void gfx_init(void);
```

Actuellement sans effet. L'état du snapshot est géré à la demande. Fourni pour la symétrie de l'API avec les implémentations des autres cartes.

#### `gfx_clear()`

```c
void gfx_clear(uint16_t color);
```

Remplit tout l'affichage avec `color`. Inverse les octets de la couleur une seule fois, remplit `line_buf` avec cette valeur, puis envoie la même ligne `SCREEN_HEIGHT` fois.

#### `gfx_draw_char()`

```c
void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg);
```

Affiche un caractère unique à partir de la police bitmap intégrée 8 × 16 (`font8x16`) :

1. Plafonne `c` dans la plage imprimable `[0x20, 0x7E]` ; le remplace par `'?'` sinon.
2. Recherche le glyphe via `font8x16_get_glyph(c)`.
3. Développe chaque bit dans un tampon de pixels local de `FONT_WIDTH × FONT_HEIGHT` en utilisant les valeurs pré-inversées `fg_swap`/`bg_swap`.
4. Découpe `x1`/`y1` aux limites de l'écran et envoie le glyphe entier en un seul appel.

#### `gfx_draw_string()`

```c
void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg);
```

Appelle `gfx_draw_char()` pour chaque caractère, en faisant avancer `x` de `FONT_WIDTH`. S'arrête lorsque `x + FONT_WIDTH > SCREEN_WIDTH`.

#### `gfx_hline()`

```c
void gfx_hline(int x, int y, int w, uint16_t color);
```

Dessine une ligne horizontale. Découpe aux limites de l'écran, remplit `line_buf[0..w-1]` avec la couleur inversée, puis l'envoie comme une seule ligne.

#### `gfx_vline()`

```c
void gfx_vline(int x, int y, int h, uint16_t color);
```

Dessine une ligne verticale. Chaque pixel fait l'objet d'un appel `gfx_flush()` distinct d'un pixel (une ligne par itération).

#### `gfx_rect()`

```c
void gfx_rect(int x, int y, int w, int h, uint16_t color);
```

Dessine un rectangle creux à l'aide de quatre appels de ligne :

```c
gfx_hline(x,     y,     w, color);   // top
gfx_hline(x,     y+h-1, w, color);   // bottom
gfx_vline(x,     y,     h, color);   // left
gfx_vline(x+w-1, y,     h, color);   // right
```

#### `gfx_fill_rect()`

```c
void gfx_fill_rect(int x, int y, int w, int h, uint16_t color);
```

Remplit un rectangle plein. Après découpe, remplit `line_buf[0..w-1]` une fois puis l'envoie `h` fois (un appel par ligne).

### 4.5 Flux des appels de dessin

```mermaid
flowchart TD
    CALLER["Recovery / main.c\n(draw_header, draw_menu, draw_progress …)"]

    subgraph gfx["gfx.c"]
        PRIM["Fonctions primitives\ngfx_clear / gfx_fill_rect\ngfx_hline / gfx_vline / gfx_rect\ngfx_draw_char / gfx_draw_string"]
        SWAP["Inversion des octets de la couleur\nswapped = (color >> 8) | (color << 8)"]
        FILL["Remplir line_buf ou char_buf"]
        GFLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    end

    subgraph driver["st7796_i80.c"]
        TAKE["xSemaphoreTake(s_flush_done_sem)"]
        BSWAP["Inversion des octets des pixels dans scratch[]"]
        DMA["esp_lcd_panel_draw_bitmap()"]
        ISR["flush_ready_cb() ISR\nxSemaphoreGiveFromISR()"]
    end

    SNAP["snap_write()\n(seulement si ENABLE_SNAPSHOT)"]

    CALLER --> PRIM
    PRIM --> SWAP --> FILL --> GFLUSH
    GFLUSH -->|"st7796_i80_flush()"| TAKE
    GFLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    TAKE --> BSWAP --> DMA
    DMA -.->|"transfert terminé"| ISR
```

---

## 5. Flux de données

### 5.1 Couleur des pixels à travers la pile

Chaque couche ajoute ou retire une inversion d'octets. L'effet net est que le ST7796 reçoit toujours du RGB565 en endianness native avec un ordre des éléments BGR.

```mermaid
flowchart LR
    A["Appelant\nRGB565 natif\np. ex. 0xF800 = rouge"]
    B["gfx.c\nÉchange d'octets → big-endian\n0x00F8"]
    C["line_buf / char_buf\nRGB565 big-endian\ndans la SRAM"]
    D["st7796_i80_flush()\nÉchange d'octets → natif\n0xF800 dans scratch[]"]
    E["esp_lcd_panel_draw_bitmap()\nDMA → bus i80 8 bits\nendian natif"]
    F["Panneau ST7796\nOrdre des éléments BGR\nAffichage correct"]

    A -->|"(c>>8)|(c<<8)"| B
    B --> C
    C -->|"transmis comme data[]"| D
    D -->|"(v>>8)|(v<<8)"| E
    E --> F
```

> **Pourquoi un double échange ?** `gfx.c` suit la convention big-endian partagée par le `gfx.c` de toutes les autres cartes de ce projet (à l'origine écrit pour des panneaux SPI). Le pilote i80 annule l'échange avant le transfert au DMA. Cela garde la couche graphique uniforme sur toutes les cartes tout en s'adaptant au niveau de la couche de transport.

### 5.2 Disposition mémoire du tampon statique

```
SRAM : line_buf[SCREEN_WIDTH]       480 × uint16_t = 960 octets  (statique dans gfx.c)
SRAM : scratch[SCREEN_WIDTH]        480 × uint16_t = 960 octets  (statique local dans st7796_i80_flush)

RAM statique totale pour les tampons de rendu : 1 920 octets
Aucune allocation dynamique dans l'ensemble du chemin de rendu.
```

---

## 6. Sous-système d'instantanés

Lors de la compilation avec `-DENABLE_SNAPSHOT`, chaque pixel envoyé à l'affichage est également écrit dans un fichier binaire brut. Cela sert lors des tests en usine à capturer l'état de l'écran sans caméra physique.

### 6.1 Format du fichier

```
Décalage    Taille    Type          Description
──────      ────      ──────────    ──────────────────────────────────────────
0           4 octets  uint32_t LE   Largeur en pixels  (= SCREEN_WIDTH)
4           4 octets  uint32_t LE   Hauteur en pixels (= SCREEN_HEIGHT)
8           W×H×2     uint16_t[]    RGB565 brut, endian natif, ordre par lignes,
                                    origine en haut à gauche
```

Taille totale du fichier : `8 + 480 × 320 × 2 = 307 208 bytes` (≈ 300 Ko).

### 6.2 API publique des instantanés

```c
bool gfx_snapshot_begin(const char *filepath);  // open file, write header, zero-fill pixel area
bool gfx_snapshot_end(void);                    // flush and close file
bool gfx_snapshot_is_capturing(void);           // true while file is open
```

`gfx_snapshot_begin()` pré-remplit toute la zone de pixels avec des zéros, afin que toute région non dessinée apparaisse en noir plutôt que sous forme de données non initialisées.

### 6.3 `snap_write()` interne

```c
static void snap_write(int x0, int y0, int x1, int y1,
                        const uint16_t *data_swapped, int count);
```

Appelé depuis `gfx_flush()` pour chaque ligne lorsqu'une capture est active. Il se positionne à l'offset de fichier correct pour chaque ligne et annule l'échange d'octets des pixels big-endian entrants pour revenir à l'endian natif avant de les écrire :

```
file_offset = SNAP_HEADER_SIZE + (row × SCREEN_WIDTH + x0) × sizeof(uint16_t)
```

### 6.4 Séquence de capture d'instantané

```mermaid
sequenceDiagram
    participant MAIN as main.c (module de récupération)
    participant GFX  as gfx.c
    participant FILE as Fichier d'instantané (carte SD)
    participant HW   as Écran ST7796

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snap_001.raw")
    GFX->>FILE: fopen(), écrit l'en-tête de 8 octets
    GFX->>FILE: remplissage à zéro de 307 200 octets
    Note over GFX: s_snap_file != NULL

    loop Redessin complet de l'écran
        MAIN->>GFX: gfx_clear() / gfx_fill_rect() / draw_header() …
        GFX->>HW: st7796_i80_flush(pixels de la ligne)
        GFX->>FILE: snap_write(pixels de la ligne, rétablis en endian natif)
    end

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()
    Note over GFX: s_snap_file = NULL
```

---

## 7. Référence de configuration

Toutes les constantes de broches matérielles et la géométrie de l'affichage sont définies dans `hw_config.h` (spécifique à la carte, et non partie de ce module). Les symboles utilisés par ce module sont :

| Symbole | Utilisé dans | Signification |
|---|---|---|
| `SCREEN_WIDTH` | `gfx.c`, `st7796_i80.c` | Résolution horizontale (480) |
| `SCREEN_HEIGHT` | `gfx.c` | Résolution verticale (320) |
| `TFT_DC_PIN` | `st7796_i80_init()` | GPIO de sélection Données/Commande |
| `TFT_WR_PIN` | `st7796_i80_init()` | Write-strobe GPIO |
| `TFT_CS_PIN` | `st7796_i80_init()` | Chip-select GPIO |
| `TFT_RST_PIN` | `st7796_i80_init()` | Reset GPIO |
| `TFT_DATA_PIN_0..7` | `st7796_i80_init()` | GPIO du bus de données parallèle 8 bits |
| `TFT_PCLK_FREQ_HZ` | `st7796_i80_init()` | Fréquence de l'horloge de pixels i80 |
| `FONT_WIDTH` | `gfx.c` | Largeur du glyphe en pixels (8) |
| `FONT_HEIGHT` | `gfx.c` | Hauteur du glyphe en pixels (16) |
| `FONT_BYTES_PER_ROW` | `gfx.c` | Octets par ligne de glyphe (1 pour une police de 8 de large) |
| `ENABLE_SNAPSHOT` | `gfx.c` (facultatif) | Drapeau de compilation pour activer la capture d'instantané SD |

---

## 8. Dépendances entre modules

### 8.1 Diagramme de dépendances

```mermaid
graph TD
    subgraph THIS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"]
        GFX["gfx.c"]
        I80["st7796_i80.c"]
    end

    subgraph SHARED_HW["display_drivers_i80 (shared hardware component)"]
        DRV["disp_st7796_i80/\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]
    end

    subgraph FONTS["font assets"]
        FONT["font8x16.h\nfont8x16_get_glyph()"]
    end

    subgraph BOARD_CFG["board configuration"]
        HWCFG["hw_config.h\npin assignments, resolution"]
    end

    subgraph RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery"]
        MAIN["main.c\ndraw_header(), draw_menu()\ndraw_progress(), …"]
    end

    subgraph LOG["factory logging"]
        FLOG["factory_log.h\nFACTORY_LOGD()"]
    end

    MAIN -->|"calls gfx_* API"| GFX
    GFX -->|"calls st7796_i80_flush()"| I80
    GFX --> FONT
    GFX --> HWCFG
    I80 -->|"disp_st7796_i80_configure()"| DRV
    I80 --> HWCFG
    I80 --> FLOG
    DRV -->|"ESP-IDF esp_lcd i80 bus"| ESPIDF["ESP-IDF esp_lcd"]
```

### 8.2 Résumé de l'interface d'exécution

| Appelant | Fonction | Rôle |
|---|---|---|
| `main.c` (module de récupération) | `gfx_init()` | Initialisation unique au démarrage |
| `main.c` | `gfx_clear()` | Efface l'écran entre les états |
| `main.c` | `gfx_fill_rect()` | Régions d'arrière-plan, barres de progression |
| `main.c` | `gfx_draw_string()` | Étiquettes, texte d'état |
| `main.c` | `gfx_rect()` | Bordures des éléments de menu |
| `main.c` | `gfx_hline()` / `gfx_vline()` | Séparateurs, indicateurs |
| `main.c` | `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `gfx_snapshot_is_capturing()` | Capture d'instantané d'usine |
| `gfx.c` | `st7796_i80_init()` | Appelé une seule fois lors de l'initialisation de la carte |
| `gfx.c` | `st7796_i80_flush()` | Transfert des pixels ligne par ligne |

---

## 9. Comparaison avec les autres modules d'affichage

La couche d'affichage de l'application d'usine suit le même schéma à deux fichiers (`gfx.c` + un wrapper de pilote de panneau) sur toutes les cartes de ce projet. L'implémentation de cette carte se distingue par son **bus parallèle i80 8 bits** et sa **conception asynchrone à sémaphore**, qu'elle partage sur le principe avec la carte HMI43v3 (panneau RM68120 i80 16 bits).

| Module | Contrôleur | Bus | Échange d'octets dans le pilote | Sémaphore asynchrone | Remarques |
|---|---|---|---|---|---|
| **Ce module** (zx3d50ce02s) | ST7796 | i80 8 bits | ✅ | ✅ sémaphore binaire | 8 broches de données + 8 broches de remplissage `-1` ; broche CS utilisée ; ordre BGR |
| [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) | RM68120 | i80 16 bits | ✅ | ✅ (même schéma d'ISR) | Bus 16 bits ; pas de broche CS ; ordre RGB |
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | N/A | N/A | Les transferts SPI sont synchrones |
| `esp32_3248s035r` / `esp32_3248s035c` | ST7796 | SPI | N/A | N/A | Même contrôleur, voie SPI |
| `esp32s3_8048s043c` / `esp32s3_8048s050c` | ST7262 | RGB parallèle | N/A | ✅ événement vsync | Les panneaux RGB utilisent un callback vsync, et non une ISR de fin de transfert |
| `esp32s3_4827s043c` | ILI9485 | RGB parallèle | N/A | ✅ événement vsync | Même schéma vsync que les cartes ST7262 |

### Comparaison des types de bus

```mermaid
flowchart LR
    subgraph SPI["Cartes SPI\n(synchrones)"]
        direction TB
        S1["gfx.c"] -->|"écriture SPI bloquante\n(retourne une fois terminé)"| S2["LCD"]
    end
    subgraph I80["Cartes i80 - ce module\n(DMA asynchrone)"]
        direction TB
        I1["gfx.c"] -->|"écriture DMA mise en file"| I2["ISR i80\n(libération du sémaphore)"] -->|"le flush suivant débloque"| I3["LCD"]
    end
    subgraph RGB["Cartes RGB parallèle\n(vsync asynchrone)"]
        direction TB
        R1["gfx.c"] -->|"écriture dans le framebuffer"| R2["DMA vsync\n(callback d'événement)"] --> R3["LCD"]
    end
```

Pour le pilote matériel partagé qui sert ce module, consultez la documentation du module [`display_drivers_i80`](display_drivers_i80.md).

---

*Ce module fait partie du groupe `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Pour les sous-systèmes associés, voir :*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — entrées bouton, encodeur et tactile*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) — logique de récupération OTA et système de menu*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — scripts de flashage d'usine*
- *[`display_drivers_i80`](display_drivers_i80.md) — pilotes matériels partagés ST7796 i80 et RM68120*
