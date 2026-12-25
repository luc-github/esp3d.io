---
title: "Module de retour visuel d'usine"
---

# Module de retour visuel d'usine

Le module **factory_visual_feedback** est la couche de rendu d'affichage de l'application
de restauration d'usine. Il gère chaque pixel qui communique l'état de l'opération à
l'opérateur : l'écran d'avertissement "Flashing…", la barre de progression en temps réel,
le bandeau de résultat (succès/échec), les indicateurs de fichiers de la carte SD dans
l'en-tête du menu et les primitives cercle/coche utilisées par la barre d'indices des
boutons.

Il est volontairement mince — il ne contient aucun état qui lui est propre. Toutes les
décisions sur *quand* dessiner sont prises par les modules voisins
([factory_menu_system](factory_menu_system.md),
[factory_update_actions](factory_update_actions.md)) ; ce module ne décide que de
*comment* tracer.

---

## Table des matières

1. [Position du module dans l'application d'usine](#1-position-du-module-dans-lapplication-dusine)
2. [Architecture des composants](#2-architecture-des-composants)
3. [Disposition des zones de l'écran](#3-disposition-des-zones-de-lécran)
4. [Référence des fonctions](#4-référence-des-fonctions)
5. [Mise à l'échelle spécifique à la carte](#5-mise-à-léchelle-spécifique-à-la-carte)
6. [Flux de données de l'opération de flashage](#6-flux-de-données-de-lopération-de-flashage)
7. [Dépendance de la couche graphique](#7-dépendance-vis-à-vis-de-la-couche-graphique)
8. [Intégration des instantanés](#8-intégration-du-snapshot)
9. [Liste de vérification de la portabilité](#9-liste-de-vérification-pour-le-portage)

---

## 1. Position du module dans l'application d'usine

L'application de restauration d'usine (`boards/<board>/Factory/main/main.c`) est compilée
comme une application ESP-IDF autonome qui occupe la partition OTA `factory`. On y accède
lorsque le firmware principal exécute `[ESP444]FACTORY` ou (sur le PiBot Pendant) lorsque
le bouton BOOT est maintenu enfoncé pendant la mise sous tension, via le bootloader
personnalisé.

`factory_visual_feedback` est l'un des six modules logiques qui se trouvent dans `main.c` :

```mermaid
graph TD
    subgraph factory_core["Application d'usine (main.c)"]
        FAE["factory_app_entry\n(app_main)"]
        FMS["factory_menu_system\n(draw_menu, menu_move …)"]
        FUA["factory_update_actions\n(action_sd_update …)"]
        FVF["factory_visual_feedback\n← ce module →"]
        FSN["factory_snapshot\n(snapshot_take …)"]
        FID["factory_input_dispatch\n(dispatch_button …)"]
    end

    FAE --> FMS
    FAE --> FID
    FID --> FMS
    FID --> FUA
    FUA --> FVF
    FMS --> FVF

    subgraph deps["Modules de support"]
        GFX["factory_graphics\n(gfx.c)"]
        LCD["Pilote LCD de la carte\n(st7796 / st7262 / ili9341 …)"]
        SD["factory_sdcard\n(sdcard.c)"]
    end

    FVF --> GFX
    GFX --> LCD
    FUA --> SD
    FSN --> GFX
```

`factory_visual_feedback` se situe entre la logique métier (actions de mise à jour, système de menus) et la couche de transfert brut de pixels (factory_graphics / `gfx.c`). Il n'a aucune dépendance ascendante vis-à-vis des tâches FreeRTOS ou des API OTA.

---

## 2. Architecture des composants

```mermaid
classDiagram
    class factory_visual_feedback {
        +draw_flashing_screen()
        +draw_progress(int percent)
        +draw_result(bool success, const char* msg)
        +draw_sd_indicators()
        +draw_circle(int cx, int cy, int r, uint16_t color)
        +draw_check_mark(int cx, int cy, uint16_t color)
    }

    class factory_menu_system {
        +draw_menu()
        +draw_header()
        +draw_menu_item(int index)
        +draw_footer_zone()
        +draw_button_hints()
        +draw_button_hint_at(int cx, int cy, btn, color)
        +draw_button_hint_pressed(button_id_t btn)
        +draw_up_arrow(int cx, int cy, uint16_t color)
        +draw_down_arrow(int cx, int cy, uint16_t color)
    }

    class factory_graphics {
        +gfx_hline(x, y, w, color)
        +gfx_vline(x, y, h, color)
        +gfx_fill_rect(x, y, w, h, color)
        +gfx_rect(x, y, w, h, color)
        +gfx_draw_string(x, y, str, fg, bg)
        +gfx_clear(color)
        +gfx_flush(x0, y0, x1, y1, buf, n)
        +gfx_snapshot_begin(filepath)
        +gfx_snapshot_end()
    }

    class factory_update_actions {
        +action_sd_update(target_label)
        +action_sd_update_res()
        +action_boot_partition(label)
    }

    factory_visual_feedback --> factory_graphics : calls gfx_* primitives
    factory_menu_system --> factory_visual_feedback : calls draw_circle\ndraw_check_mark\ndraw_sd_indicators
    factory_update_actions --> factory_visual_feedback : calls draw_flashing_screen\ndraw_progress\ndraw_result
    factory_menu_system --> factory_graphics : calls gfx_* primitives directly
```

> **Principe de conception clé :** `draw_circle` et `draw_check_mark` se trouvent dans
> `factory_visual_feedback` même s'ils sont utilisés par `draw_button_hint_at` de
> `factory_menu_system`. Cela traduit une question de responsabilité — l'icône de
> confirmation est conceptuellement un symbole de "résultat". Les flèches de navigation
> (`draw_up_arrow`, `draw_down_arrow`) appartiennent à la navigation dans le menu et se
> trouvent donc dans `factory_menu_system`.

---

## 3. Disposition des zones de l'écran

L'interface de restauration utilise une carte de zones cohérente sur toutes les cartes.
Les coordonnées absolues en pixels varient selon la carte (voir [Mise à l'échelle
spécifique à la carte](#5-mise-à-léchelle-spécifique-à-la-carte)), mais la hiérarchie des zones est
toujours la suivante :

```
┌──────────────────────────────────────────────┐
│  ┌────────────────────────────────────────┐  │  ← double-border  (gfx_rect × 2)
│  │  Recovery VERSION            (CYAN)    │  │  y = 13
│  │  ─────────────────────────────────────  │  │  y = 40  (separator)
│  │  Active OTA partition label (YELLOW)   │  │  y = 53
│  │  SD: FW RES  ← draw_sd_indicators()   │  │  y = 81
│  │  ─────────────────────────────────────  │  │  y = 104 (separator)
│  │                                         │  │
│  │  ▶ Menu item 0              (WHITE)     │  │  MENU_START_Y
│  │    Menu item 1              (GRAY)      │  │  + MENU_ITEM_H
│  │    Menu item 2              (GRAY)      │  │  + MENU_ITEM_H × 2
│  │                                         │  │
│  │  ─────────────────────────────────────  │  │  STATUS_Y − 7
│  │  Status text                (YELLOW)   │  │  STATUS_Y
│  │  ─────────────────────────────────────  │  │  BTN_HINT_BASE_Y
│  │  ↑     ↓     ✓                          │  │  BTN_HINT_CY
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### Superposition des zones de l'écran de flashage

Lorsque `draw_flashing_screen()` est appelée, l'en-tête est conservé mais tout ce qui se
trouve en dessous est remplacé :

```
┌──────────────────────────────────────────────┐
│  Recovery VERSION              (CYAN)         │  ← draw_header() preserved
│  ───────────────────────────────────────────  │
│                                               │
│      Flashing firmware...     (YELLOW)        │  ← SCREEN_HEIGHT/2 − 13
│      Do NOT power off!        (RED)           │  ← SCREEN_HEIGHT/2 + 7
│                                               │
│  ┌─────────────────────────────────────────┐  │  ← draw_progress()
│  │  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░  │  │    y = SCREEN_HEIGHT/2 + 27
│  └─────────────────────────────────────────┘  │    height = 27 px
│                   42%                         │
│                                               │
│      Success! Rebooting...    (GREEN)         │  ← draw_result()
│      — OR —                                   │    y = SCREEN_HEIGHT/2 + 93
│      FAILED! Power cycle.     (RED)           │
└──────────────────────────────────────────────┘
```

### Convention de codage des couleurs

| Couleur | Usage sémantique |
|---------|-------------|
| CYAN    | Titre / libellé de version |
| YELLOW  | Libellé de la partition active, titre de l'opération |
| GREEN   | Indicateur SD `"FW"`, remplissage de la barre de progression, résultat de succès |
| CYAN    | Indicateur SD `"RES"` |
| WHITE   | Éléments de menu (non sélectionnés), contour de la barre de progression |
| GRAY    | Éléments de menu (désélectionnés) |
| BLUE    | Indices des boutons de navigation (↑ ↓) |
| GREEN   | Indice du bouton de confirmation (✓) |
| VIOLET  | Retour visuel du bouton enfoncé |
| RED     | Avertissement `"Do NOT power off!"`, résultat d'échec |

---

## 4. Référence des fonctions

### `draw_circle`

```c
static void draw_circle(int cx, int cy, int r, uint16_t color);
```

Dessine un contour de cercle d'un pixel d'épaisseur centré en `(cx, cy)` avec un rayon
`r`, à l'aide de l'**algorithme du point milieu de Bresenham**. Chaque itération émet
huit appels `gfx_hline()` symétriques de largeur 1, ce qui produit un cercle symétrique
par rapport à ses octants, sans calcul en virgule flottante et sans surcoût de vidage LCD
pixel par pixel, au-delà de celui que fournit déjà la mise en lot par tampon de ligne de
`gfx_hline`.

Utilisée par `draw_button_hint_at()` (dans `factory_menu_system`) pour dessiner un
contour de **double cercle** (`BTN_CIRCLE_R` et `BTN_CIRCLE_R − 1`), formant un anneau de
2 pixels d'épaisseur autour de chaque icône de bouton virtuel.

| Paramètre | Description |
|-----------|-------------|
| `cx`, `cy` | Centre du cercle dans les coordonnées logiques de l'écran |
| `r` | Rayon en pixels |
| `color` | Couleur de premier plan RGB565 |

---

### `draw_check_mark`

```c
static void draw_check_mark(int cx, int cy, uint16_t color);
```

Dessine une coche ✓ centrée en `(cx, cy)` à l'aide d'une série d'appels `gfx_hline()`. La
coche a un trait de 4 pixels de large, rendu en deux bras :

- **Bras gauche** — court, descend du coin supérieur gauche jusqu'au sommet
- **Bras droit** — long, monte du sommet vers le coin supérieur droit
- **Ligne de jonction** — ferme proprement le sommet entre les deux bras

Utilisée exclusivement par `draw_button_hint_at()` pour l'icône BTN_3 (OK / confirmation).
Les coordonnées en pixels sont mises à l'échelle de façon proportionnelle à
`BTN_CIRCLE_R` selon les variantes de carte.

---

### `draw_flashing_screen`

```c
static void draw_flashing_screen(void);
```

Dessine la **disposition d'avertissement plein écran** affichée chaque fois que
l'application d'usine écrit dans la flash :

1. Appelle `draw_header()` (appartient à `factory_menu_system`) — efface le canevas, peint
   la ligne de titre et les séparateurs.
2. Affiche la chaîne de titre de l'opération (`s_flash_title`, définie par l'appelant) en
   **YELLOW** à `SCREEN_HEIGHT/2 − 13`.
3. Affiche `"Do NOT power off!"` en **RED** à `SCREEN_HEIGHT/2 + 7`.

L'appelant définit le titre avant l'appel :

```c
s_flash_title = "Flashing firmware...";
draw_flashing_screen();
```

> ⚠️ Efface tout l'écran. Ne doit être appelée qu'au début d'une opération de flashage
> destructive.

---

### `draw_progress`

```c
static void draw_progress(int percent);
```

Dessine ou met à jour une barre de progression verte avec un contour blanc et un libellé
de pourcentage. Le contour de la barre est **toujours redessiné en entier** — cela
garantit que les captures d'instantané reproduisent une image complète et cohérente, quel
que soit le moment de leur déclenchement.

| Élément | Position |
|---------|----------|
| Contour de la barre (WHITE) | `y = SCREEN_HEIGHT/2 + 27`, `h = 27 px`, `w = SCREEN_WIDTH − 53` |
| Remplissage vert | Retrait de 3 px à l'intérieur du contour ; largeur proportionnelle à `percent` |
| Libellé du pourcentage (WHITE) | `y = bar_y + bar_h + 11`, centré ; la zone de texte est effacée avant le redessin |

Appelée à l'intérieur de la boucle de lecture/écriture SD à chaque changement de
pourcentage :

```c
int percent = (int)((written * 100) / total_size);
if (percent != last_percent) {
    draw_progress(percent);
    last_percent = percent;
}
```

> **Note de performance :** Au plus 100 appels par opération de flashage. Chaque appel
> effectue 2–3 opérations de rectangle plein via la mise en lot par tampon de ligne de
> `gfx.c` — ce qui est acceptable pour l'application d'usine, qui fonctionne sans LVGL ni
> tâche d'interface concurrente.

---

### `draw_result`

```c
static void draw_result(bool success, const char *success_msg);
```

Dessine le résultat final d'une opération de flashage à `y = SCREEN_HEIGHT/2 + 93`, après
avoir effacé cette zone.

| `success` | Texte affiché | Couleur |
|-----------|---------------|--------|
| `true` | `success_msg` (p. ex. `"Success! Rebooting..."`) | GREEN |
| `false` | `"FAILED! Power cycle."` (codé en dur) | RED |

Appelée une fois par tentative de flashage, une fois la boucle d'écriture OTA ou de
partition terminée.

---

### `draw_sd_indicators`

```c
static void draw_sd_indicators(void);
```

Dessine les indicateurs de disponibilité des fichiers de la carte SD dans la zone
d'en-tête. Les variables d'état `sd_has_fw` et `sd_has_res` sont définies par
`probe_sd_files()` dans [factory_update_actions](factory_update_actions.md) ; cette
fonction ne fait que les lire.

Disposition (alignée à droite dans l'en-tête) :

```
SD:                      FW     RES
(DARK GRAY label)    (GREEN)  (CYAN)
```

- `"FW"` affiché en GREEN lorsque `/sdcard/esp3dfw.bin` existe.
- `"RES"` affiché en CYAN lorsque `/sdcard/ui_resources.bin` existe.
- Les libellés sont omis individuellement lorsque le fichier correspondant est absent.

Appelé depuis `draw_menu()` (dans `factory_menu_system`) à chaque fois que le menu est redessiné.

---

## 5. Mise à l'échelle spécifique à la carte

Les six implémentations de cartes partagent la même logique de dessin, mais adaptent les coordonnées en pixels via des constantes de compilation. Il existe trois familles de mise à l'échelle par rapport à une référence portrait 240×320 :

```mermaid
graph LR
    subgraph REF["Reference - 240 × 320 portrait"]
        R["pibot_pendant_v1_0\nesp32_2432s028r\nFont 8×16 | BTN_CIRCLE_R = 20"]
    end
    subgraph MED["Medium - 320 × 480 portrait"]
        M["esp32_3248s035c\nesp32_3248s035r\nFont 11×21 | BTN_CIRCLE_R = 27\n(× 4/3 scale)"]
    end
    subgraph SML["Compact - 272 × 480 logical portrait"]
        S["esp32s3_4827s043c\n(480×272 glass, rotated)\nFont 8×16 | BTN_CIRCLE_R = 22\n(× 0.85 scale)"]
    end
    subgraph LRG["Large - 800 × 480 / 480 × 272 logical"]
        L["esp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c\nFont 12×24 | BTN_CIRCLE_R = 30\n(× 1.5 scale)"]
    end
    REF -->|"× 4/3"| MED
    REF -->|"× 0.85"| SML
    REF -->|"× 1.5"| LRG
```

| Constante | 240×320 réf | 320×480 (3248s035) | 272×480 (4827s043) | 800×480 (famille 8048) |
|----------|:-----------:|:------------------:|:------------------:|:---------------------:|
| `FONT_WIDTH` | 8 | 11 | 8 | 12 |
| `FONT_HEIGHT` | 16 | 21 | 16 | 24 |
| `BTN_CIRCLE_R` | 20 | 27 | 22 | 30 |
| `MENU_START_Y` | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 30 | 40 | 34 | 34 |

### Stratégie de test de détection tactile

La fonction `touch_hint_hit_test()` associe une coordonnée de toucher à l'une des trois zones de bouton. Les cartes en portrait natif et celles en paysage tourné utilisent des stratégies différentes :

```mermaid
flowchart TD
    T["touch_hint_hit_test(x, y)"]
    T --> C1{"y < BTN_HINT_BASE_Y?"}
    C1 -->|"yes"| NONE["return BTN_NONE"]
    C1 -->|"no"| C2{"Screen orientation family"}
    C2 -->|"Portrait-native\n(3248s035c/r, 4827s043c)"| P["Divide logical width by 3\nColumn 0 → BTN_1  (↑)\nColumn 1 → BTN_2  (↓)\nColumn 2 → BTN_3  (✓)"]
    C2 -->|"Rotated landscape\n(8048s043c, 050c, lcd7)"| L["Use icon-centre midpoints\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2\nAvoids wrong-column mapping\non wide logical canvases"]
```

> **Pourquoi cette différence ?** Sur les cartes de la famille 8048, le canvas logique peut mesurer 800 px de large, mais les trois icônes de boutons sont regroupées dans un rayon de ±100 px autour du centre de l'écran. Diviser la largeur totale en tiers placerait BTN_1 et BTN_3 dans la mauvaise colonne. Utiliser le point médian entre les centres réels des icônes donne des zones de détection correctes, quelle que soit la largeur du canvas.

---

## 6. Flux de données de l'opération de flashage

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant VF as factory_visual_feedback
    participant GFX as factory_graphics (gfx.c)
    participant LCD as LCD Driver

    UA->>UA: Set s_flash_title string
    UA->>VF: draw_flashing_screen()
    VF->>GFX: gfx_clear(BLACK)  via draw_header()
    VF->>GFX: gfx_draw_string("Flashing…", YELLOW)
    VF->>GFX: gfx_draw_string("Do NOT power off!", RED)
    GFX->>LCD: SPI / I80 / RGB flush

    loop Read 1 024-byte chunks from SD
        UA->>UA: esp_ota_write() or esp_partition_write()
        alt percent changed
            UA->>VF: draw_progress(percent)
            VF->>GFX: gfx_rect(bar outline, WHITE)
            VF->>GFX: gfx_fill_rect(fill, GREEN)
            VF->>GFX: gfx_draw_string("42%", WHITE)
            GFX->>LCD: flush
        end
    end

    UA->>VF: draw_result(ok, "Success! Rebooting...")
    VF->>GFX: gfx_fill_rect(clear area, BLACK)
    VF->>GFX: gfx_draw_string(msg, GREEN or RED)
    GFX->>LCD: flush

    UA->>UA: esp_restart()  or  draw_menu()
```

### Flux de rafraîchissement de l'indicateur SD

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant MS as factory_menu_system
    participant VF as factory_visual_feedback

    UA->>UA: probe_sd_files()
    Note over UA: sets sd_has_fw and sd_has_res

    UA->>MS: draw_menu()
    MS->>MS: draw_header()
    MS->>VF: draw_sd_indicators()
    Note over VF: reads sd_has_fw / sd_has_res\ndraws FW / RES tags in header
    MS->>MS: draw_menu_items()
    MS->>MS: draw_button_hints()
    Note over MS: calls draw_circle() + draw_check_mark()\nfrom this module
```

---

## 7. Dépendance vis-à-vis de la couche graphique

Tout le dessin de ce module passe finalement par `gfx.c`. La couche graphique fournit cinq primitives utilisées ici :

| Primitive | Utilisée par |
|-----------|---------|
| `gfx_hline(x, y, w, color)` | `draw_circle`, `draw_check_mark`, rendu interne des fonctions utilitaires rect/string |
| `gfx_fill_rect(x, y, w, h, color)` | `draw_progress` (remplissage de la barre + effacement du texte), `draw_result` (effacement de la zone) |
| `gfx_rect(x, y, w, h, color)` | `draw_progress` (contour de la barre) |
| `gfx_draw_string(x, y, str, fg, bg)` | `draw_flashing_screen`, `draw_progress`, `draw_result`, `draw_sd_indicators` |
| `gfx_clear(color)` | via `draw_header()` dans `factory_menu_system` |

```mermaid
graph LR
    VF["factory_visual_feedback"]
    GFX["gfx.c\n(factory_graphics)"]
    SPI["ST7796 / ILI9341\n(SPI driver)"]
    I80["RM68120 / ST7796-I80\n(I80 parallel)"]
    RGB["ST7262 / EK9716\n(RGB parallel)"]

    VF -->|"gfx_hline\ngfx_fill_rect\ngfx_rect\ngfx_draw_string"| GFX
    GFX -->|"SPI boards"| SPI
    GFX -->|"I80 boards"| I80
    GFX -->|"RGB boards"| RGB
```

> L'application d'usine n'utilise **pas** LVGL. Tout le rendu est réalisé par des appels directs de pixels via
> `gfx.c`. Cela évite le tas LVGL et les dépendances de tâches, ce qui maintient l'application de récupération
> légère (moins de 100 Ko de code) et déterministe. Voir
> [`display_drivers_spi.md`](display_drivers_spi.md),
> [`display_drivers_i80.md`](display_drivers_i80.md), and
> [`display_drivers_rgb.md`](display_drivers_rgb.md) pour les détails au niveau du pilote.

### Format de couleur RGB565

`gfx.c` accepte toutes les couleurs en RGB565 16 bits (`uint16_t`). `gfx_hline()` effectue l'inversion des octets en interne avant d'écrire dans le tampon de ligne SPI/I80, de sorte que les appelants transmettent toujours des valeurs RGB565 natives. Utilisez la macro `GFX_RGB565(r, g, b)` définie dans `gfx.h` :

```c
#define GFX_RGB565(r, g, b) \
    (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
```

---

## 8. Intégration du snapshot

Lorsque `ENABLE_SNAPSHOT` est défini, le module factory_snapshot (déclenché par le bouton BOOT) peut capturer un dump de pixels `.raw` vers la carte SD à n'importe quel moment. Comme `gfx_snapshot_begin()` se branche sur le même chemin `gfx_flush()` utilisé par tous les appels de dessin de `gfx.c`, un snapshot pris en cours de flashage capture une copie exacte de l'état actuel de l'affichage, sans aucune ligne de rendu supplémentaire.

```mermaid
sequenceDiagram
    participant BTN as BOOT Button ISR
    participant FSN as factory_snapshot
    participant GFX as factory_graphics (gfx.c)
    participant SD as SD Card
    participant VF as factory_visual_feedback

    BTN->>FSN: snapshot_take()
    FSN->>GFX: gfx_snapshot_begin("/sdcard/snap.raw")
    Note over GFX: writes width + height header\npre-fills file with black pixels\nenables dual-output mode

    FSN->>VF: draw_flashing_screen() + draw_progress(last_percent)
    Note over VF: re-renders complete current frame
    VF->>GFX: gfx_hline / gfx_fill_rect / …
    GFX->>SD: mirror every flush call to .raw file
    GFX-->>LCD: (also sent to display as normal)

    FSN->>GFX: gfx_snapshot_end()
    Note over GFX: closes .raw file\ndisables dual-output mode
```

### Exigence de rendu compatible avec les instantanés

`draw_progress` est conçu pour **toujours redessiner le contour de la barre** (et pas seulement le remplissage) afin qu'un redessin complet déclenché par `snapshot_take()` reproduise la barre de progression complète sans rectangle de remplissage orphelin :

```c
/* Always draw outline — required for consistent snapshot full-redraw */
gfx_rect(bar_x, bar_y, bar_w, bar_h, COLOR_WHITE);
/* Then draw proportional fill */
gfx_fill_rect(bar_x + 3, bar_y + 3, fill_w, bar_h - 6, COLOR_GREEN);
```

---

## 9. Liste de vérification pour le portage

Lors de l'ajout d'une nouvelle carte à l'application factory :

```mermaid
flowchart TD
    A["Determine logical screen dimensions\n(portrait-native or rotated landscape?)"] --> B
    B["Set SCREEN_WIDTH / SCREEN_HEIGHT in main.c\n(logical orientation after rotation)"] --> C
    C["Choose scaling family\n(see §5 table)"] --> D
    D["Set FONT_WIDTH / FONT_HEIGHT\nBTN_CIRCLE_R\nMENU_START_Y / MENU_ITEM_H\nSTATUS_Y formula"] --> E
    E{"Logical width > ~500 px?"}
    E -->|"yes - wide canvas"| F["Use midpoint-based hit-test\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2"]
    E -->|"no - narrow canvas"| G["Use SCREEN_WIDTH / 3 hit-test"]
    F --> H["Verify draw_check_mark\nfits inside BTN_CIRCLE_R\n(largest pixel span ≤ 2 × r)"]
    G --> H
    H --> I["Build factory app\nFlash and verify all zones visually"]
```

**Décalages critiques à vérifier pour chaque carte :**

| Vérification | À quoi faire attention |
|-------|-----------------|
| Barre `draw_progress` | Entièrement visible ; non tronquée par `STATUS_Y` ou par la barre de boutons |
| Texte `draw_result` | Visible à `SCREEN_HEIGHT/2 + 93` ; ne chevauche pas la barre de boutons |
| Bord droit de `draw_sd_indicators` | Les étiquettes alignées à droite ne dépassent pas la largeur de l'écran |
| Sommet de `draw_check_mark` | La ligne de jonction s'aligne sur le centre visuel de BTN_CIRCLE_R |
| Double anneau de `draw_circle` | Les anneaux à `BTN_CIRCLE_R` et `BTN_CIRCLE_R − 1` sont tous les deux entièrement à l'écran |
