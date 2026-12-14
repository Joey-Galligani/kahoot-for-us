# Entre nous — Kahoot de soirée

Application multijoueur web (Vercel/Render) avec questionnaire individuel, banque d'expériences, questions personnalisées, pronostics multi-sélection, révélations pilotées par l'administrateur et classement.

## Important : pourquoi Render est recommandé

Cette version utilise Node.js + SQLite pour rester simple à déployer sans créer de compte de base de données externe. **Déployez-la sur Render avec un disque persistant**. Vercel n'est pas recommandé pour cette version, car son système de fichiers est éphémère et SQLite ne convient pas à plusieurs instances serverless.

## Déploiement Render

1. Décompressez le ZIP et poussez le contenu du dossier dans un dépôt GitHub.
2. Sur Render, créez un **Web Service** relié à ce dépôt.
3. Runtime : Node. Build command : `npm install`. Start command : `npm start`.
4. Ajoutez les variables d'environnement :
   - `ADMIN_PASSWORD` : mot de passe privé de l'administrateur (choisissez-en un solide).
   - `SESSION_SECRET` : longue chaîne aléatoire.
   - `NODE_ENV` : `production`.
   - `DB_PATH` : `/var/data/kahoot.db`.
5. Ajoutez un **Persistent Disk** de 1 Go monté sur `/var/data`.
6. Déployez. Ouvrez l'URL Render.

Le serveur reconnaît le proxy HTTPS de Render afin que le cookie de session administrateur soit bien transmis au navigateur.

Le maître du jeu ouvre l'URL, entre le mot de passe admin et crée la partie. Il partage le lien participant/code avec les autres. **Le maître du jeu doit aussi ouvrir le lien participant dans un autre onglet/appareil et rejoindre avec son propre prénom** pour répondre au questionnaire et apparaître dans le classement.

## Fonctionnalités

- Banque de 50 expériences proposée à chaque joueur.
- Pour chaque question, l'administrateur choisit le type de réponse : oui/non, texte libre ou photo.
- Avant le lancement, l'administrateur peut modifier ou supprimer les questions du questionnaire.
- Pendant le questionnaire, chaque joueur ne voit que ses propres réponses. Une réponse texte/photo vide signifie qu'il n'est pas concerné.
- L'administrateur peut ajouter des expériences personnalisées avant le lancement.
- Les questions sont créées à partir des expériences signalées par au moins une personne et auxquelles tous les joueurs ont répondu.
- Pour les questions texte/photo, une réponse et son auteur sont tirés au sort. La réponse est affichée aux joueurs; l'auteur reste caché jusqu'à la révélation.
- Pour les questions oui/non, aucun participant n'est tiré au sort : les joueurs sélectionnent toutes les personnes qui ont répondu « oui ».
- Après la révélation de l'administrateur, l'auteur tiré au sort (texte/photo) ou la liste des personnes ayant répondu « oui » (oui/non) s'affiche, avec les pronostics exacts, incorrects ou en attente.
- Un pronostic oui/non est exact uniquement si la sélection correspond exactement à toutes les personnes ayant répondu « oui ». Pour les questions texte/photo, il faut choisir l'auteur tiré au sort.
- Score par question : 1 000 points pour un pronostic exact, 0 sinon. Le classement provisoire est mis à jour à chaque révélation; le classement final s'affiche à la fin de la partie.
- Jusqu'à 20 questions par partie.

## Limites / conseils

- Cette version est un MVP convivial, pas une plateforme de quiz à haute sécurité.
- Le maître du jeu participe en rejoignant la partie comme participant dans un deuxième onglet ou sur son téléphone.
- Les joueurs doivent terminer leur questionnaire avant le lancement.
- Les questions sans réponse positive (au moins un « oui », une réponse texte ou une photo) ne sont pas proposées.
- Les photos JPG, PNG et WebP sont compressées dans le navigateur (700 Ko maximum) et stockées dans la base SQLite.
- Changer le type de réponse d'une question efface les réponses déjà reçues pour cette question; les participants doivent les enregistrer de nouveau.
- Modifier le texte d'une question efface aussi les réponses déjà reçues à cette question.
- Les sessions peuvent être perdues lors d'un redémarrage du service : les données de partie restent sur le disque, mais les utilisateurs peuvent devoir se reconnecter. Pour une soirée, déployez et testez avant l'arrivée des invités.
- L'administrateur contrôle le déroulement depuis son espace et peut afficher le classement final après la dernière question.

## Développement local

```bash
npm install
ADMIN_PASSWORD=monmotdepasse SESSION_SECRET=une-longue-cle npm start
```

Puis ouvrez http://localhost:3000.
