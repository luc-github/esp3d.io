---
title: "Étendre le support du G-code"
---

# Étendre le support du G-code
Fichiers sources pertinents

- [docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md?plain=1)
- [docs/ux_flows/grblhal/jog_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md?plain=1)
- [docs/ux_flows/grblhal/macros_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md?plain=1)
- [docs/ux_flows/grblhal/probe_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md?plain=1)
- [docs/ux_flows/grblhal/status_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md?plain=1)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)
- [main/target/cnc/grblhal/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h)

Objectif : Ce document guide les développeurs dans l'extension du service de gestion du G-code afin de prendre en charge de nouvelles commandes firmware, d'analyser des informations d'état supplémentaires et d'intégrer des fonctionnalités personnalisées avec le firmware FluidNC/grblHAL. Il couvre la classification des commandes, l'analyse d'état, le traitement des réponses et l'intégration avec le système de valeurs en temps réel.

Pour des informations sur l'architecture globale du gestionnaire de G-code et le système d'abonnement aux valeurs, voir [Service de gestion du G-code](UI_Framework_and_Screens.md) et [Système de valeurs en temps réel](ui_core.md). Pour ajouter de nouvelles valeurs en temps réel au système, voir [Ajout de valeurs en temps réel](guide_adding_realtime_values.md).

---

## Système de classification des commandes

Le gestionnaire de G-code classe les commandes en plusieurs catégories afin de déterminer leur traitement approprié, les exigences d'accusé de réception et les protocoles de transmission.

### Énumération des types de commandes

Le système définit les types de commandes dans [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86) :

```
enum class ESP3DCommandType : int8_t {
    unknown = -1,
    normal = 0,
    realtime = 1
};
```

### Tableaux de classification

Les commandes sont classées à l'aide de tableaux statiques dans l'implémentation. Par exemple, `screenCommands` identifie les commandes d'affichage de l'interface comme `M117`, qui sont transmises à la barre d'état.

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#157](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L157-L157)

---

## Envoi de commandes G-code

### L'interface sendGcode()

La méthode principale pour envoyer du G-code est `ESP3DGCodeHandlerService::sendGcode()` définie à [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

```
bool sendGcode(const char* data, 
               ESP3DClientType origin = ESP3DClientType::system,
               ESP3DRequest requestId = {.id = 0},
               ESP3DCommandType cmdType = ESP3DCommandType::unknown,
               ESP3DMessagePriority priority = ESP3DMessagePriority::normal);
```

### Diagramme du flux de commandes

Ce diagramme montre comment `ESP3DGCodeHandlerService` interagit avec les entités `ESP3DCommands` et `ESP3DClient` pour acheminer le G-code.

Titre : "Acheminement du G-code"

```mermaid
flowchart TD
    A["sendGcode(data, origin, requestId, cmdType)"]
    B["cmdType?"]
    C["needsNewline = false"]
    D["needsNewline = (data#91;len-1#93; != '\n')"]
    E["isRealTimeCommand(data)"]
    F["esp3dCommands.canSendData()"]
    G["return false"]
    H["ESP3DClient::newMsg()"]
    I["needsNewline?"]
    J["tempBuffer = data + '\n'"]
    K["utiliser data tel quel"]
    L["setDataContent()"]
    M["définir request_id, type"]
    N["esp3dCommands.dispatch()"]
    O["return result"]
    A --> B
    B --> C
    B --> D
    B --> E
    E --> C
    E --> D
    C --> F
    D --> F
    F --> G
    F --> H
    H --> I
    I --> J
    I --> K
    J --> L
    K --> L
    L --> M
    M --> N
    N --> O
```

### Commandes en temps réel vs commandes normales

Le système prend en charge les commandes temps réel GRBL standard définies sous forme de macros dans [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-79](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L79) :

- Commandes principales : `GRBL_RT_STATUS_REPORT` (`?`), `GRBL_RT_FEED_HOLD` (`!`), `GRBL_RT_SOFT_RESET` (`0x18`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#46-49](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L46-L49)
- Dépassements : avance (`0x90`-`0x94`), rapide (`0x95`-`0x97`) et broche (`0x99`-`0x9E`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#57-74](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L57-L74)

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

---

## Étendre l'analyse d'état

### Format du message d'état

Les rapports d'état de FluidNC et grblHAL suivent le modèle `<State|Field1:Value1|Field2:Value2|...>`. Le parser extrait les champs et les transmet au système de valeurs.

### Architecture de traitement des états

Titre : "Architecture d'analyse des états du firmware"

```mermaid
flowchart TD
    A["processStatus(data)"]
    B["isStatus(data)"]
    C["return false"]
    D["Extract firmware state (between '<' and '|')"]
    E["esp3dTftValues.set_value (firmware_status)"]
    F["Parse MPos, WPos, WCO"]
    G["WCO present?"]
    H["Load stored WCO from esp3dTftValues"]
    I["Store WCO values"]
    J["Calculate missing positions WPos = MPos - WCO"]
    K["Dispatch positions to position_wx/wy/wz/wa/wb/wc"]
    L["Extract feed rate (FS or F)"]
    M["Extract spindle speed (FS or S)"]
    N["Extract overrides (Ov)"]
    O["Extract pin states (Pn)"]
    P["Extract buffer info (Bf)"]
    Q["Extract job progress (SD)"]
    R["return true"]
    A --> B
    B --> C
    B --> D
    D --> E
    E --> F
    F --> G
    G --> H
    G --> I
    H --> J
    I --> J
    J --> K
    K --> L
    L --> M
    M --> N
    N --> O
    O --> P
    P --> Q
    Q --> R
```

### Extensions spécifiques à grblHAL

Pour grblHAL, le gestionnaire implémente une machine à états MPG pour gérer les jetons de contrôle [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109) :

- `DISCONNECTED` : aucune connexion de transport.
- `UNKNOWN` : transport connecté, état MPG pas encore déterminé.
- `PASSIVE` : connecté, en lecture seule (jeton détenu par un autre expéditeur).
- `ACTIVE` : connecté, contrôle complet (jeton détenu par ce boîtier de commande).

Il utilise des commandes temps réel spécifiques comme `GRBLHAL_RT_MPG_MODE_TOGGLE` (`0x8B`) pour acquérir le jeton [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L86-L86)

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)[main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)

---

## Traitement des nouveaux types de réponses

### Flux de traitement des commandes

Le répartiteur principal `processCommand()` achemine les réponses firmware entrantes en fonction des préfixes [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149) :

Titre : "Flux du répartiteur de réponses"

```mermaid
flowchart LR
    A["processCommand(data)"]
    B["Type de réponse ?"]
    C["return true (accusé de réception)"]
    D["isStatus(data)"]
    E["processStatus(data)"]
    F["Identification du firmware"]
    G["définir connection_status = 'C'"]
    H["Analyser le code d'erreur"]
    I["Rechercher le texte via fluidnc_error_text(N)"]
    J["Analyser le code d'alarme"]
    K["Rechercher le texte via fluidnc_alarm_text(N)"]
    Q["État du parseur"]
    R["Extraire les commandes modales"]
    S["définir la valeur parser_state"]
    T["Message d'erreur"]
    U["addMessageToHistory(ERR)"]
    W["Message d'information"]
    X["addMessageToHistory(INFO)"]
    A --> B
    B --> C
    B --> D
    D --> E
    B --> F
    F --> G
    B --> H
    H --> I
    B --> J
    J --> K
    B --> Q
    Q --> R
    R --> S
    B --> T
    T --> U
    B --> W
    W --> X
```

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)

---

## Système d'historique des messages

### Architecture

Le système d'historique des messages fournit un tampon circulaire pour les messages du firmware (`MSG:ERR` et `MSG:INFO`) dans [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114) :

Titre : "Structure de l'historique des messages"

```mermaid
classDiagram
    class FirmwareMessageType {
        <<enumeration>>
        INFO = 0
        ERR = 1
    }
    class FirmwareMessage {
        +FirmwareMessageType type
        +string content
    }
    class ESP3DGCodeHandlerService {
        -deque<FirmwareMessage> _message_history
        -MAX_FIRMWARE_MESSAGE_HISTORY = 30
        +addMessageToHistory(type, content)
        +getMessageHistory() : deque<FirmwareMessage>
    }
    ESP3DGCodeHandlerService --> FirmwareMessage
    FirmwareMessage --> FirmwareMessageType
```

### Consommation de l'historique des messages

`FirmwareStatusScreen` s'abonne aux mises à jour de l'historique des messages pour actualiser la liste des messages de l'interface [main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) Il utilise `refreshMessageList()` pour récupérer les données du tampon d'historique de `esp3dGcodeHandler` [main/display/cnc/screens/firmware_status_screen.cpp#80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L80-L80)

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114)[main/display/cnc/screens/firmware_status_screen.cpp#77-80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L80)

---

## Exemples pratiques

### Exemple : machine à états du changement d'outil

L'écran de changement d'outil illustre une intégration G-code complexe avec suivi d'état :

1. IDLE : en attente de l'entrée de l'utilisateur.
2. MOVING_TO_CHANGE : commande `M6T<num>` envoyée.
3. WAITING_USER : firmware à l'état `HOLD`.
4. PROBING : l'utilisateur a repris ; la machine effectue une sonde ETS.
5. SUCCESS/FAILED : états finaux de l'opération.

### Exemple : extraction des valeurs de l'état du parseur

Des fonctions utilitaires du gestionnaire permettent d'extraire des valeurs modales spécifiques de la réponse d'état du parseur `$G`. Par exemple, `parseMCodes` extrait les états de la broche et du refroidissement [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

---

## Liste de vérification

Lorsque vous étendez le support du G-code :

- Classer le type de commande : Déterminez si la commande est `realtime` (immédiate, sans saut de ligne) ou `normal`[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)
- Étendre l'analyse du statut : Mettez à jour `processStatus` pour prendre en charge les nouveaux champs du rapport de statut `<...>` [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)
- Diffuser vers Values : Utilisez `esp3dTftValues.set_value()` pour propager les données analysées vers l'interface web.
- Gérer le démarrage : Ajoutez des commandes d'initialisation à `sendStartupCommands()` si la nouvelle fonctionnalité nécessite une configuration de la machine [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L163-L163)

Sources : [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L163)
