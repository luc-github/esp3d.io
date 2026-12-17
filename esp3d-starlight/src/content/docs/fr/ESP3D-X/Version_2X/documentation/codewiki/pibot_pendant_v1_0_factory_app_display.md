---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

Sous-système d'affichage de l'application d'usine PiBot Pendant V1.0. Il fournit une pile à deux couches — une API de dessin (`gfx.c`) posée au-dessus d'un pilote SPI ILI9341 minimal (`ili9341.c`) — que l'application d'usine utilise pour afficher son interface de menu interactive, ses indicateurs de progression et ses écrans de diagnostic. Un sous-système d'instantané facultatif (compilé lorsque `ENABLE_SNAPSHOT` est défini) duplique chaque image rendue dans un fichier brut sur la carte SD, afin que l'outil `snap2png.py` puisse produire une piste d'audit PNG des résultats des tests d'usine.

---

## Table des matières

1. [Vue d'ensemble de l'architecture](#vue-densemble-de-larchitecture)
2. [Description des composants](#component-descriptions)
   - [gfx.c — Couche d'abstraction graphique](#gfxc--graphics-abstraction-layer)
   - [ili9341.c — Pilote d'affichage SPI ILI9341](#ili9341c--ili9341-spi-display-driver)
3. [Référence de l'API](#api-reference)
   - [API de dessin (gfx.h)](#drawing-api-gfxh)
   - [API du pilote (ili9341.h)](#driver-api-ili9341h)
4. [Flux de données](#data-flow)
   - [Chemin de rendu normal](#normal-render-path)
   - [Chemin de capture d'instantané](#chemin-de-capture-dinstantané)
5. [Format du fichier d'instantané](#snapshot-file-format)
6. [Séquence d'initialisation de l'ILI9341](#séquence-dinitialisation-de-lili9341)
7. [Conception mémoire](#memory-design)
8. [Configuration matérielle](#configuration-matérielle)
9. [Encodage des couleurs et ordre des octets](#encodage-des-couleurs-et-ordre-des-octets)
10. [Relations entre les modules](#module-relationships)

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

### Layer Responsibilities

| Layer | File | Role |
|-------|------|------|
| **Drawing API** | `gfx.c` | Pixel-level primitives; byte-swap management; snapshot tee |
| **Hardware Driver** | `ili9341.c` | SPI bus setup; ILI9341 register sequences; chunked transfer |
| **Font data** | `font8x16.h` | Embedded 8×16 bitmap font accessed via `font8x16_get_glyph()` |
| **Pin configuration** | `hw_config.h` | `TFT_*` GPIO/SPI macros; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Component Descriptions

### gfx.c — Graphics Abstraction Layer

`gfx.c` provides the complete drawing vocabulary used by the factory application's UI renderer. Its design priorities are:

- **Zero dynamic allocation** in the hot drawing path — a `static uint16_t line_buf[SCREEN_WIDTH]` is reused across all line, fill, and clear operations.
- **Uniform byte-swap** — every color value is byte-swapped from host-endian to SPI big-endian (the ILI9341 wire format) exactly once, before being written into `line_buf` or `char_buf`.
- **Transparent snapshot tee** — the single internal `gfx_flush()` wrapper calls both `ili9341_flush()` and (when capturing) `snap_write()`, so no drawing call site needs to be aware of snapshotting.

`gfx_init()` is intentionally empty. The ILI9341 driver must be initialized separately via `ili9341_init()` before any drawing call.

#### Snapshot Subsystem (`ENABLE_SNAPSHOT`)

When `ENABLE_SNAPSHOT` is defined at compile time, `gfx.c` gains a file-backed framebuffer tee:

- `gfx_snapshot_begin(filepath)` opens a file, writes an 8-byte header, and pre-fills the pixel region with zeros (black). The caller is then expected to perform a **full screen redraw** to populate the file.
- Every `gfx_flush()` call subsequently writes its pixel data to the open file via `snap_write()`, un-swapping bytes back from SPI big-endian to native RGB565.
- `gfx_snapshot_end()` closes the file.
- `snap_write()` uses `fseek` to position each row at the correct file offset (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), allowing partial-region updates to land in the correct row without requiring a full scratch buffer.

The raw snapshot file is consumed offline by the [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) `snap2png.py` script, which reads the header dimensions and converts the RGB565 pixel stream to a standard PNG.

---

### ili9341.c — ILI9341 SPI Display Driver

`ili9341.c` is a minimal, factory-only SPI driver for the ILI9341 TFT controller. It does not use the shared hardware driver from [`display_spi_drivers`](display_drivers_spi.md); instead it provides a lean, self-contained implementation suited to the factory environment (no LVGL, no ESP LCD panel API abstraction).

**Key design choices:**

- Uses `spi_device_polling_transmit` — synchronous, no DMA callback dependencies, predictable latency in a non-RTOS-sensitive single-task context.
- Issues `spi_bus_free()` before `spi_bus_initialize()` to handle the case where the SPI2 peripheral retains state after the previous firmware's software reset.
- Pixel data is sent in **4096-byte chunks** to stay within SPI DMA transfer size limits.
- Backlight is kept off (`gpio_set_level(TFT_LED, 0)`) during `ili9341_init()` to prevent the user from seeing partial initialization frames; the caller enables it afterwards with `ili9341_backlight(true)`.
- Display inversion (`0x21`) is enabled by default because most ILI9341 panels require it for correct color rendering. A comment in the source guides hardware porters who encounter inverted colors.
- The DC (Data/Command) GPIO is driven directly by `lcd_cmd()` (DC=0) and `lcd_data()` (DC=1) before each SPI transaction.

---

## API Reference

### Drawing API (gfx.h)

All coordinates are in pixels relative to the top-left corner `(0, 0)`. All functions silently clip to screen bounds — no call results in an out-of-bounds SPI transfer.

| Function | Signature | Description |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Placeholder; currently a no-op. Call `ili9341_init()` separately before drawing. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Fill the entire screen with a solid RGB565 color. Renders row by row using `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Render a single 8×16 character at `(x, y)` with foreground and background colors. Non-printable characters are substituted with `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Render a null-terminated string left-to-right. Stops when the next character would exceed `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Draw a horizontal line of width `w` starting at `(x, y)`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Draw a vertical line of height `h` starting at `(x, y)`. Sends one pixel per flush call. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Draw a hollow rectangle outline using four line calls. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Draw a solid filled rectangle, row by row using `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Requires `ENABLE_SNAPSHOT`)* Open a raw capture file. Returns `false` if already capturing or the file cannot be created. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Requires `ENABLE_SNAPSHOT`)* Close the capture file. Returns `false` if not currently capturing. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Requires `ENABLE_SNAPSHOT`)* Returns `true` if a snapshot file is currently open. |

### Driver API (ili9341.h)

| Function | Signature | Description |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | Configure GPIO pins, initialize SPI bus and device, run ILI9341 startup sequence. Returns `ESP_OK` on success. |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | Enable (`true`) or disable (`false`) the TFT backlight GPIO. |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Set column/row address window and transmit `len` RGB565 pixels in 4096-byte chunks. Data must already be in SPI big-endian byte order. |

The static functions `lcd_cmd()`, `lcd_data()`, and `lcd_data_byte()` are internal to `ili9341.c` and are not part of the public interface.

---

## Data Flow

### Normal Render Path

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

## Snapshot File Format

The raw snapshot file produced by `gfx_snapshot_begin` / `gfx_snapshot_end` has the following binary layout:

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

**Rotation map (MADCTL byte via `SCREEN_ROTATION`):**

| `SCREEN_ROTATION` | MADCTL | Orientation |
|:-----------------:|--------|-------------|
| 0 | `0x28` | Landscape |
| 1 | `0x48` | Portrait |
| 2 | `0xE8` | Landscape inverted |
| 3 | `0x88` | Portrait inverted |

---

## Memory Design

This module is designed to operate within the constrained DRAM budget of the factory application (no WiFi stack, no Bluetooth, but still a resource-limited ESP32).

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

- **Every color is byte-swapped exactly once** inside `gfx.c` before entering `line_buf` or `char_buf`.
- `ili9341_flush()` receives already-swapped data and transmits it verbatim over SPI.
- `snap_write()` receives the swapped data from `gfx_flush()` and **un-swaps** it before writing to the file, restoring native-endian RGB565 suitable for offline processing tools.

---

## Module Relationships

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
