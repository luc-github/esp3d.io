---
title: "Factory App Core — Système de menu d'usine"
---

# Factory App Core — Système de menu d'usine

## Introduction

Le **système de menu d'usine** est le moteur d'interface utilisateur interactif au cœur de la
partition de récupération. Il affiche un menu défilant, navigable au tactile, sur l'écran
bare-metal (aucun LVGL, aucune couche UI RTOS), accepte les entrées des boutons physiques, d'un
encodeur rotatif et de boutons tactiles virtuels, et fournit un retour visuel pendant l'exécution
d'une action.

Le module s'exécute dans la partition de l'application d'usine et y est accédé soit par le hook du
bootloader personnalisé (boîtier de commande PiBot), soit par le déclencheur logiciel
`[ESP444]FACTORY` du firmware principal (toutes les autres cartes). Il est entièrement autonome :
aucune synchronisation de tâches FreeRTOS, aucune boucle d'événements — seulement un `while(1)` en
boucle de sondage qui pilote l'affichage, les entrées et les actions depuis un seul fil
d'exécution.

---

## Position du module dans l'application d'usine

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA["factory_app"]
    FAB --> FAC["factory_app_core ◀ ce cluster"]
    FAB --> FHW["factory_hardware_drivers"]
    FAB --> FGR["factory_graphics (gfx.c)"]
    FAB --> FSD["factory_sdcard"]

    FAC --> ENTRY["factory_app_core_factory_app_entry\n(app_main)"]
    FAC --> MENU["factory_app_core_factory_menu_system\n★ CE MODULE"]
    FAC --> UPD["factory_app_core_factory_update_actions"]
    FAC --> VFB["factory_app_core_factory_visual_feedback"]
    FAC --> SNAP["factory_app_core_factory_snapshot"]
    FAC --> INP["factory_app_core_factory_input_dispatch"]
```

> **See also:**
> - [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md) — séquence d'initialisation matérielle avant le démarrage du menu
> - [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md) — logique de flash OTA et de changement de partition appelée depuis le menu
> - [`factory_app_core_factory_visual_feedback.md`](factory_graphics.md) — barre de progression et superpositions de résultat affichées pendant le flashage
> - [`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md) — routage unifié des entrées via `dispatch_button()` et `touch_hint_hit_test()`
> - [`Factory_Application_&_Bootloader_factory_graphics.md`](factory_graphics.md) — couche de primitives `gfx_*` utilisée par toutes les fonctions de dessin

---

## Cartes qui implémentent ce module

La logique du système de menu est **identique sur toutes les cartes** ; seules les constantes de mise en page changent pour s'adapter à la résolution et à la taille de police de chaque écran.

| Carte | Canvas logique | Police (L×H) | R cercle | Colonnes tactiles |
|---|---|---|---|---|
| `pibot_pendant_v1_0` | 240×320 portrait | 8×16 | 20 px | écran ÷ 3 |
| `esp32s3_bzm_tft35_gt911` | 320×480 portrait | 11×21 | 27 px | écran ÷ 3 |
| `esp32s3_8048s070c` | 800×480 → 272×480¹ | 12×24 | 30 px | midpoint² |
| `esp32s3_hmi43v3` | 800×480 → 272×480¹ | 12×24 | 30 px | midpoint² |
| `esp32s3_zx3d50ce02s_usrc_4832` | 480×320 paysage | 8×16 | 22 px | milieu² |

¹ La vitre physique est en 480×272 paysage ; le boîtier de commande la monte tournée de 90°, si bien que le canvas LVGL/gfx logique est en 272×480 portrait — même topologie que la carte bzm.

² Sur les canevas larges en mode paysage, les trois cercles d'indication des boutons sont regroupés autour du centre horizontal. Diviser `SCREEN_WIDTH / 3` placerait BTN_1 et BTN_3 dans la mauvaise colonne (celle du milieu). Ces cartes utilisent plutôt le point médian entre les centres de cercles adjacents comme limite de colonne.

---

## Aperçu de l'architecture

```mermaid
graph LR
    subgraph "Menu Data Model"
        MIT["menu_item_t\nlabel · action · color"]
        ITEMS["menu_items[MENU_MAX_ITEMS]"]
        IDX["menu_selected\nmenu_count"]
        MIT --> ITEMS
        IDX --> ITEMS
    end

    subgraph "Navigation"
        MV["menu_move(direction)\n±1, wraps"]
        MS["menu_select(index)\nclears status\nredraws old+new"]
        MV --> MS
    end

    subgraph "Full Redraw"
        DM["draw_menu()"]
        DH["draw_header()"]
        DMI["draw_menu_item(i)"]
        DSD["draw_sd_indicators()"]
        DFZ["draw_footer_zone()"]
        DBH["draw_button_hints()"]
        DM --> DH
        DM --> DMI
        DM --> DSD
        DM --> DFZ
        DM --> DBH
    end

    subgraph "Status"
        SS["show_status(msg, color)"]
        CS["clear_status()"]
        SS --> DFZ
        CS --> DFZ
    end

    subgraph "Button Hints"
        DBA["draw_button_hint_at(cx,cy,btn,color)"]
        DBP["draw_button_hint_pressed(btn)"]
        DC["draw_circle()"]
        DUA["draw_up_arrow()"]
        DDA["draw_down_arrow()"]
        DCK["draw_check_mark()"]
        DBH --> DBA
        DBP --> DBA
        DBA --> DC
        DBA --> DUA
        DBA --> DDA
        DBA --> DCK
    end

    subgraph "Input (from factory_input_dispatch)"
        DB["dispatch_button(btn)"]
        DB --> MV
    end

    MS --> DMI
    ITEMS --> DM
    IDX --> MS
```

---

## Anatomie de l'écran

Toutes les cartes affichent la même structure d'écran logique. Les valeurs en pixels ci-dessous
utilisent le boîtier de commande PiBot (240×320) comme référence ; les autres cartes sont mises à
l'échelle proportionnellement.

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════════╗│  double-border outline
│  ║  Recovery v1.x.y (cyan)         ║│  y≈10–13  draw_header()
│  ╚══════════════════════════════════╝│
│  ─────────────────────────── (gray) │  y≈30–40  separator
│  Active: app0 (yellow)              │  y≈40–53  OTA label
│  SD: FW RES (green/cyan)            │  y≈61–81  SD indicators
│  ─────────────────────────── (gray) │  y≈78–104 separator
│                                     │
│ ┌ menu item 0 (highlight box) ──── ┐│  MENU_START_Y
│ │  Boot app0 ◀ selected (bright)  ││  MENU_ITEM_H per row
│ └────────────────────────────────── ┘│
│   SD -> app0 (green)                │  draw_menu_item()
│   SD -> app1 (green)                │
│   SD -> resources (cyan)            │
│                                     │
│  ─────────────────────────── (gray) │  STATUS_Y - 5
│  Power off to cancel (dark gray)    │  STATUS_Y  draw_footer_zone()
│  ─────────────────────────── (gray) │  BTN_HINT_BASE_Y - 1
│                                     │
│   ╭───╮      ╭───╮      ╭───╮      │  draw_button_hints()
│   │ ↑ │(blu) │ ↓ │(blu) │ ✓ │(grn) │  BTN_HINT_CY
│   ╰───╯      ╰───╯      ╰───╯      │
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

## Structures de données

### `menu_item_t`

Défini de manière identique dans le `main.c` de chaque carte :

```c
typedef struct {
    const char *label;    /* Display string (e.g. "Boot app0", "SD -> app0") */
    menu_action_t action; /* Which action execute_selected_action() will run  */
    uint16_t color;       /* RGB565 text color when the item is NOT selected  */
} menu_item_t;
```

### `menu_action_t` (enum)

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,        /* esp_ota_set_boot_partition("app0") + restart  */
    MENU_ACTION_BOOT_APP1,        /* same for "app1" (only on 8 MB boards)          */
    MENU_ACTION_SD_UPDATE_APP0,   /* OTA flash esp3dfw.bin → app0                  */
    MENU_ACTION_SD_UPDATE_APP1,   /* OTA flash esp3dfw.bin → app1                  */
    MENU_ACTION_SD_UPDATE_RES,    /* Raw-write ui_resources.bin → ui_resources part */
} menu_action_t;
```

### État global du menu (statique de fichier)

| Variable | Type | Rôle |
|---|---|---|
| `menu_items[]` | `menu_item_t[MENU_MAX_ITEMS]` | Remplie au démarrage par `app_main` |
| `menu_count` | `int` | Nombre d'entrées valides (2 à 5 selon les partitions / SD) |
| `menu_selected` | `int` | Index de l'élément actuellement surligné |
| `last_status_msg[]` | `char[40]` | Chaîne d'état persistante pour `draw_footer_zone` |
| `last_status_color` | `uint16_t` | Couleur RGB565 associée à `last_status_msg` |

---

## Constantes de mise en page (spécifiques à la carte)

Le `main.c` de chaque carte définit son propre bloc de constantes de mise en page. Ce sont les
seules différences entre les implémentations des cartes.

| Constante | Rôle | pibot (240 px) | bzm (320 px) | hmi/070c (272 px) | zx3d (480 px) |
|---|---|---|---|---|---|
| `MENU_START_Y` | Y du premier élément de menu | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | Hauteur de ligne (px) | 30 | 40 | 34 | 34 |
| `MENU_PAD_X` | Marge gauche/droite | 15 | 20 | 20 | 20 |
| `FONT_WIDTH` | px par caractère | 8 | 11 | 12 | 8 |
| `FONT_HEIGHT` | px par ligne | 16 | 21 | 24 | 16 |
| `BTN_CIRCLE_R` | Rayon de l'icône circulaire | 20 | 27 | 30 | 22 |
| `BTN_HINT_H` | Hauteur totale de la barre d'indices | 49 | 63 | 69 | 53 |
| `BTN_HINT_CX1/2/3` | Centres X des icônes | ±75 par rapport au centre | ±100 | ±100 | ±100 |

> `STATUS_Y = SCREEN_HEIGHT - <margin> - BTN_HINT_H`  
> `BTN_HINT_H = 2 * BTN_CIRCLE_R + 9` (séparateur + marge + diamètre + marge + bordure)

### Palette de couleurs (identique sur toutes les cartes)

| Constante | Valeur RGB565 | Utilisation |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` bleu foncé | Boîte d'arrière-plan de l'élément sélectionné |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` bleu vif | Texte de l'étiquette de l'élément sélectionné |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` bleu | Cercles indicatifs des boutons Haut / Bas |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` vert | Cercle indicatif du bouton OK / Sélection |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` violet | Retour visuel d'appui tactile |

---

## Référence des fonctions

### Navigation

#### `menu_select(int index)`

Définit `menu_selected` à `index`, efface tout message d'état en attente, et effectue un
**redessin partiel** — seules les lignes précédemment sélectionnée et nouvellement sélectionnée
sont repeintes. Cela évite un rafraîchissement plein écran à chaque appui sur une touche.

```
menu_select(index)
  ├── clear_status()        if a status message is pending
  ├── draw_menu_item(old)   repaint the deselected row
  └── draw_menu_item(new)   repaint the newly selected row
```

#### `menu_move(int direction)`

Déplace la sélection de `+1` (vers le bas) ou `-1` (vers le haut), avec bouclage aux limites
de la liste.

```c
target = menu_selected + direction;
if (target < 0)             target = menu_count - 1;   /* wrap to bottom */
if (target >= menu_count)   target = 0;                /* wrap to top    */
menu_select(target);
```

---

### Rendu

#### `draw_menu()`

Redessin plein écran. Appelée au démarrage, après une opération de flashage échouée, et dans le
système d'instantané lors de la capture d'une capture d'écran brute.

```
draw_menu()
  ├── draw_header()              clear + title + top separator
  ├── gfx_draw_string(…)        "Active: <ota_label>" in yellow
  ├── draw_sd_indicators()      "SD: FW RES" availability badges
  ├── gfx_hline(…)              section separator
  ├── draw_menu_item(0..N-1)    all visible items
  ├── gfx_hline(…)              footer separator
  ├── draw_footer_zone()        status message or "Power off to cancel"
  └── draw_button_hints()       virtual button icon bar
```

#### `draw_header()`

1. `gfx_clear(COLOR_BLACK)` — effacement complet de l'écran
2. Deux appels à `gfx_rect()` — contour décoratif à double bordure blanche
3. `gfx_draw_string()` — "Recovery `VERSION_BOOTLOADER`" centré en cyan
4. `gfx_hline()` — séparateur horizontal gris sous le titre

#### `draw_menu_item(int index)`

Repeint une seule ligne. L'élément sélectionné reçoit une boîte de surbrillance à double bordure
(`MENU_HIGHLIGHT`) et un texte vif (`MENU_HIGHLIGHT_TXT`) ; les éléments non sélectionnés
utilisent le champ `.color` propre à l'élément.

```
draw_menu_item(index)
  ├── gfx_fill_rect(…)     clear the row background
  ├── if selected:
  │   ├── gfx_rect(…)      outer highlight border (MENU_HIGHLIGHT)
  │   └── gfx_rect(…)      inner highlight border, 1 px inset
  └── gfx_draw_string(…)   label text (MENU_HIGHLIGHT_TXT or item.color)
```

#### `draw_sd_indicators()`

Lit les indicateurs statiques de fichier `sd_has_fw` et `sd_has_res` (définis par
`probe_sd_files()` dans [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md))
et affiche les balises "FW" (vert) et/ou "RES" (cyan) alignées à droite dans la zone d'en-tête.

#### `draw_footer_zone()`

Affiche soit :
- l'`last_status_msg` actuelle en `last_status_color` lorsqu'un état est défini, soit
- l'indice atténué par défaut "Power off to cancel" lorsqu'aucun état n'est actif.

Cette fonction est appelée à la fois par `show_status()` / `clear_status()` pour les mises à jour
immédiates **et** par `draw_menu()` lors des redessins complets, afin que la ligne d'état reste
toujours cohérente.

---

### Gestion des états

#### `show_status(const char *msg, uint16_t color)`

Stocke `msg` et `color` dans les tampons statiques de fichier, puis appelle immédiatement
`draw_footer_zone()`. Utilisée par les actions de mise à jour pour signaler la progression ou les
erreurs sans déclencher un redessin complet de l'écran.

#### `clear_status()`

Met `last_status_msg[0]` à zéro et repeint la zone de pied de page. Appelée automatiquement par
`menu_select()` chaque fois que l'utilisateur déplace le curseur après l'apparition d'un message d'erreur.

---

### Dessin des indices de boutons

La barre d'indices de boutons est la bande inférieure de l'écran. Elle affiche toujours trois icônes
circulaires : **↑** (BTN_1, bleu), **↓** (BTN_2, bleu), **✓** (BTN_3, vert).

#### `draw_button_hints()`

Dessine la ligne de séparation à `BTN_HINT_BASE_Y`, puis appelle `draw_button_hint_at()`
pour chacune des trois positions fixes (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`).

#### `draw_button_hint_at(int cx, int cy, button_id_t btn, uint16_t color)`

Affiche une icône complète :
1. Deux cercles concentriques de rayon R et R-1 — contour à double trait
2. Transmet à `draw_up_arrow`, `draw_down_arrow` ou `draw_check_mark`

Toutes les primitives d'icônes utilisent des appels à `gfx_hline()` avec des coordonnées exactes au
pixel, mises à l'échelle selon le `BTN_CIRCLE_R` de la carte. Les tables de coordonnées sont réglées
à la main pour chaque variante de carte (facteurs de mise à l'échelle différents par rapport à la
référence pibot r=20).

#### `draw_button_hint_pressed(button_id_t btn)`

Recolorie un seul indice en `BTN_PRESSED_COLOR` (violet) dès l'appui tactile.
L'appelant rétablit les couleurs normales avec `draw_button_hints()` après un court délai :

```
touch press detected
  ├── draw_button_hint_pressed(vbtn)   violet flash (instant)
  ├── buzzer_beep_short()              audible click
  ├── vTaskDelay(80 ms)               hold feedback visible
  ├── draw_button_hints()             restore blue/green colors
  └── dispatch_button(vbtn)           execute the action
```

---

### Primitives d'icônes

Les trois fonctions d'icônes acceptent `(cx, cy)` comme **centre** du cercle englobant.

#### `draw_up_arrow(int cx, int cy, uint16_t color)`

Flèche ascendante dessinée au pixel : une pointe de flèche de 7 lignes (s'élargissant depuis la
pointe) au-dessus d'une hampe de 10 lignes. Les coordonnées sont mises à l'échelle par rapport à la
référence pibot r=20 par ×4/3 (bzm) ou ×1.5 (hmi / 070c).

#### `draw_down_arrow(int cx, int cy, uint16_t color)`

Miroir de la flèche ascendante : hampe de 10 lignes au-dessus + pointe de flèche de 7 lignes se
rétrécissant jusqu'à une pointe.

#### `draw_check_mark(int cx, int cy, uint16_t color)`

Une coche à deux branches (✓) : une branche gauche courte descendant vers la droite jusqu'à un
sommet, plus une branche droite longue montant vers la droite. Rendue avec des lignes de balayage
horizontales épaisses de 3 à 4 px, plus une ligne de jonction au sommet pour la continuité visuelle.

#### `draw_circle(int cx, int cy, int r, uint16_t color)`

Algorithme standard du cercle par point milieu — dessine des lignes de balayage d'un pixel en
exploitant la symétrie octante à 8 directions. Appelée deux fois par indice de bouton (rayon R et
R-1) pour produire un contour de deux pixels de large.

---

## Détection des appuis tactiles

`touch_hint_hit_test(int x, int y)` (définie dans
[`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md))
convertit une coordonnée tactile brute en `button_id_t`. Elle renvoie `BTN_NONE` pour
tout appui situé au-dessus de `BTN_HINT_BASE_Y`.

Deux stratégies de délimitation de colonnes sont utilisées selon la géométrie de la zone de dessin :

### Stratégie des tiers d'écran (cartes en portrait : pibot, bzm)

```c
int col_w = SCREEN_WIDTH / 3;
if (x < col_w)       return BTN_1;
if (x < 2 * col_w)   return BTN_2;
return BTN_3;
```

Fonctionne correctement lorsque les icônes sont espacées uniformément sur toute la largeur de l'écran.

### Stratégie du point médian (cartes en paysage large : hmi, 070c, zx3d)

```c
int b12 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int b23 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
if (x < b12)   return BTN_1;
if (x < b23)   return BTN_2;
return BTN_3;
```

Nécessaire car, sur des zones de dessin de 480 à 800 px de large, les trois icônes sont regroupées
près du centre horizontal (±100 px). Un partage en tiers d'écran attribuerait BTN_1 et BTN_3
à la bande centrale étroite.

---

## Flux de données : boucle principale d'événements

```mermaid
sequenceDiagram
    participant Main as boucle app_main
    participant ENC as encoder_read()
    participant BTN as button_wait_press()
    participant TCH as touch_read()
    participant MENU as Système de menus
    participant ACT as factory_update_actions

    Main->>ENC: interrogation (non bloquant)
    alt rotation sens horaire
        ENC-->>Main: +1
        Main->>MENU: menu_move(-1)  [haut]
    else rotation sens anti-horaire
        ENC-->>Main: -1
        Main->>MENU: menu_move(+1)  [bas]
    end

    Main->>BTN: button_wait_press(100 ms, expiration du délai)
    alt bouton physique pressé
        BTN-->>Main: BTN_1 / BTN_2 / BTN_3
        Main->>MENU: dispatch_button(btn)
    end

    Main->>TCH: touch_read() (non bloquant)
    alt nouvel événement d'appui tactile
        TCH-->>Main: touch_point_t {x, y, pressed=true}
        Main->>MENU: touch_hint_hit_test(x, y)
        alt appui tactile dans la barre de boutons
            MENU-->>Main: BTN_1 / BTN_2 / BTN_3
            Main->>MENU: draw_button_hint_pressed()
            Main->>Main: vTaskDelay(80 ms)
            Main->>MENU: draw_button_hints()
            Main->>MENU: dispatch_button(vbtn)
        end
    end

    MENU->>ACT: execute_selected_action()
    ACT-->>MENU: show_status() ou draw_menu()
```

---

## Diagramme d'interaction des composants

```mermaid
graph LR
    subgraph "factory_menu_system"
        MENU["draw_menu()\ndraw_menu_item()\nmenu_move()\nmenu_select()\nshow_status()\nclear_status()"]
        BTNH["draw_button_hints()\ndraw_button_hint_at()\ndraw_button_hint_pressed()"]
        ICONS["draw_up_arrow()\ndraw_down_arrow()\ndraw_check_mark()\ndraw_circle()"]
        BTNH --> ICONS
    end

    subgraph "factory_graphics"
        GFX["gfx_clear()\ngfx_draw_string()\ngfx_fill_rect()\ngfx_rect()\ngfx_hline()"]
    end

    subgraph "factory_input_dispatch"
        DISP["dispatch_button()\ntouch_hint_hit_test()"]
    end

    subgraph "factory_update_actions"
        UPD["execute_selected_action()\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()\nprobe_sd_files()"]
    end

    subgraph "factory_visual_feedback"
        VFB["draw_flashing_screen()\ndraw_progress()\ndraw_result()"]
    end

    subgraph "factory_snapshot"
        SNAP["snapshot_take()\nsnapshot_check()"]
    end

    MENU -- gfx_* primitives --> GFX
    BTNH -- gfx_hline --> GFX
    ICONS -- gfx_hline --> GFX
    DISP -- "menu_move()\nexecute_selected_action()" --> MENU
    UPD -- "show_status()\ndraw_menu() on failure" --> MENU
    UPD -- "sd_has_fw / sd_has_res flags" --> MENU
    SNAP -- "draw_menu() inside snapshot_take()" --> MENU
    UPD --> VFB
```

## Séquence de démarrage : construction du menu

`app_main()` (voir [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md))
initialise le matériel puis construit le menu dynamiquement en fonction des partitions
disponibles :

```mermaid
flowchart TD
    A["restore_otadata_from_backup()"]
    B["init matériel\n(écran · boutons · encodeur · tactile · buzzer)"]
    C{"partition app1\nprésente ?"}
    D["menu_items:\n+ Boot app0 (blanc)"]
    E["+ Boot app1 (blanc)"]
    F["+ SD → app1 (vert)"]
    G["+ SD → app0 (vert)"]
    H["+ SD → resources (cyan)\ntoujours en dernier"]
    I["probe_sd_files()\ndéfinit sd_has_fw / sd_has_res"]
    J["draw_menu()  ← rendu complet initial"]
    K["entrée dans la boucle d'interrogation principale"]

    A --> B --> C
    C -- oui --> D --> E --> G --> F --> H --> I --> J --> K
    C -- non  --> D --> G --> H --> I --> J --> K
```

Les couleurs des éléments de menu indiquent d'un coup d'œil le niveau de risque de chaque action :

| Couleur | Signification |
|---|---|
| **Blanc** | Partition de démarrage — sans danger, aucune écriture flash |
| **Vert** | Flasher le firmware depuis la SD — remplace la partition applicative |
| **Cyan** | Flasher les ressources depuis la SD — remplace la partition `ui_resources` |

---

## Intégration de l'instantané

Lorsque `ENABLE_SNAPSHOT` est compilé, `snapshot_take()` (voir [`factory_app_core_factory_snapshot.md`](factory_sdcard.md)) déclenche un redessin complet de l'écran via `draw_menu()` ou la paire d'écrans de flash. Comme tout le dessin utilise les mêmes primitives `gfx_*`, le fichier d'instantané capture exactement ce qui est affiché à l'écran, y compris la surbrillance de la sélection actuelle et le message d'état.

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (BOOT button)
    participant SNAP as factory_snapshot
    participant MENU as Menu System
    participant GFX as factory_graphics
    participant LCD as LCD panel
    participant FILE as sdcard snap.raw

    GPIO->>SNAP: logic-low (debounced 50 ms)
    SNAP->>GFX: gfx_snapshot_begin(filepath)
    Note over GFX: Opens FILE and intercepts all gfx_* calls
    SNAP->>MENU: draw_menu()
    MENU->>GFX: gfx_clear / gfx_draw_string / gfx_hline
    GFX->>FILE: write raw RGB565 pixels
    GFX->>LCD: send to panel (normal display path)
    SNAP->>GFX: gfx_snapshot_end()
    Note over GFX: Closes FILE and restores normal mode
```

L'outil `snap2png.py` situé dans le dossier `Factory/tools/raw2png/` de chaque carte
convertit les fichiers `.raw` en PNG consultables.

---

## Gestion des erreurs et récupération

| Scénario | Réponse du système de menu |
|---|---|
| L'action de mise à jour appelle `show_status("…", COLOR_RED)` | Le pied de page est repeint en rouge; le déplacement suivant du curseur l'efface automatiquement via `clear_status()` |
| Échec de l'action de flash | Redessin complet `draw_menu()` + `show_status("FAILED! …", COLOR_RED)` |
| Échec de l'init de l'écran dans `app_main` | `abort()` — le menu ne démarre jamais |
| SD absente au démarrage | `probe_sd_files()` laisse `sd_has_fw/res = false`; la ligne SD n'affiche rien |
| SD retirée après le démarrage | L'action de mise à jour signale `"No SD card!"` via `show_status()` |
| Partition cible introuvable | L'action de mise à jour signale `"Partition not found!"` via `show_status()` |

La ligne d'état du pied de page est le seul canal de retour entre les actions de mise à jour
et le menu. Chaque chemin d'échec finit par appeler `draw_menu()` afin de rétablir un état
propre et interactif, prêt pour l'action suivante de l'utilisateur.

---

## Décisions de conception clés

1. **Pas de LVGL / pas de tâches RTOS** — L'application d'usine est un outil de récupération
   privilégié qui doit fonctionner même lorsque le firmware principal est corrompu. Elle utilise
   directement la couche `gfx_*` nue et exécute tout dans une seule tâche FreeRTOS.

2. **Redessins partiels lors de la navigation** — `menu_select()` ne repeint que les deux lignes
   concernées. Le `draw_menu()` complet est réservé à l'initialisation, à la récupération après
   action et à la capture d'instantané, ce qui maintient l'interface réactive sur les panneaux
   SPI lents.

3. **Chemin d'entrée unifié** — `dispatch_button()` accepte à la fois les identifiants de boutons
   physiques et les identifiants de boutons virtuels résolus par `touch_hint_hit_test()`. La
   réponse est identique quelle que soit la source d'entrée (touche physique, encodeur ou tactile).

4. **Portabilité des cartes par constantes, et non par `#ifdef`** — Toute la logique du menu est
   dupliquée par carte, seul le bloc de constantes de mise en page différant. Cela rend les
   problèmes de mise en page propres à une carte facilement localisables et évite une compilation
   conditionnelle complexe dans les fonctions de dessin.

5. **Zones de détection tactile plus larges que les cercles dessinés** — `touch_hint_hit_test()`
   couvre toute la hauteur de la barre d'indication ainsi qu'une bande horizontale généreuse autour
   de chaque icône, ce qui les rend faciles à toucher sur de petits écrans tactiles sans viser
   précisément.

6. **Persistance de l'état à travers les redessins partiels** — `last_status_msg[]` et
   `last_status_color` sont statiques au fichier. `draw_footer_zone()` les lit toujours, si bien
   que la ligne d'état survit aux redessins partiels de `draw_menu_item()` et est reproduite
   correctement dans `snapshot_take()`.
