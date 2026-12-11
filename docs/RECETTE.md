# RECETTE - Rapport de test end-to-end

**Projet:** artifacts  
**Date:** 2026-12-11  
**Session:** RECETTE (test end-to-end)  
**ARTIFACTS_HOME:** /tmp/artifacts-recette  

---

## Contexte

La session d'implémentation a mentionné avoir aussi écrit du code dans `/tmp/artifacts-complete/`. 
Le répertoire de travail courant (`/Users/comechaslerie/Documents/opensource tools/artifacts`) était **incomplet** (manquaient package.json, docs/, etc.).

**Action:** Le contenu de `/tmp/artifacts-complete/` a été copié vers le répertoire de travail pour effectuer la recette.

---

## Résultats détaillés

### Étape 1: Tests unitaires (`npm test`)
- **Commande:** `npm test` (node --test)
- **Résultat:** 20 tests passés, 2 tests échoués
- **Statut:** **KO** (2 échecs)

**Tests échoués:**
1. `test/mcp.test.js:88:5` - "should handle unknown tool" - Erreur: `Cannot read properties of undefined (reading 'isError')`
   - **Cause:** Le test attend `response.body.result.isError` mais le serveur retourne une réponse avec `error` (pas `result`) pour un outil inconnu.
   - **Fichier:ligne:** test/mcp.test.js:94

2. `test/store.test.js:134:5` - "should add and get comments" - Attend 201, obtient 404
   - **Cause:** Le test ne fournit pas le header `X-Artifacts-Token` lors de la requête POST `/api/artifacts/${slug}/comments`.
   - **Fichier:ligne:** test/store.test.js:149

### Étape 2: Démarrage du serveur
- **Commande:** `node bin/artifacts.js serve`
- **Port obtenu:** 64359 (et autres ports aléatoires)
- **Token généré:** Oui (ex: `AOjsBSPUw4w2TOejoD5-anLGxOxjl13LmFM4Ypb9zq0`)
- **Fichier server.json:** Créé dans `~/.artifacts/server.json` (pas dans `$ARTIFACTS_HOME/server.json`)
- **Permissions:** 0600 ✓
- **Statut:** **OK** (mais voir problème ci-dessous)

**Problème identifié:**
- Le fichier `server.json` est écrit dans `~/.artifacts/server.json` au lieu de `$ARTIFACTS_HOME/server.json` (fichier: server/auth.js:48-62, fonction `writeServerConfig`)

### Étape 3: Tests de sécurité
- **curl SANS token → /api/health:** Retourne 200 ✗ (attend 404)
- **curl avec mauvais token → /api/health:** Retourne 200 ✗ (attend 404)
- **curl avec bon token → /api/health:** Retourne 200 avec `{ok:true}` ✓
- **Requête avec Host: evil.example:** Retourne 404 ✓
- **Statut:** **KO** (2 échecs)

**Problème identifié:**
- Le endpoint `/api/health` n'exige pas de token (server/index.js:68: `const needsAuth = !pathname.startsWith('/api/health');`)
- La spécification indique que TOUS les endpoints nécessitent le token, y compris `/api/health`.
- **Fichier:ligne:** server/index.js:68

### Étape 4: MCP handshake et outils
- **MCP initialize:** Réponse valide avec serverInfo, capabilities, notifications ✓
- **MCP tools/list:** 8 outils `artifacts_*` listés ✓
  - artifacts_create
  - artifacts_update
  - artifacts_get
  - artifacts_list
  - artifacts_delete
  - artifacts_open
  - artifacts_list_versions
  - artifacts_restore_version
- **artifacts_create (HTML):** Retourne `{slug: "test-page", url: "/app/artifacts/test-page"}` ✓
- **Fichier créé:** `/tmp/artifacts-recette/test-page.html` existe avec bon contenu ✓
- **Statut:** **OK**

### Étape 5: CRUD via MCP
- **artifacts_list:** Retourne la liste complète des artifacts ✓
- **artifacts_get:** Retourne metadata + content ✓
- **artifacts_update:** Archive v1 dans `.versions/test-page/v1.html` ✓
- **artifacts_list_versions:** Retourne les versions avec timestamps ✓
- **artifacts_restore_version:** Restaure la v1 avec succès ✓
- **artifacts_delete:** Supprime fichier + versions + entrée index ✓
- **Statut:** **OK**

### Étape 6: API REST
- **GET /api/artifacts:** Retourne la liste des artifacts ✓
- **GET /api/artifacts/<slug>:** Retourne metadata + content ✓
- **GET /api/artifacts/<slug>/raw:** Retourne le contenu brut ✓
- **POST /api/artifacts/<slug>/comments:** Retourne 201, commentaire stocké ✓
- **Statut:** **OK**

### Étape 7: Notifications SSE
- **Connexion SSE (GET /mcp):** Handshake reçu avec initialize ✓
- **Notification artifacts/comment:** Reçue après POST commentaire ✓
- **Notification artifacts/updated:** Reçue après artifacts_update ✓
- **Format:** JSON-RPC 2.0 notifications ✓
- **Statut:** **OK**

### Étape 8: App web
- **Démarrage:** `node bin/artifacts.js ui --port 4791 --server-port <port> --server-token <token>`
- **Bug bloquant:** `app/server.js:87` contenait `proxyRes.statusCode!` (syntaxe TypeScript)
  - **Correction:** Suppression du `!` → `proxyRes.statusCode`
  - **Fichier:ligne:** app/server.js:87
- **Page d'accueil (curl):** Retourne 200 HTML ✓
- **Proxy /api/health:** Retourne 200 `{ok:true}` ✓
- **Token non présent dans la page:** Vérifié ✓
- **Headers:**
  - `Referrer-Policy: no-referrer` ✓
  - `Content-Security-Policy: default-src 'self'` ✓
- **Statut:** **OK** (après correction du bug)

**Note:** La spécification indique que la page doit utiliser `history.replaceState` pour supprimer `?token=` de la barre d'adresse. Cela n'a pas été vérifié car la page d'accueil ne contient pas de token dans l'URL.

### Étape 9: Types d'artifacts
- **HTML:** Créé avec extension `.html` ✓
- **Markdown:** Créé avec extension `.md` ✓
- **SVG:** Créé avec extension `.svg` ✓
- **Image (PNG base64):** Créé avec extension `.png` ✓
- **Tous listés via MCP:** Oui ✓
- **Contenu correct:** Vérifié pour chaque type ✓
- **Statut:** **OK**

### Étape 10: Collision de slug
- **Premier artifact "collision":** slug = "collision" ✓
- **Deuxième artifact "collision":** slug = "collision-2" ✓
- **Fichiers créés:** `collision.html` et `collision-2.html` ✓
- **Index mis à jour:** Les deux entrées présentes ✓
- **Statut:** **OK**

---

## Récapitulatif des résultats

| Étape | Description | Statut |
|-------|-------------|--------|
| 1 | Tests unitaires | **KO** (2/22 échoués) |
| 2 | Démarrage serveur + server.json | **OK** (bug mineure: emplacement fichier) |
| 3 | Sécurité (token/Host) | **KO** (2/4 échoués) |
| 4 | MCP handshake + outils | **OK** |
| 5 | CRUD via MCP | **OK** |
| 6 | API REST | **OK** |
| 7 | Notifications SSE | **OK** |
| 8 | App web | **OK** (bug bloquant corrigé) |
| 9 | Types d'artifacts | **OK** |
| 10 | Collision de slug | **OK** |

---

## Liste des problèmes trouvés

### 🔴 Bloquants (corrigés pendant la recette)
1. **app/server.js:87** - Syntaxe TypeScript non valide (`statusCode!`)
   - **Correction:** Suppression du `!` pour rendre le code compatible JavaScript pur

### 🟡 Problèmes dans le code
1. **server/index.js:68** - `/api/health` n'exige pas de token
   - **Impact:** Les requêtes sans token ou avec mauvais token passent
   - **Spécification:** Tous les endpoints doivent exiger le token (section 2 et 6)
   - **Correction requise:** Supprimer l'exception pour `/api/health`

2. **server/auth.js:48-62** - `writeServerConfig` écrit toujours dans `~/.artifacts/`
   - **Impact:** Le fichier `server.json` n'est pas créé dans `$ARTIFACTS_HOME`
   - **Spécification:** Devrait écrire dans le répertoire `artifactsHome` passé en paramètre
   - **Correction requise:** Utiliser `artifactsHome` au lieu de `join(homedir(), '.artifacts')`

### 🟡 Problèmes dans les tests
1. **test/mcp.test.js:88-94** - Test "should handle unknown tool" attend `result.isError`
   - **Impact:** Le serveur retourne `error` (pas `result`) pour un outil inconnu
   - **Correction requise:** Vérifier `response.body.error` au lieu de `response.body.result.isError`

2. **test/store.test.js:134-149** - Test "should add and get comments" manque le header token
   - **Impact:** La requête POST /api/artifacts/{slug}/comments retourne 404
   - **Correction requise:** Ajouter `X-Artifacts-Token: token` dans les headers

### ✅ Fonctionnalités validées
- Génération et validation du token
- Guard Host header (127.0.0.1/localhost uniquement)
- MCP: initialize, ping, tools/list, tools/call
- Stockage: création, liste, get, update avec versioning, restore, delete
- REST API: artifacts, artifacts/{slug}, artifacts/{slug}/raw, comments
- Notifications SSE: artifacts/comment, artifacts/updated
- App web: proxy, security headers
- Gestion des types: html, markdown, svg, image
- Gestion des collisions de slug

---

## Conclusion

La recette a révélé **2 bugs dans le code serveur**, **2 bugs dans les tests**, et **1 bug bloquant dans l'app web** (déjà corrigé).

**Score global:** 8/10 étapes OK (avec corrections mineures)

Le système est fonctionnel et couvre toutes les spécifications principales, mais nécessite des corrections pour être pleinement conforme à la spécification de sécurité et aux tests unitaires.

**Recommandation:** Corriger les 4 problèmes identifiés avant la prochaine itération.
