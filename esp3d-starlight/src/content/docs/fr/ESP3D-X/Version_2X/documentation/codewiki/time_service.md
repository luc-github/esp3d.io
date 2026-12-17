---
title: "Time Service — Référence ESP3D-X"
---

# Time Service — Référence ESP3D-X

Garde : `ESP3D_TIMESTAMP_FEATURE`

Le service d'heure gère la synchronisation de l'horloge système. Lorsqu'il est activé, il peut se synchroniser via NTP (heure Internet) ou accepter un horodatage fourni manuellement. Il appartient au groupe **Network & Web Services** et nécessite une connexion WiFi STA active pour fonctionner avec NTP.

---

## Fichiers

| Fichier | Rôle |
|---|---|
| `main/modules/time/esp3d_time_service.h` | Déclaration de la classe `TimeService` |
| `main/modules/time/esp3d_time_service.cpp` | Implémentation complète |

---

## Instance globale

```cpp
extern TimeService esp3dTimeService;
```

Un singleton unique défini dans le fichier `.cpp`. Tous les appelants utilisent directement cette instance.

---

## Déclaration de la classe

```cpp
class TimeService final {
 public:
  TimeService();
  ~TimeService();
  bool begin();
  void end();
  void handle();
  const char* getCurrentTime();
  const char* getTimeZone();
  bool updateTimeZone(bool fromsettings = false);
  bool setTime(const char* stime);
  bool setTimeZone(const char* stime);
  bool started();
  bool isInternetTime(bool readfromsettings = false);
 private:
  int _get_time_zone_offset_min();
  bool _started;
  uint64_t _dispatch_time;
  bool _is_internet_time;
  std::string _time_zone;
  std::string _server_url[CONFIG_LWIP_SNTP_MAX_SERVERS];
  uint8_t _server_count;
};
```

---

## Cycle de vie

### `begin()` → `bool`

1. Appelle `end()` sans condition afin de réinitialiser tout état précédent.
2. Applique le fuseau horaire courant via `updateTimeZone(true)`, quelle que soit la valeur du réglage d'heure Internet.
3. Si `esp3d_use_internet_time` n'est **pas** défini, retourne `true` immédiatement (mode manuel — fuseau horaire appliqué, SNTP non démarré).
4. Vérifie le mode réseau actif. NTP n'est démarré qu'en **mode WiFi STA** (`ESP3DNetworkMode::wifi_sta`). Tous les autres modes — off, AP, AP-config, AP-limited, BT-serial, BT-BLE — retournent `false`.
5. Charge les URL des serveurs NTP depuis les clés NVS `esp3d_time_server1`, `esp3d_time_server2`, `esp3d_time_server3` (jusqu'à `CONFIG_LWIP_SNTP_MAX_SERVERS` serveurs ; les chaînes vides sont ignorées).
6. Configure `SNTP_OPMODE_POLL` et `SNTP_SYNC_MODE_IMMED`, enregistre chaque serveur, puis appelle `esp_sntp_init()`.
7. Enregistre le tick de départ dans `_dispatch_time` pour lancer le compte à rebours du délai d'expiration.

### `handle()`

Appelé depuis la boucle principale de l'application. Actif uniquement lorsque `_started` vaut `true` et `_dispatch_time != 0` (en attente de la synchronisation NTP).

**Intervalle d'interrogation :** tous les `TIMEOUT_NTP_REFRESH` = **5 000 ms**.

À chaque interrogation :
- Appelle `time(nullptr)` et vérifie si le résultat est postérieur à 1970 (`> 0`).
- Si l'heure est valide : met en forme l'horodatage et le pousse vers `ESP3DValuesIndex::status_bar_label` (lorsque `ESP3D_HAS_STATUS_BAR` est défini), puis définit `_dispatch_time = 0` pour arrêter l'interrogation.
- En cas de délai d'expiration (`elapsed > TIMEOUT_NTP_REQUEST` = **180 000 ms**) : journalise l'échec, définit `_dispatch_time = 0` et s'arrête sans nouvelle tentative.

### `end()`

Arrête SNTP (`esp_sntp_stop()`) s'il avait été démarré, réinitialise tous les membres privés à leurs valeurs par défaut et définit `_started = false`.

---

## Constantes de temporisation

| Constante | Valeur | Objectif |
|---|---|---|
| `TIMEOUT_NTP_REQUEST` | 180 000 ms (3 min) | Attente maximale d'une synchronisation NTP réussie après `begin()` |
| `TIMEOUT_NTP_REFRESH` | 5 000 ms | Intervalle entre les vérifications d'interrogation de `handle()` |

---

## Configuration NTP

| Clé de réglage NVS | Signification |
|---|---|
| `esp3d_use_internet_time` | `true` = synchronisation NTP ; `false` = manuel uniquement |
| `esp3d_time_server1` | URL du serveur NTP principal |
| `esp3d_time_server2` | URL du serveur NTP secondaire |
| `esp3d_time_server3` | URL du serveur NTP tertiaire |

SNTP est configuré avec :
- `SNTP_OPMODE_POLL` — interrogation périodique
- `SNTP_SYNC_MODE_IMMED` — applique l'heure reçue immédiatement (pas d'ajustement progressif)

---

## Gestion du fuseau horaire

### Format de stockage (clé NVS `esp3d_timezone`)

```
+HH:MM   east of UTC   (e.g. "+05:30" for IST)
-HH:MM   west of UTC   (e.g. "-05:00" for EST)
```

### Inversion du signe POSIX

La variable d'environnement POSIX `TZ` utilise le **signe opposé** à la convention du décalage UTC. `updateTimeZone()` inverse le signe avant d'appeler `setenv("TZ", ...)` / `tzset()` :

| Valeur NVS | Chaîne `TZ` résultante |
|---|---|
| `+05:30` | `GMT-5:30` |
| `-05:00` | `GMT+5:00` |
| `+00:00` | `GMT-0:00` |

### `updateTimeZone(bool fromsettings = false)` → `bool`

- `fromsettings = true` : lit d'abord `esp3d_timezone` depuis NVS.
- `fromsettings = false` (par défaut) : utilise le membre en cache `_time_zone`.
- Valide que la chaîne correspond au format `[+-]HH:MM`.
- Appelle `setenv("TZ", converted, 1)` puis `tzset()`.
- Retourne `false` si le format est invalide ou si `setenv` échoue.

### `setTimeZone(const char* stime)` → `bool`

Stocke la chaîne dans `_time_zone` et appelle `updateTimeZone()`. Ne persiste **pas** dans NVS — l'appelant doit enregistrer dans les réglages si une persistance est nécessaire.

### `getTimeZone()` → `const char*`

Retourne `_time_zone.c_str()`. Valide jusqu'à l'appel suivant de `setTimeZone()` ou de `end()`.

### `_get_time_zone_offset_min()` → `int` (privé)

Retourne le décalage du fuseau horaire en **minutes**, avec le signe négatif pour les zones `+` (convention POSIX). Utilisé par `setTime()` pour calculer le `timeval` correct lors de l'application d'un horodatage fourni manuellement.

---

## Heure manuelle

### `setTime(const char* stime)` → `bool`

Analyse une chaîne d'horodatage ISO-8601 et règle l'horloge système via `settimeofday()`.

Formats acceptés :
- `%Y-%m-%dT%H:%M:%S` (avec les secondes)
- `%Y-%m-%dT%H:%M` (sans les secondes)

Tout suffixe de fuseau horaire présent dans la chaîne est ignoré ; c'est le décalage `_time_zone` stocké qui est appliqué via `_get_time_zone_offset_min()`.

Retourne `false` si l'analyse échoue.

---

## Sortie de l'heure courante

### `getCurrentTime()` → `const char*`

Retourne l'heure locale courante mise en forme comme suit :

```
%Y-%m-%d %H:%M:%S
```

Exemple : `"2026-09-01 14:32:07"`

> **Avertissement :** la valeur retournée pointe vers un **tampon statique** interne. Elle est écrasée à chaque appel et n'est **pas thread-safe** entre plusieurs appelants concurrents.

---

## Intégration à la barre d'état

Lorsque `ESP3D_HAS_STATUS_BAR` est défini, `handle()` pousse la chaîne d'heure mise en forme vers le système observable après une synchronisation NTP réussie :

```cpp
esp3dValues.set(ESP3DValuesIndex::status_bar_label,
                getCurrentTime(),
                ESP3DValuesCbAction::Update);
```

Cette mise à jour est déclenchée une seule fois — immédiatement après la réception de la première heure valide — et non à chaque tick d'interrogation.

---

## Contraintes de mode réseau

Le démarrage de NTP dépend du mode réseau au moment où `begin()` est appelé :

| Mode réseau | NTP démarré |
|---|---|
| `wifi_sta` | Oui |
| `wifi_ap` | Non |
| `wifi_ap_config` | Non |
| `wifi_ap_limited` | Non |
| `off` | Non |
| `bt_serial` | Non |
| `bt_ble` | Non |

Dans tous les modes autres que STA, `begin()` retourne `false`. Le fuseau horaire est néanmoins appliqué sans condition.

---

## Interrogation de l'état

| Méthode | Retourne |
|---|---|
| `started()` | `true` si `begin()` a réussi et que `end()` n'a pas encore été appelé |
| `isInternetTime(bool readfromsettings = false)` | `true` si le mode NTP est actif ; lit depuis NVS lorsque `readfromsettings = true` |

---

## Résumé des clés de réglage

| Clé | Lue par |
|---|---|
| `esp3d_use_internet_time` | `begin()`, `isInternetTime()` |
| `esp3d_timezone` | `updateTimeZone()` |
| `esp3d_time_server1` | `begin()` |
| `esp3d_time_server2` | `begin()` |
| `esp3d_time_server3` | `begin()` |

Toutes les lectures passent par [ESP3DSettings](config_file.md) (adossé à NVS).

---

## Modules liés

| Module | Relation |
|---|---|
| [Gestion de la connexion](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Fournit le mode réseau actif interrogé dans `begin()` pour conditionner le démarrage de NTP |
| [ESP3DSettings](config_file.md) | Lectures NVS pour les cinq clés de réglage |
| [ESP3DValues](values.md) | Reçoit la poussée de `status_bar_label` après une synchronisation NTP réussie |
| [mDNS](mdns.md) | Diffuse `time = "ntp"` / `"manual"` dans l'enregistrement TXT `_device-info._tcp` |
