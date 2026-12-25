---
title: "Écrans d'analyse réseau"
---

# Écrans d'analyse réseau

## Introduction

Le module **écrans d'analyse réseau** fournit trois écrans d'analyse et de sélection asynchrones qui permettent à l'utilisateur de découvrir et de configurer des cibles réseau directement depuis l'écran tactile du boîtier de commande. Chaque écran analyse un type de cible réseau différent, présente les résultats dans une liste défilante, puis enregistre le choix de l'utilisateur dans la NVS avant d'initier une connexion.

| Écran | Fichier | Garde de compilation | Cible |
|---|---|---|---|
| `wifiScanScreen` | `wifi_scan_screen.cpp` | `ESP3D_WIFI_FEATURE` | Points d'accès WiFi (802.11) |
| `scanBTScreen` | `scan_bt_screen.cpp` | `ESP3D_BT_SERIAL_FEATURE \|\| ESP3D_BT_BLE_FEATURE` | Appareils Bluetooth Classic / BLE |
| `serverScanScreen` | `server_scan_screen.cpp` | `ESP3D_IP_CNC_CLIENT_FEATURE` | Serveurs CNC découverts via mDNS |

Les trois écrans partagent un schéma structurel identique : une base `ListMenuScreen`, une tâche FreeRTOS d'analyse exécutée hors du thread LVGL, un minuteur de fin d'analyse interrogé périodiquement, un indicateur de chargement et trois boutons virtuels (**Sélection / Actualiser / Retour**). Les sections ci-dessous décrivent l'architecture commune, puis documentent les spécificités de chaque écran.

---

## Vue d'ensemble de l'architecture

```mermaid
graph TB
    subgraph UI_Framework["Framework UI (LVGL - Core 1)"]
        UM["UIManager"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph network_scan_screens["network_scan_screens (module actuel)"]
        WSS["wifiScanScreen\nwifi_scan_screen.cpp"]
        BTS["scanBTScreen\nscan_bt_screen.cpp"]
        SSS["serverScanScreen\nserver_scan_screen.cpp"]
    end

    subgraph Dependencies["Dépendances externes"]
        WIFI["ESP3DWifiClient\nesp3d_wifi_client.h"]
        BT_S["ESP3DBTSerialClient\nesp3d_bt_serial_client.h"]
        BT_B["ESP3DBTBleClient\nesp3d_bt_ble_client.h"]
        NET["ESP3DNetwork\nesp3d_network.h"]
        mDNS["ESP3DmDNS\nesp3d_mdns.h"]
        SOCK["ESP3DSocketClient\nesp3d_socket_client.h"]
        WS["ESP3DWebsocketClient\nesp3d_websocket_client.h"]
        SETT["ESP3DSettings\nesp3d_settings.h"]
        TRANS["ESP3DTranslationService"]
        INP["inputScreen"]
        MSG["messageBoxScreen"]
        CONN["connectionStatusScreen"]
    end

    LMS -->|hérite de| GS
    LMS -->|possède| LMC
    GS -->|possède| VBC
    GS -->|s'enregistre auprès de| UM

    WSS -->|instancie| LMS
    BTS -->|instancie| LMS
    SSS -->|instancie| LMS

    WSS -->|analyse via| WIFI
    WSS -->|vérifie le mode| NET
    WSS -->|mot de passe via| INP
    WSS -->|se connecte via| SOCK
    WSS -->|se connecte via| WS
    WSS -->|navigue vers| CONN

    BTS -->|analyse via| BT_S
    BTS -->|analyse via| BT_B
    BTS -->|vérifie le mode| NET
    BTS -->|code PIN via| INP

    SSS -->|découvre via| mDNS
    SSS -->|vérifie le mode| NET
    SSS -->|se connecte via| SOCK
    SSS -->|se connecte via| WS

    WSS -->|lit/écrit| SETT
    BTS -->|lit/écrit| SETT
    SSS -->|lit/écrit| SETT

    WSS -->|erreurs via| MSG
    BTS -->|erreurs via| MSG
    SSS -->|erreurs via| MSG

    WSS -->|i18n| TRANS
    BTS -->|i18n| TRANS
    SSS -->|i18n| TRANS
```

---

## Modèle de cycle de vie commun

Les trois écrans suivent le même cycle de vie, régi par les timers LVGL et les tâches FreeRTOS.

```mermaid
sequenceDiagram
    participant Caller as Caller (e.g. settings_list_screen)
    participant create_X as create()
    participant LVGL as LVGL / UIManager
    participant Task as FreeRTOS Scan Task
    participant Timer as scan_check_timer (250 ms)
    participant User as User

    Caller->>create_X: create()
    create_X->>create_X: validate radio mode
    create_X->>LVGL: new ListMenuScreen(initial "loading" item)
    create_X->>LVGL: registerScreen(type, screen, prepareForDestruction) + onScreenDestroy callback
    create_X->>create_X: onScreenCreated()
    create_X->>LVGL: lv_timer 500 ms → start_xxx_scan()

    note over LVGL: Screen visible, spinner shown, buttons hidden

    LVGL->>Task: esp3d_task_create_unpinned(scan_task)
    LVGL->>Timer: lv_timer_create(scan_check_timer_cb, 250ms)

    Task-->>Task: blocking scan (WiFi / BT / mDNS)
    Task-->>LVGL: scan_completed = true, vTaskDelete()

    Timer->>LVGL: scan_check_timer_cb fires
    LVGL->>LVGL: destroy_loading_spinner(), re-enable buttons
    LVGL->>LVGL: updateItemList(results), move_to_index(current)

    User->>LVGL: touch/encoder → select item OR press button

    alt Item confirmed (Select / touch)
        LVGL->>LVGL: save to NVS
        LVGL->>LVGL: initiate connection
        LVGL->>LVGL: ESP3D_TRANSITION_START → cleanup_timer_cb
    else Refresh
        LVGL->>LVGL: start_xxx_scan() (clear cache first)
    else Back
        LVGL->>LVGL: clear cache, ESP3D_TRANSITION_START → settings
    end

    LVGL->>LVGL: prepareForDestruction()
    LVGL->>LVGL: UIManager::unregisterScreen()
    LVGL->>LVGL: delete ListMenuScreen instance
```

---

## Transition d'écran et garde de destruction

Les trois écrans utilisent un ensemble cohérent de macros pour éviter les double-free et les conditions de course entre les callbacks LVGL et les transitions de navigation.

```mermaid
stateDiagram-v2
    [*] --> Created : "create()"
    Created --> Scanning : "onScreenCreated() + start_xxx_scan()"
    Scanning --> Displaying : "scan_check_timer_cb (scan_completed)"
    Displaying --> Confirming : l'utilisateur sélectionne un élément
    Confirming --> Destroying : "cleanup_timer_cb se déclenche - prepareForDestruction()"
    Displaying --> Destroying : "Bouton Retour - prepareForDestruction()"
    Scanning --> Error : "scan_result_valid=false - messageBoxScreen.show_error()"
    Error --> Destroying : l'utilisateur confirme

    Destroying --> [*] : "onScreenDestroy (LV_EVENT_DELETE) - delete ListMenuScreen"
```

Garde-fous clés du cycle de vie :

| Variable | Rôle |
|---|---|
| `is_prepared_for_destruction_` | Défini par `prepareForDestruction()` ; empêche la re-entrée via `ESP3D_PREPARE_DESTRUCTION_GUARD` |
| `cleanup_executed_` | Empêche le corps du nettoyage de s'exécuter plus d'une fois |
| `transition_timer` | Changement d'écran différé ; détruit par `cleanup_timer_cb` avant la création de l'écran suivant |
| `cleanup_timer` | Comble le vide entre le relâchement du bouton et la destruction ; créé par `ESP3D_TRANSITION_START` |

---

## Dépendances des composants

```mermaid
graph LR
    subgraph network_scan_screens
        WSS["wifiScanScreen"]
        BTS["scanBTScreen"]
        SSS["serverScanScreen"]
    end

    subgraph screen_base_infrastructure
        LMS["ListMenuScreen"]
        GS["GenericScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph modal_dialog_screens
        INP["inputScreen"]
        MSG["messageBoxScreen"]
    end

    subgraph connection_status_screen
        CONN["connectionStatusScreen"]
    end

    WSS --> LMS
    BTS --> LMS
    SSS --> LMS
    LMS --> GS
    LMS --> LMC
    GS --> VBC

    WSS --> INP
    BTS --> INP
    WSS --> MSG
    BTS --> MSG
    SSS --> MSG
    WSS --> CONN
```

> Voir [screen_base_infrastructure](screen_base_infrastructure.md) pour `ListMenuScreen`, `GenericScreen`, `ListMenuComponent` et `VirtualButtonsComponent`.
>
> Voir [modal_dialog_screens](modal_dialog_screens.md) pour `inputScreen` et `messageBoxScreen`.
>
> Voir [connection_status_screen](connection_status_screen.md) pour l'écran d'état post-connexion utilisé après la confirmation des identifiants WiFi.

---

## Structures de données

Chaque écran définit une `struct` privée qui contient les données propres à chaque élément. Cette struct est transmise de manière générique via l'API d'éléments de `ListMenuComponent` basée sur `void*` ; le callback d'affichage la reconvertit vers le type concret.

```mermaid
classDiagram
    class WifiApInfo {
        +string ssid
        +string signal_str
        +int32_t signal
        +bool is_protected
    }

    class BTDeviceInfo {
        +string address
        +string display
        +string signal_strength
    }

    class ServerInfo {
        +string hostname
        +string ip_addr
        +string port_str
        +uint32_t port_num
        +bool found
    }
```

`ServerInfo::found` (a14) vaut `false` pour le serveur enregistré ajouté à la liste, bien qu'il n'ait pas répondu au scan mDNS.

---

## Infrastructure de scan asynchrone partagée

Le flux de données suivant est identique pour les trois écrans. Seuls l'appel API bloquant et le type de résultat diffèrent.

```mermaid
flowchart TD
    subgraph LVGL_Thread["LVGL Thread (Core 1)"]
        A["start_xxx_scan()"] --> B["Clear list\nUpdate title to Scanning"]
        B --> C["create_loading_spinner\nHide all 3 buttons"]
        C --> D["esp3d_task_create_unpinned\n(xxx_scan_task, 4096 B stack)"]
        D --> E["lv_timer_create\n(scan_check_timer_cb, 250 ms)"]
        E --> F{scan_completed?}
        F -->|No - next tick| F
        F -->|Yes| G["stop_xxx_scan\ndestroy_loading_spinner\nShow all 3 buttons"]
        G --> H["updateItemList(results)\nmove_to_index(current_config)"]
    end

    subgraph FreeRTOS_Task["FreeRTOS Task (unpinned)"]
        T["Blocking scan API\nesp_wifi_scan_start\nbtClient.scan\nesp3dmDNS.servicesScan"] --> R["Build local result vector\nMove to static storage"]
        R --> S["scan_completed = true\nvTaskDelete(nullptr)"]
    end

    D -.->|creates| T
    S -.->|flag polled by| F
```

### Sécurité mémoire

Toutes les tâches d'analyse protègent la croissance du vecteur de résultats contre `std::bad_alloc`. En cas d'échec d'allocation, la boucle s'interrompt et les entrées collectées jusqu'ici sont affichées. Le `ListMenuScreen` est construit avec `new (std::nothrow)` puis validé avant son enregistrement auprès de `UIManager` ; un résultat nul laisse l'écran précédent intact.

```cpp
// Pattern used in all three scan tasks:
try {
    local_xxx.emplace_back(...);
} catch (const std::exception &e) {
    esp3d_log_e("OOM: %s — keeping %d entries", e.what(), local_xxx.size());
    break;
}
```

---

## Disposition des boutons

Les trois écrans utilisent la même configuration à trois boutons.

```
┌──────────┬──────────┬──────────┐
│  Select  │ Refresh  │   Back   │
│ (ok_b)   │(refresh_b│ (back_b) │
│ Button 0 │ Button 1 │ Button 2 │
└──────────┴──────────┴──────────┘
```

| Bouton | Son à l'appui | Action au relâchement |
|---|---|---|
| 0 – Sélection | `ESP3D_SELECTION_BEEP` | Appelle `onXxxItemClick` pour l'élément focalisé |
| 1 – Actualiser | `ESP3D_SELECTION_BEEP` | Vide le cache, relance l'analyse |
| 2 – Retour | `ESP3D_BACK_BEEP` | Vide le cache, transition vers `settings` |

Les trois boutons sont masqués via `show_button(N, false)` pendant l'analyse active, puis restaurés dans `destroy_loading_spinner()`.

---

## Écran d'analyse WiFi (`wifiScanScreen`)

### Objectif

Analyse les points d'accès 802.11 visibles, les affiche triés par intensité du signal (décroissant) et permet à l'utilisateur de se connecter en sélectionnant un point d'accès. Les réseaux protégés déclenchent une invite de mot de passe via `inputScreen`.

### Support des modes radio

L'écran protège sa création par une vérification du mode radio. Il gère trois états distincts du pilote WiFi au moment de l'analyse :

| Mode radio | État du pilote pendant l'analyse | Comportement |
|---|---|---|
| `wifi_sta` | STA en cours d'exécution | `esp_wifi_scan_start()` est appelé directement |
| `wifi_ap_config` | AP uniquement (`WIFI_MODE_AP`) | Bascule temporairement vers `WIFI_MODE_APSTA` ; restaure `WIFI_MODE_AP` après l'analyse |
| Tout (SSID vide / non initialisé) | Arrêté ou non initialisé | `esp_wifi_init()` + `set_mode(STA)` + `start()` complets ; détruit après l'analyse |

### Disposition des éléments de liste

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  MyNetwork                          75%  [lock]     │
│      OpenNetwork                        60%             │
│      AnotherAP                          30%  [lock]     │
└─────────────────────────────────────────────────────────┘
  ↑                                        ↑    ↑
  LV_SYMBOL_OK (active SSID)          signal  lock icon
```

- **SSID actif** (correspond à la valeur NVS `esp3d_sta_ssid`) : affiché avec `LV_SYMBOL_OK` en `ESP3D_INDICATOR_SUCCESS_COLOR`
- **Icône de verrou** (`ESP3D_SYMBOL_LOCK`) : affichée lorsque `authmode != WIFI_AUTH_OPEN`
- Les SSID longs sont tronqués avec `LV_LABEL_LONG_DOT` ; la largeur du libellé est réduite dynamiquement lorsque le pourcentage du signal et/ou l'icône de verrou sont présents

### Sélection et flux des identifiants

```mermaid
flowchart TD
    A[L'utilisateur sélectionne le point d'accès] --> B{Protégé ?}
    B -->|Non| C[Écrire le SSID dans la NVS\nEffacer le mot de passe dans la NVS]
    B -->|Oui| D[Enregistrer l'index de la sélection de liste\nLire le mot de passe actuel depuis la NVS]
    D --> E["inputScreen::show_text_input\n(Annuler revient à wifi_scan)"]
    E -->|onPasswordOK| F[Écrire le SSID + le mot de passe dans la NVS]
    C --> G["Écrire esp3d_radio_mode = wifi_sta\nsetModeAsync(wifi_sta)"]
    F --> G
    G --> H["Naviguer vers connectionStatusScreen\n(return_screen = settings,\nopen_server_scan_when_connected = true)"]
```

`open_server_scan_when_connected` (a14) : une fois le WiFi connecté, l'écran d'état de la connexion passe à l'écran de scan du serveur lorsque la sortie est un client CNC WiFi IP et qu'aucune adresse de serveur n'est encore enregistrée, afin que la configuration WiFi se poursuive avec le choix du serveur.

**Saisie manuelle (a14).** La première ligne de la liste est toujours une entrée « Saisie manuelle » (`APInfo::is_manual`), pour un SSID caché ou un point d'accès que le scan ne voit pas. OK ouvre un champ de texte prérempli avec le SSID enregistré ; `onManualSsidOK()` enregistre le SSID comme le fait une sélection dans la liste, puis `scheduleManualPasswordInput()` ouvre le champ de mot de passe depuis un minuteur court une fois l'écran de retour (un mot de passe vide est accepté : la sécurité d'un SSID saisi est inconnue). La fin du flux est la même que pour un AP listé. Annuler à n'importe quelle étape revient aux résultats du scan sans rien enregistrer.

> `setModeAsync()` est utilisé à la place du `setMode()` synchrone pour éviter de bloquer la tâche LVGL pendant toute la durée de la reconnexion WiFi (`xEventGroupWaitBits(portMAX_DELAY)`, jusqu'à 10 tentatives).

### Mise en cache des résultats de scan

`scanned_aps_` est **conservé** lors de la transition vers `inputScreen` afin que la liste soit restaurée instantanément sur Annuler. L'index `saved_selection_` rétablit le surlignage sur l'élément précédemment focalisé. Le cache n'est vidé que sur **Actualiser** ou **Retour**.

### Clés NVS écrites

| Index du paramètre | Valeur écrite |
|---|---|
| `esp3d_sta_ssid` | Selected AP SSID |
| `esp3d_sta_password` | Mot de passe (vide pour les réseaux ouverts) |
| `esp3d_radio_mode` | `wifi_sta` (assure que `begin()` se connecte automatiquement au prochain démarrage) |

### Tâche de scan

```mermaid
flowchart LR
    T["wifi_scan_task\n(FreeRTOS, unpinned)"] --> S["esp_wifi_scan_start\n(blocking, max 15 APs)"]
    S --> G["esp_wifi_scan_get_ap_records\nesp_wifi_clear_ap_list"]
    G --> F["Filter: getSignal > 0\nSort: descending by numeric RSSI"]
    F --> C["scanned_aps_ = std::move(local_aps)"]
    C --> R["Restore WIFI_MODE_AP if scan_was_ap_config\nStop/deinit driver if scan_started_driver"]
    R --> D["scan_completed = true\nvTaskDelete"]
```

---

## Écran de scan Bluetooth (`scanBTScreen`)

### Objectif

Recherche les appareils Bluetooth Classic (SPP) ou BLE (GATT) à proximité et permet à l'utilisateur d'en sélectionner un comme hôte CNC. Le BT Classic exige une confirmation de PIN (vide = `SEC_NONE`) ; le BLE se connecte directement en utilisant le mécanisme d'appairage propre à la pile.

Le retour vers l'écran des paramètres depuis le scan BT est encapsulé dans `try` / `catch` (a14) : une exception dans `createScreen()` est journalisée au lieu de terminer le programme. Chaque élément journalise son `signal_strength`.

### Compte à rebours

Comme la durée maximale du scan BT est connue (renvoyée par `getScanMaxDuration()`), l'étiquette du spinner affiche un compte à rebours en direct. Chaque tick de `scan_check_timer_cb` recalcule les secondes restantes à partir de `(scan_max_duration - elapsed_ms) / 1000` et met à jour l'étiquette.

### Disposition des éléments de liste

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  None                                               │
│ [✓]  FluidNC CNC  (currently connected, inserted)       │
│      Printer001                                  88%    │
│      OtherDevice                                 45%    │
└─────────────────────────────────────────────────────────┘
```

- **Aucun** (MAC `00:00:00:00:00:00`) : toujours en premier ; ne sélectionne aucun hôte
- **Appareil actuellement connecté** : s'il est absent des résultats du scan, il est inséré en position 1 sans pourcentage de signal
- Les appareils dont le nom est vide après `str_trim` sont écartés du jeu de résultats

### Flux PIN du BT Classic

```mermaid
flowchart TD
    A[L'utilisateur sélectionne un appareil BT Classic] --> B[Enregistrer selected_index_\nStocker pending_address_ et pending_name_]
    B --> C["Lire le PIN actuel depuis la NVS\ninputScreen::show_pin_input\n(allow_empty=true signifie SEC_NONE)"]
    C -->|onBtPinOK| D[Écrire le PIN dans la NVS\nÉcrire l'adresse MAC dans la NVS]
    D --> E["btSerialClient.clearBondedDevices\nbtSerialClient.connect"]
    E --> F["Naviguer vers les paramètres\nvia lv_timer 100 ms"]
    C -->|Annuler| G[Restaurer saved_selection_\nRevenir à la liste scan_bt]
```

### BLE Flow

La sélection BLE enregistre l'adresse immédiatement et appelle `btBleClient.connect()`. Aucun sous-écran n'est affiché. `refresh_visible_items()` met à jour sur place le marqueur d'appareil actif dans la liste existante.

### Saisie manuelle (a14)

Juste après « Aucun », la liste comporte une entrée « Saisie manuelle » (sentinelle d'adresse `MANUAL_ENTRY_ADDRESS = "manual"`, jamais une adresse BT valide), pour un hôte que le scan ne trouve pas. `openManualAddressInput()` ouvre un champ de saisie texte prérempli avec l'hôte enregistré ; `validateBTAddress` accepte `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` ou `AABBCCDDEEFF` (peu importe la casse) et refuse tout le reste (bip d'erreur). `onManualAddressOK()` conserve le nom enregistré lorsque l'adresse est celle qui est déjà enregistrée (`manualHostName()`), puis : **BLE** enregistre l'adresse et se connecte, comme pour un appareil listé ; **BT Serial** définit `manual_pin_pending_` et ouvre la saisie du PIN, puis enregistre l'adresse + le PIN et se connecte. Annuler à n'importe quelle étape revient au scan sans rien enregistrer. L'adresse de l'hôte enregistré est également modifiable depuis la liste des paramètres (« BT Host Address »).

### Clés NVS écrites

| Mode | Index de paramètre | Valeur |
|---|---|---|
| BT Serial | `esp3d_btserial_address` | Chaîne d'adresse MAC |
| BT Serial | `esp3d_btserial_pin` | Chaîne PIN (vide = `SEC_NONE`) |
| BT BLE | `esp3d_btble_address` | Chaîne d'adresse MAC |

### Tâche de scan

```mermaid
flowchart LR
    T["bt_scan_task\n(FreeRTOS, unpinned)"] --> S["btSerialClient.scan\nor btBleClient.scan\n(blocking)"]
    S --> F["Filter: non-empty trimmed name\nSort: RSSI descending"]
    F --> A["Prepend None\nInsert connected device at pos 1 if not in results"]
    A --> C["scanned_devices_ = std::move(local_devices)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

---

## Écran de scan des serveurs (`serverScanScreen`)

### Objectif

Découvre les serveurs CNC sur le LAN grâce à la découverte de services mDNS. Le type de service mDNS est choisi à la compilation :

- `ESP3D_SOCKET_CLIENT_FEATURE` → interroge `_telnet._tcp`
- `ESP3D_WS_CLIENT_SERVICE_FEATURE` → interroge `_ws._tcp`

L'utilisateur sélectionne un serveur découvert ; son adresse IPv4 résolue et son port sont enregistrés dans la NVS et une connexion est initiée.

### Disposition des éléments de liste

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  fluidnc.local                                23    │
│      grblhal-machine.local                        80    │
└─────────────────────────────────────────────────────────┘
  ↑                                                  ↑
  hostname (mDNS service name)                    port
```

- **Serveur actif** : `LV_SYMBOL_OK` lorsque l'IP et le port correspondent tous deux à `esp3d_socket_client_address` / `esp3d_socket_client_port`
- **Serveur enregistré qui ne répond pas (a14)** : lorsqu'un serveur est enregistré mais absent des résultats du scan, il est quand même ajouté en premier dans la liste, avec son IP comme nom, afin que l'utilisateur voie ce qui est configuré et puisse le confirmer ou le remplacer. Sa ligne affiche `LV_SYMBOL_WARNING` (couleur d'avertissement) au lieu de la coche, et son étiquette est estompée avec `LV_OPA_50` (opacité plutôt que couleur, puisque le style de sélection de la liste remplace les couleurs du texte des enfants, pas l'opacité)
- Le port est aligné à droite; le nom d'hôte est tronqué avec `LV_LABEL_LONG_DOT` si nécessaire

### Flux de sélection

```mermaid
flowchart TD
    A[L'utilisateur sélectionne un serveur] --> B["Écrire ip_addr dans\nesp3d_socket_client_address"]
    B --> C["Écrire port_num dans\nesp3d_socket_client_port"]
    C --> D{Déjà connecté\nà la même IP:port ?}
    D -->|Oui| E["Ignorer connect()\néviter la condition de concurrence TLSF/lwIP"]
    D -->|Non| F["esp3dSocketClient.connect()\nou esp3dWebsocketClient.connect()"]
    E --> G["ESP3D_TRANSITION_START\nnaviguer vers les paramètres"]
    F --> G
```

**Saisie manuelle (a14).** La première ligne est toujours une entrée « Saisie manuelle » (`is_manual`), pour un serveur sans mDNS (p. ex. un simple serveur Telnet). Elle ouvre la saisie de l'adresse (préremplie avec l'adresse enregistrée), puis — `manual_port_pending_`, adresse conservée dans `manual_address_` — la saisie du port (1–65535, préremplie avec le port enregistré). Les deux sont enregistrées et le boîtier de commande se connecte comme pour un serveur listé, puis l'écran revient aux paramètres. Annuler à n'importe quelle étape revient aux résultats du scan sans rien enregistrer.

> La garde « déjà connecté » empêche un plantage connu : appeler `connect()` sur un socket actif déclenche `closeSocket()` alors que lwIP est peut-être en train de livrer des paquets. Cela corrompt les pointeurs de blocs libres de TLSF et provoque une exception `StoreProhibited` quelques secondes plus tard.

### Clés NVS écrites

| Index de paramètre | Valeur |
|---|---|
| `esp3d_socket_client_address` | Chaîne IPv4 résolue |
| `esp3d_socket_client_port` | Numéro de port (uint32) |

### Tâche de scan

```mermaid
flowchart LR
    T["server_scan_task\n(FreeRTOS, unpinned)"] --> M["esp3dmDNS.servicesScan\n(_telnet or _ws, _tcp)\nblocking ~3 s"]
    M --> I["Iterate records\nExtract first IPv4 from mdns_ip_addr_t\nip4addr_ntoa then copy immediately"]
    I --> C["scanned_servers_ = std::move(local_servers)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

> `ip4addr_ntoa` renvoie un pointeur vers un tampon statique. La chaîne doit être copiée dans un `std::string` immédiatement afin d'éviter les bugs de pointeur obsolète.

---

## Flux de données complet de la configuration de connexion

```mermaid
flowchart TD
    Start([Écran des paramètres\nl'utilisateur touche l'entrée réseau]) --> Open["Ouvrir l'écran de scan\ncreate()"]
    Open --> Scan["La tâche de scan asynchrone démarre\n(délai de 500 ms)"]
    Scan --> List["Résultats affichés\ndans une liste défilable"]
    List --> Select[L'utilisateur sélectionne un élément]
    Select --> Sub{Identifiants requis ?}
    Sub -->|WiFi protégé| PW["inputScreen : mot de passe WiFi\n(saisie de texte)"]
    Sub -->|BT Classic| PIN["inputScreen : PIN\n(numérique, allow_empty)"]
    Sub -->|WiFi ouvert / BLE / Serveur| NVS[Écriture directe dans la NVS]
    PW -->|onPasswordOK| NVS
    PIN -->|onBtPinOK| NVS
    NVS --> Connect["Initier la connexion\nsetModeAsync / btClient.connect\nou socketClient.connect"]
    Connect --> Nav{Naviguer vers}
    Nav -->|WiFi| ConnStatus["connectionStatusScreen\nreturn_screen = settings"]
    Nav -->|BT série| SettingsScreen[écran des paramètres]
    Nav -->|BT BLE| ScanRefresh["Rafraîchir la liste sur place\nrester sur scan_bt"]
    Nav -->|Serveur| SettingsScreen
```

---

## Intégration dans le Screen System

```mermaid
graph TB
    subgraph common_screens
        SBI["screen_base_infrastructure\nListMenuScreen, GenericScreen"]
        MDS["modal_dialog_screens\ninputScreen, messageBoxScreen"]
        CSS["connection_status_screen"]
        SLS["settings_selection_screens"]
        NSS["network_scan_screens\ncurrent module"]
        SYS["system_lifecycle_screens"]
    end

    CNC["cnc_shared\nsettings_list_screen"] -->|opens| NSS
    NSS -->|returns to| CNC
    NSS -->|uses| SBI
    NSS -->|uses| MDS
    NSS -->|uses| CSS
```

**Points d'entrée** depuis `settings_list_screen.cpp` :

| Gestionnaire | Écran ouvert |
|---|---|
| `onWifiSSIDClick` / `onForgetWifiClick` | `wifiScanScreen::create()` |
| Sélection de l'hôte BT / `onForgetBTHostClick` | `scanBTScreen::create()` |
| `onServerAddressClick` | `serverScanScreen::create()` |

---

## Contraintes ESP32

| Préoccupation | Atténuation |
|---|---|
| **Règle du fil unique LVGL** | Tous les appels de scan bloquants s'exécutent dans des tâches FreeRTOS dédiées ; les objets LVGL ne sont touchés que depuis le rappel du timer de contrôle de 250 ms exécuté sur le Core 1 |
| **Fragmentation de la RAM** | Les vecteurs de résultats utilisent `emplace_back` avec `try/catch` ; `shrink_to_fit()` après vidage ; `ListMenuScreen` utilise `new (std::nothrow)` |
| **Diagnostics du tas** | Chaque `create()`, `prepareForDestruction()` et `onScreenDestroy()` journalise `esp_get_free_heap_size()` |
| **Taille de pile** | Les trois tâches de scan utilisent 4096 octets de pile via `esp3d_task_create_unpinned` |
| **État du pilote WiFi** | `wifiScanScreen` gère trois états du pilote : STA en cours d'exécution, AP seul (contournement APSTA pendant le scan) et non initialisé (init complète + démarrage, puis destruction après le scan) |
| **Crash de double connexion** | `serverScanScreen` vérifie `isConnected() && same IP:port` avant d'appeler `connect()` afin d'éviter une condition de concurrence connue dans l'allocateur TLSF/lwIP |
| **Exclusion mutuelle WiFi / BT** | Les deux ne peuvent pas être actifs simultanément sur cette carte ; la garde du mode radio dans `create()` empêche l'ouverture du mauvais écran de scan |

## Documentation associée

- [screen_base_infrastructure](screen_base_infrastructure.md) — `ListMenuScreen`, `GenericScreen`, `ListMenuComponent`, `VirtualButtonsComponent`
- [modal_dialog_screens](modal_dialog_screens.md) — `inputScreen` (saisie du mot de passe / du code PIN) et `messageBoxScreen` (boîtes de dialogue d'erreur)
- [connection_status_screen](connection_status_screen.md) — Écran d'état après la connexion WiFi, avec indicateur de connexion et nouvelle tentative en cas d'échec d'authentification
- [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Conception générale du système d'écrans et `UIManager`
- [screen_transitions_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Pattern de transition sûr basé sur les minuteurs (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`)
- [connection_management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Cycle de vie du transport, modes radio et états de connexion
- [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Exclusions de build WiFi vs BT et budgets RAM
- [`docs/features/mdns.md`](mdns.md) — Services enregistrés en mDNS (pertinent pour `serverScanScreen`)
- [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Fragmentation du tas, répartition de la RAM entre WiFi et BT
