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

- `set_value` usage in update: [main/display/screens/update_screen.cpp#58-71](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L58-L71)
- `subscribe` usage in main: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- `subscribe` usage in status screen: [main/display/cnc/screens/firmware_status_screen.cpp#76-84](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L84)

---

## Value Index Definition

All real-time values are identified by the `ESP3DValuesIndex` enum. This system uses an X-Macro pattern to maintain consistency between the enumeration and the static definitions stored in RAM/Flash.

### Key Files for Definitions

1. `esp3d_system_values_defs.inc`: Contains system-wide values including position strings (`position_wx`), overrides, and job management data [main/target/cnc/esp3d_system_values_defs.inc#1-110](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L1-L110)
2. `esp3d_target_values_defs.inc`: Contains firmware-specific values defined per target (e.g., FluidNC vs grblHAL).
3. `esp3d_values.h`: Declares the `ESP3DValuesIndex` enumeration dynamically using the include files above.

### Common Value Categories

| Index | Purpose | Subscriber Example |
| --- | --- | --- |
| `server_status` | Connection state: 'C' (Connected), 'T' (Connecting), '?' (Disconnected) | `onConnectionStatusUpdate` in `main_screen.cpp`[main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85) |
| `firmware_status` | Machine state (Idle, Run, Hold, Alarm) | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#76-86](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L76-L86) |
| `message_history` | Buffer for MSG:ERR or MSG:INFO messages | `firmware_status_screen.cpp`[main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) |
| `update_progress` | Flash progress percentage (0-100) | `update_screen.cpp`[main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149) |

Sources:

- `esp3d_system_values_defs.inc` content: [main/target/cnc/esp3d_system_values_defs.inc#18-105](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L18-L105)
- Connection status handling: [main/display/cnc/screens/main_screen.cpp#74-85](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/main_screen.cpp#L74-L85)
- Update progress handling: [main/display/screens/update_screen.cpp#138-149](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L138-L149)

---

## Adding a New Value Index

To add a new real-time value, follow these steps:

### 1. Update the Definition Include

Add the new value to `esp3d_system_values_defs.inc` using the `ESP3D_VAL_DEF` macro. You must specify the buffer size (in bytes) required to hold the string representation of the value.

```
// Format: ESP3D_VAL_DEF(name, type, size, initial_value)
ESP3D_VAL_DEF(probe_result, string_t, 32, "0.000")
```

*Reference for current definitions:*[main/target/cnc/esp3d_system_values_defs.inc#102-106](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/esp3d_system_values_defs.inc#L102-L106)

### 2. Publishing the Value

Use the `set_value` method on the `esp3dXValues` global instance.

Example from `update_screen.cpp`:
The update service calls back to the UI, which propagates the progress to the global values system:
[main/display/screens/update_screen.cpp#62-63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp#L62-L63)

```
esp3dXValues.set_value(ESP3DValuesIndex::update_progress, 
                        std::to_string(percent).c_str());
```

---

## Subscribing to Values in Screens

Screens and UI components subscribe to value updates to react in real-time.

### Code Entity Mapping: Subscription Lifecycle

Titled: "Subscription Lifecycle in GenericScreen"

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
