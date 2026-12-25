---
title: "Système du menu d'usine"
---

# Système du menu d'usine

Le module `factory_menu_system` implémente le menu de récupération interactif affiché par l'application d'usine lorsqu'une carte entre en mode de récupération. Il s'agit d'une **interface légère, sans LVGL** construite directement au-dessus de la couche de dessin primitive `gfx` — volontairement minimale afin de fonctionner dans l'environnement mémoire contraint de la partition d'usine, qui ne comporte ni LVGL, ni la surcharge de l'ordonnanceur FreeRTOS du firmware principal, et qui doit démarrer de manière fiable même lorsque le firmware principal est corrompu.

Le module est chargé d'afficher une liste défilante d'actions de récupération, d'accepter les entrées de navigation provenant de boutons physiques, d'un encodeur rotatif ou d'un écran tactile, et de transmettre la sélection confirmée à la couche des actions de mise à jour.

> **Contexte** : Ce module se trouve dans la sous-arborescence `factory_core` / `factory_app_core` de [Application d'usine et bootloader](factory_app_entry.md). Les événements d'entrée sont unifiés dans [factory_input_dispatch](factory_input_dispatch.md), le retour visuel de progression pendant le flashage est assuré par [factory_visual_feedback](factory_visual_feedback.md), et les actions déclenchées par les sélections de menu sont implémentées dans [factory_update_actions](factory_update_actions.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    APP["app_main()\nfactory_app_entry"] -->|initialise le matériel puis appelle| MENU_INIT["Construit menu_items[]\nprobe_sd_files()"]
    MENU_INIT --> DRAW["draw_menu()"]
    DRAW --> HEADER["draw_header()"]
    DRAW --> ITEMS["draw_menu_item() × N"]
    DRAW --> FOOTER["draw_footer_zone()"]
    DRAW --> HINTS["draw_button_hints()"]

    LOOP["Boucle d'événements principale"] -->|delta de l'encodeur| MOVE["menu_move(±1)"]
    LOOP -->|appui sur bouton| DISPATCH["dispatch_button()\n[factory_input_dispatch]"]
    LOOP -->|appui tactile| HIT["touch_hint_hit_test()"] --> DISPATCH

    DISPATCH -->|BTN_1| MOVE
    DISPATCH -->|BTN_2| MOVE2["menu_move(+1)"]
    DISPATCH -->|BTN_3| EXEC["execute_selected_action()\n[factory_update_actions]"]

    MOVE --> SELECT["menu_select(index)"]
    SELECT -->|redessine ancien + nouvel élément| ITEMS

    style APP fill:#2d4a6b,color:#fff
    style LOOP fill:#2d4a6b,color:#fff
    style EXEC fill:#5a3a6b,color:#fff
```

---

## Référence des composants

### Structure de données — `menu_item_t`

```c
typedef struct {
    const char    *label;   /* Display text (e.g. "Boot app0", "SD -> app0") */
    menu_action_t  action;  /* Enum: which operation to perform on confirm    */
    uint16_t       color;   /* RGB565 foreground color when NOT selected      */
} menu_item_t;
```

Les cinq valeurs possibles de `menu_action_t`, et les éléments qu'elles produisent à l'exécution :

| `menu_action_t`              | Libellé (exemple)     | Couleur par défaut | Condition          |
|------------------------------|-----------------------|--------------------|--------------------|
| `MENU_ACTION_BOOT_APP0`      | `"Boot app0"`         | WHITE              | toujours           |
| `MENU_ACTION_BOOT_APP1`      | `"Boot app1"`         | WHITE              | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_APP0` | `"SD -> app0"`        | GREEN              | toujours           |
| `MENU_ACTION_SD_UPDATE_APP1` | `"SD -> app1"`        | GREEN              | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_RES`  | `"SD -> resources"`   | CYAN               | toujours           |

Maximum 8 éléments (`MENU_MAX_ITEMS`). Les éléments sont construits une seule fois au démarrage dans `app_main` en fonction de la détection des partitions et restent statiques pendant toute la session.

---

### État du menu

```c
static menu_item_t menu_items[MENU_MAX_ITEMS]; /* item array           */
static int menu_count    = 0;                  /* populated item count  */
static int menu_selected = 0;                  /* 0-based cursor index  */
```

Les trois sont des variables statiques au niveau du module — aucune allocation sur le tas. C'est volontaire : l'application d'usine cible le pire cas d'un tas fragmenté (voir [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

---

### Fonctions de navigation

#### `menu_move(int direction)`

Déplace le curseur de `direction` pas (généralement ±1) avec **bouclage** :

```
new_index = (menu_selected + direction + menu_count) % menu_count
```

Puis délègue à `menu_select()`.

**Appelée depuis** : les événements de delta d'encodeur (`enc > 0` → `menu_move(-1)` pour CW=haut, `enc < 0` → `menu_move(+1)` pour CCW=bas) et `dispatch_button(BTN_1 / BTN_2)`.

#### `menu_select(int index)`

Définit `menu_selected = index`, puis :

1. Appelle `clear_status()` si un message de statut est actuellement affiché (évite que des messages obsolètes ne troublent l'utilisateur après la navigation).
2. Redessine l'élément **précédent** (retire le surlignage).
3. Redessine le **nouvel** élément (avec surlignage).

Cette stratégie de redessin partiel évite un repeint complet de l'écran à chaque appui sur une touche, ce qui est important car `gfx_flush()` est un transfert synchrone SPI / I80 / RGB.

---

### Fonctions de rendu

```mermaid
graph LR
    DM["draw_menu()"] --> DH["draw_header()\n- titre, version, bordure"]
    DM --> DI["Libellé de la partition active\ndraw_sd_indicators()"]
    DM --> DItemLoop["draw_menu_item(i)\npour i de 0 à menu_count"]
    DM --> DFZ["draw_footer_zone()\n- statut ou texte par défaut"]
    DM --> DBH["draw_button_hints()\n- séparateur + 3 icônes"]

    DBH --> DBA1["draw_button_hint_at(CX1, BTN_1)\n↑ flèche, bleu"]
    DBH --> DBA2["draw_button_hint_at(CX2, BTN_2)\n↓ flèche, bleu"]
    DBH --> DBA3["draw_button_hint_at(CX3, BTN_3)\n✓ coche, vert"]

    DBA1 --> DC["draw_circle(cx, cy, r)\n- algorithme du point milieu"]
    DBA1 --> DAU["draw_up_arrow(cx, cy)"]
    DBA2 --> DC
    DBA2 --> DAD["draw_down_arrow(cx, cy)"]
    DBA3 --> DC
    DBA3 --> DCK["draw_check_mark(cx, cy)"]
```

#### `draw_header()`

Efface l'écran en noir, dessine une bordure blanche de deux pixels autour de tout le canevas, puis centre le titre `"Recovery <VERSION>"` en cyan, suivi d'une ligne de séparation horizontale grise.

#### `draw_menu_item(int index)`

Affiche une seule ligne de liste à `y = MENU_START_Y + index * MENU_ITEM_H`. Pour l'élément sélectionné, une **boîte de surbrillance à double bordure** (`MENU_HIGHLIGHT` = bleu foncé) est dessinée d'abord, puis l'étiquette est affichée en `MENU_HIGHLIGHT_TXT` (bleu clair). Les éléments non sélectionnés utilisent `menu_items[index].color`.

#### `draw_footer_zone()`

Affiche la bande de statut/pied de page au-dessus de la barre d'indication des boutons. Affiche `last_status_msg` si elle est définie (en `last_status_color`), ou le texte de repli gris pâle `"Power off to cancel"`.

#### `show_status(const char *msg, uint16_t color)` / `clear_status()`

Mettez à jour `last_status_msg` et `last_status_color`, puis appelez directement `draw_footer_zone()`. `clear_status()` remet le tampon de message à zéro et redessine le pied de page avec le texte par défaut.

---

### Barre d'indices des boutons

La bande inférieure de l'affichage présente trois icônes circulaires tactiles qui servent de boutons virtuels pour les cartes dépourvues de commandes physiques.

```
┌──────────────────────────────────────────────────┐
│  ── gray separator line ──────────────────────── │
│                                                  │
│      ○         ○         ○                       │
│      ↑         ↓         ✓                       │
│   (blue)    (blue)    (green)                    │
│   BTN_1    BTN_2     BTN_3                       │
└──────────────────────────────────────────────────┘
```

**Constantes de géométrie** (spécifiques à la carte, voir [Adaptation de la mise en page par carte](#adaptation-de-la-mise-en-page-par-carte)) :

| Constante          | Rôle                                             |
|--------------------|--------------------------------------------------|
| `BTN_CIRCLE_R`     | Rayon du cercle en px                            |
| `BTN_HINT_H`       | Hauteur totale de la barre d'indices (2·R + 9 px de marge interne) |
| `BTN_HINT_BASE_Y`  | Coordonnée Y où commence la barre d'indices      |
| `BTN_HINT_CY`      | Centre Y des trois cercles                       |
| `BTN_HINT_CX1/2/3` | Centres X des trois cercles                      |

#### `draw_button_hint_at(cx, cy, btn, color)`

Dessine deux contours de cercles concentriques (rayon `R` et `R-1`, pour un anneau de 2 px d'épaisseur) à l'aide de l'algorithme du point médian de Bresenham, puis superpose l'icône appropriée — `draw_up_arrow()`, `draw_down_arrow()` ou `draw_check_mark()` — au moyen d'appels de balayage horizontal vers la couche `gfx`.

#### `draw_button_hint_pressed(btn)`

Redessine une seule icône de bouton en `BTN_PRESSED_COLOR` (violet) pour fournir un retour visuel immédiat de l'appui. L'appelant rétablit les couleurs normales en appelant `draw_button_hints()` juste après.

---

### Tests de collision tactiles — `touch_hint_hit_test(x, y)`

Renvoie `BTN_NONE` si `y < BTN_HINT_BASE_Y` (l'appui se trouve dans la zone du menu, et non dans la barre de boutons).

Pour les appuis dans la barre de boutons, la fonction détermine lequel des trois boutons virtuels a été touché. **Deux stratégies sont utilisées** selon le format de l'écran :

**Écrans portrait** (toiles étroites, p. ex. 240×320, 320×480) :

Les trois icônes sont réparties uniformément sur toute la largeur, l'écran est donc divisé en tiers égaux :

```
x < SCREEN_WIDTH / 3             → BTN_1
SCREEN_WIDTH/3 ≤ x < 2W/3       → BTN_2
x ≥ 2W/3                          → BTN_3
```

**Écrans larges / pivotés en paysage** (p. ex. dalle 800×480 pivotée vers une toile logique de 480×800) :

Les icônes se regroupent autour du centre horizontal (`BTN_HINT_CX1/2/3` se situent toutes près de `SCREEN_WIDTH/2`), de sorte qu'une division en tiers ferait tomber les boutons extérieurs dans la colonne centrale. Les limites de colonnes utilisent plutôt les points médians entre les centres d'icônes adjacents :

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2

x < boundary_1_2                  → BTN_1
boundary_1_2 ≤ x < boundary_2_3  → BTN_2
x ≥ boundary_2_3                  → BTN_3
```

Cela donne des zones de clic généreuses et non chevauchantes, sans mauvaise correspondance des icônes sur les canevas larges.

---

## Flux de données et de contrôle

```mermaid
sequenceDiagram
    participant EL as Main Loop
    participant Enc as Encoder
    participant Btn as Buttons
    participant Tch as Touch
    participant Menu as Menu System
    participant GFX as GFX Layer

    EL->>Enc: encoder_read()
    Enc-->>EL: delta
    alt delta != 0
        EL->>Menu: menu_move(dir)
        Menu->>Menu: menu_select(new_idx)
        Menu->>GFX: draw_menu_item(old)
        Menu->>GFX: draw_menu_item(new)
    end

    EL->>Btn: button_wait_press(100 ms)
    Btn-->>EL: button_id_t
    EL->>Menu: dispatch_button(btn)
    alt BTN_1 or BTN_2
        Menu->>Menu: menu_move(dir)
    else BTN_3
        Menu->>Menu: execute_selected_action()
    end

    EL->>Tch: touch_read()
    Tch-->>EL: touch_point_t
    alt touch.pressed and not was_pressed
        EL->>Menu: touch_hint_hit_test(x, y)
        Menu-->>EL: virtual button_id_t
        EL->>GFX: draw_button_hint_pressed(vbtn)
        EL->>EL: buzzer_beep_short() then 80 ms delay
        EL->>GFX: draw_button_hints()
        EL->>Menu: dispatch_button(vbtn)
    end
```

---

## Adaptation de la mise en page par carte

Toutes les constantes de mise en page sont des littéraux `#define` locaux au fichier `Factory/main/main.c` de chaque carte. Elles sont dimensionnées pour s'adapter au canevas logique de l'écran considéré. Le tableau ci-dessous présente l'échelle de référence pour chaque groupe de cartes :

| Carte(s)                                                                                                         | Canevas logique  | `FONT_W×H` | `MENU_ITEM_H` | `BTN_CIRCLE_R` | Stratégie de détection |
|------------------------------------------------------------------------------------------------------------------|------------------|------------|---------------|----------------|------------------------|
| `esp32_2432s028r`                                                                                                | 240×320          | 8×16       | 30            | 20             | tiers                  |
| `esp32_3248s035c`, `esp32_3248s035r`, `bzm_tft35_gt911`                                                         | 320×480          | 11×21      | 40            | 27             | tiers                  |
| `esp32s3_4827s043c`                                                                                              | 272×480 ¹        | 8×16       | 34            | 22             | tiers                  |
| `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7`, `hmi43v3`, `zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0` | 480×800 ²        | 12×24      | 34            | 30             | point milieu           |

> ¹ La vitre physique est en 480×272 paysage ; le boîtier de commande la monte pivotée de 90° afin que le canvas logique soit en 272×480 portrait.  
> ² La largeur exacte varie selon le panneau (480 ou 800), mais le dimensionnement de la police et des cercles est partagé dans tout ce groupe.

Les coordonnées Y de `MENU_START_Y` (haut du premier élément), de `STATUS_Y` (haut de la bande de pied de page) et de la ligne de séparation suivent la même logique de mise à l'échelle, afin que toutes les zones restent proportionnellement identiques quelle que soit la taille de l'affichage.

Pour les détails sur les pilotes d'affichage et la sémantique d'orientation/de rotation, voir [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Disposition de l'écran (schématique)

```
┌──────────────────────────────────────┐  ← double-pixel white border
│  Recovery v1.x.x                     │  ← draw_header() — title in CYAN
│ ────────────────────────────────── │  ← gray separator
│  Active: app0                        │  ← active OTA label in YELLOW
│  SD: FW RES                          │  ← draw_sd_indicators() in GREEN/CYAN
│ ────────────────────────────────── │  ← gray separator
│  ▌Boot app0                ▌         │  ← selected — highlight box + bright text
│   Boot app1                          │  ← unselected — COLOR_WHITE
│   SD -> app0                         │  ← COLOR_GREEN
│   SD -> app1                         │  ← COLOR_GREEN (if has_app1)
│   SD -> resources                    │  ← COLOR_CYAN
│                                      │
│ ────────────────────────────────── │  ← gray separator
│  Power off to cancel                 │  ← draw_footer_zone() — dim gray default
│ ────────────────────────────────── │  ← BTN_HINT_BASE_Y separator
│      ○         ○         ○           │
│      ↑         ↓         ✓           │
└──────────────────────────────────────┘
```

---

## Palette de couleurs

| Jeton                | RGB approximatif            | Utilisation                              |
|----------------------|-----------------------------|--------------------------------------|
| `MENU_HIGHLIGHT`     | `GFX_RGB565(0,80,160)`      | Rectangle de fond de l'élément sélectionné |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)`    | Texte de l'élément sélectionné         |
| `BTN_NAV_COLOR`      | `GFX_RGB565(100,160,255)`   | Cercles des boutons Haut/Bas (bleu)    |
| `BTN_OK_COLOR`       | `GFX_RGB565(100,220,100)`   | Cercle du bouton OK (vert)             |
| `BTN_PRESSED_COLOR`  | `GFX_RGB565(180,80,220)`    | Tout bouton pendant l'appui (violet)   |
| `COLOR_CYAN`         | système                      | Titre, marqueur « SD: » avec ressources |
| `COLOR_GREEN`        | système                      | Éléments de mise à jour du firmware SD, succès |
| `COLOR_RED`          | système                      | Messages d'état d'erreur               |
| `COLOR_YELLOW`       | système                      | Libellé d'information de la partition active |
| `COLOR_DARKGRAY`     | système                      | Libellé du préfixe SD, texte du pied de page par défaut |

---

## Dépendances

```mermaid
graph LR
    FMS["factory_menu_system"] --> GFX["factory_graphics\n(gfx.c)"]
    FMS --> FID["factory_input_dispatch\n(dispatch_button,\ntouch_hint_hit_test)"]
    FMS --> FVF["factory_visual_feedback\n(draw_flashing_screen,\ndraw_progress, draw_result)"]
    FMS --> FUA["factory_update_actions\n(execute_selected_action)"]
    FMS --> FSD["factory_sdcard\n(probe_sd_files)"]

    FAE["factory_app_entry\n(app_main)"] --> FMS

    GFX --> LCD["factory_lcd_drivers\n(init LCD de la carte)"]
    FID --> FBTN["factory_buttons"]
    FID --> FTCH["factory_touch"]
    FID --> FENC["factory_encoder"]
    FID --> FBUZ["factory_buzzer"]
```

| Dépendance                                          | Ce qui est utilisé de sa part                                                  |
|-----------------------------------------------------|--------------------------------------------------------------------------------|
| [factory_graphics](factory_graphics.md)             | Toute la sortie pixel : `gfx_clear`, `gfx_rect`, `gfx_fill_rect`, `gfx_hline`, `gfx_draw_string` |
| [factory_input_dispatch](factory_input_dispatch.md) | `dispatch_button()`, aiguillage unifié depuis BTN physique / encodeur / tactile |
| [factory_visual_feedback](factory_visual_feedback.md)| `draw_flashing_screen()`, `draw_progress()`, `draw_result()` pendant le flashage OTA |
| [factory_update_actions](factory_update_actions.md) | `execute_selected_action()`, `probe_sd_files()`, `boot_partition()`            |
| [factory_sdcard](factory_sdcard.md)                 | `sdcard_mount()` / `sdcard_unmount()` appelés par `probe_sd_files()`          |
| [factory_buttons](factory_buttons.md)               | `button_wait_press()` — interrogation du bouton physique                      |
| [factory_touch](factory_touch.md)                   | `touch_read()` — interrogation du point tactile brut                          |
| [factory_encoder](factory_encoder.md)               | `encoder_read()` — delta de l'encodeur rotatif                                |
| [factory_buzzer](factory_buzzer.md)                 | `buzzer_beep_short()` — retour tactile sur appui d'un bouton virtuel          |

---

## Intégration dans l'application Factory

Le système de menu d'usine est initialisé et piloté directement depuis `app_main()` dans [factory_app_entry](factory_app_entry.md) :

```mermaid
flowchart TD
    START["app_main()"] --> RESTORE["restore_otadata_from_backup()"]
    RESTORE --> DISP["Display init + gfx_init()"]
    DISP --> PERIPH["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PERIPH --> DETECT["Detect has_app1\n(partition scan)"]
    DETECT --> BUILD["Build menu_items[]\n(3-5 items)"]
    BUILD --> PROBE["probe_sd_files()\nsd_has_fw / sd_has_res"]
    PROBE --> DRAW["draw_menu()  ← menu system"]
    DRAW --> LOOP["Event loop\n(encoder + buttons + touch)"]
    LOOP -->|navigate| MENU["menu_move() / menu_select()\n← menu system"]
    LOOP -->|confirm| ACTION["execute_selected_action()"]
    ACTION -->|boot action| REBOOT["esp_restart()"]
    ACTION -->|flash action| FLASH["OTA flash sequence\n+ visual feedback"]
    FLASH --> REBOOT
```

`probe_sd_files()` est appelé une seule fois au démarrage pour remplir `sd_has_fw` / `sd_has_res`, qui sont ensuite affichés dans `draw_sd_indicators()`. Après un flashage en échec, il est appelé à nouveau afin que les indicateurs SD se mettent à jour avant le redessin du menu.

---

## Notes spécifiques aux cartes

### `esp32_2432s028r`

La variante la plus simple. Aucun bouton physique et aucun encodeur rotatif (tous les `GPIO_NUM_NC`). Toute la navigation est tactile uniquement. Le test de collision tactile utilise la stratégie des tiers en portrait sur un canvas de 240×320.

### `esp32_3248s035r`

Disposition identique à `esp32_3248s035c` (même panneau ST7796 SPI, 320×480). Ajoute `touch_calibrate()` pour le contrôleur tactile résistif XPT2046 avant d'entrer dans la boucle d'événements.

### `esp32s3_8048_touch_lcd_7`

Grand écran 7" en paysage monté en orientation portrait. Il est le seul à initialiser l'**extenseur d'E/S CH422G** au démarrage afin d'activer la broche `SD_CS` avant tout accès à la carte SD. Il utilise le test de collision tactile basé sur le point médian.

---

## Notes de portage

Lors de l'ajout d'une nouvelle variante de carte :

1. **Copiez** le `Factory/main/main.c` de la carte existante la plus proche comme point de départ.
2. **Recalculez les constantes de disposition** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `FONT_HEIGHT`, `BTN_CIRCLE_R`, `BTN_HINT_H`, `STATUS_Y`) en fonction de la taille du canvas logique cible. Les cartes en portrait partagent les valeurs de référence 240×320 ou 320×480 ; les cartes larges pivotées en paysage partagent le groupe `r=30`.
3. **Vérifiez la stratégie de test de collision** : utilisez l'algorithme du point médian si `BTN_HINT_CX1` n'est pas proche de `SCREEN_WIDTH/3`, c'est-à-dire pour les canvas larges où les icônes se regroupent autour du centre.
4. **Recalculez `OTADATA_BACKUP_OFFSET`** si la disposition de la table de partitions est différente. Cette valeur doit correspondre exactement à celle de `esp444.cpp` dans le firmware principal (voir les commentaires dans le `main.c` de chaque carte).
5. **Définissez `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** dans le `sdkconfig` de la factory. C'est nécessaire pour les écritures brutes directes dans la flash en dessous de la première partition.

Pour la configuration des pilotes d'affichage et la correspondance d'orientation, voir [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).  
Pour le point d'entrée complet de l'application factory et la séquence de démarrage, voir [factory_app_entry](factory_app_entry.md).
