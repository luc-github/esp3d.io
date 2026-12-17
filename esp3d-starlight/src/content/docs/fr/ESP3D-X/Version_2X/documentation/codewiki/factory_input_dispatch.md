---
title: "factory_input_dispatch"
---

# factory_input_dispatch

## Introduction

Le module `factory_input_dispatch` est la **passerelle d'entrée unifiée** de l'application de restauration d'usine. Il fournit une couche d'abstraction fine qui normalise tous les événements d'entrée physiques et virtuels — boutons matériels, encodeur rotatif et appuis sur écran tactile — en un seul flux d'actions basé sur `button_id_t`, consommé par le système de menus.

Deux fonctions constituent l'ensemble du module :

| Fonction | Rôle |
|---|---|
| `dispatch_button(button_id_t)` | Associe un identifiant de bouton logique à une opération de menu |
| `touch_hint_hit_test(int x, int y)` | Associe des coordonnées tactiles brutes à un identifiant de bouton logique |

Le module est sans état ; il ne détient aucune donnée propre et est implémenté directement dans le `Factory/main/main.c` de chaque carte. Il existe sur les 11 cartes prises en charge de l'application de restauration d'usine.

---

## Position dans l'application de restauration d'usine

L'application de restauration d'usine est une application ESP-IDF autonome qui réside dans la partition `factory`. Elle ne dépend ni de LVGL, ni des tâches FreeRTOS, ni de la pile firmware principale. Toute l'interface est dessinée directement via le module `gfx` à l'aide d'opérations sur les pixels bruts.

```mermaid
graph TD
    subgraph Application de restauration
        APP[app_main]
        DISP[factory_input_dispatch<br/>dispatch_button · touch_hint_hit_test]
        MENU[factory_menu_system<br/>menu_move · menu_select]
        ACTIONS[factory_update_actions<br/>execute_selected_action]
        GFX[factory_graphics<br/>gfx_* · draw_*]
        VFB[factory_visual_feedback<br/>draw_button_hint_pressed<br/>draw_button_hints]
    end

    subgraph Pilotes matériels
        BTN[factory_buttons<br/>button_wait_press]
        ENC[factory_encoder<br/>encoder_read]
        TCH[factory_touch<br/>touch_read]
        BUZ[factory_buzzer<br/>buzzer_beep_short]
    end

    APP -->|delta encodeur| MENU
    APP -->|button_id_t| DISP
    APP -->|coordonnées tactiles| DISP
    DISP -->|menu_move| MENU
    DISP -->|exécuter| ACTIONS
    ACTIONS --> GFX
    MENU --> GFX
    APP --> VFB
    BTN --> APP
    ENC --> APP
    TCH --> APP
    VFB --> BUZ

    style DISP fill:#2a4a7f,color:#fff,stroke:#4a7abf
```

For the broader factory application context — including OTA update actions, SD file probing, and the menu draw pipeline — see [factory_app_entry.md](factory_app_entry.md).

---

## Architecture

### Input Multiplexing

The factory main loop polls three input sources on every iteration. They converge at `dispatch_button()`:

```mermaid
graph LR
    ENC["Rotary Encoder<br/>encoder_read()"]
    BTN["Physical Buttons<br/>button_wait_press(100ms)"]
    TCH["Touchscreen<br/>touch_read()"]

    subgraph factory_input_dispatch
        HIT["touch_hint_hit_test(x,y)"]
        DISP["dispatch_button(btn)"]
    end

    MENU["menu_move(±1)"]
    ACT["execute_selected_action()"]

    ENC -- "CW → -1<br/>CCW → +1" --> MENU
    BTN -- "button_id_t" --> DISP
    TCH -- "x, y" --> HIT
    HIT -- "button_id_t or BTN_NONE" --> DISP
    DISP -- "BTN_1 / BTN_2" --> MENU
    DISP -- "BTN_3" --> ACT
```

> **Pourquoi l'encodeur contourne-t-il `dispatch_button()` ?**
> L'encodeur renvoie un delta signé (positif = sens horaire, négatif = sens antihoraire) qui encode déjà la direction. Le convertir via un `button_id_t` exigerait une traduction en deux étapes sans aucun bénéfice. `menu_move()` est appelé directement, atteignant le même point d'appel que celui qu'atteindrait `dispatch_button()`.

---

## Fonctions

### `dispatch_button`

```c
static void dispatch_button(button_id_t btn);
```

Associe un identifiant de bouton logique à une opération de menu. C'est le seul point d'appel qui atteint `menu_move()` et `execute_selected_action()` depuis les chemins des boutons physiques et virtuels.

**Paramètres**

| Paramètre | Type | Description |
|---|---|---|
| `btn` | `button_id_t` | Identifiant de bouton logique. Valeurs : `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` |

**Table de dispatch**

| Valeur de `btn` | Opération | Effet |
|---|---|---|
| `BTN_1` | `menu_move(-1)` | Déplace la sélection vers le haut (revient au dernier élément) |
| `BTN_2` | `menu_move(+1)` | Déplace la sélection vers le bas (revient au premier élément) |
| `BTN_3` | `execute_selected_action()` | Confirme la sélection courante |
| `BTN_NONE` | *(aucune action)* | Ignoré silencieusement |

**Implémentation (identique sur toutes les cartes)**

```c
static void dispatch_button(button_id_t btn)
{
    switch (btn) {
        case BTN_1:
            menu_move(-1);  /* Up */
            break;
        case BTN_2:
            menu_move(+1);  /* Down */
            break;
        case BTN_3:
            execute_selected_action();
            break;
        default:
            break;
    }
}
```

**Points d'appel**

1. **Chemin du bouton physique** — appelé une fois par itération de la boucle principale avec un délai d'attente de 100 ms :
   ```c
   dispatch_button(button_wait_press(100));
   ```
2. **Chemin tactile** — appelé après le test de collision et le retour visuel/sonore :
   ```c
   button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
   if (vbtn != BTN_NONE) {
       draw_button_hint_pressed(vbtn);
       buzzer_beep_short();
       vTaskDelay(pdMS_TO_TICKS(80));
       draw_button_hints();
       dispatch_button(vbtn);
   }
   ```

---

### `touch_hint_hit_test`

```c
static button_id_t touch_hint_hit_test(int x, int y);
```

Convertit une paire de coordonnées tactiles brutes en un `button_id_t` logique en testant si l'appui tombe dans l'une des trois zones de boutons virtuels situées en bas de l'écran.

**Paramètres**

| Paramètre | Type | Description |
|---|---|---|
| `x` | `int` | Coordonnée tactile horizontale en pixels logiques du canevas |
| `y` | `int` | Coordonnée tactile verticale en pixels logiques du canevas |

**Valeurs de retour**

| Valeur de retour | Condition |
|---|---|
| `BTN_NONE` | `y < BTN_HINT_BASE_Y` — l'appui est au-dessus de la barre d'indices de boutons |
| `BTN_1` | L'appui tombe dans la zone du bouton de gauche |
| `BTN_2` | L'appui tombe dans la zone du bouton central |
| `BTN_3` | L'appui tombe dans la zone du bouton de droite |

Les zones de détection couvrent volontairement **toute la hauteur de la barre d'indices** plutôt que le seul cercle dessiné, afin d'offrir des cibles tactiles fiables sur les petits écrans.

---

## Algorithme de test de collision : deux variantes

La fonction `touch_hint_hit_test` utilise deux stratégies distinctes de calcul des limites, choisies à la compilation selon la géométrie de l'écran de chaque carte. Les deux partagent la même porte sur l'axe Y `BTN_HINT_BASE_Y`.

### Variante A — Répartition en tiers égaux (écrans portrait / étroits)

Utilisée sur les cartes dont le canevas d'affichage mesure **≤ 320 px de large** (orientation portrait).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    int col_w = SCREEN_WIDTH / 3;
    if (x < col_w)          { return BTN_1; }
    else if (x < 2 * col_w) { return BTN_2; }
    else                    { return BTN_3; }
}
```

Sur un canevas de 320 px de large, les trois centres d'icônes (`BTN_HINT_CX1/2/3`) se situent à x = 60, 160 et 260 px. Les colonnes en tiers égaux (0–106, 107–213, 214–320) encadrent de près chaque icône — la division simple est suffisamment précise.

### Variante B — Répartition par point médian entre les centres (écrans larges / paysage)

Utilisée sur les cartes dont le canevas d'affichage mesure **> 400 px de large** (vitre en paysage ou panneau large tourné).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    /* Column boundaries are the midpoints between the actual button centres.
     * On wide landscape canvases the icons cluster around screen centre
     * (BTN_HINT_CX1/2/3), so splitting the full screen width into thirds
     * maps BTN_1 and BTN_3 into the wrong (middle) column. */
    int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
    int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
    if (x < boundary_1_2)       { return BTN_1; }
    else if (x < boundary_2_3)  { return BTN_2; }
    else                        { return BTN_3; }
}
```

Sur un canevas de 800 px de large, les centres d'icônes se situent à x = 300, 400 et 500 px — tous dans les 25 % centraux de l'écran. Une division naïve en 1/3 (limites à 267 et 533 px) ferait converger BTN_1 et BTN_3 vers la colonne centrale. Les limites par point médian (350 et 450 px) maintiennent chaque zone centrée sur son icône.

### Pourquoi le décalage fixe de ±100 px dicte le choix de l'algorithme

Toutes les cartes définissent les centres d'icônes avec la même formule :

```c
#define BTN_HINT_CX1  (SCREEN_WIDTH / 2 - 100)
#define BTN_HINT_CX2  (SCREEN_WIDTH / 2)
#define BTN_HINT_CX3  (SCREEN_WIDTH / 2 + 100)
```

L'écart total de 200 px est fixe, quelle que soit la largeur de l'écran. Sur un canevas portrait de 272 px (cartes de la variante A), les icônes occupent la majeure partie de la largeur ; sur un canevas paysage de 800 px (cartes de la variante B), elles n'occupent que les 25 % centraux, ce qui rend la division en 1/3 géométriquement erronée.

### Choix de la variante selon la carte

```mermaid
graph TD
    W{Largeur d'écran}
    W -->|"≤ 320 px (portrait)"| VA["Variante A<br/>SCREEN_WIDTH / 3"]
    W -->|"> 400 px (large/paysage)"| VB["Variante B<br/>Point médian entre les centres d'icônes"]

    VA --> BA[esp32_3248s035c<br/>320 × 480]
    VA --> BB[esp32_3248s035r<br/>320 × 480]
    VA --> BC[esp32s3_4827s043c<br/>272 × 480]

    VB --> BD[esp32s3_8048s043c]
    VB --> BE[esp32s3_8048s050c]
    VB --> BF[esp32s3_8048_touch_lcd_7]
    VB --> BG[esp32s3_8048s070c]
    VB --> BH[esp32s3_bzm_tft35_gt911]
    VB --> BI[esp32s3_hmi43v3]
    VB --> BJ[esp32s3_zx3d50ce02s_usrc_4832]
    VB --> BK[pibot_pendant_v1_0]
```

---

## Button Hint Bar Geometry

The three virtual button zones share a common layout. The constants are board-scaled (circle radius and font size differ) but the topological relationships are identical across all boards.

```
┌─────────────────────────────────────────────┐  ← y = 0 (screen top)
│                                             │
│               Menu items                   │
│                                             │
├─────────────────────────────────────────────┤  ← STATUS_Y - 7 (separator)
│              Status message                 │
├─────────────────────────────────────────────┤  ← BTN_HINT_BASE_Y (separator)
│                                             │
│   [↑ BTN_1]       [↓ BTN_2]       [✓ BTN_3]│
│                                             │
└─────────────────────────────────────────────┘  ← y = SCREEN_HEIGHT
      CX1               CX2              CX3
 (WIDTH/2 - 100)    (WIDTH/2)     (WIDTH/2 + 100)
```

| Constant | Formula | Description |
|---|---|---|
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Y coordinate of the separator line |
| `BTN_HINT_H` | `2 * BTN_CIRCLE_R + 9` | Total height of the hint bar |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Vertical centre of all three icon circles |
| `BTN_HINT_CX1` | `SCREEN_WIDTH / 2 - 100` | Centre X of BTN_1 (up arrow) |
| `BTN_HINT_CX2` | `SCREEN_WIDTH / 2` | Centre X of BTN_2 (down arrow) |
| `BTN_HINT_CX3` | `SCREEN_WIDTH / 2 + 100` | Centre X of BTN_3 (check mark) |

**Board-specific circle radius (`BTN_CIRCLE_R`)**

| Board group | `BTN_CIRCLE_R` | `FONT_WIDTH` × `FONT_HEIGHT` |
|---|---|---|
| esp32_3248s035c / esp32_3248s035r | 27 px | 11 × 21 |
| esp32s3_4827s043c | 22 px | 8 × 16 |
| esp32s3_8048* / pibot_pendant_v1_0 | 30 px | 12 × 24 |

---

## Data Flow

### Complete Input Pipeline

```mermaid
sequenceDiagram
    participant HW as Hardware (Encoder/Buttons/Touch)
    participant MAIN as app_main poll cycle
    participant HIT as touch_hint_hit_test
    participant DISP as dispatch_button
    participant NAV as menu_move
    participant ACT as execute_selected_action
    participant VFB as Visual + Audio Feedback

    Note over MAIN: Each poll iteration

    HW->>MAIN: encoder_read() returns signed delta
    alt delta != 0
        MAIN->>NAV: menu_move(±1) - direct, bypasses dispatch_button
    end

    HW->>MAIN: button_wait_press(100ms) returns btn
    MAIN->>DISP: dispatch_button(btn)
    alt BTN_1 or BTN_2
        DISP->>NAV: menu_move(±1)
    else BTN_3
        DISP->>ACT: execute_selected_action()
    end

    HW->>MAIN: touch_read() returns (x, y, pressed)
    alt pressed and not touch_was_pressed
        MAIN->>HIT: touch_hint_hit_test(x, y)
        HIT-->>MAIN: button_id_t
        alt vbtn != BTN_NONE
            MAIN->>VFB: draw_button_hint_pressed(vbtn)
            MAIN->>VFB: buzzer_beep_short()
            MAIN->>MAIN: vTaskDelay(80ms)
            MAIN->>VFB: draw_button_hints()
            MAIN->>DISP: dispatch_button(vbtn)
        end
    end
    MAIN->>MAIN: touch_was_pressed = touch.pressed
```

### Séquence de retour de feedback lors d'un appui tactile

Lorsqu'un événement tactile produit un `button_id_t` valide, la boucle principale insère un feedback visuel et sonore avant la distribution. Cela garantit que l'utilisateur voit et entend la confirmation même lorsque l'action suivante (par ex. le flashage du firmware) prend plusieurs secondes.

```mermaid
sequenceDiagram
    participant APP as boucle principale
    participant VFB as Visuel + Buzzer
    participant DISP as dispatch_button

    APP->>VFB: draw_button_hint_pressed(vbtn)
    Note right of VFB: recolorer le cercle en BTN_PRESSED_COLOR
    APP->>VFB: buzzer_beep_short()
    Note right of VFB: clic audible bref
    APP->>APP: vTaskDelay(80ms)
    Note right of APP: garder visible la couleur d'appui
    APP->>VFB: draw_button_hints()
    Note right of VFB: restaurer les couleurs normales
    APP->>DISP: dispatch_button(vbtn)
    Note right of DISP: exécuter l'action
```

---

## Board Capability Matrix

Not all boards populate all input peripherals. The input dispatch code is identical everywhere; unpopulated peripherals are assigned `GPIO_NUM_NC` in `hw_config.h` and become silent no-ops at the driver level.

| Board | Physical Buttons | Encoder | Buzzer | Touch | Hit-test Variant |
|---|---|---|---|---|---|
| `esp32_3248s035c` | — | — | — | ✓ XPT2046 | A |
| `esp32_3248s035r` | — | — | — | ✓ XPT2046 | A |
| `esp32s3_4827s043c` | — | — | — | ✓ | A |
| `esp32s3_8048s043c` | — | — | — | ✓ | B |
| `esp32s3_8048s050c` | — | — | — | ✓ | B |
| `esp32s3_8048_touch_lcd_7` | — | — | — | ✓ | B |
| `esp32s3_8048s070c` | — | — | — | ✓ | B |
| `esp32s3_bzm_tft35_gt911` | — | — | — | ✓ GT911 | B |
| `esp32s3_hmi43v3` | — | — | — | ✓ | B |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | ✓ | B |
| `pibot_pendant_v1_0` | ✓ GPIO | ✓ GPIO | ✓ GPIO | ✓ | B |

`pibot_pendant_v1_0` is the only board that ships with all input peripherals populated. On all other boards, the virtual touch buttons are the sole navigation method.

---

## Touch Debouncing

The main loop maintains a single `bool touch_was_pressed` state variable. `dispatch_button()` is triggered only on the **rising edge** of the touch signal — the transition from not-pressed to pressed — preventing repeated dispatch during a held or lingering touch.

```c
bool touch_was_pressed = false;

while (1) {
    /* ... encoder and button polling ... */

    touch_point_t touch = touch_read();
    if (touch.pressed && !touch_was_pressed) {
        button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
        if (vbtn != BTN_NONE) {
            /* feedback + dispatch */
        }
    }
    touch_was_pressed = touch.pressed;  /* update edge-detect state */
}
```

---

## Intégration avec les modules associés

`factory_input_dispatch` est un **pont** pur. Il n'introduit aucune logique métier au-delà de la table de distribution et de la géométrie de test de collision. Tout le travail est délégué aux modules ci-dessous.

| Fonction appelée | Module | Objectif |
|---|---|---|
| `menu_move(direction)` | [factory_menu_system.md](factory_menu_system.md) | Faire avancer ou reculer le curseur de sélection et redessiner |
| `execute_selected_action()` | [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Exécuter l'action de l'élément de menu actuellement sélectionné |
| `draw_button_hint_pressed(btn)` | [factory_visual_feedback.md](factory_visual_feedback.md) | Recolorer le cercle d'un bouton virtuel pour indiquer un appui |
| `draw_button_hints()` | [factory_visual_feedback.md](factory_visual_feedback.md) | Redessiner les trois cercles de boutons virtuels avec les couleurs normales |
| `buzzer_beep_short()` | [factory_snapshot.md](factory_snapshot.md) | Émettre un bref son de confirmation |
| `button_wait_press(ms)` | [physical_inputs.md](physical_inputs.md) | Bloquer brièvement et renvoyer un `button_id_t` depuis les boutons GPIO physiques |
| `encoder_read()` | [physical_inputs.md](physical_inputs.md) | Lecture non bloquante du delta de position de l'encodeur rotatif |
| `touch_read()` | [bsp_touch_controllers.md](bsp_touch_controllers.md) | Lecture non bloquante du point tactile actuel |

---

## Contraintes de conception

- **Monothread** : toute l'application factory s'exécute dans `app_main` sur une seule tâche FreeRTOS. Il n'y a ni ISR ni tâches d'arrière-plan distribuant les entrées ; tout est interrogé dans la boucle principale.
- **Fenêtre d'interrogation des boutons de 100 ms** : `button_wait_press(100)` bloque jusqu'à 100 ms par itération. Cela débounce les boutons physiques sans rendre l'interrogation de l'encodeur et du tactile lente.
- **Détection tactile sur front montant** : `dispatch_button()` n'est appelé qu'au début de l'appui, et non pendant qu'il est maintenu, grâce à la variable de détection de front `touch_was_pressed`.
- **Aucune dépendance à LVGL** : l'application factory dessine directement via les primitives `gfx_*`. Il n'y a pas de callbacks d'événements LVGL, de contraintes de synchronisation de tâches ni de contraintes de minuterie.
- **Module sans état** : ni `dispatch_button` ni `touch_hint_hit_test` ne détient de variables statiques. Tout l'état du menu appartient à `factory_menu_system`.
- **Feedback avant l'action** : le feedback visuel et sonore est émis et le délai de 80 ms s'écoule avant l'appel de `dispatch_button()`. Cela garantit que l'utilisateur reçoit une confirmation même si l'action suivante bloque pendant une période prolongée.
