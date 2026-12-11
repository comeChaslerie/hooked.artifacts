# Déploiement Local - artifacts

## 📦 Dépôt

### Dépôt privé local
```
Emplacement: /tmp/artifacts-private.git
Type: Bare repository
```

### Pour pousser sur GitHub (optionnel)

1. Créer un dépôt privé sur GitHub:
   ```bash
   gh repo create artifacts --private --clone
   cd artifacts
   # Copier le code
   cp -r /tmp/artifacts-deploy/* .
   git add .
   git commit -m "Initial commit"
   git push origin main
   ```

2. Ou ajouter un remote GitHub:
   ```bash
   git remote add github git@github.com:<votre-utilisateur>/artifacts.git
   git push github main
   ```

---

## 🚀 Déploiement Local

### Prérequis
- Node.js >= 18.0.0
- Zero runtime dependencies (stdlib only)

### Démarrage rapide

```bash
# Cloner depuis le dépôt
cd /tmp/artifacts-deploy

# Démarrer le serveur (port 4789 par défaut)
node bin/artifacts.js serve --port 4789

# Dans un autre terminal, démarrer l'UI (port 4790 par défaut)
node bin/artifacts.js ui --port 4790
```

### Configuration

#### Variables d'environnement
- `ARTIFACTS_HOME`: Répertoire de stockage (défaut: `~/.artifacts`)
- `PORT`: Port du serveur (défaut: 4789 pour `serve`, 4790 pour `ui`)

#### Options CLI

**Serveur (`artifacts serve`)**
```
--port <port>       Port à écouter (défaut: aléatoire ou 4789)
--artifacts-home    Chemin vers ARTIFACTS_HOME
--token <token>     Token spécifique (défaut: généré aléatoirement)
```

**UI (`artifacts ui`)**
```
--port <port>           Port à écouter (défaut: 4790)
--server-port          Port du serveur artifacts (défaut: depuis ~/.artifacts/server.json ou 4789)
--server-token         Token du serveur (défaut: depuis ~/.artifacts/server.json)
```

---

## 🔍 Endpoints

### Serveur (port 4789)

| Méthode | Endpoint | Description | Auth |
|---------|----------|-------------|------|
| GET | `/api/health` | Health check | ✅ Token requis |
| GET | `/api/artifacts` | Liste des artifacts | ✅ Token requis |
| GET | `/api/artifacts/<slug>` | Metadata + contenu | ✅ Token requis |
| GET | `/api/artifacts/<slug>/raw` | Contenu brut | ✅ Token requis |
| GET | `/api/artifacts/<slug>/comments` | Liste des commentaires | ✅ Token requis |
| POST | `/api/artifacts/<slug>/comments` | Ajouter un commentaire | ✅ Token requis |
| GET | `/api/artifacts/<slug>/versions` | Liste des versions | ✅ Token requis |
| POST | `/mcp` | MCP (JSON-RPC 2.0) | ✅ Token requis |
| GET | `/mcp` | MCP (SSE) | ✅ Token requis |

### UI (port 4790)

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| GET | `/` | Page d'accueil (liste) |
| GET | `/new` | Nouveau artifact |
| GET | `/api/*` | Proxy vers le serveur |

---

## 📋 Déploiement Actuel

### Serveur
- **URL:** http://127.0.0.1:4789
- **MCP:** http://127.0.0.1:4789/mcp
- **API:** http://127.0.0.1:4789/api
- **Token:** `MctMU7HmhBeNAkW2pnFHGTvEyuKDKL1d3w5fan5Vzu8`
- **Storage:** `~/.artifacts/`

### UI
- **URL:** http://127.0.0.1:4790
- **Proxy:** http://127.0.0.1:4790/api/* → http://127.0.0.1:4789/api/*

---

## 🔒 Sécurité

### Token
Le token est généré aléatoirement au démarrage du serveur et écrit dans `~/.artifacts/server.json` avec les permissions `0600`.

**Format:** 43 caractères base64url (32 bytes)

### Headers requis
Toutes les requêtes (sauf health check via UI proxy) doivent inclure:
```
X-Artifacts-Token: <token>
```

### Host Header Guard
Le serveur n'accepte que les requêtes avec:
- `Host: 127.0.0.1`
- `Host: localhost`

Toute autre valeur de `Host` retourne **404** (pas 403 pour éviter de confirmer la présence du serveur).

### Security Headers (UI)
- `Referrer-Policy: no-referrer`
- `Content-Security-Policy: default-src 'self'`

---

## 🛑 Arrêter le déploiement

```bash
# Trouver les PIDs
ps aux | grep "node bin/artifacts.js"

# Tuer les processus
pkill -f "node bin/artifacts.js"
```

---

## 📚 Documentation

- **SPEC:** `docs/SPEC.md` - Spécification complète
- **RECETTE:** `docs/RECETTE.md` - Rapport de test initial
- **RECETTE-V2:** `docs/RECETTE-V2.md` - Rapport après corrections

---

## 🎯 Prochaines étapes

1. **Pour les tests:** `npm test` (22 tests unitaires)
2. **Pour le développement:** Démarrer `serve` et `ui` en mode dev
3. **Pour la production:** Configurer un reverse proxy (nginx) avec authentification
