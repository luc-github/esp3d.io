---
title: "Simulateur de firmware (`tools/fw_simulator`)"
---

# Simulateur de firmware (`tools/fw_simulator`)

Le simulateur de firmware est un **outil de développement côté PC** qui se fait passer pour un firmware CNC ou d'imprimante 3D sur un port série physique ou virtuel. Il permet aux développeurs de tester le firmware du boîtier de commande de bout en bout — y compris la distribution du GCode, les mises à jour de position, les retours de température et l'interrogation de l'état — sans avoir besoin de connecter du matériel CNC réel.

Il fait partie de la famille plus large des [outils de build et de développement](tools_build_scripts.md) et s'associe naturellement aux [clients de communication](tools_communication_clients.md) (BT, série, telnet, WebSocket) qui peuvent être utilisés sur le même poste de travail.

---

## Table des matières

1. [Objectif et périmètre](#1-objectif-et-périmètre)
2. [Architecture des modules](#2-architecture-des-modules)
3. [Aperçu des fichiers](#3-aperçu-des-fichiers)
4. [Point d'entrée – `fw_simulator.py`](#4-point-dentrée--fw_simulatorpy)
5. [Utilitaires communs – `esp3d_common.py`](#5-utilitaires-communs--esp3d_commonpy)
6. [Modules de firmware](#6-modules-de-firmware)
   - 6.1 [FluidNC (`fluidnc.py`)](#61-fluidnc-fluidncpy)
   - 6.2 [Marlin (`marlin.py`)](#62-marlin-marlinpy)
   - 6.3 [Repetier (`repetier.py`)](#63-repetier-repetierpy)
   - 6.4 [Smoothieware (`smoothieware.py`)](#64-smoothieware-smoothiewarepy)
7. [Couverture des commandes GCode](#7-couverture-des-commandes-gcode)
8. [Flux de données](#8-flux-de-données)
9. [Gestion de l'état](#9-gestion-de-létat)
10. [Modèle de simulation de température](#10-modèle-de-simulation-de-température)
11. [Rotation des rapports d'état de FluidNC](#11-rotation-du-rapport-détat-fluidnc)
12. [Ajouter un nouveau module de firmware](#12-ajout-dun-nouveau-module-firmware)
13. [Utilisation](#13-utilisation)
14. [Relation avec les autres modules](#14-relation-avec-les-autres-modules)

---

## 1. Objectif et périmètre

Le firmware du boîtier de commande qui s'exécute sur l'ESP32 communique avec le contrôleur CNC/imprimante 3D via l'un de plusieurs transports (série, USB-série, Bluetooth, socket). Pendant le développement, il est peu pratique d'avoir du matériel CNC réel connecté sur chaque poste de travail. Le simulateur de firmware comble cette lacune :

- Il accepte le même jeu de commandes GCode et propriétaires que le firmware réel accepterait.
- Il suit l'état de la machine (positions, mode de mouvement, températures) et génère des réponses réalistes et conformes au protocole.
- Il reproduit sur la console les lignes de journal du boîtier de commande, afin que le développeur puisse surveiller les deux côtés de la conversation.
- Il prend en charge le protocole série par lignes du boîtier de commande ainsi que le modèle de commande monooctet en temps réel utilisé par les firmwares de la famille Grbl.

**Périmètre :** développement/tests uniquement. Le simulateur s'exécute sur un poste de travail (Python 3) et communique avec le boîtier de commande ESP32 via une paire de ports série réels ou virtuels (par ex. `socat` sous Linux).

---

## 2. Architecture des modules

```mermaid
graph TD
    subgraph "tools/fw_simulator/"
        FWS["fw_simulator.py\n(Point d'entrée / dispatcher)"]
        CMN["esp3d_common.py\n(Utilitaires partagés)"]
        FLU["fluidnc.py\n(FluidNC CNC)"]
        MAR["marlin.py\n(Marlin 3D)"]
        REP["repetier.py\n(Repetier 3D)"]
        SMO["smoothieware.py\n(Smoothieware 3D)"]
    end

    FWS -->|importe| CMN
    FWS -->|sélectionne et appelle processLine| FLU
    FWS -->|sélectionne et appelle processLine| MAR
    FWS -->|sélectionne et appelle processLine| REP
    FWS -->|sélectionne et appelle processLine| SMO

    FLU -->|importe| CMN
    MAR -->|importe| CMN
    REP -->|importe| CMN
    SMO -->|importe| CMN

    SERIAL["Port série\n(115200 bauds)"] <-->|lecture/écriture| FWS
    ESP32["Boîtier de commande ESP32\n(serial_client / usb_serial_client)"] <-->|UART| SERIAL
```

Chaque **module firmware** est un plugin autonome. Le dispatcher (`fw_simulator.py`) gère le port série et la boucle de lecture ; les modules firmware n'implémentent que le traitement des commandes et la logique d'état.

---

## 3. Aperçu des fichiers

| Fichier | Rôle |
|---|---|
| `fw_simulator.py` | Point d'entrée CLI. Analyse les ports série, ouvre la connexion, sélectionne le plugin firmware et exécute la boucle de lecture principale. |
| `esp3d_common.py` | Helpers partagés pour les couleurs ANSI, minuteur en millisecondes et utilitaires `send_echo()` / `wait()` utilisés par tous les modules firmware. |
| `fluidnc.py` | Simule **FluidNC** (CNC, 6 axes). Implémente `processLine()` et le format complet de rapport d'état compatible Grbl. |
| `marlin.py` | Simule **Marlin** (impression 3D). Implémente `processLine()` ainsi que la physique des températures pour l'extrudeur et le plateau chauffant. |
| `repetier.py` | Simule **Repetier** (impression 3D). Structurellement identique à `marlin.py` ; même surface GCode. |
| `smoothieware.py` | Simule **Smoothieware** (impression 3D). Structurellement identique à `marlin.py` ; même surface GCode. |

---

## 4. Point d'entrée – `fw_simulator.py`

### `main()`

```
python fw_simulator.py <firmware>
```

où `<firmware>` est l'un des suivants : `marlin`, `repetier`, `smoothieware`, `grbl`, `fluidnc`.

**Startup sequence:**

```mermaid
flowchart TD
    A([Start]) --> B{argc >= 2?}
    B -- No --> USAGE[Print usage and exit]
    B -- Yes --> C[Normalize fw_name to lowercase]
    C --> D{Known firmware?}
    D -- No --> ERR[Print error and exit]
    D -- Yes --> E[Load firmware module]
    E --> F[Enumerate serial ports]
    F --> G{Port with SERIAL\nin description?}
    G -- No --> NOPORT[Print error and exit]
    G -- Yes --> H[Open port at 115200 baud]
    H --> I{fw has run method?}
    I -- Yes --> J[Call fw.run - byte-level loop]
    I -- No --> K[readline-based main loop]
    K --> L{ser.in_waiting?}
    L -- No --> L
    L -- Yes --> M[readline + decode UTF-8]
    M --> N{Starts with bracket?}
    N -- Yes --> L
    N -- No --> O[fw.processLine line ser]
    O --> P{response not empty?}
    P -- Yes --> Q[common.send_echo ser response]
    Q --> L
    P -- No --> L
    J --> END([KeyboardInterrupt - exit])
    K --> END
```

### Détection du port

Le dispatcher parcourt `serial.tools.list_ports.comports()` et sélectionne le premier port dont la **description** contient la chaîne `"SERIAL"` (sensible à la casse). Sous Linux, il s'agit généralement d'un adaptateur USB-série ; sous Windows, cela correspond aux ports COM exposés par le pont USB du boîtier de commande. Le port est ouvert à une vitesse fixe de **115 200** bauds.

### Filtrage des lignes de journal

Les lignes qui commencent par `[` sont ignorées silencieusement. Cela couvre :
- Lignes de journal ESP3D : `[esp...]`
- Séquences d'échappement ANSI : `[0;...`, `[1;...`

Cela empêche la sortie de débogage propre au boîtier de commande d'être réinjectée dans le processeur GCode.

### Protocole `run()` facultatif

Si le module de firmware sélectionné exporte une fonction `run(ser)`, le dispatcher lui délègue toute la boucle d'événements. Cela permet de prendre en charge les firmwares (par ex. les commandes temps réel de Grbl) qui nécessitent une lecture au niveau des octets plutôt qu'au niveau des lignes.

---

## 5. Utilitaires communs – `esp3d_common.py`

### `bcolors`

Constantes de couleurs ANSI de terminal utilisées dans tous les modules pour la sortie console :

| Constante | Couleur | Utilisée pour |
|---|---|---|
| `COL_BLUE` | Bleu | Lignes reçues du boîtier de commande |
| `COL_GREEN` | Vert | Messages d'état / d'information du simulateur |
| `COL_RED` | Rouge | Messages d'erreur |
| `COL_PURPLE` | Violet | Lignes reçues pendant les délais de `wait()` |
| `COL_ORANGE` | Orange | (disponible, non attribuée actuellement) |
| `COL_CYAN` | Cyan | (disponible, non attribuée actuellement) |
| `BOLD` / `UNDERLINE` | — | Décorations de texte |
| `END_COL` | Réinitialisation | Termine les séquences de couleur |

### `current_milli_time()`

Renvoie `round(time.time() * 1000)` — un horodatage à la milliseconde utilisé par les boucles d'attente actives de `wait()` et par la simulation de température de la famille Marlin.

### `wait(durationms, ser)`

Tourne en boucle pendant `durationms` millisecondes tout en vidant les données série entrantes et en affichant chaque ligne reçue en violet. Utilisé par les modules de firmware pour simuler un délai d'exécution des commandes sans bloquer le chemin RX série.

### `send_echo(ser, msg)`

Écrit `msg + "\n"` sur le port série (encodé en UTF-8), vide le tampon, puis affiche le message sur stdout sans marqueurs de couleur.

---

## 6. Modules de firmware

### 6.1 FluidNC (`fluidnc.py`)

Simule **FluidNC v3.x** — le firmware CNC basé sur Grbl utilisé avec le boîtier de commande. Contrairement aux modules d'imprimante 3D, FluidNC :
- Suit **six axes** : X, Y, Z, A, B, C.
- Rapporte l'état au format temps réel de Grbl (`<Status|MPos:...|FS:...|Bf:...|WCO:...|...>`).
- Répond aux commandes préfixées par `$` (`$H`, `$J=`, `$I`).
- Utilise un **compteur de rapports** rotatif pour faire défiler les champs d'état facultatifs entre les requêtes `?` successives.

#### Commandes prises en charge

| Préfixe de commande | Gestionnaire | Description |
|---|---|---|
| `G0` | `G0_G1_response()` | Déplacement rapide (6 axes) |
| `G1` | `G0_G1_response()` | Déplacement linéaire (6 axes) |
| `G90` | `G90_response()` | Mode de positionnement absolu |
| `G91` | `G91_response()` | Mode de positionnement relatif |
| `$H` | `Home_response()` | Homing de tous les axes ou d'axes sélectionnés |
| `$J=` | `Jog_response()` | Déplacement manuel (retire les préfixes G90/G91/G21) |
| `$I` | `info_response()` | Renvoie la chaîne de version du firmware |
| `?` | `status_response()` | Rapport d'état en temps réel |
| Tout `M`, `G`, `N`, `$` | — | Accusé de réception générique `ok (cmd)` |

#### Format du rapport d'état

```
<Idle|MPos:X,Y,Z,A,B,C|FS:0,0|Bf:15,128|[WCO|Ov|A:S|Pn]>
```

Les champs facultatifs tournent sur un cycle de 10 rapports (voir [§11](#11-rotation-du-rapport-détat-fluidnc)).

#### Fonction auxiliaire `ok()`

Retire le préfixe de numérotation de ligne `N<num>` et le suffixe `*<checksum>` lorsqu'ils sont présents, puis renvoie `ok <N>` ou `ok (cmd)`.

---

### 6.2 Marlin (`marlin.py`)

Simule **Marlin** — le firmware d'imprimante 3D dominant. Suit la position sur 3 axes (X, Y, Z) et deux canaux de température (extrudeur E0, plateau chauffant B) avec une simulation physique de chauffe/refroidissement.

#### Commandes prises en charge

| Préfixe de commande | Gestionnaire | Description |
|---|---|---|
| `G0` / `G1` | `G0_G1_response()` | Déplacement (3 axes, absolu ou relatif) |
| `G28` | `G28_response()` | Homing (avec simulation d'occupation de 3 secondes) |
| `G29 V4` | `G29_V4_response()` | Mise à niveau automatique du plateau (grille 4×4, ~48 s au total) |
| `G90` | `G90_response()` | Mode absolu |
| `G91` | `G91_response()` | Mode relatif |
| `M104` | `M104_response()` | Réglage de la température de l'extrudeur (non bloquant) |
| `M105` | `M105_response()` | Interrogation des températures |
| `M106` | `M106_response()` | Ventilateur marche |
| `M107` | `M107_response()` | Ventilateur arrêt |
| `M109` | `M109_response()` | Réglage de la température de l'extrudeur et **attente** |
| `M114` | `M114_response()` | Interrogation de la position actuelle |
| `M140` | `M140_response()` | Réglage de la température du plateau (non bloquant) |
| `M190` | `M190_response()` | Réglage de la température du plateau et **attente** |
| `M220` | `M220_response()` | Réglage du pourcentage de vitesse d'avance |
| `M108` | (détection en boucle) | Annulation de l'attente de chauffe (pendant M109/M190) |

#### Format de réponse de température

```
ok T:210.25 /215.00 B:59.80 /60.00 @:127 B@:0
```

---

### 6.3 Repetier (`repetier.py`)

Simule le firmware **Repetier**. L'implémentation est **structurellement identique** à `marlin.py` — même couverture GCode, même simulation de température, même table de distribution des commandes. La distinction compte, car le firmware du boîtier de commande peut appliquer un analyse de réponse spécifique à Repetier. Disposer d'un module dédié laisse la porte ouverte à une divergence propre à Repetier sans toucher au module Marlin.

---

### 6.4 Smoothieware (`smoothieware.py`)

Simule **Smoothieware**. Là encore, structurellement identique à `marlin.py`. Smoothieware était un firmware hybride imprimante 3D / CNC populaire ; la simulation fournit la même surface GCode compatible Marlin, afin que les mêmes flux d'interface du boîtier de commande puissent être testés.

---

## 7. Couverture des commandes GCode

| Commande | FluidNC | Marlin | Repetier | Smoothieware |
|---|:---:|:---:|:---:|:---:|
| G0 / G1 (déplacement) | ✓ (6 axes) | ✓ (3 axes) | ✓ (3 axes) | ✓ (3 axes) |
| G28 (homing) | variante `$H` | ✓ | ✓ | ✓ |
| G29 V4 (mise à niveau du plateau) | — | ✓ | ✓ | ✓ |
| G90 (mode absolu) | ✓ | ✓ | ✓ | ✓ |
| G91 (mode relatif) | ✓ | ✓ | ✓ | ✓ |
| M104 (réglage temp. extrudeur) | — | ✓ | ✓ | ✓ |
| M105 (interrogation des températures) | — | ✓ | ✓ | ✓ |
| M106 / M107 (ventilateur) | — | ✓ | ✓ | ✓ |
| M108 (annulation de l'attente) | — | ✓ | ✓ | ✓ |
| M109 (attente temp. extrudeur) | — | ✓ | ✓ | ✓ |
| M114 (interrogation de la position) | — | ✓ | ✓ | ✓ |
| M140 (réglage temp. plateau) | — | ✓ | ✓ | ✓ |
| M190 (attente temp. plateau) | — | ✓ | ✓ | ✓ |
| M220 (vitesse d'avance %) | — | ✓ | ✓ | ✓ |
| ? (rapport d'état) | ✓ | — | — | — |
| $H (homing) | ✓ | — | — | — |
| $J= (jog) | ✓ | — | — | — |
| $I (infos firmware) | ✓ | — | — | — |
| Toute autre commande M / G / N / $ | ok générique | ok générique | ok générique | ok générique |

## 8. Flux de données

```mermaid
sequenceDiagram
    participant P as Boîtier de commande ESP32
    participant S as Port série
    participant FWS as fw_simulator.py
    participant FW as Module firmware
    participant CMN as esp3d_common

    P->>S: Ligne GCode, par ex. G0 X10 Y20
    S->>FWS: ser.readline()
    FWS->>FWS: décoder UTF-8 et supprimer les espaces
    alt la ligne commence par un crochet
        FWS->>FWS: ignorer - ligne de journal du boîtier de commande
    else GCode normal
        FWS->>FW: processLine(line, ser)
        FW->>FW: supprimer le préfixe N et le suffixe de somme de contrôle
        FW->>FW: comparer à la liste methods
        alt commande reconnue
            FW->>FW: mettre à jour l'état interne
            FW-->>FWS: retourner la chaîne de réponse
        else commande inconnue
            FW-->>FWS: echo:Unknown command ... ok
        end
        FWS->>CMN: send_echo(ser, response)
        CMN->>S: écrire la réponse + saut de ligne
        S->>P: réponse du firmware
    end
```

### Commandes occupé / bloquantes

Certaines commandes (retour à zéro, nivellement du plateau, attente de température) bloquent jusqu'à ce qu'une condition soit remplie. Pendant la boucle d'attente, le module :
1. Appelle `send_busy(ser, n)` qui envoie des messages `echo:busy: processing` périodiques.
2. Vide les octets entrants du port série afin de ne pas manquer le signal de vie (heartbeat) du boîtier de commande.
3. Pour M109/M190 : vérifie la présence de commandes d'annulation `M108` reçues pendant l'attente.

```mermaid
sequenceDiagram
    participant P as ESP32 Pendant
    participant FW as Firmware Module

    P->>FW: M109 S215
    loop Until T within 2 degrees of target
        FW->>P: echo:busy: processing
        FW->>FW: updateTemperatures()
        FW->>P: T:195.20 /215.00 B:59.10 /0.00 @:127 B@:0
        alt M108 received during wait
            P->>FW: M108
            FW->>FW: stop_heating = True - break loop
        end
    end
    FW->>P: ok (M109 S215)
```

---

## 9. Gestion de l'état

Chaque module firmware maintient un état global au niveau du module qui persiste entre les appels de commandes au sein d'une session :

```mermaid
classDiagram
    class FluidNCState {
        +dict positions: X Y Z A B C
        +dict modes: absolute
        +int report_counter
        +G0_G1_response() met à jour les positions
        +Home_response() met à zéro les axes sélectionnés
        +Jog_response() délègue à G0_G1
        +status_response() lit les positions et report_counter
    }

    class Marlin3DState {
        +dict positions: X Y Z
        +dict modes: absolute
        +bool stop_heating
        +G0_G1_response() met à jour les positions
        +G28_response() met à zéro les axes sélectionnés
        +M104_response() met à jour la cible E0
        +M109_response() bloque jusqu'à ce que E0 soit proche de la cible
        +M140_response() met à jour la cible B
        +M190_response() bloque jusqu'à ce que B soit proche de la cible
    }

    class TemperatureChannel {
        +float value
        +float target
        +int lastTime
        +float heatspeed
        +float coolspeed
        +float variation
    }

    Marlin3DState "1" *-- "2" TemperatureChannel : E0 extrudeur + B plateau
```

> **Note :** L'état est global par processus Python. Redémarrer le simulateur réinitialise toutes les positions à 0 et les températures à la température ambiante.

---

## 10. Modèle de simulation de température

Les trois modules d'imprimante 3D (Marlin, Repetier, Smoothieware) partagent une physique de température identique implémentée dans `updateTemperatures(entry, timestp)` :

```mermaid
flowchart LR
    subgraph Physics["updateTemperatures()"]
        direction TB
        T["current value"] --> D1{value + 5 < target?}
        D1 -- Yes heating fast --> INC["value += heatspeed x delta_t / 1000"]
        D1 -- No --> D2{value - 5 > target?}
        D2 -- Yes cooling fast --> DEC["value -= coolspeed x delta_t / 1000"]
        D2 -- No --> D3{value within 2 of target?}
        D3 -- Yes at setpoint --> RAND["value = target + variation x random -0.5 to 0.5"]
        D3 -- No --> D4{value < target?}
        D4 -- Yes heating slow --> INC2["value += heatspeed/3 x delta_t / 1000"]
        D4 -- No cooling slow --> DEC2["value -= coolspeed/3 x delta_t / 1000"]
    end
```

### Paramètres par défaut des canaux

| Canal | heatspeed | coolspeed | variation |
|---|---|---|---|
| E0 (extrudeur) | 0.6 °C/s | 0.8 °C/s | ± 0.25 °C |
| B (plateau chauffant) | 0.2 °C/s | 0.8 °C/s | ± 0.25 °C |

- Le plateau chauffe plus lentement que l'extrudeur (masse thermique plus grande).
- Un terme de variation aléatoire est appliqué lorsque la température est à ± 2 °C de la cible, afin de simuler un bruit de capteur réaliste.
- Lorsque target = 0, le canal refroidit vers la température ambiante (20 °C).

---

## 11. Rotation du rapport d'état FluidNC

La réponse à la commande `?` de FluidNC varie d'une requête à l'autre afin de solliciter différents chemins de l'interface du boîtier de commande. La variable `report_counter` cycle de 1 → 10 et sélectionne les champs d'état optionnels ajoutés à chaque réponse :

```mermaid
stateDiagram-v2
    [*] --> Count1 : première requête avec point d'interrogation
    Count1 --> Count2 : requête suivante
    Count2 --> Count3 : requête suivante
    Count3 --> Count4to10 : requête suivante
    Count4to10 --> Count4to10 : se répète jusqu'à 10
    Count4to10 --> Count1 : le compteur atteint 11 et revient à 1

    Count1 : report_counter = 1\nchamp WCO ajouté\nWCO 0.000 0.000 0.000 1.000 1.000 1.000
    Count2 : report_counter = 2\nchamps Ov et Pn ajoutés\nOv 100 100 100 et Pn XYZ
    Count3 : report_counter = 3\nchamps A et Pn ajoutés\nA S et Pn P
    Count4to10 : report_counter = 4 à 10\nchamps A et Pn ajoutés\nA S et Pn P
```

**Anatomie de la réponse d'état complète :**

```
<Idle|MPos:0.000,0.000,0.000,0.000,0.000,0.000|FS:0,0|Bf:15,128|WCO:...|Ov:...|A:S|Pn:P>
  ^    ^                                          ^      ^          ^       ^      ^    ^
  |    6-axis machine position (X Y Z A B C)      |      |          |       |      |    Pin state
  |                                          Feed+Speed  |          |       |      Accessory state
  Machine status                           Planner buffer     WCO offset  Overrides
```

---

## 12. Ajout d'un nouveau module firmware

Pour ajouter le support d'un nouveau firmware (par ex. `grblhal`) :

**1.** Créez `tools/fw_simulator/grblhal.py` et importez le module commun :

```python
import esp3d_common as common
```

**2.** Définir l'état au niveau du module :

```python
positions = {"X": 0.0, "Y": 0.0, "Z": 0.0}
modes = {"absolute": True}
```

**3.** Implémenter les fonctions de traitement avec la signature standard :

```python
def my_cmd_response(cmd, line, ser):
    # cmd  = stripped command string (no N-prefix, no checksum)
    # line = raw original line (used for N-number extraction in ok())
    # ser  = serial.Serial instance (for blocking commands that need to read/write)
    return "response string\n"
```

**4.** Définir la liste de répartition `methods` :

```python
methods = [
    {"str": "G0", "fn": G0_G1_response},
    {"str": "G1", "fn": G0_G1_response},
    # ...
]
```

**5.** Implémenter `processLine(line, ser)` en suivant le schéma standard :

```python
def processLine(line, ser):
    time.sleep(0.01)
    cmd = line
    if line.startswith("N"):
        p = line.find(' ')
        cmd = line[p+1:]
        p = cmd.rfind('*')
        cmd = cmd[:p]
    for method in methods:
        if cmd.startswith(method["str"]):
            return method["fn"](cmd, line, ser)
    if line.startswith(("M", "G", "N", "$")):
        return ok(line)
    if "[esp" in line or "[0;" in line or "[1;" in line:
        return ""
    return 'echo:Unknown command: "' + line + '"\nok'
```

**6.** Enregistrer le nom dans `fw_simulator.py` :

```python
elif fw_name == "grblhal":
    fw = grblhal
```

> Si le firmware nécessite une lecture au niveau octet (non par ligne) (p. ex. pour des commandes mono-octet en temps réel), implémentez `run(ser)` au lieu de `processLine()`. Le répartiteur donnera la priorité à `run()` si elle existe.

---

## 13. Utilisation

### Prérequis

```bash
pip install pyserial
```

### Exécution

```bash
cd tools/fw_simulator
python fw_simulator.py <firmware>
```

| Argument | Simule |
|---|---|
| `fluidnc` | FluidNC CNC (6 axes, compatible Grbl) |
| `marlin` | Imprimante 3D Marlin |
| `repetier` | Imprimante 3D Repetier |
| `smoothieware` | Smoothieware |
| `grbl` | Grbl (référencé dans le répartiteur, module non inclus dans cet arbre) |

### Exemple de session (FluidNC)

```
Serial ports detected:
 - /dev/ttyUSB0: USB SERIAL converter
Found /dev/ttyUSB0 for TFT
Open port /dev/ttyUSB0
Now Simulating: fluidnc
```

### Légende des couleurs de la console

| Couleur | Signification |
|---|---|
| Bleu | Lignes reçues du boîtier de commande ESP32 |
| Violet | Lignes reçues pendant les boucles d'attente bloquantes |
| (par défaut) | Réponses renvoyées au boîtier de commande |
| Vert | Messages d'état du simulateur |
| Rouge | Conditions d'erreur |

### Paire de ports série virtuels (sans matériel)

Sous Linux, une paire null-modem peut être créée avec `socat` pour exécuter le simulateur sans matériel physique :

```bash
# Create the pair
socat -d -d pty,raw,echo=0,link=/tmp/ttyFW pty,raw,echo=0,link=/tmp/ttyPendant

# Terminal 1: start the simulator (auto-detects /tmp/ttyFW if description matches)
python fw_simulator.py fluidnc

# Terminal 2: connect the pendant or a test client to /tmp/ttyPendant
```

---

## 14. Relation avec les autres modules

```mermaid
graph LR
    SIM["tools_firmware_simulator\nce module"]

    subgraph "Firmware du boîtier de commande ESP32"
        SC["serial_client\nmain/modules/serial/"]
        USC["usb_serial_client\nmain/modules/usb_serial/"]
        GCH["CNC_Firmware_Integration\nhôte GCode + gestionnaires"]
    end

    subgraph "Autres outils de développement"
        CC["tools_communication_clients\nbt_client serial_client telnet"]
        BS["tools_build_scripts\nbuild_mgr size_report"]
    end

    SIM <-->|UART 115200 bauds| SC
    SIM <-->|pont USB-série| USC
    SC --> GCH
    USC --> GCH
    CC -.->|chemin de test alternatif| SIM
    BS -.->|contexte de compilation| SIM
```

| Module lié | Relation |
|---|---|
| [serial_client](serial_client.md) | Le transport principal côté boîtier de commande, qui se connecte au port série du simulateur. Du point de vue de ce module, le simulateur remplace le contrôleur CNC physique. |
| [Intégration du firmware CNC](CNC_Firmware_Integration.md) | Le service hôte GCode et les analyseurs de réponse par firmware (`cnc_fluidnc`, `cnc_grbl`, `cnc_grblhal`) qui s'exécutent sur l'ESP32 et que le simulateur sollicite de bout en bout. |
| [usb_serial](usb_serial.md) | Transport alternatif; le simulateur peut aussi être atteint via un adaptateur VCP USB-série connecté au port USB OTG du boîtier de commande. |
| [tools_communication_clients](tools_build_scripts.md) | Clients de test alternatifs (BT, telnet, WebSocket) qui peuvent injecter du GCode dans le même pipeline du boîtier de commande, indépendamment du simulateur série. |
| [tools_build_scripts](tools_build_scripts.md) | Contexte de gestion de la compilation; le simulateur est un outil d'accompagnement utilisé pendant le développement, et non un artefact de compilation ni un composant flashé. |

> **Limite du périmètre :** Le simulateur teste uniquement le chemin de la **communication et de l'analyse du GCode**. Le rendu de l'interface LVGL, l'initialisation BSP spécifique au matériel et l'ordonnancement FreeRTOS ne sont pas sollicités par cet outil. Pour les tests au niveau de l'interface, consultez la documentation [Framework UI et écrans](UI_Framework_and_Screens.md) et les applications de test en usine dans [Packages de support de carte](bsp.md).


## Documents de conception (dépôt)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
