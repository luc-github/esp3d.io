---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

Sous-système d'affichage de l'application d'usine PiBot Pendant V1.0. Il fournit une pile à deux couches — une API de dessin (`gfx.c`) posée au-dessus d'un pilote SPI ILI9341 minimal (`ili9341.c`) — que l'application d'usine utilise pour afficher son interface de menu interactive, ses indicateurs de progression et ses écrans de diagnostic. Un sous-système d'instantané facultatif (compilé lorsque `ENABLE_SNAPSHOT` est défini) duplique chaque image rendue dans un fichier brut sur la carte SD, afin que l'outil `snap2png.py` puisse produire une piste d'audit PNG des résultats des tests d'usine.

---

## Table des matières

1. [Vue d'ensemble de l'architecture](#vue-densemble-de-larchitecture)
2. [Description des composants](#description-des-composants)
   - [gfx.c — Couche d'abstraction graphique](#gfxc--couche-dabstraction-graphique)
   - [ili9341.c — Pilote d'affichage SPI ILI9341](#ili9341c--pilote-daffichage-spi-ili9341)
3. [Référence de l'API](#api-reference)
   - [API de dessin (gfx.h)](#drawing-api-gfxh)
   - [API du pilote (ili9341.h)](#driver-api-ili9341h)
4. [Flux de données](#flux-de-données)
   - [Chemin de rendu normal](#chemin-de-rendu-normal)
   - [Chemin de capture d'instantané](#chemin-de-capture-dinstantané)
5. [Format du fichier d'instantané](#format-du-fichier-de-capture)
6. [Séquence d'initialisation de l'ILI9341](#séquence-dinitialisation-de-lili9341)
7. [Conception mémoire](#conception-mémoire)
8. [Configuration matérielle](#configuration-matérielle)
9. [Encodage des couleurs et ordre des octets](#encodage-des-couleurs-et-ordre-des-octets)
10. [Relations entre les modules](#relations-entre-modules)

---

## Vue d'ensemble de l'architecture

Le module constitue une pile d'affichage autonome, isolée du système d'interface utilisateur basé sur LVGL du firmware principal. Il fonctionne entièrement dans le contexte d'une seule tâche de l'application d'usine — pas de LVGL, pas de callbacks DMA, pas de files d'attente FreeRTOS. Toutes les transactions SPI utilisent une interrogation synchrone (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Application d'usine (pibot_pendant_v1_0_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["pibot_pendant_v1_0_factory_app_display"]
        GFX["gfx.c\nCouche d'abstraction graphique\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Sous-système d'instantané\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ILI["ili9341.c\nPilote SPI ILI9341\n───────────────────────\nili9341_init / ili9341_flush\nili9341_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Matériel"]
        SPI["ESP-IDF SPI Master\n(mode interrogation)"]
        TFT["ILI9341 TFT\n240×320 RGB565"]
        SD["Carte SD\n(fichiers d'instantané)"]
    end

    MAIN -->|"appels gfx_*"| GFX
    GFX -->|"wrapper gfx_flush()"| ILI
    GFX -.->|"snap_write()\n[si capture en cours]"| SNAP
    SNAP -.->|"fwrite()"| SD
    ILI -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Responsabilités des couches

| Couche | Fichier | Rôle |
|-------|------|------|
| **API de dessin** | `gfx.c` | Primitives au niveau pixel ; gestion de l'inversion d'octets ; dérivation d'instantané |
| **Pilote matériel** | `ili9341.c` | Configuration du bus SPI ; séquences de registres ILI9341 ; transfert par blocs |
| **Données de police** | `font8x16.h` | Police bitmap 8×16 intégrée accessible via `font8x16_get_glyph()` |
| **Configuration des broches** | `hw_config.h` | Macros GPIO/SPI `TFT_*` ; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Description des composants

### gfx.c — Couche d'abstraction graphique

`gfx.c` fournit le vocabulaire de dessin complet utilisé par le moteur de rendu de l'interface utilisateur de l'application d'usine. Ses priorités de conception sont :

- **Aucune allocation dynamique** dans le chemin de dessin critique — un `static uint16_t line_buf[SCREEN_WIDTH]` est réutilisé pour toutes les opérations de tracé de lignes, de remplissage et d'effacement.
- **Inversion d'octets uniforme** — chaque valeur de couleur subit une inversion d'octets, de l'endianness de l'hôte vers le big-endian SPI (le format de trame de l'ILI9341), exactement une fois, avant d'être écrite dans `line_buf` ou `char_buf`.
- **Dérivation d'instantané transparente** — le wrapper interne unique `gfx_flush()` appelle à la fois `ili9341_flush()` et (lors d'une capture) `snap_write()`, afin qu'aucun point d'appel de dessin n'ait à se soucier de la capture d'instantanés.

`gfx_init()` est volontairement vide. Le pilote ILI9341 doit être initialisé séparément via `ili9341_init()` avant tout appel de dessin.

#### Sous-système Snapshot (`ENABLE_SNAPSHOT`)

Lorsque `ENABLE_SNAPSHOT` est défini à la compilation, `gfx.c` gagne une duplication (tee) du framebuffer vers un fichier :

- `gfx_snapshot_begin(filepath)` ouvre un fichier, écrit un en-tête de 8 octets et pré-remplit la zone de pixels avec des zéros (noir). L'appelant doit ensuite effectuer un **redessin complet de l'écran** pour remplir le fichier.
- Chaque appel ultérieur à `gfx_flush()` écrit ses données de pixels dans le fichier ouvert via `snap_write()`, en inversant les octets pour repasser du grand endian SPI au RGB565 natif.
- `gfx_snapshot_end()` ferme le fichier.
- `snap_write()` utilise `fseek` pour positionner chaque ligne au bon décalage dans le fichier (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), ce qui permet aux mises à jour de zones partielles d'atterrir dans la bonne ligne sans nécessiter un tampon intermédiaire complet.

Le fichier de capture brut est traité hors ligne par le script `snap2png.py` de [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md), qui lit les dimensions de l'en-tête et convertit le flux de pixels RGB565 en un PNG standard.

---

### ili9341.c — pilote d'affichage SPI ILI9341

`ili9341.c` est un pilote SPI minimal, réservé à l'usine, pour le contrôleur TFT ILI9341. Il n'utilise pas le pilote matériel partagé de [`display_spi_drivers`](display_drivers_spi.md) ; il fournit à la place une implémentation légère et autonome, adaptée à l'environnement d'usine (pas de LVGL, pas d'abstraction de l'API ESP LCD panel).

**Choix de conception clés :**

- Utilise `spi_device_polling_transmit` — synchrone, sans dépendance de rappel DMA, latence prévisible dans un contexte à tâche unique non sensible à un RTOS.
- Appelle `spi_bus_free()` avant `spi_bus_initialize()` pour gérer le cas où le périphérique SPI2 conserve son état après la réinitialisation logicielle du firmware précédent.
- Les données de pixels sont envoyées par **blocs de 4096 octets** afin de rester dans les limites de taille de transfert DMA SPI.
- Le rétroéclairage reste éteint (`gpio_set_level(TFT_LED, 0)`) pendant `ili9341_init()` pour empêcher l'utilisateur de voir des trames d'initialisation partielles ; l'appelant l'active ensuite avec `ili9341_backlight(true)`.
- L'inversion de l'affichage (`0x21`) est activée par défaut car la plupart des dalles ILI9341 en ont besoin pour un rendu correct des couleurs. Un commentaire dans le code source guide les porteurs matériels qui rencontrent des couleurs inversées.
- Le GPIO DC (Data/Command) est piloté directement par `lcd_cmd()` (DC=0) et `lcd_data()` (DC=1) avant chaque transaction SPI.

---

## API Reference

### Drawing API (gfx.h)

Toutes les coordonnées sont exprimées en pixels par rapport au coin supérieur gauche `(0, 0)`. Toutes les fonctions découpent silencieusement les valeurs aux limites de l'écran — aucun appel ne provoque de transfert SPI hors limites.

| Fonction | Signature | Description |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Espace réservé ; actuellement une opération vide (no-op). Appelez `ili9341_init()` séparément avant de dessiner. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Remplit tout l'écran avec une couleur RGB565 unie. Rendu ligne par ligne à l'aide de `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Affiche un caractère 8×16 unique en `(x, y)` avec des couleurs de premier plan et d'arrière-plan. Les caractères non imprimables sont remplacés par `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Affiche une chaîne terminée par un caractère nul de gauche à droite. S'arrête lorsque le caractère suivant dépasserait `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Dessine une ligne horizontale de largeur `w` à partir de `(x, y)`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Trace une ligne verticale de hauteur `h` à partir de `(x, y)`. Envoie un pixel par appel de flush. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Trace un contour de rectangle creux à l'aide de quatre appels de ligne. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Trace un rectangle plein, ligne par ligne en utilisant `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Nécessite `ENABLE_SNAPSHOT`)* Ouvre un fichier de capture brute. Retourne `false` si une capture est déjà en cours ou si le fichier ne peut pas être créé. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Nécessite `ENABLE_SNAPSHOT`)* Ferme le fichier de capture. Retourne `false` si aucune capture n'est en cours. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Nécessite `ENABLE_SNAPSHOT`)* Retourne `true` si un fichier de capture est actuellement ouvert. |

### Driver API (ili9341.h)

| Fonction | Signature | Description |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | Configure les broches GPIO, initialise le bus SPI et le périphérique, exécute la séquence de démarrage de l'ILI9341. Retourne `ESP_OK` en cas de succès. |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | Active (`true`) ou désactive (`false`) le GPIO du rétroéclairage du TFT. |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Définit la fenêtre d'adresses colonne/ligne et transmet `len` pixels RGB565 par blocs de 4096 octets. Les données doivent déjà être dans l'ordre des octets SPI big-endian. |

Les fonctions statiques `lcd_cmd()`, `lcd_data()` et `lcd_data_byte()` sont internes à `ili9341.c` et ne font pas partie de l'interface publique.

---

## Flux de données

### Chemin de rendu normal

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant S as ESP-IDF SPI
    participant D as ILI9341 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop for each row
        G->>G: byte-swap color into line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>I: ili9341_flush(x0, y0, x1, y1, data, len)
        I->>S: lcd_cmd(0x2A) - column address
        I->>S: lcd_data(col_data, 4)
        I->>S: lcd_cmd(0x2B) - row address
        I->>S: lcd_data(row_data, 4)
        I->>S: lcd_cmd(0x2C) - memory write
        loop chunks of 4096 bytes
            I->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Chemin de capture d'instantané

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant SD as Fichier carte SD

    M->>G: gfx_snapshot_begin("/sdcard/snap_001.raw")
    G->>SD: fopen() → écriture de l'en-tête de 8 octets → pré-remplissage de zéros (noir)
    G-->>M: true

    note over M: Le rafraîchissement complet de l'écran commence

    loop à chaque appel de dessin
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>I: ili9341_flush(…) - affichage mis à jour
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek vers l'offset de la ligne → inversion des octets → fwrite des pixels
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: Fichier brut prêt pour snap2png.py
```

---

## Format du fichier de capture

Le fichier de capture brut produit par `gfx_snapshot_begin` / `gfx_snapshot_end` a la disposition binaire suivante :

```
Offset   Taille   Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Largeur d'écran (p. ex. 240)
4        4        uint32 LE     Hauteur d'écran (p. ex. 320)
8        w×h×2   uint16[]      Pixels RGB565, endian natif, par lignes
                               Ligne 0 (haut) → Ligne h-1 (bas)
                               Chaque ligne : pixel[0] (gauche) → pixel[w-1] (droite)
```

**Taille totale du fichier** (affichage 240×320) : `8 + 240 × 320 × 2 = 153,608 bytes`

La fonction `snap_write()` annule l'inversion des octets au grand endian SPI appliquée par les fonctions de dessin de `gfx.c` avant d'écrire dans le fichier, afin que les valeurs stockées soient des pixels RGB565 en endian natif, tels que lus par les outils d'image standards.

Le script `snap2png.py` de [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) lit ce format et produit un fichier PNG standard.

## Séquence d'initialisation de l'ILI9341

`ili9341_init()` configure les GPIO et le SPI avant d'exécuter la séquence de registres de démarrage de l'ILI9341 :

```mermaid
flowchart TD
    A["Configuration GPIO\nBroche DC + broche LED en OUTPUT\nRétroéclairage OFF pendant l'init"] --> B
    B["spi_bus_free(TFT_HOST)\nEfface l'état SPI obsolète du firmware précédent"] --> C
    C["spi_bus_initialize(TFT_HOST)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = TFT_SPI_FREQ_HZ, CS = TFT_CS"] --> E
    E["CMD 0x01 - Réinitialisation logicielle\n⏱ attente 150 ms"] --> F
    F["CMD 0x11 - Sortie de veille\n⏱ attente 120 ms"] --> G
    G["CMD 0x3A + 0x55\nFormat de pixel = 16 bits RGB565"] --> H
    H["CMD 0x21 - Inversion d'affichage ON\nRequis pour des couleurs correctes sur la plupart des dalles ILI9341\nPasser à 0x20 si les couleurs semblent inversées"] --> I
    I["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMemory Access Control - définit l'orientation"] --> J
    J["CMD 0x29 - Affichage ON\n⏱ attente 50 ms"] --> K
    K["Initialisation terminée\nL'appelant invoque ili9341_backlight(true)"]
```

**Table de rotation (octet MADCTL via `SCREEN_ROTATION`) :**

| `SCREEN_ROTATION` | MADCTL | Orientation |
|:-----------------:|--------|-------------|
| 0 | `0x28` | Landscape |
| 1 | `0x48` | Portrait |
| 2 | `0xE8` | Paysage inversé |
| 3 | `0x88` | Portrait inversé |

---

## Conception mémoire

Ce module est conçu pour fonctionner dans le budget DRAM contraint de l'application d'usine (pas de pile WiFi, pas de Bluetooth, mais toujours un ESP32 limité en ressources).

```mermaid
graph LR
    subgraph Static_BSS["Static / BSS - zero heap cost"]
        LB["line_buf[SCREEN_WIDTH]\n240 × 2 = 480 bytes\nReused across ALL drawing calls"]
        SF["s_snap_file  FILE*\nENABLE_SNAPSHOT only"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - allocated per call, freed on return"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n8 × 16 × 2 = 256 bytes\ngfx_draw_char only"]
        TX["spi_transaction_t  ~32 bytes\ninner loop of ili9341_flush"]
    end
```

**Contraintes principales respectées :**

- Aucun `malloc()` / `new` dans aucun chemin de dessin.
- `char_buf` (256 octets) est la plus grande allocation de pile par appel ; elle reste dans la limite de sécurité de 512 octets définie dans les directives mémoire du projet.
- `line_buf` est une variable statique de niveau module — le même tampon est réutilisé pour chaque ligne de chaque opération de remplissage ou d'effacement, ce qui élimine à la fois la surcharge d'allocation et le risque de fragmentation.
- `snap_write()` utilise `fseek`/`fwrite` dans une boucle serrée, pixel par pixel, sans tampon intermédiaire dans le tas ; la mise en mémoire tampon interne de la carte SD assure l'efficacité des E/S.

---

## Configuration matérielle

Toutes les affectations de broches et la géométrie de l'affichage sont résolues à la compilation à partir de `hw_config.h`. L'application d'usine ne prend pas en charge la reconfiguration à l'exécution.

| Macro | Rôle |
|-------|---------|
| `TFT_HOST` | Hôte SPI de l'ESP32 (`SPI2_HOST` / `SPI3_HOST`) |
| `TFT_MOSI` | GPIO : SPI Master-Out (données vers l'affichage) |
| `TFT_MISO` | GPIO : SPI Master-In (généralement `-1` ; l'affichage est en écriture seule) |
| `TFT_CLK` | GPIO : Horloge SPI |
| `TFT_CS` | GPIO : Chip Select (actif à l'état bas) |
| `TFT_DC` | GPIO : sélection Data/Command (bas = commande, haut = données) |
| `TFT_LED` | GPIO : activation du rétroéclairage |
| `TFT_SPI_FREQ_HZ` | Fréquence de l'horloge SPI en Hz |
| `SCREEN_WIDTH` | Largeur de l'affichage en pixels (ex. 240) |
| `SCREEN_HEIGHT` | Hauteur de l'affichage en pixels (ex. 320) |
| `SCREEN_ROTATION` | Index de rotation 0–3 (voir la table de rotation ci-dessus) |
| `FONT_WIDTH` | Largeur de la cellule de caractère en pixels (8) |
| `FONT_HEIGHT` | Hauteur de la cellule de caractère en pixels (16) |
| `FONT_BYTES_PER_ROW` | Octets par ligne de glyphe dans le bitmap `font8x16` |

Pour le schéma matériel complet et le mappage des broches, voir la [documentation matérielle du PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## Encodage des couleurs et ordre des octets

Il est important de comprendre le pipeline d'échange d'octets lorsque vous lisez ou modifiez le code de rendu :

```mermaid
flowchart LR
    APP["Couleur de l'application\nRGB565 dans l'ordre de l'hôte\nex. 0xF800 = rouge"]
    -->|"(c >> 8) | (c << 8)\néchange d'octets dans gfx.c"| BUF
    BUF["Tampon SPI / line_buf\nRGB565 big-endian\nex. 0x00F8 = rouge sur le fil"]
    -->|"ili9341_flush()\nfil MOSI"| PANEL
    PANEL["Dalle ILI9341\ndécode correctement le RGB565\naffiche un pixel rouge"]

    BUF -->|"snap_write()\n(sw >> 8) | (sw << 8)\ndé-échange"| FILE
    FILE["Fichier de capture brut\nRGB565 dans l'ordre natif\nprêt pour snap2png.py"]
```

- **Chaque couleur est intervertie octet par octet une seule fois** dans `gfx.c` avant d'entrer dans `line_buf` ou `char_buf`.
- `ili9341_flush()` reçoit des données déjà interverties et les transmet telles quelles sur SPI.
- `snap_write()` reçoit les données interverties de `gfx_flush()` et les **réintervertit** avant de les écrire dans le fichier, restaurant un RGB565 en endian natif adapté aux outils de traitement hors ligne.

---

## Relations entre modules

```mermaid
graph TB
    subgraph Parent["pibot_pendant_v1_0_factory_app"]
        DISP["pibot_pendant_v1_0_factory_app_display\n(this module)"]
        MAIN_MOD["pibot_pendant_v1_0_factory_app_main"]
        INPUT["pibot_pendant_v1_0_factory_app_input"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools"]
    end

    MAIN_MOD -->|"gfx_* drawing calls"| DISP
    DISP -.->|"snapshot .raw files\n(ENABLE_SNAPSHOT)"| STORAGE
    TOOLS -.->|"snap2png.py reads\nraw snapshot files"| STORAGE
    INPUT -->|"button/touch events\ntrigger UI redraws"| MAIN_MOD

    subgraph Bootloader["pibot_pendant_v1_0_bootloader"]
        BL["custom_bootloader/hooks.c\nLaunches factory app"]
    end
    BL --> MAIN_MOD

    subgraph HWDrivers["Hardware_Peripheral_Drivers"]
        SHARED_ILI["display_spi_drivers\nShared ILI9341 driver\nfor main firmware"]
    end

    DISP -.->|"parallel implementation\nfactory-only, no LVGL"| SHARED_ILI
```

**Résumé des relations :**

| Module lié | Relation |
|---------------|-------------|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | Consommateur principal — toutes les fonctions `draw_*` de `main.c` appellent l'API `gfx_*` de ce module |
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Module frère — les événements boutons/tactile/encodeur déclenchent les redessins de l'affichage via `main.c` |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Destination de sortie des captures — la carte SD doit être montée via `sdcard_mount()` avant d'appeler `gfx_snapshot_begin()` |
| [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) | Consommateur hors ligne — `snap2png.py` convertit les fichiers `.raw` bruts produits par ce module en images PNG |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Lance l'application d'usine qui initialise ce sous-système d'affichage |
| [`display_spi_drivers`](display_drivers_spi.md) | Implémentation parallèle — le firmware principal utilise le pilote ILI9341 partagé de l'API de dalles LCD ESP ; l'application d'usine utilise sa propre version allégée, sans dépendance à LVGL |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | Couche BSP qui pilote le même écran physique avec LVGL dans le firmware principal — chemin de code différent, même matériel |

> **Important :** Ce module fait partie du **firmware d'usine uniquement**. Il n'est **pas lié** au firmware principal du boîtier de commande. La pile d'affichage du firmware principal utilise LVGL avec le pilote de dalle [`display_spi_drivers`](display_drivers_spi.md) via le package de support de carte [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md). Reportez-vous à [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour la comparaison complète de l'architecture des pilotes d'affichage entre le firmware d'usine et le firmware principal.
