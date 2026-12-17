---
title: "Écran de statut de connexion"
---

# Écran de statut de connexion

## Introduction

L'**écran de statut de connexion** est un composant d'interface utilisateur LVGL plein écran qui offre une visibilité interactive en temps réel sur la liaison de transport CNC active — qu'il s'agisse de WiFi (STA), de Bluetooth Classic (SPP), de Bluetooth BLE (GATT), de Serial/UART, d'USB Serial, d'une socket TCP ou d'un WebSocket. C'est le centre de diagnostic vers lequel l'utilisateur se rend lorsqu'une connexion échoue, se bloque ou doit être gérée manuellement.

Contrairement au widget compact `ConnectionStatusComponent` intégré aux écrans opérationnels, il s'agit d'un écran modal *dédié* qui expose l'ensemble du cycle de vie de la connexion : un en-tête codé par couleur, les détails du protocole, les informations sur l'appareil et des boutons d'action contextuels qui s'adaptent au caractère d'état de connexion précis signalé par la couche de transport.

**Fichiers source :**
- `main/display/screens/connection_status_screen.h`
- `main/display/screens/connection_status_screen.cpp`

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Couche UI - LVGL / Cœur 1"
        CSS["connectionStatusScreen\n(espace de noms)"]
        GS["GenericScreen\n(base)"]
        VBC["VirtualButtonsComponent\n(3 boutons)"]
        IS["inputScreen\n(saisie PIN / mot de passe)"]
    end

    subgraph "Système de valeurs"
        EV["ESP3DValues\n(magasin observable)"]
        CS_IDX["connection_status\n(caractère transport)"]
        SS_IDX["server_status\n(caractère serveur)"]
        SOC_IDX["socket_server_status\n(facultatif)"]
    end

    subgraph "Clients de transport - tâches d'arrière-plan"
        WiFi["ESP3DWifiClient\n(WiFi STA)"]
        BTS["ESP3DBTSerialClient\n(BT Classic SPP)"]
        BTLE["ESP3DBTBleClient\n(BT BLE GATT)"]
        SER["ESP3DSerialClient\n(UART)"]
        SOC["ESP3DSocketClient\n(TCP)"]
        WSC["ESP3DWebsocketClient\n(WebSocket)"]
    end

    subgraph "UIManager"
        UM["UIManager\n(registre d'écrans)"]
    end

    CSS -->|"possède"| GS
    GS -->|"possède"| VBC
    CSS -->|"s'abonne à"| CS_IDX
    CSS -->|"s'abonne à"| SS_IDX
    CSS -->|"s'abonne à (facultatif)"| SOC_IDX
    CS_IDX --> EV
    SS_IDX --> EV
    SOC_IDX --> EV
    EV -->|"rappels\n(tâche LVGL)"| CSS
    CSS -->|"enregistre"| UM
    CSS -->|"transmet à"| WiFi
    CSS -->|"transmet à"| BTS
    CSS -->|"transmet à"| BTLE
    CSS -->|"transmet à"| SER
    CSS -->|"transmet à"| SOC
    CSS -->|"transmet à"| WSC
    CSS -->|"navigue vers\n(en cas d'échec d'authentification)"| IS
```

L'écran suit les mêmes schémas de cycle de vie que `firmware_status_screen` — état statique au niveau du module, transitions basées sur des minuteries, garde `prepareForDestruction()` et enregistrement auprès de UIManager — de sorte que les développeurs déjà familiers avec cet écran puissent naviguer immédiatement dans celui-ci. Voir [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) pour la description générale du système d'écrans.

---

## Protocole du caractère d'état

Le modèle de connexion utilise un seul `char` par couche logique, publié via `ESP3DValues`. Voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour la définition complète du protocole.

| Caractère | Signification | Jeton de couleur de la barre de titre |
|------|---------|-----------------------|
| `C`  | Connecté (transport ou serveur entièrement établi) | `ESP3D_ACCENT_SELECT_COLOR` (vert) |
| `R`  | Lecture seule / Passif (connecté mais contrôle CNC limité) | `ESP3D_ACCENT_ACTION_COLOR` (orange) |
| `T`  | Connexion (en cours, indicateur de chargement affiché) | `ESP3D_ACCENT_ACTIVE_COLOR` (bleu) |
| `A`  | Échec de l'authentification (PIN / mot de passe incorrect) | `ESP3D_ACCENT_ACTION_COLOR` (orange) |
| `.`  | Radio/transport désactivé (aucune tentative de connexion) | `ESP3D_DISABLED_COLOR` (gris) |
| `?`  | Déconnecté / inconnu | `ESP3D_ACCENT_ALERT_COLOR` (rouge) |

Deux indices d'état indépendants sont suivis simultanément :

- **`connection_status`** → `transport_char_` : état de la *couche de transport* (association WiFi, liaison BT, disponibilité de la liaison série).
- **`server_status`** → `server_char_` : état de la connexion au *serveur CNC* par-dessus ce transport (pair de socket TCP, handshake WebSocket). Significatif uniquement lorsque le client de sortie est un client socket ou WebSocket.

Le caractère d'état **affiché** est calculé par `computeDisplayChar()`, qui reproduit la même logique que celle utilisée par `ConnectionStatusComponent::compute_display_state()` intégré :

```mermaid
flowchart LR
    A{transport_char_?}
    A -- "≠ 'C'" --> B["display = transport_char_"]
    A -- "== 'C'" --> C{server_char_?}
    C -- "'?'" --> D["display = 'T'\nWiFi actif, connexion CNC en cours"]
    C -- "other" --> E["display = server_char_"]
```

Cela garantit que, lorsque le WiFi est connecté mais que le pair TCP/WS n'a pas encore répondu, l'affichage montre correctement « Connexion » (bleu, indicateur de chargement) plutôt que le trompeur « Connecté » de la seule couche de transport.

---

## Disposition des composants

```mermaid
graph TD
    Screen["lv_screen\n(affichage complet)"]
    Container["Conteneur GenericScreen\n(pivotable)"]
    TitleSection["Barre de titre\n(couleur : getStatusColor())"]
    Icon["Icône status_s\n(à gauche du titre)"]
    TitleLabel["Libellé du texte de statut\n(Connected / Connecting / ...)"]
    ContentBox["Zone de contenu\n(flex en colonne)"]
    TransportLabel["Libellé du transport\n(Socket-TCP / Bluetooth / Serial)"]
    NetworkLabel["Libellé SSID WiFi\n(mode WiFi uniquement, par code couleur)"]
    DetailLabel["Libellé des informations appareil\n(hôte:port / nom BT+MAC / vitesse en bauds)"]
    SocketLabel["État du serveur Socket\n(ESP3D_SOCKET_SERVER_FEATURE uniquement)"]
    Spinner["Spinner LVGL\n(affiché quand display == 'T')"]
    VButtons["VirtualButtonsComponent\n(3 boutons)"]

    Screen --> Container
    Container --> TitleSection
    TitleSection --> Icon
    TitleSection --> TitleLabel
    Container --> ContentBox
    ContentBox --> TransportLabel
    ContentBox --> NetworkLabel
    ContentBox --> DetailLabel
    ContentBox --> SocketLabel
    ContentBox --> Spinner
    Container --> VButtons
```

La zone de contenu utilise `LV_FLEX_FLOW_COLUMN` de LVGL avec un alignement centré. L'indicateur de chargement est toujours créé dans la colonne mais masqué via `LV_OBJ_FLAG_HIDDEN` lorsqu'il n'est pas en état de connexion, ce qui évite le surcoût lié à la création/suppression d'objets à l'intérieur des callbacks.

---

## Disposition des boutons et machine à états

Les trois boutons virtuels sont positionnés **à gauche / au centre / à droite** et leur icône ainsi que leur état activé sont recalculés à chaque callback d'abonnement via `updateButtonsForStatus()`.

### Bouton 0 — Action sur le transport (gauche)

Contrôle la *couche de transport* : association WiFi, liaison BT, ouverture/fermeture de la liaison série.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : transport_char_ == '?'
    [*] --> Connected : transport_char_ == 'C'
    [*] --> Connecting : transport_char_ == 'T'
    [*] --> AuthFailed : transport_char_ == 'A'

    Disconnected --> Connecting : appui → connect()
    Connected --> Disconnected : appui → disconnect()
    AuthFailed --> InputScreen : appui → ouvrir la saisie du mot de passe ou du PIN
    Connecting --> Connecting : bouton désactivé - aucune annulation
```

**Correspondance des icônes par type de transport :**

| Transport | État `?` | État `C` | État `T` | État `A` |
|-----------|-----------|-----------|-----------|-----------|
| WiFi STA | `wifi_s` (activé) | `no_wifi_s` | `wifi_s` (désactivé) | `unlock_b` |
| BT Classic | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (désactivé) | `unlock_b` |
| BT BLE | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b` (désactivé) | `unlock_b` |
| Serial / UART | `serial_m` | `disconnect_serial_m` | `serial_m` (désactivé) | — |
| UART Ext | `ext_module_m` | `disconnect_ext_module_m` | `ext_module_m` (désactivé) | — |

### Bouton 1 — Action sur le serveur (centre)

Présent uniquement dans certaines configurations de compilation. Le comportement dépend des flags de fonctionnalités actifs :

- **WiFi + Socket Client ou WebSocket Client** (`ESP3D_SOCKET_CLIENT_FEATURE` ou `ESP3D_WS_CLIENT_SERVICE_FEATURE`) : contrôle la connexion TCP/WS vers l'hôte CNC. Masqué lorsque le client de sortie actif n'est pas un client CNC basé sur IP.
- **Serial / UART (pas de BT, pas de socket WiFi)** : affiche un bouton « actualiser les commandes d'init », visible uniquement lorsque le transport est connecté.
- **Compilations BT** : toujours masqué (hôte BT = serveur, couche de connexion unique, pas de contrôle serveur distinct).
- **grblHAL, sortie série / USB + mode MPG** (`isMpgTokenControlAvailable()`, toute compilation, prioritaire sur le bouton d'actualisation) : contrôle manuel du jeton MPG (2026-12-02). `give_token_b` lorsque le boîtier de commande détient le jeton (`server_char_ == 'C'`) : appui → `releaseMpgToken()` envoie `0x8B`, grblHAL signale `|MPG:0`, le boîtier de commande passe en lecture seule (`R`, `read_only_s`) et ne redemande **pas** le jeton, de sorte que les autres émetteurs (WebUI) obtiennent le contrôle. `take_token_b` en lecture seule ou après restitution : appui → `takeMpgToken()`, la machine à états PASSIVE envoie `0x8B`. Masqué tant que le transport n'est pas connecté ; `take_token_b` désactivé tant que le serveur n'est pas prêt. Le bouton de gauche (déconnexion série) restitue également le jeton lorsque le boîtier de commande le détient (`onUserDisconnect()` + `writeRawNow(0x8B)` avant `disconnect()`). La restitution est refusée (bip d'erreur) sauf si le boîtier de commande est ACTIVE et que la machine est sur `Idle` ou `Alarm`. Non persisté : au démarrage, le boîtier de commande reprend le jeton comme avant. Voir [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5.
- **Flux de jeton automatique grblHAL** (2026-12-02) : le jeton est également restitué après `esp3d_mpg_idle_release` secondes sans commande du boîtier de commande (par défaut 30, 0 = jamais), puis repris par la commande normale suivante du boîtier de commande, qui est alors abandonnée silencieusement (`wasDiscardedForToken()`) ; le bouton reste disponible pour le contrôle manuel. `give_token_b` est désactivé sauf si `firmware_status` vaut Idle / Alarm (`machineAllowsTokenRelease()`, l'écran s'abonne également à `firmware_status`). Voir `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.
- **Affichage en lecture seule grblHAL** : icône de titre `read_only_s` lorsque le caractère affiché est `R` (définie à la création et dans `updateDisplayForStatus()`) ; libellé de détail série / BT (débit, adresse BT) coloré par `linkDetailColor()` : désactivé tant que le transport est inactif, avertissement lorsqu'il est connecté mais pas sur `C`, normal une fois sur `C`.

```mermaid
stateDiagram-v2
    [*] --> WiFi_Down : transport_char_ ≠ 'C'
    [*] --> WiFi_Up : transport_char_ == 'C'

    WiFi_Down --> WiFi_Down : connect_telnet_b affiché mais désactivé
    WiFi_Up --> CNC_Disconnected : server_char_ == '?'
    WiFi_Up --> CNC_Connected : server_char_ == 'C' ou 'R' ou 'T'
    WiFi_Up --> CNC_AuthFailed : server_char_ == 'A'

    CNC_Disconnected --> CNC_Connected : appui → socketClient.connect()
    CNC_Connected --> CNC_Disconnected : appui → socketClient.disconnect()
    CNC_AuthFailed --> InputScreen : appui → saisir les identifiants
```

**Changements a14 (compilations client CNC IP) :**

- **Aucun serveur enregistré :** le fait d'appuyer sur le bouton serveur (ou la connexion du WiFi pendant le flux de configuration WiFi, `open_server_scan_when_connected`) ouvre l'[écran de recherche de serveur](network_scan_screens.md) au lieu d'essayer de se connecter à rien.
- **Client en cours d'exécution vs arrêté :** `server_status` à lui seul ne permet pas de distinguer « nouvelle tentative » de « arrêté par l'utilisateur » (les deux renvoient `?` tant que la liaison TCP n'est pas établie), l'écran vérifie donc aussi si la tâche du client CNC IP est active. « En cours d'exécution » couvre connecté, lecture seule et nouvelle tentative ; un client arrêté par l'utilisateur est affiché comme non connecté, et non comme en cours de connexion. Après un appui, l'état du bouton est rafraîchi à partir de l'état du client, car `server_status` peut ne pas changer.
- **Repli vers la recherche de serveur :** tant que l'écran montre le client en train d'essayer d'atteindre son serveur, une minuterie à usage unique (`SERVER_AUTO_CONNECT_TIMEOUT_MS` = 20 s : une tentative TCP peut prendre 10 s + 5 s de délai de nouvelle tentative) est armée ; elle est désarmée dès que le serveur est connecté ou que le client est arrêté. À l'expiration, la recherche de serveur s'ouvre afin que l'utilisateur puisse confirmer ou choisir un autre serveur (le client continue d'essayer en arrière-plan).
- **Flux de configuration WiFi :** lorsque le WiFi se connecte après un changement de SSID (ce qui a bloqué la reconnexion automatique CNC), l'écran ouvre la recherche de serveur si aucun serveur n'est enregistré, sinon il se connecte à celui qui est enregistré avec le même repli.

### Bouton 2 — Retour (droite)

Toujours présent et toujours activé. Déclenche la chaîne standard `cleanup_timer → transition_timer` qui détruit cet écran en toute sécurité et navigue vers `config.return_screen` (généralement `ESP3DScreenType::main`).

### Ce que l'écran affiche (a14)

L'écran concerne uniquement la **liaison CNC** :

- La ligne WiFi est affichée et pilotée uniquement lorsque le WiFi porte la liaison CNC (sortie client socket / WebSocket), quel que soit le mode radio (dans le repli `wifi_ap_config`, l'utilisateur doit quand même voir l'état du WiFi pour le corriger). Avec une sortie série / UART Ext, le WiFi (telnet distant / débogage) reste invisible.
- L'étiquette d'état du serveur socket (telnet) n'est affichée qu'en WiFi STA avec une sortie client CNC WiFi.
- UART Ext utilise le réglage de la vitesse de la liaison série lorsque `UART_EXT_SAME_AS_SERIAL` est défini.
- L'ouverture de l'écran de recherche BT est encapsulée dans un `try` / `catch` ; l'écran s'enregistre avec `registerScreen(type, screen, prepareForDestruction)`.

---

## Flux de données d'abonnement

```mermaid
sequenceDiagram
    participant Transport as Tâche Transport (cœur 0)
    participant Values as ESP3DValues
    participant LVGL as Tâche LVGL (cœur 1)
    participant Screen as connectionStatusScreen

    Transport->>Values: set_value(connection_status, "C")
    Values->>Values: met la mise à jour en file
    LVGL->>Values: handle() - appelé à chaque tick LVGL
    Values->>Screen: onConnectionStatusUpdate(connection_status, "C")
    Screen->>Screen: transport_char_ = 'C'
    Screen->>Screen: updateDisplayForStatus()
    Screen->>Screen: updateButtonsForStatus()
    Screen->>LVGL: lv_label_set_text(title_label_, "Connecté")
    Screen->>LVGL: lv_obj_set_style_bg_color(title_section_, green)
    Screen->>LVGL: lv_obj_add_flag(spinner_, LV_OBJ_FLAG_HIDDEN)
    Screen->>LVGL: vb->update_button(0, &no_wifi_s, true)
```

> **Sécurité du thread** : Tous les appels `lv_obj_*` ont lieu sur la tâche LVGL (Core 1) car `ESP3DValues::handle()` est appelé depuis la minuterie de tick LVGL et les callbacks d'abonnement sont invoqués de manière synchrone depuis `handle()`. Les tâches de transport sur le Core 0 appellent uniquement `set_value()`, qui place la mise à jour dans un ring buffer thread-safe sans toucher aux objets LVGL.

---

## Cycle de vie de l'écran

```mermaid
flowchart TD
    A["connectionStatusScreen::create(config)"] --> B["Réinitialisation de l'état de transition\nmacro ESP3D_TRANSITION_RESET"]
    B --> C["Lecture des initiaux transport_char_ et server_char_\ndepuis ESP3DValues::get_value()"]
    C --> D["Configuration de 3 entrées virtual_button_conf_t"]
    D --> E["new GenericScreen - sans exception"]
    E --> F["Construction de l'arborescence des widgets LVGL\nbarre de titre, zone de contenu, étiquettes, indicateur"]
    F --> G["updateButtonsForStatus()"]
    G --> H["subscribe(connection_status)\nsubscribe(server_status)\nsubscribe(socket_server_status) - facultatif"]
    H --> I["UIManager::registerScreen()"]
    I --> J["Rattachement de LV_EVENT_DELETE → onScreenDestroy"]
    J --> K["Écran actif - réception des mises à jour en direct"]

    K --> L{L'utilisateur appuie sur Retour}
    L --> M["on_back_release()"]
    M --> N["cleanup_timer_cb\nESP3D_CLEANUP_TIMER_BODY"]
    N --> O["prepareForDestruction()\ndésabonnement de tous\nscreen_instance_->prepareForDestruction()\nmise à null de tous les pointeurs UI"]
    O --> P["transition_timer_cb se déclenche après\nESP3D_TRANSITION_SCREEN_DELAY_MS"]
    P --> Q["createScreen(return_screen)"]
    Q --> R["LV_EVENT_DELETE → onScreenDestroy\nUIManager::unregisterScreen()\ndelete screen_instance_"]
```

Le garde `prepareForDestruction()` (`is_prepared_for_destruction_` + `cleanup_executed_`) empêche le double désabonnement si un callback de minuterie et `onScreenDestroy` se déclenchent en rapide succession — un risque réel dans le modèle d'événements LVGL lors de transitions rapides. Ce motif est décrit en détail dans [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Flux d'authentification

### Échec d'authentification WiFi (`transport_char_ == 'A'`)

L'utilisateur a appuyé sur Btn 0 alors que le statut du transport est `'A'`. L'écran ouvre `inputScreen` en mode alphanumérique (mot de passe) et revient à `wifi_scan` une fois l'opération terminée.

```mermaid
sequenceDiagram
    participant User as Utilisateur
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (mot de passe)
    participant Network as ESP3DNetwork

    User->>Screen: appuie sur Btn 0 (icône unlock_b)
    Screen->>Screen: on_transport_release()
    Screen->>Screen: lit sta_password stocké depuis la NVS
    Screen->>IS: inputScreen::create(data)\nkeyboard=Alphanumeric, return=wifi_scan
    User->>IS: saisit le nouveau mot de passe → OK
    IS->>Network: writeString(sta_password, new_pwd)
    IS->>Network: setModeAsync(wifi_sta)
    Network-->>Screen: connection_status → 'T' puis 'C' ou 'A'
```

### Échec du code PIN Bluetooth / passkey BLE (`transport_char_ == 'A'`)

L'utilitaire `openBTPinInput()` sélectionne la longueur de PIN correcte (4 chiffres pour BT Classic HC-06, 6 chiffres pour le passkey BLE) et l'index du réglage NVS en fonction du client de sortie actif. Passer `allow_empty=true` autorise un PIN vide, ce qui signifie aucune authentification (SEC_NONE).

```mermaid
sequenceDiagram
    participant User as Utilisateur
    participant Screen as connectionStatusScreen
    participant IS as inputScreen (PIN)
    participant BT as BTSerialClient ou BTBleClient

    User->>Screen: appuie sur le bouton 0 (icône unlock_b)
    Screen->>Screen: openBTPinInput()
    Screen->>IS: show_pin_input(return_screen, title, stored_pin, ...)\nallow_empty=true pour le mode sans authentification
    User->>IS: saisit le PIN ou le code d'accès → OK
    IS->>BT: writeString(pin_setting, new_pin)
    IS->>BT: clearBondedDevices()
    IS->>BT: connect()
    BT-->>Screen: connection_status → 'T' puis 'C' ou 'A'
```

Voir [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) pour plus de détails sur les modes clavier PIN et alphanumérique.

---

## Relation avec ConnectionStatusComponent

Le `ConnectionStatusComponent` compact (défini séparément pour chaque variante de firmware CNC dans `main/display/cnc/fluidnc/components/`, `main/display/cnc/grbl/components/` et `main/display/cnc/grblhal/components/`) est un **widget intégrable léger** affiché à l'intérieur des écrans opérationnels (écran d'état, écran de jog, écran de sonde).

| Aspect | `ConnectionStatusComponent` | `connectionStatusScreen` |
|--------|---------------------------|--------------------------|
| Type | Widget en ligne (icône + spinner) | Modal plein écran |
| Rôle | Indicateur d'état passif | Hub interactif de diagnostic et d'actions |
| Boutons | Aucun — un appui ouvre cet écran | 3 boutons d'action adaptatifs |
| Navigation | Appui → ouvre l'écran `connection_status` | Bouton Retour → revient à `return_screen` |
| Statut suivi | `transport_char_` + `server_char_` | `transport_char_` + `server_char_` |
| Logique d'affichage | `compute_display_state()` | `computeDisplayChar()` (logique identique) |
| Nouvelle tentative d'authentification | Non disponible | Flux complet de saisie à nouveau du PIN / du mot de passe |

Lorsque l'utilisateur touche l'icône `ConnectionStatusComponent`, une minuterie déclenche `createScreen(ESP3DScreenType::connection_status)` avec l'écran parent défini comme `return_screen`, ce qui fait apparaître cette vue plein écran.

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(widget intégré)"] -- "appui → minuteur" --> SCREEN["connectionStatusScreen\n(ce module)"]
    SCREEN -- "Bouton Retour" --> PARENT["écran CNC parent\nprincipal / statut / jog"]
```

---

## Gardes de fonctionnalités au moment de la compilation

L'écran est compilé conditionnellement en fonction des fonctionnalités de transport actives. Seules les fonctionnalités activées contribuent du code :

| Symbole de préprocesseur | Effet sur cet écran |
|---------------------|-----------------------|
| `ESP3D_WIFI_FEATURE` | Active le bouton de transport WiFi, l'étiquette réseau (`WiFi: SSID`), `esp_wifi_sta_get_ap_info()` |
| `ESP3D_BT_SERIAL_FEATURE` | Active le flux connexion / déconnexion / PIN de BT Classic |
| `ESP3D_BT_BLE_FEATURE` | Active le flux connexion / déconnexion / passkey de BLE |
| `ESP3D_SOCKET_CLIENT_FEATURE` | Active le bouton central pour la connexion CNC par socket TCP |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | Active le bouton central pour la connexion CNC par WebSocket |
| `ESP3D_UART_EXT_FEATURE` | Active la connexion / déconnexion du module UART externe |
| `ESP3D_SOCKET_SERVER_FEATURE` | Ajoute `socket_label_` qui affiche l'état du serveur socket local (WiFi STA uniquement) |

> **Exclusion mutuelle** : `ESP3D_SOCKET_CLIENT_FEATURE` et `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` sont mutuellement exclusifs au niveau de la compilation, comme l'impose `cmake/sanity_check.cmake`. La logique du bouton central en tient compte : les builds BT masquent toujours Btn 1 ; les builds WiFi + Socket ne l'affichent que lorsque le client de sortie actif est un client IP. Voir [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la matrice de compatibilité complète.

---

## Décisions de conception et contraintes clés

### Aucun accès aux objets LVGL depuis les tâches d'arrière-plan

Tous les appels `lv_obj_*` (texte de l'étiquette, couleur, visibilité, spinner) ont lieu exclusivement à l'intérieur des callbacks d'abonnement et des callbacks de relâchement de bouton, qui s'exécutent tous les deux sur la **tâche LVGL (Core 1)**. Les tâches de transport sur le Core 0 appellent uniquement `ESP3DValues::set_value()`, qui place la mise à jour dans un ring buffer thread-safe sans toucher aux objets LVGL. C'est le motif obligatoire pour toutes les mises à jour de l'interface dans ce projet — voir la section sur les contraintes LVGL de `CLAUDE.md`.

### `prepareForDestruction()` avant la navigation

Tout chemin de code qui crée un nouvel écran (appui sur Retour, saisie du PIN, redirection vers la recherche WiFi) doit appeler `prepareForDestruction()` d'abord, ou le fournir comme callback `prepare_current_screen_destruction`. Cela désabonne tous les callbacks de valeur avant que l'arborescence d'objets LVGL ne commence à être détruite, ce qui empêche des callbacks de se déclencher sur une arborescence de widgets partiellement détruite pendant le délai de transition.

### Allocation `std::nothrow`

`GenericScreen` est alloué avec `new (std::nothrow)` pour empêcher les exceptions non attrapées dans le contexte LVGL. Une exception non attrapée dans un callback LVGL réinitialiserait la carte. Une allocation en échec est journalisée avec des diagnostics de la heap et la fonction retourne plus tôt, en laissant l'écran existant intact.

### Images d'icônes I4 — pas de recolorisation

L'icône `status_s` dans la barre de titre utilise le format d'image I4 (indexée sur 4 bits) de LVGL 9.2. Appliquer `image_recolor` avec `LV_OPA_COVER` sur des images indexées supprime silencieusement l'alpha des pixels, ce qui rend l'icône invisible. La palette est pré-calculée avec des pixels quasi blancs qui s'affichent correctement sur toutes les couleurs de fond de la barre de titre, sans nécessiter de recolorisation à l'exécution.

### Le spinner toujours dans la colonne flex

Le spinner est créé une seule fois lors de la création de l'écran et inséré dans la colonne flex du contenu. Il est affiché ou masqué avec `LV_OBJ_FLAG_HIDDEN` en fonction de `computeDisplayChar() == 'T'`. Cela évite le coût de création et de suppression d'objets LVGL à l'intérieur d'un callback d'abonnement qui se déclenche à chaque changement de statut.

### Étiquettes codées par couleur (WiFi + mode socket)

Dans les versions WiFi + socket/WebSocket, l'étiquette réseau et l'étiquette d'informations sur l'appareil utilisent un codage couleur à trois niveaux, mis à jour à chaque callback d'état :

- **Gris** (`ESP3D_DISABLED_COLOR`) : le WiFi n'est pas associé — l'hôte CNC est inaccessible.
- **Orange** (`ESP3D_INDICATOR_WARNING_COLOR`) : le WiFi est actif, mais le CNC n'est pas connecté.
- **Texte normal** (`ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`) : les deux couches sont connectées.

---

## Documentation associée

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Vue d'ensemble du système d'écrans, classe de base `GenericScreen`, registre d'écrans de UIManager
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Modèles de transition basés sur un timer : `cleanup_timer`, `transition_timer`, garde `prepareForDestruction()`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Protocole complet d'état de connexion (`U`, `T`, `C`, `?`, `A`), séquence d'initialisation partagée entre les transports
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — Modal de saisie PIN / mot de passe `inputScreen`, utilisé pour les flux de nouvelle tentative d'authentification
- [ui_components.md](ui_components.md) — `VirtualButtonsComponent`, `GenericScreen` et les autres composants d'interface web partagés
- [values.md](values.md) — Store observable `ESP3DValues`, API d'abonnement, modèle de sûreté des threads
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Règles d'exclusion mutuelle WiFi / BT / socket-client, budgets de ressources
