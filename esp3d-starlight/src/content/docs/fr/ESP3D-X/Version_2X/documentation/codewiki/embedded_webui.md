---
title: "embedded_webui"
---

# embedded_webui

## Aperçu

Le module **embedded_webui** (`embedded/`) est la page web intégrée minimale servie directement depuis la flash de l'ESP32 par [http_service](http_service.md). Elle fournit une interface de secours sans installation — console de terminal, explorateur de fichiers et mise à jour du firmware/ressources — lorsque le paquet complet ESP3D-WEBUI 3.0 n'est pas installé sur l'appareil.

Il s'agit d'un projet JavaScript/webpack simple (sans framework) volontairement minuscule : la version de production produit un **unique `index.html` gzippé** qui doit rester **sous 15 KB**, fonctionner **entièrement hors ligne** et ne charger **aucune ressource externe**. Version actuelle de la page : `3.0.0.a6`.

> **Module parent :** [Network_&_Web_Services](Network_and_Web_Services.md) — la page est servie par le serveur HTTP du firmware depuis `main/embedded/index.html.gz` et consomme ses points d'accès REST/WebSocket.

---

## Aperçu de l'architecture

```mermaid
flowchart LR
    subgraph Browser["Navigateur"]
        PAGE["index.html + index.js\n(bundle monolithique)"]
    end

    subgraph Firmware["Firmware ESP32"]
        HTTP["http_service\nserveur HTTP"]
        CMD["esp3d_commands\n[ESP800] / /command"]
        FS["filesystem\nFS flash / SD"]
        UPD["update_service\nOTA + ui_resources"]
        WSS["websocket_server\nendpoint /ws"]
        AUTH["authentication\n/login"]
    end

    PAGE -->|"GET /command?cmd=[ESP800]"| CMD
    PAGE -->|"GET/POST /files · /sdfiles"| FS
    PAGE -->|"POST /updatefw"| UPD
    PAGE -->|"ws://host/ws (asynchrone)"| WSS
    PAGE -->|"POST /login"| AUTH
    HTTP -->|"sert index.html.gz"| PAGE
```

---

## Structure des sources

| Chemin | Rôle |
|------|------|
| `embedded/src/index.html` | Coque HTML — panneaux, modale de connexion, identifiants d'éléments utilisés par le JS |
| `embedded/src/index.js` | **Tout le comportement à l'exécution** (987 lignes, regroupé par webpack) |
| `embedded/src/menu.js` | Liens externes du menu supérieur (dépôt du firmware, dépôt WebUI, wiki) |
| `embedded/src/style.css` | Styles, extraits et intégrés en ligne au moment de la compilation |
| `embedded/config/webpack.prod.js` | Compilation de production → HTML unique en ligne → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | Configuration du serveur de développement (`npm run dev`) |
| `embedded/config/server.js` | Backend local de développement (express + express-ws, simule l'API du firmware) |
| `embedded/config/buildassets.js` | Post-compilation : gzippage du favicon, copie de `index.html.gz` dans `main/embedded/` |
| `embedded/tools/format_sources.py` | Utilitaire de mise en forme des sources |

---

## Séquence de démarrage (découverte `[ESP800]`)

1. `window.onload` branche tous les écouteurs d'événements, puis appelle `getFWData()`.
2. `getFWData()` émet `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` valide l'enveloppe `{status, cmd, data}`, puis configure l'interface à partir de `json.data` :
   - `Authentication == "Enabled"` → afficher le lien de connexion
   - `FWVersion` → libellé de version (le clic ouvre `/config`)
   - `FlashFileSystem` / `SDConnection` → afficher le panneau de fichiers (repli sur `/sdfiles` s'il n'y a pas de FS flash)
   - `WebUpdate` → afficher le panneau de mise à jour du firmware ; `WebUpdateResources` → afficher le sélecteur de cible de ressources d'UI
   - `HostPath`, `Hostname` (→ `document.title`), `RadioMode` (détection du portail captif → avertissement « environnement limité »)
4. Démarrage du WebSocket (voir ci-dessous), puis `SendFileCommand("list", "all")` remplit l'explorateur de fichiers.

---

## Domaines fonctionnels

### Console de terminal
- Panneau repliable ; saisie `GET /command?cmd=<text>` ; réponse rendue via `processCmdJson` (JSON formaté, texte brut sinon ; `ESP3D says: command forwarded` est filtré).
- Tampon circulaire des **300 dernières lignes**, défilement automatique optionnel.

### Explorateur de fichiers
- Point d'accès : `GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...` où `fspath` vaut `/files` (flash) ou `/sdfiles` (repli SD).
- Affiche la barre d'état (total/utilisé/jauge d'occupation), les répertoires (taille `-1`) puis les fichiers, triés sans distinction de casse ; navigation via `currentPath`, entrée « Up.. », suppression par élément avec confirmation.
- Le clic sur un fichier l'ouvre dans un nouvel onglet. Si `index.html(.gz)` est détecté à `HostPath`, le **lien WebUI** apparaît (passerelle vers l'ESP3D-WEBUI complet).
- Téléversement multi-fichiers : `POST <fspath>` avec `FormData` — chaque fichier est précédé d'un champ `<path><name>S` portant sa taille afin que le firmware puisse vérifier l'intégrité ; barre de progression via `upload.progress`.

### Mise à jour du firmware et des ressources d'UI
- `POST /updatefw` (OTA du firmware) ou `POST /updatefw?partition=ui_resources` (partition de ressources), avec le même contrat `FormData` à préfixe de taille.
- Succès du firmware → compte à rebours (40 s) puis rechargement de la page ; succès des ressources → "Please restart device".

### Authentification
- Connexion modale : `POST /login` avec les champs de formulaire `USER` / `PASSWORD` / `SUBMIT=yes` ; toute réponse HTTP **401** déclenche `handle401()` (réaffiche la modale, masque tous les panneaux). Voir [authentication](authentication.md).

### Canal WebSocket
- **Mode asynchrone** (par défaut) : `ws(s)://<same host>/ws`, sous-protocole `webui-v3` — géré par [websocket_server](websocket_server.md).
- **Mode synchrone (ancien)** : `ws://<WebSocketIP>:<WebSocketPort>` d'après les champs `[ESP800]`.
- Les trames binaires sont décodées en texte et ajoutées au terminal ; messages de contrôle texte : `currentID` (identifiant de session), `activeID` (déconnecte la page si un autre client a pris le relais), `ERROR` (interrompt un téléversement en cours).
- Fermeture non propre / erreur → `finalizeServerDisconnect()` (masque l'interface, indique "(disconnected)" dans le titre) ; fermeture propre → tentative de reconnexion après 3 s.

### Détection du portail captif
`isLimitedEnvironment()` compare l'hôte de la page à des domaines de vérification de connectivité connus (Android/Apple/Microsoft) lorsque `RadioMode == "AP"` et avertit l'utilisateur de naviguer plutôt vers l'adresse IP réelle de la carte.

---

## Chaîne de compilation

```bash
npm run build   # = npm run pack && npm run convert-assets
```

1. **`pack`** — webpack de production : Babel (`preset-env` + core-js), extraction du CSS, `HtmlWebpackPlugin` + plugins de script/css en ligne → un seul fichier HTML, minifié, puis `CompressionPlugin` → `dist/index.html.gz`.
2. **`convert-assets`** — `buildassets.js` gzippage le favicon et copie `index.html.gz` vers **`main/embedded/index.html.gz`**, où le serveur HTTP du firmware le récupère.

Développement : `npm run dev` lance webpack-dev-server ainsi que le backend simulé express (`config/server.js`).

---

## Dépendances

| Consomme | Fourni par |
|---|---|
| Capacités JSON `[ESP800]`, `/command` | [esp3d_commands](esp3d_commands.md), [gcode_host](gcode_host.md) |
| Serveur HTTP, service de fichiers statiques | [http_service](http_service.md) |
| WebSocket asynchrone `/ws` | [websocket_server](websocket_server.md) |
| `/login`, flux 401 | [authentication](authentication.md) |
| Actions `/files`, `/sdfiles` | [filesystem](filesystem.md) |
| `/updatefw` OTA + partition de ressources | [update_service](update_service.md) |

## Documents de conception connexes (dépôt)

- [Embedded WebUI — inventaire des fonctions](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_function_inventory.md)
- [Embedded WebUI — flux de compilation et contrat JSON/API](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_build_and_json_flow.md)
- [Embedded WebUI — risques de réécriture et anti-patterns](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_rewrite_risks_and_antipatterns.md)
- [README de docs/embedded](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/README.md)


## Documents de conception (dépôt)

- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
