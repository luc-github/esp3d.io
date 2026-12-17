---
title: "Écrans de dialogue modal"
---

# Écrans de dialogue modal

## Aperçu

Le module `modal_dialog_screens` fournit deux implémentations de dialogue modal en plein écran pour
l'interface utilisateur du firmware Pibot CNC Pendant : un **écran de saisie** pour la saisie
interactive de texte et de nombres au clavier, et un **écran de boîte de message** pour les dialogues
d'information, de confirmation et d'erreur. Les deux écrans suivent les mêmes patrons
architecturaux établis par `GenericScreen` et `UIManager`, et sont conçus pour coexister en toute
sécurité dans la boucle de rendu mono-thread de LVGL sur le Core 1.

Les deux composants sont utilisés dans toute l'application — des écrans spécifiques au CNC (jog,
macros, paramètres) aux flux système (mot de passe Wi-Fi, PIN BT, confirmations de mise à jour du
firmware). Ils ne sont jamais instanciés directement par le code de l'application ; ce sont des
fonctions utilitaires dédiées et un objet de données structuré (`InputScreenData` /
`MessageBoxScreenData`) qui servent d'API publique.

---

## Architecture

```mermaid
graph TD
    subgraph modal_dialog_screens["module modal_dialog_screens"]
        IS["espace de noms inputScreen\n(input_screen.h/cpp)"]
        MB["espace de noms messageBoxScreen\n(message_box_screen.h/cpp)"]
    end

    GS["GenericScreen\n(generic_screen.h)"]
    UIM["UIManager\n(esp3d_ui.h)"]
    VBC["VirtualButtonsComponent\n(virtual_buttons_component.h)"]
    CKC["customKeyboard\n(custom_keyboard_component.h)"]
    LVGL["LVGL (lv_*)"]

    IS --> GS
    MB --> GS
    GS --> VBC
    GS --> LVGL
    IS --> CKC
    IS --> UIM
    MB --> UIM
    VBC --> LVGL
    CKC --> LVGL
```

Both namespaces (`inputScreen`, `messageBoxScreen`) build on top of `GenericScreen`, which provides
the base LVGL screen object, the content container, and the `VirtualButtonsComponent` row along the
bottom. The `inputScreen` additionally instantiates a `customKeyboard` component inside the
container. `UIManager` is used for screen registration, unregistration, theme-aware styling, and
orientation management.

---

## Component Relationships

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +prepareForDestruction()
        +isValid() bool
    }

    class KeyboardConfig {
        +lv_obj_t* parent
        +lv_obj_t* textarea
        +KeyboardType initial_type
        +on_ok_cb_t on_ok
        +on_cancel_cb_t on_cancel
        +bool allow_leading_zeros
    }

    class InputScreenData {
        +const char* title
        +const char* default_value
        +const char* unit
        +KeyboardType keyboard_type
        +float min_value
        +float max_value
        +uint8_t decimal_places
        +uint8_t max_length
        +bool allow_leading_zeros
        +bool allow_empty
        +on_ok_callback()
        +on_cancel_callback()
        +prepare_current_screen_destruction()
        +ESP3DScreenType return_screen
    }

    class MessageBoxScreenData {
        +MessageBoxType type
        +const char* title
        +const char* content
        +ESP3DScreenType return_screen
        +on_ok_callback()
        +on_yes_callback()
        +on_no_callback()
        +on_action_callback()
        +on_middle_callback()
        +on_screen_created_callback()
        +prepare_current_screen_destruction()
        +action_button_icon
        +middle_button_icon
    }

    GenericScreen *-- VirtualButtonsComponent
    InputScreenData ..> GenericScreen : creates
    InputScreenData ..> KeyboardConfig : uses
    MessageBoxScreenData ..> GenericScreen : creates
```

---

## Écran de saisie (`inputScreen`)

### Objectif

`inputScreen` affiche un dialogue de saisie en plein écran avec un titre, une zone de texte sur une
seule ligne et un clavier virtuel. Il prend en charge la saisie numérique, alphanumérique et sous
forme de liste séparée par des points-virgules, avec une validation configurable de la plage et du
nombre de décimales. C'est le seul mécanisme de collecte des valeurs texte ou numériques de
l'utilisateur, sur tous les écrans.

### Types de clavier

| Énumération `KeyboardType` | Description | Jeu de touches |
|---|---|---|
| `Numeric` | Saisie numérique standard | `0–9`, `.` (facultatif), `-` (facultatif), retour arrière |
| `Alphanumeric` | Clavier complet lettres + symboles | A–Z, 0–9, symboles, pages |
| `NumericListFloat` | Liste de flottants séparés par des points-virgules | `0–9`, `.`, `;`, retour arrière |
| `NumericListInt` | Liste d'entiers séparés par des points-virgules | `0–9`, `;`, retour arrière |

Pour les claviers `Numeric`, la disposition est encore restreinte à l'exécution:

- Si `decimal_places == 0` → touche du point décimal masquée → saisie d'entiers uniquement.
- Si `min_value >= 0` → touche moins masquée → saisie de valeurs positives uniquement.
- Si `allow_leading_zeros == true` → mode PIN ; les zéros de tête sont conservés et le gestionnaire
  de normalisation `LV_EVENT_VALUE_CHANGED` est ignoré.

### API publique

```cpp
namespace inputScreen {

// Full configuration-driven entry point
void create(const InputScreenData& data);

// Convenience wrappers
void show_numeric_input(ESP3DScreenType return_to,
                        const char* title,
                        const char* default_value,
                        const char* unit,
                        void (*on_ok)(const char*, void*),
                        float min_value = 0.0f,
                        float max_value = FLT_MAX,
                        uint8_t decimal_places = 0,
                        void* user_data = nullptr,
                        void (*prepare_cleanup)(void) = nullptr);

void show_text_input(ESP3DScreenType return_to,
                     const char* title,
                     const char* default_value,
                     void (*on_ok)(const char*, void*),
                     uint8_t max_length = 32,
                     void* user_data = nullptr,
                     bool allow_empty = false,
                     void (*prepare_cleanup)(void) = nullptr);

void show_pin_input(ESP3DScreenType return_to,
                    const char* title,
                    const char* default_value,
                    void (*on_ok)(const char*, void*),
                    uint8_t pin_length = 4,
                    void* user_data = nullptr,
                    bool allow_empty = false,
                    void (*prepare_cleanup)(void) = nullptr);

} // namespace inputScreen
```

**Valeurs par défaut de `InputScreenData`** — `min_value = 0.0f`, `max_value = FLT_MAX`,
`decimal_places = 0`, `max_length = 32`, `allow_leading_zeros = false`, `allow_empty = false`,
`unit_sections = false`.

### Sections d'unités (a14)

Pour les claviers de liste (`NumericListFloat`, `NumericListInt`), une valeur stockée peut contenir
une liste par unité, `"mm;…;in;…"` ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), analyse dans `esp3d_unit_sections.h`) :

| Champ | Rôle |
|---|---|
| `unit_sections` | Active le mode ; `default_value` peut contenir `mm;…;in;…` ; `unit` est alors ignoré |
| `unit_inch` | Section affichée en premier (`true` = in) |
| `unit_mm` / `unit_in` | Unité affichée dans le titre pendant l'édition de chaque section (par défaut `mm` / `in`) |

- À la création, `parseUnitSections()` découpe la valeur ; une ancienne liste non étiquetée
  s'applique aux deux unités et est modifiée dans la section affichée en premier.
- Le clavier reçoit la touche de bascule mm/in (`customKeyboard::enable_unit_toggle()`, voir
  [ui_components.md](ui_components.md)). `on_unit_toggle()` conserve le texte édité dans sa section,
  affiche l'autre et met à jour le titre `"<title> (<unit>)"` (`apply_title_text()`).
- Au clic sur OK, `finalize_unit_sections()` valide chaque section non vide comme une liste
  numérique, recompose la liste avec `composeUnitSections()`, puis vérifie le caractère vide et
  `max_length` ; `on_ok` reçoit la chaîne complète `mm;…;in;…`. Les opérations sur les chaînes sont
  protégées par `try` / `catch`.

### Logique de validation

```mermaid
flowchart TD
    A([Bouton OK relâché]) --> US{unit_sections?}
    US -- Oui --> USF[finalize_unit_sections\nvalider chaque section, recomposer]
    USF -- valide --> OK
    USF -- invalide --> ERR
    US -- Non --> B{Type Numeric ?}
    B -- Oui --> C[finalize_numeric_input\nnormaliser les cas limites]
    B -- Non --> D
    C --> D[update_input_buffer depuis la textarea]
    D --> E{Mode PIN ?\nallow_leading_zeros}
    E -- Oui --> F{length == 0?}
    F -- allow_empty=true --> OK([Appeler le callback on_ok])
    F -- Non --> G{length > max_length?}
    G -- Non --> OK
    G -- Oui --> ERR([Bip d'erreur\naucune transition])
    E -- Non --> H{length == 0?}
    H -- allow_empty=true --> OK
    H -- Non --> I{KeyboardType ?}
    I -- NumericListFloat --> J[valider la liste séparée par des points-virgules\nvaleurs flottantes > 0]
    I -- NumericListInt --> K[valider la liste séparée par des points-virgules\nvaleurs entières > 0]
    I -- Numeric --> L[analyse strtof\nvérification de la plage\nvérification des décimales]
    I -- Alphanumeric --> M[vérification de la longueur uniquement]
    J & K & L & M --> N{custom_validator?}
    N -- Oui --> O[appeler custom_validator\ncopie accessible en écriture]
    O -- false --> ERR
    O -- true --> OK
    N -- Non --> OK
```

### Layout Structure

```
┌─────────────────────────────────┐
│         Titre (+ unité)         │  police moyenne, centrée en haut
│  ┌───────────────────────────┐  │
│  │ Textarea (default_value)  │  │  grande police pour les nombres, moyenne pour le texte/la liste
│  └───────────────────────────┘  │
│  ┌───────────────────────────┐  │
│  │                           │  │
│  │   Clavier personnalisé    │  │  composant customKeyboard
│  │(disposition selon le type)│  │
│  │                           │  │
│  └───────────────────────────┘  │
│   [OK]         [ ]    [Retour]  │  VirtualButtonsComponent
└─────────────────────────────────┘
```

---

## Message Box Screen (`messageBoxScreen`)

### Purpose

`messageBoxScreen` presents a full-screen overlay with a typed title bar, a text content area, and
up to three action buttons. Four dialog types are supported, each with distinct colour coding and
button layout.

### Dialog Types

| `MessageBoxType` | Title bar colour | Button layout | Typical use |
|---|---|---|---|
| `Information` | `accent_active` (blue) | Centre: OK | Notices, status messages |
| `Confirmation` | `accent_select` (darkened) | Left: Yes, Right: No | Destructive action guard |
| `Error` | `accent_alert` (red) + glow outline | Centre: OK | Failure conditions |
| `InformationWithAction` | `accent_active` + glow outline | Left: Action, Centre: Middle (opt), Right: OK | Tool change, file operations |

When `return_screen == ESP3DScreenType::none`, buttons are suppressed entirely — this allows
displaying a non-dismissible progress/status message box.

### Public API

```cpp
namespace messageBoxScreen {

// Full configuration-driven entry point
void create(const MessageBoxScreenData& data);

// Convenience wrappers
void show_information(ESP3DScreenType return_to, const char* title, const char* content,
                      void (*callback)(void*) = nullptr, void* user_data = nullptr,
                      void (*prepare_cleanup)(void) = nullptr);

void show_confirmation(ESP3DScreenType return_to, const char* title, const char* content,
                       void (*on_yes)(void*), void (*on_no)(void*) = nullptr,
                       void* user_data = nullptr,
                       void (*prepare_cleanup)(void) = nullptr);

void show_error(ESP3DScreenType return_to, const char* title, const char* content,
                void (*callback)(void*) = nullptr, void* user_data = nullptr,
                void (*prepare_cleanup)(void) = nullptr);

} // namespace messageBoxScreen
```

### Structure de la mise en page

```
┌──────────────────────────────────┐
│  ╔═══════════ Title ════════════╗ │  accent-coloured title bar (type-dependent)
│  ╚═════════════════════════════╝ │
│                                  │
│                                  │
│          Content text            │  wrapping label, centred, medium font
│                                  │
│                                  │
│  [Action]   [Middle]    [OK]     │  VirtualButtonsComponent (layout varies by type)
└──────────────────────────────────┘
```

## Pattern de cycle de vie partagé

Les deux écrans implémentent un cycle de vie identique basé sur des timers afin de garantir une gestion sécurisée des objets LVGL.
La contrainte mono-thread de LVGL implique qu'aucun objet LVGL ne peut être détruit depuis l'intérieur d'un callback
d'événement ; toutes les transitions doivent être différées via des timers.

Tant `inputScreen::create()` que `messageBoxScreen::create()` appellent `ui_manager.beginScreenTransition()` (a14) : l'écran appelant est remplacé au moyen de timers différés, et le signal global indique au code situé en dehors du flux d'écrans (l'alerte critique) d'attendre. La boîte de messages s'enregistre avec `registerScreen(message_box, screen, prepareForDestruction)`. L'alerte critique elle-même ouvre une boîte de messages par-dessus n'importe quel écran, en utilisant le destructeur que l'écran actif a enregistré ([firmware_status.md](firmware_status.md#alerte-critique-criticalalert)).

### Chaîne de timers de création (avec nettoyage de l'appelant)

Lorsqu'un dialogue modal est ouvert depuis un écran existant qui doit d'abord se détruire, une chaîne de timers à deux
étapes s'exécute :

```mermaid
sequenceDiagram
    participant Caller as Écran appelant
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as File d'attente de timers LVGL

    Caller->>IS: create(data) avec prepare_current_screen_destruction défini
    IS->>LVGL: lv_timer_create(caller_cleanup_timer_cb, 0ms)
    Note over LVGL: sort d'abord du contexte de callback LVGL
    LVGL->>IS: caller_cleanup_timer_cb se déclenche
    IS->>Caller: prepare_current_screen_destruction()
    IS->>LVGL: lv_timer_create(creation_timer_cb, DELAY_MS)
    LVGL->>IS: creation_timer_cb se déclenche
    IS->>IS: create_now() - construit les objets LVGL, s'enregistre auprès de UIManager
```

When no caller cleanup is needed, `create_now()` is called directly without any timer.

Shared strings (`shared_title`, `shared_placeholder`, `shared_unit`) are populated before the timers
fire so that `const char*` pointers passed from stack-allocated caller contexts remain valid across
the delay.

### Dismissal Timer Chain

When the user presses OK, Yes, No, Action, or Cancel, the following sequence runs:

```mermaid
sequenceDiagram
    participant BTN as Button release callback
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL timer queue
    participant NS as Next Screen

    BTN->>IS: on_ok_release / on_yes_release / on_action_release / etc.
    IS->>IS: call user callback (on_ok_callback, on_yes_callback…)
    IS->>LVGL: cleanup_timer_cb (0ms) - guard: is_prepared_for_destruction_
    LVGL->>IS: cleanup_timer_cb fires
    IS->>IS: prepareForDestruction() - destroy keyboard, clear buffers
    IS->>LVGL: lv_timer_create(transition_timer_cb, DELAY_MS)
    LVGL->>IS: transition_timer_cb fires
    IS->>NS: createScreen(return_screen)
    Note over NS: loads new screen, LVGL deletes old one
    LVGL->>IS: LV_EVENT_DELETE → onScreenDestroy
    IS->>IS: unregisterScreen, delete GenericScreen instance
```

**Les drapeaux de garde** empêchent la double exécution : `is_prepared_for_destruction_` bloque tout second appui sur un
bouton, et `cleanup_executed_` empêche `prepareForDestruction()` de s'exécuter deux fois grâce à la macro
`ESP3D_PREPARE_DESTRUCTION_GUARD`.

### Variables d'état (par espace de noms, statiques)

| Variable | Objectif |
|---|---|
| `transition_timer` | Timer différé de changement d'écran |
| `cleanup_timer` | Déclenche `prepareForDestruction` avant la transition |
| `caller_cleanup_timer` | Destruction différée de l'écran appelant (0 ms) |
| `creation_timer` | `create_now()` différé après le nettoyage de l'appelant |
| `is_prepared_for_destruction_` | Protège contre un double nettoyage / des appuis tardifs sur les boutons |
| `cleanup_executed_` | Garantit l'idempotence de `prepareForDestruction` |
| `next_screen_target` | Conserve le type d'écran cible pendant le délai du timer |
| `shared_title`, `shared_placeholder`, `shared_unit` | Maintiennent les données de chaînes actives entre les timers |

---

## Flux de données

```mermaid
flowchart LR
    subgraph Caller["Écran appelant (p. ex. settings_list_screen)"]
        C1["Construire InputScreenData /\nMessageBoxScreenData"]
        C2["Définir prepare_current_screen_destruction"]
    end

    subgraph Modal["Écran de dialogue modal"]
        M1["create()"]
        M2["Stocker les données dans current_data\nCopier les chaînes vers shared_*"]
        M3["Chaîne de timers → create_now()"]
        M4["Construire la mise en page LVGL\nS'enregistrer auprès de UIManager"]
        M5["Saisie de l'utilisateur / appui sur un bouton"]
        M6["Valider / appeler le callback"]
        M7["Chaîne de timers → createScreen(return_screen)"]
    end

    subgraph Target["Écran de retour"]
        T1["createScreen() appelé\nÉcran LVGL chargé"]
    end

    C1 --> M1
    C2 --> M1
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> T1
```

---

## LVGL Safety Constraints

The following rules are enforced throughout both screens, consistent with the project's
[LVGL constraints](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md):

| Rule | Implementation |
|---|---|
| Never destroy LVGL objects inside event callbacks | All destruction deferred via `lv_timer_create` |
| Change detection before updating UI | `is_prepared_for_destruction_` gate on all button handlers |
| No blocking in LVGL task | All timers are 0 ms or `ESP3D_TRANSITION_SCREEN_DELAY_MS` — no blocking waits |
| No dynamic allocation in hot paths | Input buffer uses `std::string`; keyboard created once per screen |
| Guard `std::string` allocations | `std::bad_alloc` is caught in `validate_input()` custom validator path |
| Shared string storage | `shared_title`, `shared_placeholder`, `shared_unit` survive timer gaps without dangling pointers |
| `lv_obj_is_valid()` before use | Applied to `textarea`, `keyboard`, `container` before every LVGL call |

---

## Integration Points

### Called by (consumers)

Both screens are invoked from a wide range of application screens. Refer to the following module
documentation for usage context:

- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — overall screen hierarchy and how modal
  dialogs fit into the navigation flow.
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — the transition timer pattern and
  `createScreen()` dispatch.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — how physical encoder and button events are routed into
  the virtual buttons that close these screens.

Key callers include:

| Screen | Uses `inputScreen` | Uses `messageBoxScreen` |
|---|---|---|
| `settings_list_screen` | Wi-Fi SSID/password, BT PIN, server address/port, jog feedrates, steps | Reset confirmation, forget Wi-Fi/BT |
| `macros_screen` | Macro description edit | Confirm run / clear-all / delete |
| `jog_screen` | Custom step value edit | — |
| `status_screen` | Feed/spindle override values | — |
| `files_screen` (all firmware variants) | File rename | Confirm delete, confirm job launch |
| `scan_bt_screen` | BT PIN entry | — |
| `wifi_scan_screen` | Wi-Fi password entry | — |
| `change_tool_screen` (all firmware variants) | Tool offset probe values | Ignore / probe choice |

### Dependencies

| Dependency | Role |
|---|---|
| `GenericScreen` ([screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)) | Base screen, container, `VirtualButtonsComponent` factory |
| `UIManager` ([ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)) | Style application, screen registration, orientation angle |
| `customKeyboard` | Key input, OK/Cancel events, PIN mode |
| `ESP3DScreenType` | Enum identifying registered screens for `UIManager` |
| `esp3d_log` / `esp3d_log_e` | Diagnostic output (verbose / error level) |
| LVGL `lv_timer_*` | Deferred execution for safe object lifecycle |

---

## Usage Examples

### Numeric input — integer, positive only

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::settings_list,   // return screen
    "Jog feedrate",                   // title
    current_feedrate.c_str(),         // default value
    "mm/min",                         // unit
    [](const char* value, void* ud) { // OK callback
        saveFeedrate(value);
    },
    1.0f,      // min_value
    10000.0f,  // max_value
    0,         // decimal_places → integer mode
    nullptr,   // user_data
    prepareForDestruction  // caller cleanup
);
```

### Saisie numérique — flottant avec décimales

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::jog,
    "Step size",
    "0.1",
    "mm",
    onStepSaved,
    0.001f, 100.0f,
    3,       // 3 decimal places
    user_data,
    prepareForDestruction
);
```

### Saisie du code PIN — vide facultatif (effacer le code PIN)

```cpp
inputScreen::show_pin_input(
    ESP3DScreenType::settings_list,
    translationService.translate(ESP3DLabel::bt_pin),
    current_pin.c_str(),
    onPinSaved,
    4,      // pin_length
    nullptr,
    true,   // allow_empty → clearing the PIN means no authentication
    prepareForDestruction
);
```

### Dialogue de confirmation

```cpp
messageBoxScreen::show_confirmation(
    ESP3DScreenType::macros,
    translationService.translate(ESP3DLabel::clear_all),
    translationService.translate(ESP3DLabel::clear_all_confirm),
    onConfirmClearAll,   // on_yes
    nullptr,             // on_no (just returns)
    nullptr,
    prepareForDestruction
);
```

### Dialogue d'erreur — accusé de réception uniquement

```cpp
messageBoxScreen::show_error(
    ESP3DScreenType::main,
    "Connection failed",
    error_message.c_str()
    // no callback, no prepare_cleanup needed
);
```

### Information avec action — changement d'outil

```cpp
MessageBoxScreenData data(
    "Tool Change",                    // title
    message.c_str(),                  // content
    ESP3DScreenType::none,            // return_screen=none → no auto-dismiss
    onProbeButtonClick,               // action button (left)
    nullptr,                          // middle button (unused)
    onIgnoreButtonClick,              // OK button (right)
    user_data,
    prepareForDestruction,
    &probe_b,                         // action button icon
    nullptr,                          // middle button icon
    onScreenCreatedCallback,          // called after LVGL layout is built
    user_data
);
messageBoxScreen::create(data);
```

---

## Documentation associée

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — hiérarchie complète des écrans de l'UI, `GenericScreen`,
  `UIManager`, `VirtualButtonsComponent`.
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — pattern de transition basé sur les timers
  (macros `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`).
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — acheminement des boutons matériels / encodeur / tactile vers les
  boutons virtuels.
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyLabelStyle`,
  `applyTextareaInputStyle`, jetons de couleur.
- [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — valeurs des jetons `accent_active`, `accent_alert`,
  `accent_select`, `accent_action` utilisées dans les barres de titre de la boîte de messages.
- [features_ui.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) — quels SKU exposent quels flux de saisie / de dialogue.
