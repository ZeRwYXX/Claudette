# Claudette

Assistant de développement RP (FiveM) qui tourne en local avec Ollama, plus un centre de contrôle Windows.

**Build ZOX · dev by zerwyx**

## Télécharger

Les versions compilées sont dans les [Releases](https://github.com/ZeRwYXX/Claudette/releases) :

- `Claudette-Setup-x.y.z.exe` : installateur classique
- `Claudette-Installateur-x.y.z.msi` : paquet MSI
- `Claudette-Portable-x.y.z.exe` : version portable, sans installation

Les mises à jour automatiques passent par les Releases de ce dépôt.

## Lancer depuis les sources

Il faut Node.js 18 ou plus récent.

```powershell
npm install
npm start
```

## Compiler

```powershell
npm run dist
```

Les fichiers sortent dans `dist/`.

## Publier une version

1. Change `version` dans `package.json`.
2. Lance `npm run dist`.
3. Crée une Release GitHub avec le tag `vX.Y.Z` et joins les trois fichiers de `dist/` (Setup, MSI, Portable).
   Si tu la marques comme pré-version, seul le canal bêta la reçoit.

## Accès depuis le téléphone

L'accès à distance passe par un relais que tu héberges toi-même. Mets son adresse dans
Paramètres > Accès web (téléphone) > Réglages avancés. Si tu ne mets aucune adresse, l'accès à distance reste désactivé.

## Structure

- `src/main` : processus principal Electron (agent, Ollama, FiveM, PC, web, mises à jour)
- `src/renderer` : interface
- `src/remote` : application web du téléphone
- `resources/defaults` : réglages par défaut et outils livrés avec l'app
