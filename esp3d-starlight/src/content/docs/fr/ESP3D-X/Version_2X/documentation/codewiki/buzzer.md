---
title: "Module buzzer (système sonore)"
---

# Module buzzer (système sonore)

Le module **Buzzer** fournit un retour audible pour le firmware du boîtier de commande ESP3D-X. Depuis a14, il s'agit du **module sonore** (`main/modules/buzzer/`, global `esp3d_sound`) : le reste du firmware ne nomme que *ce qui s'est passé* (`ESP3DSoundEvent`), jamais la manière dont cela sonne. Le module résout chaque événement en une liste de notes (valeurs par défaut compilées, blob `ui_resources` ou un `/esp3dsound.ini` utilisateur), les enchaîne avec un seul `esp_timer` et pilote le matériel via une interface de backend. Le seul backend existant aujourd'hui est une tonalité PWM sur le pilote buzzer LEDC ; un backend de décodeur audio pourra être ajouté plus tard sans modifier les appelants.

Référence de conception faisant autorité : [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) (règles d'API, moteur, priorités, limites, format ini, structure du blob). Justification de la conception et travail restant : [sound_customization_design.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/sound_customization_design.md).

Compilé uniquement lorsque `BUZZER_SERVICE` est à ON (`ESP3D_BUZZER_FEATURE`) ; aujourd'hui, seul `pibot_pendant_v1_0` l'active.

---

## Table des matières

- [Vue d'ensemble de l'architecture](#vue-densemble-de-larchitecture)
- [Couche 1 — Pilote matériel](#couche-1--pilote-matériel)
- [Couche 2 — Module sonore](#couche-2--module-sonore)
- [Définitions et personnalisation](#définitions-et-personnalisation)
- [Intégration à l'interface](#intégration-à-linterface)
- [Configuration au niveau de la carte](#configuration-au-niveau-de-la-carte)
- [Buzzer de l'application d'usine et du bootloader](#buzzer-de-lapplication-dusine-et-du-bootloader)
- [Configuration de compilation](#configuration-de-compilation)
- [Modules associés](#modules-liés)

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph Callers["Appelants"]
        UI["Macros UI (esp3d_ui.h)\nESP3D_SELECTION_BEEP …"]
        CMD["[ESP250] playTone()\n[ESP910] / [ESP401] begin()"]
        SET["settings_screen\nenable()"]
    end
    subgraph Module["main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\névénements · priorités · limites\npile de sourdine · réglage d'activation"]
        DEF["Définitions\nvaleurs par défaut compilées (esp3d_sound_defaults.h)\nou blob ui_resources 'sounds'"]
        TIM["esp_timer one-shot\nséquenceur de notes (tâche esp_timer, cœur 0)"]
        BK["ESP3DSoundBackend\nbackend de tonalité (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph Driver["hardware/common/drivers/buzzer/"]
        DRV["buzzer.c\nbuzzer_tone_start() / buzzer_tone_stop()\nLEDC PWM"]
    end
    UI --> SND
    CMD --> SND
    SET --> SND
    SND --> DEF
    SND --> TIM --> BK --> DRV
    BSP["board_init()\nbuzzer_configure(&buzzer_cfg)"] --> DRV
```

---

## Couche 1 — Pilote matériel

**Emplacement :** `hardware/common/drivers/buzzer/` (`buzzer.c`, `buzzer.h`, `buzzer_config.h`)

Le pilote se contente de démarrer et d'arrêter une tonalité PWM. L'enchaînement et le minutage relèvent du module sonore. L'ancien `buzzer_bip()` bloquant, le `buzzer_play()` basé sur malloc + tâche et `buzzer_tone.h` ont été supprimés.

| Fonction | Description |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | Configure le timer et le canal LEDC pour la GPIO du buzzer |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | Démarre une tonalité continue ; non bloquant, aucun log en cas de succès, sûr depuis un callback `esp_timer`. `0` met le buzzer au silence |
| `esp_err_t buzzer_tone_stop(void)` | Met le buzzer au silence ; non bloquant, aucun log en cas de succès |

`buzzer_config_t` :

| Champ | Signification |
|---|---|
| `output_invert` | Inverse la GPIO (buzzer actif bas) |
| `gpio_num` | GPIO du buzzer |
| `timer_idx` / `channel_idx` | Timer / canal LEDC |
| `freq_hz` | Fréquence PWM par défaut |
| `resolution_bits` | Résolution PWM |
| `duty_percent` | Rapport cyclique de la tonalité 1–50 % = **volume** (50 = le plus fort, plus bas = plus faible et moins de courant consommé) ; 0 (champ omis) = 50 %, le comportement précédent |

---

## Couche 2 — Module sonore

**Emplacement :** `main/modules/buzzer/`

| Fichier | Rôle |
|---|---|
| `esp3d_sound.h` | API publique : `ESP3DSoundEvent`, `ESP3DSound`, `esp3d_sound` |
| `esp3d_sound.cpp` | Moteur : définitions, limites, priorités, séquenceur `esp_timer`, pile de sourdine, mise à jour de `/esp3dsound.ini` |
| `esp3d_sound_defaults.h` | **Généré** (ignoré par git) à partir de `resources/sounds/sounds_default.ini` : valeurs par défaut compilées + ID du blob |
| `esp3d_sound_backend.h` | Interface de backend (interne) |
| `esp3d_sound_backend_tone.cpp` | Backend de tonalité (pilote buzzer LEDC) |

### Événements

`selection`, `forward`, `backward`, `active_item`, `back`, `response_no`, `error`, `lock`, `wakeup`, `success`, `startup`, `unlock` (`ESP3DSoundEvent`, dans l'ordre de stockage — les nouveaux événements sont toujours ajoutés à la fin).

### API `ESP3DSound`

| Méthode | Description |
|---|---|
| `begin()` / `end()` | Démarrer (idempotent, recharge aussi l'état activé depuis les réglages) / arrêter |
| `reloadDefinitions()` | Associe chaque événement à son emplacement dans le blob `ui_resources` mappé, ou conserve la valeur par défaut compilée |
| `enabled(fromSettings)` / `enable(on, toSettings)` | Marche / arrêt global (réglage `esp3d_buzzer_on`) |
| `play(event)` | Non bloquant, depuis n'importe quelle tâche, au mieux : ignoré s'il est désactivé ou si un son de priorité supérieure est en cours de lecture |
| `playTone(freq_hz, duration_ms)` | Tonalité brute pour `[ESP250]` : 100–5000 Hz, 1–3000 ms ; `ESP_ERR_INVALID_STATE` s'il est désactivé ou occupé, `ESP_ERR_INVALID_ARG` hors plage |
| `stop()` | Arrête le son en cours |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | Pile de sourdine comptée (changement d'outil, sonde…) ; ne touche pas au réglage |

### Moteur

Un seul `esp_timer` statique one-shot enchaîne les notes : aucune tâche, aucune file, aucune allocation dans le tas au moment de la lecture. `play()` enregistre l'événement comme en attente sous un spinlock et déclenche le timer ; le callback du timer (tâche esp_timer, Core 0) démarre / arrête les notes via le backend en dehors du spinlock, avec un intervalle de 10 ms entre les notes. Le matériel n'est touché que depuis le callback, il n'y a donc pas d'accès concurrent au LEDC. Le callback partage la tâche esp_timer avec le timer de tick LVGL : aucun appel LVGL, aucun appel bloquant, aucun log sur le chemin normal.

**Priorité** — un nouveau son interrompt le son en cours si sa priorité est ≥ à celle du son actuel, sinon il est ignoré : 0 = `forward` / `backward` ; 1 = `selection`, `back`, `active_item`, `response_no` ; 2 = `error`, `lock`, `unlock`, `wakeup`, `success`, `startup`, tonalité brute. Une erreur n'est jamais coupée par un clic d'encodeur, et les rotations rapides de l'encodeur relancent le clic au lieu de s'accumuler.

**Limites** (appliquées au moment de la lecture) — nombre maximal de notes / durée totale par classe d'événement, de 1 note / 40 ms (`forward`, `backward`) à 16 notes / 3000 ms (`startup`) ; les fréquences situées hors de 100–5000 Hz sont jouées comme des silences. Tableau complet : [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) « Limits ».

---

## Définitions et personnalisation

Source unique des sons par défaut : `resources/sounds/sounds_default.ini`. `generate_resources.py` (avec `tools/build_scripts/sound_defs.py`) en dérive à la fois le blob `sounds` de la partition `ui_resources` et l'en-tête de secours compilé.

- Démarrage initial : `esp3d_sound.begin()` utilise les valeurs par défaut compilées (partition pas encore mappée).
- `UIManager::initialize()` appelle `reloadDefinitions()` juste après `esp3d_resources_init()` : les événements lisent alors le blob mappé (sans copie) ; un blob absent, invalide ou plus ancien (moins d'événements) conserve les valeurs par défaut compilées.

Voies de personnalisation (même format ini, fichiers partiels autorisés) :

| Voie | Comment |
|---|---|
| Carte SD `/esp3dsound.ini` | Appliqué au démarrage par le service de mise à jour (`ESP3DUpdateType::sounds`) : fusionné dans les définitions actuelles, blob réécrit, fichier renommé `.ok` / `.bad`, redémarrage. Une erreur de syntaxe rejette tout le fichier |
| Superposition de carte | `boards/<board>/resources/sounds/esp3dsound.ini`, fusionnée à la compilation |
| Recompilation | Modifier `sounds_default.ini` et recompiler `ui_resources` |
| Kit SD (`ui_resources_kit`) | Un `esp3dsound.ini` dans le dossier des surcharges est intégré au `ui_resources.bin` recompilé |

Format (une section par événement, `notes = freq:duration_ms, …`, noms de notes `C3`..`B8` avec `#` facultatif, `0` = silence, `off` met l'événement en sourdine) :

```ini
[error]
notes = 100:200
[forward]
notes = off
```

Guide utilisateur : `docs/user documentation/ui_resources_customization.md` ; exemple : `docs/ui_resources/esp3dsound.ini.example`.

---

## Intégration à l'interface

`main/display/esp3d_ui.h` associe les macros de l'interface aux événements (vides lorsque la fonctionnalité est désactivée) : `ESP3D_SELECTION_BEEP` → `selection`, `ESP3D_MOVEMENT_FORWARD_BEEP` / `_BACKWARD_BEEP` → `forward` / `backward`, `ESP3D_ACTIVE_ITEM_BEEP`, `ESP3D_BACK_BEEP`, `ESP3D_RESPONSE_NO_BEEP`, `ESP3D_ERROR_BEEP`, `ESP3D_LOCK_BEEP`, `ESP3D_UNLOCK_BEEP`, `ESP3D_WAKEUP_SOUND`, `ESP3D_SUCCESS_SOUND`, `ESP3D_STARTING_SOUND` ; `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` → `muteAndSave()` / `restoreMute()`. Voir [ui_core.md](ui_core.md) §3.7.

---

## Configuration au niveau de la carte

**Fichier :** `boards/pibot_pendant_v1_0/components/bsp/buzzer_def.h`

```c
buzzer_config_t buzzer_cfg = {
    .output_invert   = !BUZZER_ACTIVE_HIGH_FLAG, // Invert if not active-high
    .gpio_num        = BUZZER_PIN,
    .timer_idx       = BUZZER_PWM_TIMER_IDX,
    .channel_idx     = BUZZER_PWM_CHANNEL_IDX,
    .freq_hz         = BUZZER_PWM_FREQ_HZ,
    .resolution_bits = BUZZER_PWM_RESOLUTION_BITS,
    .duty_percent    = BUZZER_PWM_DUTY_PERCENT,
};
```

`board_init()` le transmet à `buzzer_configure()` lorsque `ESP3D_BUZZER_FEATURE` est défini. PiBot : `BUZZER_PWM_DUTY_PERCENT` = 15 (abaissé car les pointes de courant du SC8002B lors de bips rapides répétés sont soupçonnées de provoquer des redémarrages BROWNOUT, 2026-11-01, non encore confirmé sur le matériel). Le volume est fixé à la compilation : il n'existe aucun réglage de volume utilisateur.

Le champ `output_invert` gère aussi bien les buzzers actifs haut que les buzzers actifs bas sans modifier la logique du pilote : `!BUZZER_ACTIVE_HIGH_FLAG` inverse le signal GPIO pour le matériel actif bas, ce qui maintient une forme d'onde d'entraînement correcte quelle que soit la polarité.

Les cartes sans buzzer physique laissent soit `ESP3D_BUZZER_FEATURE` à OFF dans leur CMakeLists, soit définissent `BUZZER_PIN` à `GPIO_NUM_NC`. Dans ce second cas, la vérification `GPIO_IS_VALID_OUTPUT_GPIO` du pilote renvoie `ESP_ERR_INVALID_ARG` lors de la configuration.

---

## Buzzer de l'application d'usine et du bootloader

L'application de test d'usine et le bootloader personnalisé utilisent des implémentations de buzzer totalement distinctes et minimalistes. Elles n'ont **aucune dépendance** vis-à-vis de la pile buzzer du firmware principal.

### Application d'usine (GPIO en bit-bang)

**Emplacement :** `boards/*/Factory/main/buzzer.c` et `buzzer.h`

Implémenté sous forme de boucle de basculement GPIO direct avec `esp_rom_delay_us`. Pas de LEDC, pas de tâches FreeRTOS.

```mermaid
flowchart LR
    A([buzzer_init]) --> B[gpio_config OUTPUT]
    B --> C[gpio_set_level 0]

    D([buzzer_beep_short]) --> E{GPIO_IS_VALID_GPIO?}
    E -- Non --> SKIP([return])
    E -- Oui --> F["Bascule le GPIO à BEEP_FREQ_HZ\npendant BEEP_DURATION_MS cycles"]
```

Les cartes sans matériel buzzer définissent `BUZZER_PIN` à `GPIO_NUM_NC` ; la garde `GPIO_IS_VALID_GPIO(BUZZER_PIN)` rend les deux fonctions sans effet (no-op) et sûres sur ces cartes.

### Bootloader personnalisé (GPIO-LL)

**Emplacement :** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

Avant le démarrage du scheduler RTOS, les hooks du bootloader utilisent `gpio_ll_set_level()` directement, en contournant entièrement la couche pilote :

| Fonction | Tonalité produite |
|---|---|
| `beep_short()` | 2700 Hz, 100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 100 ms de silence → 3200 Hz 150 ms |

Ces fonctions fournissent une confirmation auditive des événements de réinitialisation d'usine déclenchés par un bouton pendant la phase du bootloader, où aucun tas mémoire, aucun RTOS et aucune configuration du périphérique LEDC n'est disponible.

### Résumé : trois contextes de buzzer

```mermaid
graph LR
    A["Bootloader\ngpio_ll_set_level\nPas de RTOS, pas de tas"] --> B["App d'usine\nBascule GPIO + esp_rom_delay_us\nPas de LEDC, pas de tâches"]
    B --> C["Firmware principal\nLEDC PWM + séquenceur esp_timer\nmodule sonore"]
```

Les applications d'usine conservent leurs propres copies de `buzzer.c`, indépendantes du pilote du firmware principal.

---

## Configuration de compilation

```cmake
# CMakeLists.txt
OPTION(BUZZER_SERVICE "Buzzer service" OFF)
```

`cmake/features.cmake` le transforme en `-DESP3D_BUZZER_FEATURE=1`. Sans lui, le module sonore n'est pas compilé, les macros de l'interface utilisateur sont vides, `board_init()` ignore `buzzer_configure()` et aucun timer ni canal LEDC n'est alloué.

---

## Modules liés

| Module | Relation |
|---|---|
| [bsp_board_initialization](bsp_board_initialization.md) | `board_init()` appelle `buzzer_configure()` avec le `buzzer_cfg` propre à la carte |
| [bsp_buzzer](bsp_buzzer.md) | Vue BSP du pilote |
| [ui_core](ui_core.md) | Macros sonores de l'interface utilisateur, appel de `reloadDefinitions()` dans `UIManager::initialize()` |
| [esp3d_commands](esp3d_commands.md) | `[ESP250]` ton brut, `[ESP910]` activer / désactiver |
| [update_service](update_service.md) | Mise à jour SD de `/esp3dsound.ini` (`ESP3DUpdateType::sounds`) |
| [tools_resource_generation](tools_resource_generation.md) | Génération du blob `sounds` |
| [factory_app](factory_app.md) | Implémentations autonomes du buzzer dans les applications d'usine et le bootloader personnalisé |
