---
title: "esp32s3_bzm_tft35_gt911_factory_app_display"
---

# esp32s3_bzm_tft35_gt911_factory_app_display

Sous-système d'affichage pour l'application de récupération Factory sur la carte **ESP32-S3 BZM TFT 3.5"** (variante tactile capacitif GT911). Il fournit une pile à deux couches — une API de dessin (`gfx.c`) posée au-dessus d'un pilote SPI ST7796 autonome minimal (`st7796.c`) — que l'application factory utilise pour afficher son interface de menu interactive, ses indicateurs de progression et ses écrans de diagnostic. Un sous-système d'instantané facultatif (compilé lorsque `ENABLE_SNAPSHOT` est défini) détourne chaque image rendue vers un fichier brut sur la carte SD afin que l'outil `snap2png.py` puisse produire une piste d'audit PNG.

---

## Table des matières

1. [Aperçu de l'architecture](#aperçu-de-larchitecture)
2. [Description des composants](#description-des-composants)
   - [gfx.c — couche d'abstraction graphique](#gfxc--couche-dabstraction-graphique)
   - [st7796.c — pilote d'affichage SPI ST7796](#st7796c--pilote-daffichage-spi-st7796)
3. [Référence de l'API](#référence-de-lapi)
   - [API de dessin (gfx.h)](#api-de-dessin-gfxh)
   - [API du pilote (st7796.h)](#api-du-pilote-st7796h)
4. [Flux de données](#flux-de-données)
   - [Chemin de rendu normal](#chemin-de-rendu-normal)
   - [Chemin de capture d'instantané](#chemin-de-capture-dinstantané)
5. [Format du fichier d'instantané](#format-du-fichier-de-capture)
6. [Séquence d'initialisation du ST7796](#séquence-dinitialisation-du-st7796)
7. [Conception mémoire](#conception-mémoire)
8. [Configuration matérielle](#configuration-matérielle)
9. [Encodage des couleurs et ordre des octets](#encodage-des-couleurs-et-ordre-des-octets)
10. [Relations entre les modules](#relations-entre-les-modules)

---

## Aperçu de l'architecture

Le module est une pile d'affichage autonome, isolée du système d'interface utilisateur basé sur LVGL du firmware principal. Il fonctionne entièrement dans le contexte de la tâche unique de l'application factory — pas de LVGL, pas de callbacks DMA, pas de files FreeRTOS. Toutes les transactions SPI utilisent un polling synchrone (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Factory Application (esp32s3_bzm_tft35_gt911_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        GFX["gfx.c\nGraphics Abstraction Layer\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Snapshot Subsystem\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ST77["st7796.c\nST7796 SPI Driver\n───────────────────────\nst7796_init / st7796_flush\nst7796_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI Master\n(polling mode, SPI3_HOST)"]
        TFT["ST7796 TFT\n320×480 RGB565\n(portrait mode)"]
        SD["SD Card\n(snapshot files)"]
        FONT["font11x21\n11×21 bitmap font"]
    end

    MAIN -->|"gfx_* calls"| GFX
    GFX -->|"gfx_flush() wrapper"| ST77
    GFX -.->|"snap_write()\n[if capturing]"| SNAP
    SNAP -.->|"fwrite()"| SD
    GFX --> FONT
    ST77 -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Responsabilités des couches

| Couche | Fichier | Rôle |
|-------|------|------|
| **API de dessin** | `gfx.c` | Primitives au niveau pixel ; gestion de l'inversion des octets ; détournement vers l'instantané |
| **Pilote matériel** | `st7796.c` | Configuration du bus SPI ; séquences de registres ST7796 ; transfert DMA par blocs |
| **Données de police** | `font11x21.h` | Police bitmap 11×21 intégrée accessible via `font11x21_get_glyph()` |
| **Configuration des broches** | `hw_config.h` | Macros GPIO/SPI `TFT_*` ; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Description des composants

### gfx.c — couche d'abstraction graphique

`gfx.c` fournit le vocabulaire de dessin complet utilisé par le moteur de rendu de l'interface de l'application factory. Ses priorités de conception sont :

- **Aucune allocation dynamique** dans le chemin de dessin critique — un `static uint16_t line_buf[SCREEN_WIDTH]` (640 octets en mode portrait) est réutilisé pour toutes les opérations de ligne, de remplissage et d'effacement.
- **Inversion des octets uniforme** — chaque valeur de couleur est inversée, de l'endianness de l'hôte vers le big-endian SPI (le format de transmission du ST7796), une seule fois, avant d'être écrite dans `line_buf` ou `char_buf`.
- **Détournement d'instantané transparent** — le wrapper interne unique `gfx_flush()` appelle à la fois `st7796_flush()` et (lors de la capture) `snap_write()`, afin qu'aucun point d'appel de dessin n'ait à connaître l'instantané.

`gfx_init()` est volontairement vide. Le pilote ST7796 doit être initialisé séparément via `st7796_init()` avant tout appel de dessin.

#### Sous-système d'instantané (`ENABLE_SNAPSHOT`)

Lorsque `ENABLE_SNAPSHOT` est défini à la compilation, `gfx.c` gagne un détournement de framebuffer vers un fichier :

- `gfx_snapshot_begin(filepath)` ouvre un fichier, écrit un en-tête de 8 octets (largeur + hauteur en `uint32_t` LE) et pré-remplit la région de pixels avec des zéros (noir). L'appelant doit ensuite effectuer un **redessin complet de l'écran** pour remplir le fichier.
- Chaque appel ultérieur à `gfx_flush()` écrit ses données de pixels dans le fichier ouvert via `snap_write()`, en restaurant l'ordre des octets depuis le big-endian SPI vers le RGB565 natif.
- `gfx_snapshot_end()` ferme le fichier.
- `snap_write()` utilise `fseek` pour positionner chaque ligne au bon décalage dans le fichier (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), ce qui permet aux mises à jour de régions partielles d'atterrir dans la bonne ligne sans nécessiter un tampon intermédiaire complet.

Le fichier d'instantané brut est traité hors ligne par le script `snap2png.py` de [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md), qui lit les dimensions de l'en-tête et convertit le flux de pixels RGB565 en un PNG standard.

---

### st7796.c — pilote d'affichage SPI ST7796

`st7796.c` est un pilote SPI minimal, réservé à l'application factory, destiné au contrôleur TFT ST7796. Il n'utilise **pas** le pilote matériel partagé de [`display_spi_drivers`](display_spi_drivers.md) (`hardware/common/drivers/disp_st7796/`) ; il fournit à la place une implémentation légère et autonome, adaptée à l'environnement factory (pas de LVGL, pas d'abstraction de l'API de panneau `esp_lcd`, pas de dépendance vis-à-vis des journaux ESP3D-X).

**Choix de conception clés :**

- Utilise `spi_device_polling_transmit` — synchrone, sans dépendance de callback DMA, latence prévisible dans un contexte à tâche unique non sensible au temps réel.
- Émet `spi_bus_free()` avant `spi_bus_initialize()` pour gérer le cas où le périphérique SPI3 conserve un état après la réinitialisation logicielle du firmware principal vers la partition factory.
- Les données de pixels sont envoyées par **blocs de 4096 octets** afin de rester dans les limites de taille des transferts DMA SPI.
- Le rétroéclairage reste éteint (`gpio_set_level(TFT_LED, 0)`) pendant `st7796_init()` pour empêcher l'utilisateur de voir des images d'initialisation partielles ; l'appelant l'active ensuite avec `st7796_backlight(true)`.
- Les octets de réglage du gamma (commandes `0xE0`/`0xE1`) reprennent les valeurs utilisées par le pilote ST7796 de production dans `hardware/common/drivers/disp_st7796/st7796.c`, garantissant une cohérence visuelle entre l'application factory et le firmware principal.
- La broche GPIO DC (Data/Command) est pilotée directement par `lcd_cmd()` (DC=0) et `lcd_data()` (DC=1) avant chaque transaction SPI.

---

## Référence de l'API

### API de dessin (gfx.h)

Toutes les coordonnées sont exprimées en pixels par rapport au coin supérieur gauche `(0, 0)`. Toutes les fonctions découpent silencieusement les tracés aux limites de l'écran — aucun appel n'entraîne de transfert SPI hors limites. Les couleurs sont exprimées en RGB565 natif (endianness de l'hôte) ; le wrapper interne `gfx_flush()` gère l'inversion des octets SPI de manière transparente.

**Aides pour les couleurs :**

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
| `gfx_init` | `void gfx_init(void)` | Espace réservé ; actuellement sans effet. Appelez `st7796_init()` séparément avant de dessiner. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Remplit tout l'écran avec une couleur RGB565 unie. Envoie un flush par ligne complète (480 appels en mode portrait). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Affiche un caractère 11×21 unique en `(x, y)` avec des couleurs de premier plan et d'arrière-plan. Les caractères non imprimables sont remplacés par `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Affiche une chaîne terminée par un caractère nul de gauche à droite. S'arrête lorsque le caractère suivant dépasserait `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Dessine une ligne horizontale de largeur `w` à partir de `(x, y)`. Un seul appel à `gfx_flush()`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Dessine une ligne verticale de hauteur `h` à partir de `(x, y)`. Envoie **un pixel par appel à flush** — évitez les lignes très hautes dans les chemins critiques pour les performances. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Dessine le contour d'un rectangle vide à l'aide de 2 hlines + 2 vlines. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Dessine un rectangle plein, un flush par ligne complète. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Nécessite `ENABLE_SNAPSHOT`)* Ouvre un fichier de capture brut. Retourne `false` si une capture est déjà en cours ou si le fichier ne peut pas être créé. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Nécessite `ENABLE_SNAPSHOT`)* Ferme le fichier de capture. Retourne `false` si aucune capture n'est en cours. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Nécessite `ENABLE_SNAPSHOT`)* Retourne `true` si un fichier d'instantané est actuellement ouvert. |

### API du pilote (st7796.h)

| Fonction | Signature | Description |
|----------|-----------|-------------|
| `st7796_init` | `esp_err_t st7796_init(void)` | Configure les broches GPIO, initialise le bus et le périphérique SPI sur SPI3_HOST, exécute la séquence de démarrage du ST7796. Retourne `ESP_OK` en cas de succès. |
| `st7796_backlight` | `void st7796_backlight(bool on)` | Active (`true`) ou désactive (`false`) la broche GPIO du rétroéclairage du TFT (GPIO 48). |
| `st7796_flush` | `void st7796_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Définit la fenêtre d'adresses CASET/RASET et transmet `len` pixels RGB565 en blocs DMA de 4096 octets. Les données doivent déjà être dans l'ordre des octets big-endian SPI. |

Les fonctions statiques `lcd_cmd()`, `lcd_data()` et `lcd_data_byte()` sont internes à `st7796.c` et ne font pas partie de l'interface publique.

---

## Flux de données

### Chemin de rendu normal

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant S as ESP-IDF SPI
    participant D as ST7796 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop for each row
        G->>G: byte-swap color into line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>ST: st7796_flush(x0, y0, x1, y1, data, len)
        ST->>S: lcd_cmd(0x2A) - CASET (column address)
        ST->>S: lcd_data(col_data, 4)
        ST->>S: lcd_cmd(0x2B) - RASET (row address)
        ST->>S: lcd_data(row_data, 4)
        ST->>S: lcd_cmd(0x2C) - RAMWR (memory write)
        loop chunks of 4096 bytes
            ST->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Chemin de capture d'instantané

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant SD as SD Card File

    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>SD: fopen() → write 8-byte header (width=320, height=480 LE) → pre-fill 307,200 zero bytes
    G-->>M: true

    note over M: Full screen redraw begins

    loop every draw call
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>ST: st7796_flush(…) - display updated
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek to row offset → un-swap bytes → fwrite pixels
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: Raw file ready for snap2png.py
```

## Format du fichier de capture

Le fichier de capture brut produit par `gfx_snapshot_begin` / `gfx_snapshot_end` a la disposition binaire suivante :

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (320 in default portrait mode)
4        4        uint32 LE     Screen height (480 in default portrait mode)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Taille totale du fichier** (320×480 en mode portrait) : `8 + 320 × 480 × 2 = 307,208 bytes`

La fonction `snap_write()` annule l'inversion des octets big-endian SPI appliquée par les fonctions de dessin de `gfx.c` avant d'écrire dans le fichier, de sorte que les valeurs stockées sont en RGB565 à l'endianness native, comme attendu par les outils d'image standards :

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

Le script `snap2png.py` de [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) lit ce format et produit un fichier PNG standard.

---

## Séquence d'initialisation du ST7796

`st7796_init()` configure les GPIO et le SPI avant d'exécuter la séquence de registres de démarrage du ST7796 :

```mermaid
flowchart TD
    A["GPIO config\nDC(40) + LED(48) + RST(45) as OUTPUT\nBacklight OFF during init"] --> B
    B["spi_bus_free(SPI3_HOST)\nClear stale SPI state from prior firmware"] --> C
    C["spi_bus_initialize(SPI3_HOST, DMA_AUTO)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = 20 MHz, CS = GPIO 41"] --> E
    E["RST low 10 ms → RST high\n⏱ delay 120 ms"] --> F
    F["CMD 0x11 - Sleep Out\n⏱ delay 120 ms"] --> G
    G["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMADCTL - sets orientation (default: 0x48 portrait)"] --> H
    H["CMD 0x3A + 0x55\nPixel Format = 16-bit RGB565"] --> I
    I["CMD 0xF0 + 0xC3\nUnlock extension command set 2"] --> J
    J["CMD 0xE0 - Positive Gamma (14 bytes)"] --> K
    K["CMD 0xE1 - Negative Gamma (14 bytes)"] --> L
    L["CMD 0xF0 + 0x3C\nLock extension command set 2"] --> M
    M["CMD 0x29 - Display ON\n⏱ delay 50 ms"] --> N
    N["Init complete\nCaller invokes st7796_backlight(true)"]
```

**Table de rotation (`SCREEN_ROTATION` → octet MADCTL) :**

| `SCREEN_ROTATION` | MADCTL | Taille logique | Orientation |
|:-----------------:|--------|:------------:|-------------|
| `0` | `0x28` | 480 × 320 | Paysage |
| `1` (**par défaut**) | `0x48` | **320 × 480** | **Portrait** |
| `2` | `0xE8` | 480 × 320 | Paysage inversé |
| `3` | `0x88` | 320 × 480 | Portrait inversé |

> ⚠️ Le mode portrait par défaut (`SCREEN_ROTATION = 1`) correspond à l'orientation du jeu de ressources UI `res_480_320` utilisé par le firmware principal. Elle a été déduite de valeurs confirmées matériellement pour la même combinaison GT911+ST7796 sur `esp32_3248s035c` et n'a **pas encore été confirmée de manière indépendante sur le matériel de cette carte précise**.

---

## Conception mémoire

Ce module est conçu pour fonctionner dans le budget DRAM contraint de l'application d'usine (pas de pile WiFi, pas de Bluetooth).

```mermaid
graph LR
    subgraph Static_BSS["Static / BSS - zero heap cost"]
        LB["line_buf[SCREEN_WIDTH]\n320 × 2 = 640 bytes\nReused across ALL drawing calls"]
        SF["s_snap_file  FILE*\nENABLE_SNAPSHOT only"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - allocated per call, freed on return"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n11 × 21 × 2 = 462 bytes\ngfx_draw_char only"]
        TX["spi_transaction_t  ~32 bytes\ninner loop of st7796_flush"]
    end
```

**Contraintes clés respectées :**

- Aucun `malloc()` / `new` dans aucun chemin de dessin.
- `char_buf` (462 octets) est la plus grande allocation de pile par appel; elle reste dans la limite de sécurité de 512 octets définie dans le [guide des contraintes mémoire](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) du projet.
- `line_buf` est une variable statique de niveau module — le même tampon est réutilisé pour chaque ligne de chaque opération de remplissage ou d'effacement, ce qui élimine à la fois la surcharge d'allocation et le risque de fragmentation.
- `snap_write()` utilise `fseek`/`fwrite` dans une boucle serrée, pixel par pixel, sans tampon intermédiaire dans le tas; la mise en mémoire tampon interne de la carte SD assure l'efficacité des E/S.

---

## Configuration matérielle

Toutes les affectations de broches et la géométrie de l'affichage sont résolues à la compilation à partir de `hw_config.h`. L'application d'usine ne prend pas en charge de reconfiguration à l'exécution.

### Afficheur SPI ST7796 (SPI3_HOST)

| Macro | GPIO | Rôle |
|-------|------|---------|
| `TFT_HOST` | `SPI3_HOST` | Périphérique SPI |
| `TFT_CS` | 41 | Sélection de puce (active basse) |
| `TFT_DC` | 40 | Sélection données/commande (bas = commande, haut = données) |
| `TFT_MOSI` | 38 | Sortie de données SPI vers l'afficheur |
| `TFT_CLK` | 39 | Horloge SPI |
| `TFT_MISO` | NC | Non connecté — le panneau est en écriture seule |
| `TFT_RST` | 45 | Réinitialisation matérielle (également partagée avec la RST du tactile GT911) |
| `TFT_LED` | 48 | Activation du rétroéclairage (active haute) |
| `TFT_SPI_FREQ_HZ` | — | 20 MHz (conservateur; 40 MHz est la cible du firmware principal) |

### Dimensions de l'écran

| Macro | Portrait (par défaut) | Paysage |
|-------|--------------------|-----------|
| `SCREEN_WIDTH` | 320 | 480 |
| `SCREEN_HEIGHT` | 480 | 320 |
| `SCREEN_ROTATION` | 1 | 0 ou 2 |

### Contrôleur tactile (GT911, I2C) — pour contexte

Le contrôleur tactile GT911 partage la ligne `TFT_RST` (GPIO 45). Comme `st7796_init()` commute déjà la RST de bas en haut pour réinitialiser le panneau ST7796, aucune réinitialisation matérielle distincte du GT911 n'est nécessaire. Le tactile est géré par [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) et ne fait pas partie de ce module d'affichage.

### Périphériques non peuplés

Les boutons (`BUTTON_1/2/3_PIN`), le buzzer (`BUZZER_PIN`) et le codeur (`ENCODER_A/B_PIN`) sont tous à `GPIO_NUM_NC` — cette carte ne gère que le tactile.

---

## Encodage des couleurs et ordre des octets

Il est important de comprendre le pipeline d'inversion des octets lors de la lecture ou de la modification du code de rendu :

```mermaid
flowchart LR
    APP["Application color\nRGB565 host endian\ne.g. COLOR_RED = 0xF800"]
    -->|"swapped = (color >> 8) | (color << 8)\napplied once per color, before line_buf fill"| LBUF
    LBUF["line_buf[]\nBig-endian RGB565\n(ST7796 wire format)"]
    -->|"st7796_flush():\nspi_device_polling_transmit"| PANEL
    PANEL["ST7796 TFT\nreceives big-endian RGB565\nfrom SPI MOSI"]

    LBUF -->|"snap_write():\nnative = (sw >> 8) | (sw << 8)\nfwrite(&native, …)"| FILE
    FILE["SD Card file\nnative-endian RGB565\n(directly readable by image tools)"]
```

L'inversion des octets dans `gfx.c` est appliquée une seule fois avant le remplissage de `line_buf` ou `char_buf`. Comme `line_buf` est réutilisé sur plusieurs appels de lignes (par exemple, `gfx_fill_rect` appelle `gfx_flush` H fois avec le même tampon), l'inversion n'a lieu que lors de l'initialisation du tampon, et non à chaque vidage — cela évite le bug de double inversion qui surviendrait si le pilote inversait de nouveau les octets sur place. Contrairement à certains pilotes de cartes RGB parallèle (par exemple `esp32s3_8048s043c`), `st7796_flush()` transmet les données de pixels directement au SPI sans aucune manipulation d'octets supplémentaire.

---

## Relations entre les modules

```mermaid
graph LR
    Main["esp32s3_bzm_tft35_gt911_factory_app_main\n(main.c - menu, actions, snapshot trigger)"]
    Display["esp32s3_bzm_tft35_gt911_factory_app_display\ngfx.c + st7796.c"]
    Storage["esp32s3_bzm_tft35_gt911_factory_app_storage\nsdcard.c"]
    Input["esp32s3_bzm_tft35_gt911_factory_app_input\ntouch.c · buttons.c · encoder.c · buzzer.c"]
    Tools["esp32s3_bzm_tft35_gt911_factory_app_tools\nsnap2png.py · flash_all.py · …"]
    BSP["esp32s3_bzm_tft35_gt911_bsp\nboard_init.c (LVGL + esp_lcd runtime)"]
    SPIDrivers["display_spi_drivers\nhardware/common/drivers/disp_st7796/"]

    Main -->|"gfx_* API"| Display
    Main -->|"sdcard_mount() before\nsnap file path is valid"| Storage
    Main --> Input
    Tools -.->|"snap2png.py consumes\n.raw files from SD"| Storage

    Display -.->|"Same physical panel,\ndifferent driver stack"| BSP
    BSP -.->|"Production runtime\nuses esp_lcd + LVGL"| SPIDrivers

    style Display fill:#f0f4ff,stroke:#3366cc,stroke-width:2px
```

| Module | Relation |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) | **Consommateur** — appelle toutes les fonctions `gfx_*` pour afficher l'interface d'usine; orchestre le cycle de vie de la capture (`gfx_snapshot_begin` → redraw complet → `gfx_snapshot_end`) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | **Pair** — monte la carte SD (`/sdcard`) afin que les chemins des fichiers de capture (par exemple `/sdcard/snap000.raw`) soient valides avant l'appel à `gfx_snapshot_begin()` |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | **Pair** — gère le tactile capacitif GT911, les boutons, le codeur et le buzzer; partage le GPIO `TFT_RST` (GPIO 45) avec la réinitialisation de l'afficheur ST7796 |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | **Outillage** — `snap2png.py` convertit les captures `.raw` écrites par ce module en fichiers PNG |
| [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) | **Parallèle** — le BSP pilote le même panneau physique ST7796 dans le firmware principal du boîtier de commande, à l'aide du framework `esp_lcd` + LVGL; ce module d'usine fournit un pilote entièrement indépendant et plus simple |
| [`display_spi_drivers`](display_spi_drivers.md) | **Contrepartie de production** — `hardware/common/drivers/disp_st7796/st7796.c` est le pilote ST7796 de production utilisé par le BSP; `st7796.c` dans ce module réimplémente la même séquence d'initialisation sans la chaîne de dépendances `esp_lcd`/ESP3D-X |

### Comparaison avec les autres modules d'affichage d'usine

L'API de `gfx.c` est identique (mêmes noms de fonctions, même macro `GFX_RGB565`, mêmes constantes `COLOR_*`, même protocole de capture) dans tous les modules d'affichage d'usine basés sur SPI de ce dépôt. Seul le fichier de pilote matériel sous-jacent diffère :

| Module de carte | Circuit intégré d'affichage | Interface | Fichier pilote |
|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** *(cette carte)* | ST7796 | SPI3, 20 MHz | `st7796.c` |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| [`esp32_3248s035r`](esp32_3248s035r_factory.md) | ST7796 | SPI | `st7796.c` |
| [`esp32_3248s035c`](esp32_3248s035c_factory.md) | ST7796 | SPI | `st7796.c` (écriture seule) |
| [`esp32s3_8048s043c`](esp32s3_8048s043c_factory.md) | ST7262 | RGB parallèle | `st7262.c` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c_factory.md) | ST7262 | RGB parallèle | `st7262.c` |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_display.md) | EK9716 | RGB parallèle | `ek9716.c` |

La taille des glyphes de la police varie en revanche selon la carte : cette carte utilise une police **11×21** (plus large que le 8×16 utilisé par `pibot_pendant_v1_0` et le 12×24 utilisé par `esp32s3_8048s070c`), ajustée à la largeur de 320 pixels en mode portrait.

---

## Décisions de conception clés

### Aucune dépendance à `esp_lcd`

L'application d'usine doit rester minimale et exempte de l'arborescence de composants du firmware principal. `st7796.c` n'utilise que le pilote SPI master ESP-IDF de base (`driver/spi_master.h`) et l'API GPIO standard — pas de `esp_lcd`, pas de `esp3d_log`, pas de LVGL.

### Le tampon de ligne statique évite la fragmentation du tas

`line_buf[SCREEN_WIDTH]` est alloué statiquement à l'échelle du module. Toutes les opérations de remplissage (`gfx_clear`, `gfx_fill_rect`, `gfx_hline`) pré-remplissent le tampon une seule fois et le réutilisent sur plusieurs appels de vidage de lignes. Cela empêche la fragmentation du tas dans un environnement contraint et évite des calculs répétés de couleur/d'inversion.

### Transmission en polling plutôt que SPI piloté par interruption

`spi_device_polling_transmit()` est utilisé partout. L'application d'usine est mono-thread et ne bénéficie pas du SPI en file d'attente/asynchrone — le polling évite la surcharge des tâches FreeRTOS pour les transferts courts et rend la séquence de transfert entièrement prévisible.

### Garde de réinitialisation du bus SPI

`spi_bus_free(SPI3_HOST)` est appelé inconditionnellement avant `spi_bus_initialize()`. Cela traite le cas fréquent où SPI3 conserve l'état laissé par le pilote `disp_st7796` du firmware principal après une réinitialisation logicielle vers la partition d'usine.

### Blocs DMA de 4096 octets

`st7796_flush()` découpe les grandes charges de pixels en blocs de 4096 octets. Cela reste dans les limites de taille de transfert du DMA SPI, quelle que soit la zone de pixels écrite.

### Stratégie de pré-remplissage de l'instantané

Le fichier d'instantané est pré-rempli avec 307 200 octets à zéro (noir) au moment de `gfx_snapshot_begin()`. Cela garantit que toute région de l'écran qui n'est pas explicitement redessinée pendant la fenêtre de capture apparaît en noir, au lieu de contenir des données obsolètes ou non initialisées — ce qui est critique car il n'existe aucun framebuffer en RAM à partir duquel copier.

### Broche RST partagée avec le contrôleur tactile

Le GPIO 45 est la ligne de réinitialisation matérielle à la fois pour la dalle ST7796 et pour le contrôleur tactile GT911. Le basculement effectué par `st7796_init()` (RST bas → haut) réinitialise les deux circuits intégrés simultanément. Aucune réinitialisation tactile distincte n'est émise, ce qui simplifie l'initialisation et correspond au schéma utilisé sur les cartes `esp32_3248s035c`/`esp32_3248s035r`.
