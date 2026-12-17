---
title: "Module d'authentification"
---

# Module d'authentification

Documentation de référence pour `main/modules/authentication/`. Couvre les
structures de données, l'API complète de `ESP3DAuthenticationService`, la
mécanique des sessions, les réglages NVS et les points d'intégration. Pour le
cycle de vie du service, l'orchestration par `ESP3DNetworkServices` et la purge
défensive par service, voir
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Indicateur de fonctionnalité au moment de la compilation

```cmake
# CMakeLists.txt
option(ESP3D_AUTHENTICATION_FEATURE ...)
```

| `ESP3D_AUTHENTICATION_FEATURE` | Effet |
|---|---|
| **ON** | L'authentification complète basée sur les sessions est active. Les mots de passe et le délai d'expiration sont chargés depuis NVS. Toutes les API de gestion des sessions sont compilées. |
| **OFF** | Chaque vérification d'authentification renvoie inconditionnellement `ESP3DAuthenticationLevel::admin`. Aucune session, aucun mutex, aucune lecture NVS. Aucune surcharge à l'exécution. |

L'indicateur est vérifié par `#if ESP3D_AUTHENTICATION_FEATURE` dans tout le
module et dans chaque gestionnaire de commande (`esp0.cpp`, `esp550.cpp`,
`esp555.cpp`, `esp510.cpp`, …).

---

## Niveaux d'authentification

Définis dans `main/modules/authentication/esp3d_authentication_types.h` :

```cpp
enum class ESP3DAuthenticationLevel : uint8_t {
  guest,            // unauthenticated / unknown
  user,             // logged in as the user account
  admin,            // logged in as the admin account
  not_authenticated,
};
```

L'ordre `guest < user < admin` est utilisé implicitement par les gestionnaires
de commande — une commande exigeant `admin` rejette tout niveau inférieur.

Lorsque `ESP3D_AUTHENTICATION_FEATURE` est sur **OFF**, `getAuthenticatedLevel()`
renvoie toujours `admin`, quel que soit l'argument de mot de passe, donc toutes
les commandes sont accessibles sans identifiants.

---

## Structures de données

### `ESP3DAuthenticationRecord`

Défini dans `main/modules/authentication/esp3d_authentication_records.h`.
Actif uniquement lorsque `ESP3D_AUTHENTICATION_FEATURE` est sur ON.

```cpp
struct ESP3DAuthenticationRecord {
  ESP3DAuthenticationLevel level;   // granted level for this session
  int socket_id;                    // underlying socket fd (-1 = any)
  ESP3DClientType client_type;      // which service owns this session
  char session_id[25];              // 24-char hex string + NUL
  int64_t last_time;                // esp3d_hal::millis() at record creation
};
```

**`client_type`** permet de discriminer les sessions provenant de transports
différents qui partagent la même liste. Valeurs actuelles utilisées :

| `ESP3DClientType` | Service qui crée l'enregistrement |
|---|---|
| `webui` | Gestionnaire de connexion HTTP (`esp3d_login.cpp`), cookie `ESP3D_SESSIONID` |
| `webui_websocket` | Point de terminaison WebSocket `/ws` (`esp3dWsWebUiService`) |
| `websocket_server` | Point de terminaison WebSocket `/wsdata` (`esp3dWsServerDataService`) |
| `socket_server` | Serveur Telnet / socket brute (`esp3d_socket_server.cpp`) |

**`last_time`** est défini à `esp3d_hal::millis()` lors de la création de
l'enregistrement et actualisé à chaque activité, de sorte que les deux délais
sont des délais d'**inactivité** : le service HTTP l'actualise à chaque requête
authentifiée (et le `PING` de la WebUI sur `/ws`), les clients de flux à chaque
ligne ou trame reçue via `touchRecord()`.

**Coût mémoire** : ~50 octets par enregistrement (struct de taille fixe, aucune
allocation sur le tas par champ). Avec `MAX_SESSION_RECORDS = 10`, la liste des
sessions consomme au maximum ~500 octets de tas, y compris la surcharge des
nœuds `std::list` — acceptable même dans la configuration Bluetooth au pire cas
(~10 Ko de tas libre).

---

## `ESP3DAuthenticationService`

Singleton déclaré `extern` dans `esp3d_authentication.h` :

```cpp
extern ESP3DAuthenticationService esp3dAuthenthicationService;
```

L'instance est définie dans `esp3d_authentication.cpp`. Ne créez pas
d'instances supplémentaires — le mutex, la liste des sessions et les mots de
passe sont propres à l'instance.

### API du cycle de vie

| Méthode | Ce qu'elle fait |
|---|---|
| `begin()` | Lit `_admin_pwd`, `_user_pwd`, `_session_timeout` et `_stream_session_timeout` (a14) depuis NVS. Ne touche **pas** `_sessions`. |
| `handle()` | Appelle `purgeExpiredSessions()`. Appelée à chaque tour de boucle depuis `ESP3DNetworkServices::handle()`. |
| `end()` | Efface les mots de passe et appelle `clearAllSessions()`. |

Seul `ESP3DNetworkServices` les appelle — HTTP, WebSocket et le serveur de
socket ne les appellent pas directement. Voir
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
pour la séquence d'orchestration complète.

### Vérification des mots de passe

```cpp
ESP3DAuthenticationLevel getAuthenticatedLevel(const char *pwd = nullptr);
bool isAdmin(const char *pwd);
bool isUser(const char *pwd);
```

`getAuthenticatedLevel()` vérifie d'abord admin, puis user, et renvoie `guest`
si aucun ne correspond. `isAdmin()` et `isUser()` renvoient tous deux `false`
sur un argument `nullptr`. Avec la fonctionnalité sur OFF, ils renvoient
toujours `true` / `admin`.

Les mots de passe sont comparés avec `std::string::operator==` — correspondance
exacte, sensible à la casse et binaire par rapport à la valeur stockée dans NVS.

### Génération de l'ID de session

```cpp
const char *create_session_id(struct sockaddr_storage source_addr,
                               int socketId);
```

Génère une chaîne hexadécimale majuscule de 24 caractères à partir de **12
octets du générateur aléatoire matériel** (`esp_fill_random()`, 96 bits
aléatoires). Depuis a14, rien de prévisible n'y entre : pas de `millis()`, ni
d'IP ni de socket (l'ID précédent mélangeait 8 octets aléatoires avec 4 octets
de `millis()`). La longueur reste de 24, comme le vérifient l'analyseur de
cookie, `clearSession()` et l'établissement de la connexion `/ws`.
`esp_random()` est un vrai générateur aléatoire tant que le WiFi ou le BT est
actif, ce qui est toujours le cas lorsqu'une session réseau peut être créée.

Le résultat est écrit dans un tampon `static char[25]` — **non thread-safe et
non ré-entrant**. Les appelants doivent copier le pointeur renvoyé avant tout
autre appel. Les paramètres `source_addr` et `socketId` sont acceptés pour la
compatibilité de l'API mais ne sont pas utilisés.

### API de gestion des sessions

Toutes les méthodes sont des no-op ou renvoient des valeurs par défaut sûres
lorsque `ESP3D_AUTHENTICATION_FEATURE` est sur OFF.

#### Création

```cpp
bool createRecord(const char *sessionId, int socketId,
                  ESP3DAuthenticationLevel level,
                  ESP3DClientType client_type);
```

Renvoie `false` si `sessionId` est nul, vide ou plus long que 24 caractères.
Acquiert `_sessions_mutex`, puis :

1. Appelle `purgeExpiredSessions_nolock()` pour réduire la liste avant
   l'insertion.
2. Si `_sessions.size() >= MAX_SESSION_RECORDS` (10), évince l'enregistrement
   ayant le `last_time` le plus petit, tous types de clients confondus.
3. Ajoute le nouvel enregistrement à la fin de `_sessions`.

#### Lecture

```cpp
ESP3DAuthenticationRecord *getRecord(const char *sessionId);
ESP3DAuthenticationRecord *getRecord(int socketId,
                                     ESP3DClientType client_type);
```

Les deux renvoient un pointeur brut vers la liste, ou `NULL` en cas d'absence.
Le pointeur n'est valide que tant qu'aucun `clearSession()` ou
`clearAllSessions()` concurrent n'est en cours. Utilisez-le immédiatement, dans
la portée du même gestionnaire de requête.
`getRecord(-1, client_type)` correspond à n'importe quelle socket lorsque
`socketId == -1`.

#### Mise à jour

```cpp
bool updateRecord(int socketId, ESP3DClientType client_type,
                  ESP3DAuthenticationLevel newlevel);
```

Met à jour le champ `level` du premier enregistrement correspondant. Renvoie
`false` si aucune correspondance n'est trouvée.

#### Effacement — session unique

```cpp
bool clearSession(const char *sessionId);
bool clearSession(int socketId, ESP3DClientType client_type);
```

`clearSession(sessionId)` exige une chaîne de exactement 24 caractères ; renvoie
`false` sinon. `clearSession(socketId, client_type)` supprime **tous** les
enregistrements correspondant au couple et renvoie `true` si au moins un a été
supprimé.

#### Effacement — en masse

```cpp
void clearSessions(ESP3DClientType client_type);
void clearAllSessions();
```

`clearSessions(type)` est appelée par chaque service depuis son propre `end()`
pour purger son groupe. `clearAllSessions()` est appelée par
`ESP3DNetworkServices::end()`.

#### Vérifications sûres pour les flux (a14)

```cpp
bool touchRecord(const char *sessionId, ESP3DAuthenticationLevel &level,
                 int64_t *idle_ms = nullptr);
bool isValidSession(const char *sessionId, ESP3DClientType client_type);
uint64_t timeoutFor(ESP3DClientType client_type);
```

- `touchRecord()` : recherche, vérification de l'expiration et actualisation
  **sous un seul verrou**, afin qu'aucun pointeur d'enregistrement ne quitte le
  service. Renvoie `true` et le niveau lorsque la session est valide (son
  minuteur d'inactivité redémarre ; `idle_ms` donne le temps d'inactivité avant
  cette actualisation, utilisé pour la réponse au `PING` de la WebUI). Un
  enregistrement expiré pas encore purgé par `handle()` est effacé et `false`
  est renvoyé. Utilisée par les services WebSocket et telnet à chaque ligne /
  trame.
- `isValidSession()` : vérification en lecture seule d'une session de ce type de
  client ; ne redémarre **pas** le minuteur (utilisée par les vérifications
  périodiques de `/ws` : ni les données sortantes ni une vérification ne doivent
  maintenir une session en vie).
- `timeoutFor()` : le délai du flux pour `socket_server` (telnet) et
  `websocket_server` (`/wsdata`), qui n'ont pas de keepalive comme le `PING` de
  la WebUI ; le délai HTTP pour les autres types de clients.

Voir [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
pour le modèle par ligne.

#### Compte

```cpp
uint8_t activeSessionsCount(ESP3DClientType type);
```

Renvoie le nombre d'enregistrements pour le type de client donné. Ne distingue
pas les enregistrements expirés mais pas encore purgés des enregistrements
actifs.

### Expiration et éviction des sessions

Deux politiques indépendantes bornent la liste des sessions :

| Politique | Déclencheur | Règle |
|---|---|---|
| **Expiration basée sur le temps** | Périodique via `handle()` → `purgeExpiredSessions()` | Supprime tout enregistrement pour lequel `millis() − last_time ≥ timeoutFor(client_type)`. Un délai de `0` désactive l'expiration uniquement pour ce type de session. |
| **Éviction par capacité** | Sur `createRecord()` lorsque `size >= 10` | Évique l'enregistrement ayant le `last_time` le plus petit, quel que soit le type de client. |

Le getter de délai convertit les minutes stockées en millisecondes :

```cpp
uint64_t getSessionTimeout()       { return 60 * 1000 * _session_timeout; }        // HTTP / WebUI
uint64_t getStreamSessionTimeout() { return 60 * 1000 * _stream_session_timeout; } // telnet, /wsdata
```

Les deux se règlent avec `[ESP510]` (`HTTP=` / `STREAM=`, en minutes, 0–255).
Depuis a14, la purge ne renvoie plus tôt lorsque le délai HTTP est de 0 : chaque
enregistrement est vérifié par rapport à son propre délai.

### Sécurité des threads

`_sessions_mutex` (un `pthread_mutex_t` POSIX) sérialise chaque lecture et
chaque écriture sur `_sessions`.

- Acquérir, traiter, libérer — aucun service externe n'est appelé tant que le
  mutex est détenu. Les appels à `esp3d_log` à l'intérieur du verrou sont
  acceptables.
- `purgeExpiredSessions_nolock()` est la variante sans verrouillage, appelée
  uniquement depuis `createRecord()` qui détient déjà le mutex.
- `getRecord()` renvoie un pointeur brut après avoir libéré le mutex. Il s'agit
  d'un résidu TOCTOU connu et accepté : les appelants utilisent le pointeur
  immédiatement dans le même gestionnaire de requête, où aucune purge
  concurrente n'est attendue. Les chemins de flux utilisent `touchRecord()` /
  `isValidSession()` à la place (aucun pointeur ne quitte le service).

---

## Réglages NVS

Actif uniquement lorsque `ESP3D_AUTHENTICATION_FEATURE` est sur ON.
Défini dans `main/core/includes/esp3d_settings_defs.inc` :

| Index de réglage | Type | Par défaut | Description |
|---|---|---|---|
| `esp3d_admin_password` | string | `"admin"` | Mot de passe de niveau admin |
| `esp3d_user_password` | string | `"user"` | Mot de passe de niveau user |
| `esp3d_session_timeout` | uint8 | `0` | Délai d'inactivité de la session HTTP en minutes ; `0` = jamais d'expiration |
| `esp3d_stream_session_timeout` (a14) | uint8 | `0` | Délai d'inactivité du flux (telnet, `/wsdata`) en minutes, clé NVS `auth_stream_to`, INI `[services] Stream_session_timeout` ; `0` = jamais d'expiration |

**Commandes ESP qui lisent/écrivent ces réglages :**

| Commande | Réglage touché |
|---|---|
| `ESP550` | Mot de passe admin (lecture/écriture) |
| `ESP555` | Mot de passe user (lecture/écriture) |
| `ESP510` | Délai d'expiration de session (lecture/écriture) |
| `ESP400` / `ESP401` | Vidage / écriture des réglages en masse (inclut les trois) |

`begin()` doit être appelé après toute modification d'un mot de passe ou
d'un délai afin de recharger les valeurs en mémoire depuis la NVS. Actuellement,
un redémarrage complet du réseau (`ESP3DNetworkServices::end()` + `begin()`)
est le seul chemin de code qui déclenche cela.

---

## Points d'intégration

### Service HTTP (`ESP3DHttpService`)

- Crée des sessions via `createRecord()` lorsqu'une connexion réussit ;
  l'identifiant de session est envoyé dans le cookie `ESP3D_SESSIONID`.
- Recherche les sessions via `getRecord(sessionId)` à chaque requête
  authentifiée.
- Appelle `clearSession(sessionId)` lors d'une déconnexion explicite.
- Appelle `clearSessions(ESP3DClientType::webui)` depuis son propre `end()`.

Les sessions HTTP reposent sur les cookies et survivent à la socket TCP
sous-jacente, ce qui explique pourquoi le nettoyage global dans
`ESP3DHttpService::end()` est nécessaire en complément de toute destruction
par socket.

### Service WebSocket (`ESP3DWsService`)

Deux instances partagent `ESP3DWsService`, distinguées par `authClientType()` :
`webui_websocket` pour `/ws`, `websocket_server` pour `/wsdata`.
`pushMsgToRxQueue()` appelle `createRecord()` et associe au `origin` du message
résultant le même `ESP3DClientType`, ce qui garantit que les réponses aux
commandes sont acheminées vers le bon point de terminaison plutôt que vers le
mauvais pool de diffusion. Chaque instance appelle
`clearSessions(authClientType())` depuis son propre `end()`.

Voir [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) § « Client types
sharing the session list » et [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
pour l'explication complète de l'acheminement.

### Serveur de sockets / Telnet (`ESP3DSocketServer`)

- Crée des sessions via `createRecord()` à la connexion
  (`ESP3DClientType::socket_server`).
- Recherche les sessions via `getRecord(socketId, socket_server)`.
- Appelle `clearSession(socketId, socket_server)` à la déconnexion.
- Appelle `clearSessions(ESP3DClientType::socket_server)` depuis son propre `end()`.

### Interface des paramètres

`onNetworkAuthClick` dans
`main/display/cnc/screens/settings_list_screen.cpp` lance l'écran de saisie du
code PIN pour modifier le mot de passe administrateur. Après l'enregistrement,
la valeur est écrite dans la NVS via `ESP550` ; un redémarrage complet du
réseau l'applique.

---

## Documentation associée

- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) — orchestration
  des services, séquençage de `begin()`/`end()`, purge défensive par service
  et correction de l'acheminement par type de client.
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — acheminement
  des points de terminaison WebSocket et manière dont `authClientType()` relie
  l'authentification à la distribution des messages.
- [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) — améliorations
  prévues de l'authentification WebSocket (brouillon `esp3d-v2`).
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — cycle de vie plus large
  des services réseau, qui pilote `ESP3DNetworkServices::begin()`/`end()`.
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — budget de tas mémoire
  et recommandations sur la fragmentation, utiles pour dimensionner la liste
  des sessions.
