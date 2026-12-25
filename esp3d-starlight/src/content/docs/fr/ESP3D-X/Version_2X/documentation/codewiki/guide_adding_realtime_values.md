---
title: "Ajout de valeurs en temps réel"
---

# Ajout de valeurs en temps réel
Fichiers sources pertinents

- [main/display/cnc/esp3d_system_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/esp3d_system_translations_defs.inc)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/cnc/screens/main_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp)
- [main/display/cnc/screens/settings_list_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/settings_list_screen.cpp)
- [main/display/esp3d_translations_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_defs.inc)
- [main/display/screens/polling_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp)
- [main/display/screens/screen_timeout_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/screen_timeout_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/esp3d_system_values_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)

Cette page explique comment étendre le système pub/sub ESP3DValues afin d'ajouter de nouveaux flux de données en temps réel qui se propagent du gestionnaire de G-code ou des modules réseau vers les écrans de l'interface. Cela est essentiel pour afficher de nouvelles informations du firmware, des états de la machine ou des données de capteurs dans l'interface du boîtier de commande.

---

## Architecture du système

Le système `ESP3DValues` fournit une architecture centralisée de publication/abonnement pour distribuer des données en temps réel de différents services vers plusieurs composants de l'interface, sans couplage fort. L'instance singleton `esp3dXValues` gère tous les états globaux. Les données entrent généralement dans le système via `set_value()` et en sortent par des notifications par callback envoyées aux abonnés.

### Diagramme de flux de données

Titre : "Diffusion des valeurs en temps réel"

```mermaid
flowchart LR
    subgraph subGraph4 ["Abonnés (écrans)"]
        UPDATE_SCR["update_screen.cpp onUpdateValueChange"]
        FW_STATUS_SCR["firmware_status_screen.cpp onFirmwareStatusUpdate"]
        FW_COMP["FirmwareStatusComponent static_on_status_update"]
        MAIN_SCR["main_screen.cpp onConnectionStatusUpdate"]
    end
    subgraph subGraph3 ["API d'abonnement"]
        SUBSCRIBE["subscribe(index, callback)"]
        UNSUBSCRIBE["unsubscribe(index, callback)"]
        GET_VALUE["get_value(index)"]
    end
    subgraph subGraph2 ["API de publication"]
        SET_VALUE["set_value(index, value, action)"]
        NOTIFY["Notifier tous les abonnés"]
    end
    subgraph subGraph1 ["Cœur d'ESP3DValues"]
        VALUES_MGR["esp3dXValues (instance globale)"]
        INDEX_ENUM["ESP3DValuesIndex (enum)"]
        STORAGE["Stockage des valeurs (_buffer_pool)"]
        SUBSCRIBERS["Registre des abonnements (_subscriber_pool)"]
    end
    subgraph subGraph0 ["Sources de données"]
        GCODE_HANDLER["ESP3DGCodeHandlerService processStatus()"]
        NETWORK["ESP3DWebsocketClient onWebsocketEvent()"]
        UPDATE["update_screen.cpp updateCallbackWithDisplay()"]
    end
    GCODE_HANDLER --> SET_VALUE
    NETWORK --> SET_VALUE
    UPDATE --> SET_VALUE
    SET_VALUE --> VALUES_MGR
    VALUES_MGR --> STORAGE
    VALUES_MGR --> NOTIFY
    NOTIFY --> SUBSCRIBERS
    SUBSCRIBE --> SUBSCRIBERS
    UNSUBSCRIBE --> SUBSCRIBERS
    GET_VALUE --> STORAGE
    SUBSCRIBERS --> UPDATE_SCR
    SUBSCRIBERS --> FW_STATUS_SCR
    SUBSCRIBERS --> FW_COMP
    SUBSCRIBERS --> MAIN_SCR
```

Sources:

- Utilisation de `set_value` dans update : [main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- Utilisation de `subscribe` dans main : [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Utilisation de `subscribe` dans l'écran de statut : [main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## Définition de l'index des valeurs

Toutes les valeurs en temps réel sont identifiées par l'enum `ESP3DValuesIndex`. Ce système utilise un patron X-Macro pour maintenir la cohérence entre l'énumération et les définitions statiques stockées en RAM/Flash.

### Fichiers clés pour les définitions

1. `esp3d_system_values_defs.inc` : Contient les valeurs globales au système, y compris les chaînes de position (`position_wx`), les overrides et les données de gestion des travaux [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc` : Contient les valeurs spécifiques au firmware, définies par cible (par ex., FluidNC vs grblHAL).
3. `esp3d_values.h` : Déclare l'énumération `ESP3DValuesIndex` dynamiquement à l'aide des fichiers d'inclusion ci-dessus.

### Catégories de valeurs courantes

| Index | Objectif | Exemple d'abonné |
| --- | --- | --- |
| `server_status` | État de la connexion : 'C' (Connecté), 'T' (Connexion en cours), '?' (Déconnecté) | `onConnectionStatusUpdate` dans `main_screen.cpp`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | État de la machine (Idle, Run, Hold, Alarm) | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | Tampon pour les messages MSG:ERR ou MSG:INFO | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | Pourcentage de progression du flashage (0-100) | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

Sources:

- Contenu de `esp3d_system_values_defs.inc` : [main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- Gestion de l'état de connexion : [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Gestion de la progression de la mise à jour : [main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## Ajouter un nouvel index de valeur

Pour ajouter une nouvelle valeur en temps réel, suivez ces étapes :

### 1. Mettre à jour le fichier d'inclusion des définitions

Ajoutez la nouvelle valeur dans `esp3d_system_values_defs.inc` à l'aide de la macro `ESP3D_VAL_DEF`. Vous devez spécifier la taille du tampon (en octets) nécessaire pour contenir la représentation textuelle de la valeur.

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*Référence des définitions actuelles :*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. Publier la valeur

Utilisez la méthode `set_value` sur l'instance globale `esp3dXValues`.

Exemple tiré de `update_screen.cpp` : le service de mise à jour rappelle l'interface, qui propage la progression au système global de valeurs : [main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                        std::to_string(percent).c_str());
```

---

## S'abonner aux valeurs dans les écrans

Les écrans et les composants de l'interface s'abonnent aux mises à jour de valeur pour réagir en temps réel.

### Correspondance des entités de code : cycle de vie de l'abonnement

Titre : "Cycle de vie de l'abonnement dans GenericScreen"

```mermaid
sequenceDiagram
    participant SCR as firmwareStatusScreen
    participant VAL as esp3dXValues
    participant LVGL as lv_label_t
    Note over SCR: Screen Creation
    SCR->>VAL: subscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (registered)
    Note over SCR: Handler receives Status
    VAL->>SCR: onFirmwareStatusUpdate(index | value | Update)
    SCR->>LVGL: lv_label_set_text(title_label_ | value)
    Note over SCR: Screen Destruction
    SCR->>VAL: unsubscribe(ESP3DValuesIndex::firmware_status | onFirmwareStatusUpdate)
    VAL-->>SCR: return true (removed)
```

Sources :

- Abonnement de l'écran de statut : [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
- Abonnement de l'écran principal : [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)

### Modèle d'implémentation

1. Définir un callback : la signature du callback doit être `bool(ESP3DValuesIndex, const char *, ESP3DValuesCbAction)`.
2. Filtrer les actions : vérifiez toujours si `action == ESP3DValuesCbAction::Update`[main/display/screens/update_screen.cpp#131-133](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L131-L133)
3. Mettre à jour les objets LVGL : assurez-vous de vérifier la validité de l'objet avec `lv_obj_is_valid()` avant de mettre à jour les éléments de l'interface [main/display/screens/update_screen.cpp#140-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L140-L141)
4. Se désabonner : dans `prepareForDestruction()`, supprimez l'abonnement pour empêcher le système d'appeler un pointeur vers un écran détruit.

---

## Bonnes pratiques

| Exigence | Détail d'implémentation |
| --- | --- |
| Désabonnement | Doit être appelé dans `prepareForDestruction` pour les valeurs système comme pour les valeurs cibles [main/display/cnc/screens/main_screen.cpp#56-59](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L56-L59) |
| Synchronisation initiale | Après l'abonnement, le callback n'est pas déclenché automatiquement. Vous devrez peut-être appeler `get_value(index)` pour définir l'état initial de l'interface. |
| Sécurité du tas | Évitez la logique complexe dans le callback ; mettez simplement à jour les libellés, les styles ou les icônes. |
| Valeur de retour | Renvoyez `true` pour conserver l'abonnement. Renvoyer `false` amènera `esp3dXValues` à supprimer automatiquement l'abonné. |

Sources :

- Utilisation de la garde de destruction : [main/display/screens/polling_screen.cpp#103-106](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/polling_screen.cpp#L103-L106)
- Logique de valeur de retour du callback : [main/display/screens/update_screen.cpp#162](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L162-L162)
- Modèle de rafraîchissement de l'interface : [main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86)
