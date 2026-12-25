---
title: "Débogage et tests"
---

# Débogage et tests
Fichiers sources pertinents

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/esp3d_log_backend.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log_backend.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [docs/architecture/authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md?plain=1)
- [docs/features/features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md?plain=1)
- [docs/guides/esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/modules/log/sd/esp3d_log_sd_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp)
- [main/modules/log/uart2/esp3d_log_uart2_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp)
- [main/modules/log/websocket/esp3d_log_websocket_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/bt_client/fluidnc_ble.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_ble.py)
- [tools/bt_client/fluidnc_bt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_bt.py)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)
- [tools/fw_simulator/fluidnc.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fluidnc.py)
- [tools/fw_simulator/fw_simulator.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py)
- [tools/fw_simulator/grbl.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/grbl.py)

## Objet et périmètre

Cette page fournit des conseils pratiques pour déboguer et tester le firmware du PiBot CNC Pendant. Elle couvre le système de journalisation centralisé, l'inspection des files de messages, la validation des abonnements de valeurs, le débogage des transitions d'écran et le dépannage des protocoles de communication. Ces outils sont essentiels pour maintenir la stabilité de l'interface basée sur LVGL et la communication en temps réel avec les contrôleurs FluidNC/grblHAL.

---

## Système de journalisation

Le firmware utilise un composant de journalisation spécialisé, `esp3d_log`, qui prend en charge la sortie multiligne, les horodatages et des backends interchangeables.

### Configuration des niveaux de journalisation

Les niveaux de journalisation sont définis dans `esp3d_log.h` et configurés globalement via `cmake/dev_tools.cmake`.

| Niveau | Macro | Description |
| --- | --- | --- |
| 0 | N/A | Journalisation désactivée |
| 1 | `esp3d_log_e` | Messages d'erreur uniquement |
| 2 | `esp3d_log_w` | Avertissements et erreurs |
| 3 | `esp3d_log_d` | Débogage, avertissements et erreurs |
| 4 | `esp3d_log` | Tous les messages (Verbose) |

Sources :[components/esp3d_log/esp3d_log.h#28-32](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L28-L32)[cmake/dev_tools.cmake#37-44](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L37-L44)

### Implémentation de la journalisation

La fonction de sortie principale `esp3d_log_output` gère la découpe multiligne et l'assemblage dans un tampon final. Elle ajoute en préfixe un en-tête contenant le nom du fichier, le numéro de ligne et le nom de la fonction [components/esp3d_log/esp3d_log.c#200-201](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L200-L201) L'accès aux tampons statiques internes de mise en forme est protégé par `s_log_mutex` afin de garantir la sûreté entre les tâches d'interface et de communication [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)

```
// Example usage in code
esp3d_log_d("Initializing %s at baud %d", client_name, baud);
esp3d_log_e("Failed to allocate message buffer");
```

Le système inclut un utilitaire `esp3d_log_u64_to_str` (aliasé `U64_STR(x)`) car certaines implémentations de `printf` de la bibliothèque standard sur ESP32 ne prennent pas en charge `%llu` [components/esp3d_log/esp3d_log.h#108-111](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L111) Il utilise 4 tampons rotatifs pour permettre plusieurs appels au sein d'une même ligne de journal [components/esp3d_log/esp3d_log.c#100-102](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L100-L102)

Sources :[components/esp3d_log/esp3d_log.c#49-129](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L129)[components/esp3d_log/esp3d_log.h#108-118](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L118)

### Configuration avancée et backends

Les développeurs peuvent ajuster le comportement de la journalisation dans `cmake/dev_tools.cmake` :

- `ESP3D_LOG_TIMESTAMP` : ajoute `[+SSSSs.MMM]` (secondes/ms depuis le démarrage) au début de chaque ligne [cmake/dev_tools.cmake#56-57](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L56-L57)
- `DISABLE_COLOR_LOG` : active ou désactive les codes de couleur ANSI pour les terminaux série [cmake/dev_tools.cmake#50-51](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L50-L51)
- `ESP3D_LOG_BUFFER_SIZE` : définit la taille maximale d'une ligne de journal mise en forme (512 octets par défaut) [cmake/dev_tools.cmake#68-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L68-L69)
- `ESP3D_LOG_PREFIX` : vaut `;` par défaut, afin que la sortie de journalisation envoyée sur une ligne série CNC partagée soit traitée comme un commentaire par le firmware cible [components/esp3d_log/esp3d_log.h#50-52](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L50-L52)

Le firmware prend en charge cinq backends sélectionnés à la compilation via `ESP3D_LOG_BACKEND`[components/esp3d_log/esp3d_log.h#37-41](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L37-L41) :

1. Série (0) : sortie UART standard via `esp_log_write`[components/esp3d_log/CMakeLists.txt#25-26](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L25-L26)
2. Carte SD (1) : écrit les journaux sur la carte SD [main/modules/log/sd/esp3d_log_sd_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp#L1-L10)
3. UART2 (2) : sortie vers un port UART secondaire [main/modules/log/uart2/esp3d_log_uart2_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp#L1-L10)
4. Telnet (3) : diffuse les journaux via une connexion Telnet [main/modules/log/telnet/esp3d_log_telnet_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/telnet/esp3d_log_telnet_backend.cpp#L1-L10)
5. WebSocket (4) : diffuse les journaux aux clients WebSocket connectés [main/modules/log/websocket/esp3d_log_websocket_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp#L1-L10)

Sources :[cmake/dev_tools.cmake#59-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L59-L69)[components/esp3d_log/CMakeLists.txt#3-10](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L3-L10)[docs/guides/esp3d_log_guide.md#101-110](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1#L101-L110)

---

## Débogage des files de messages

### Aperçu de l'architecture des files

Le système de communication repose sur une architecture à double file (RX et TX) implémentée dans la classe de base `ESP3DClient`.

Titre : Entités de code des files de messages

```mermaid
flowchart TD
    subgraph Consumer
        GCODE["GcodeHandler"]
    end
    subgraph subGraph1 ["Classe de base ESP3DClient"]
        RXQ["_rx_queue (std::deque)"]
        TXQ["_tx_queue (std::deque)"]
        RXM["_rx_mutex"]
        TXM["_tx_mutex"]
        ADDRX["addRxData()"]
        POPRX["popRx()"]
    end
    subgraph subGraph0 ["Implémentations du transport"]
        SERIAL["ESP3DSerialClient"]
        USB["ESP3DUsbSerialClient"]
        BT["ESP3DBTSerialClient"]
        BLE["ESP3DBTBleClient"]
    end
    SERIAL --> ADDRX
    USB --> ADDRX
    ADDRX --> RXQ
    RXQ --> POPRX
    POPRX --> GCODE
    RXM -.-> RXQ
    TXM -.-> TXQ
```

Sources :[main/core/esp3d_client.cpp#34-247](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L34-L247)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

### Inspection de l'état des files d'attente

Pour déboguer les retards de communication ou les commandes « bloquées », les développeurs peuvent inspecter les tailles des files d'attente et l'utilisation de la mémoire à l'aide de `getRxMsgsCount()` et `getTxMsgsCount()`[main/core/esp3d_client.cpp#114-147](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L114-L147)

---

## Débogage des abonnements aux valeurs

Le service `esp3dTftValues` est un système pub/sub pour les données CNC en temps réel (positions, surcharges, statut).

Titre : Flux de données de l'abonnement aux valeurs

```mermaid
flowchart LR
    subgraph subGraph2 ["UI Subscribers"]
        JOG["JogScreen::on_value_changed"]
        STAT["StatusScreen::on_value_changed"]
    end
    subgraph subGraph1 ["Registry: ESP3DValues"]
        VAL_SET["set_value(ESP3DValuesIndex, value)"]
        MAP["_values_map"]
    end
    subgraph subGraph0 ["Data Source"]
        PARSER["GcodeHandler::processStatus()"]
    end
    PARSER --> VAL_SET
    VAL_SET --> MAP
    MAP --> JOG
    MAP --> STAT
```

### Modèles de débogage courants

1. Suivi des abonnements : journalisez chaque déclenchement de callback afin de vérifier que le parseur extrait correctement les données.
2. Vérification du désabonnement : assurez-vous que `unsubscribe()` est appelé dans `prepareForDestruction()`. Ne pas le faire provoque des plantages lorsque le système pub/sub tente d'appeler une méthode sur un objet d'écran supprimé [main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)

Sources :[main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

---

## Débogage du composant d'interface : PanelComponent

`PanelComponent` gère les éléments interactifs avec une navigation par encodeur rotatif. Un problème courant est la « navigation fantôme », dans laquelle les impulsions de l'encodeur provenant de l'écran précédent affectent le nouvel écran. Le constructeur appelle explicitement `VirtualButtonsComponent::resetEncoderSteps()` pour l'éviter [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### Débogage du mode encodeur

`PanelComponent` fonctionne en deux modes : `PANEL_NAVIGATION_MODE` et `PANEL_EDITING_MODE`[main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35) Si un élément ne répond pas à l'encodeur, vérifiez que `enableEncoderFor()` a été appelé avec le mode correct [main/display/components/panel_component.cpp#333-356](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L333-L356)

Sources :[main/display/components/panel_component.cpp#29-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L29-L62)[main/display/components/panel_component.h#34-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L53)

---

## Outils de test

### Simulateur de firmware

Le répertoire `tools/fw_simulator/` contient des scripts Python qui simulent des contrôleurs CNC (Marlin, Grbl, FluidNC). Cela permet de tester le boîtier de commande sans matériel CNC physique [tools/fw_simulator/fw_simulator.py#1-11](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L11)

- `fw_simulator.py` : le point d'entrée principal. Il détecte les ports série et achemine le G-code vers la logique de firmware correspondante [tools/fw_simulator/fw_simulator.py#12-32](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L12-L32)
- `fluidnc.py` : simule les rapports d'état de FluidNC et les commandes Jog.

Sources :[tools/fw_simulator/fw_simulator.py#1-75](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L75)

### Système de compilation et outils de développement

Le fichier `cmake/dev_tools.cmake` fournit plusieurs drapeaux utiles au développement :

- `NO_CONNECTION_LOCK` : défini à `1` dans les builds de développement pour garder l'interface réactive même lorsqu'aucun CNC n'est connecté [cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)
- `ESP3D_SNAPSHOT_FEATURE` : active l'API snapshot LVGL pour enregistrer les écrans sur la carte SD [cmake/dev_tools.cmake#74-75](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L74-L75)
- `-Werror=unused-variable` : appliqué à la compilation pour garantir la propreté du code [cmake/dev_tools.cmake#11](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L11-L11)

Sources :[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Liste de vérification du dépannage

| Symptôme | Cause potentielle | Étape de débogage |
| --- | --- | --- |
| Gel de l'interface | Interblocage de mutex | Vérifiez l'utilisation de `s_log_mutex` dans la sortie de `esp3d_log` [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50) |
| Plantage au changement d'écran | Désabonnement manquant | Vérifiez que `esp3dTftValues.unsubscribe` est appelé dans `prepareForDestruction`. |
| Données de position obsolètes | Échec du parseur | Utilisez `fw_simulator.py` pour envoyer des chaînes d'état connues et vérifiez la sortie du journal. |
| Pas de communication série | Désaccord de baud | Vérifiez "Serial initialized" dans `ESP3D_LOG` et contrôlez les réglages NVS. |
| Clics fantômes de l'encodeur | Tampon non vidé | Assurez-vous que le constructeur de `PanelComponent` vide le tampon de l'encodeur [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45) |

Sources :[main/core/esp3d_client.cpp#42-80](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L42-L80)[main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)[cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)[components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)
