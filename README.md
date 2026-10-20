# Agenda

Agenda personnel (PWA) synchronisé avec Google Agenda, pensé pour la garde alternée.

En ligne : https://cryborg.github.io/Agenda/

## Ce qui change par rapport à Google Agenda

Dans Google Agenda, un événement de plusieurs jours qui commence à 19:00 est affiché en haut, comme une journée entière, avec juste « 19:00 » écrit dessus. Impossible de voir d'un coup d'œil chez qui sont les enfants vendredi à 18:00.

Ici, les événements longs (journée entière, ou horaires de 24 h et plus) sont dessinés **à leur position réelle dans le temps** :

- **Bandeau du haut (vues jour, 3 jours, semaine) et vue mois** : une barre qui commence vendredi à 19:00 démarre aux 19/24 de la case du vendredi. Deux gardes qui se passent le relais à 19:00 partagent la même ligne et se touchent exactement à l'heure du changement. L'heure de début est à gauche de la barre, l'heure de fin à droite.
- **Rails dans la grille horaire** : un trait vertical coloré, à gauche de chaque jour, montre heure par heure l'événement long en cours (désactivable dans les paramètres).
- Un événement court qui passe minuit (concert de 22:00 à 01:00) reste dans la grille, coupé sur les deux jours.

## Autres fonctions

- Vues Jour, 3 jours, Semaine, Mois ; mini-calendrier ; navigation au clavier (`t` aujourd'hui, `j`/`k` ou flèches, `d`/`x`/`w`/`m` pour les vues, `c` pour créer).
- Création par cliquer-glisser dans la grille (ou appui sur un créneau au téléphone), modification, suppression, déplacement vers un autre agenda.
- Événements récurrents : modifier ou supprimer une seule occurrence ou toute la série ; créer une récurrence (quotidienne, hebdomadaire, toutes les 2 semaines, mensuelle, annuelle).
- **Personnes assignées** : tu peux assigner un événement à une ou plusieurs personnes, puis filtrer l'affichage par personne (l'œil à côté d'un nom n'affiche qu'elle). Les événements sans personne assignée restent toujours affichés. Ce ne sont **pas** des invités Google : personne n'est invité ni notifié. L'information est rangée dans une propriété privée de l'événement (`extendedProperties.private.agendaPeople`), donc elle suit l'événement sur tous tes appareils. Seules les personnes qui ont déjà accès à l'agenda concerné pourraient la lire via l'API, et Google Agenda ne l'affiche nulle part.
- **Images** : ajoute des photos à un événement depuis l'éditeur (sur téléphone, l'appareil photo est proposé). Elles sont envoyées dans un dossier « Agenda » de ton Google Drive et attachées à l'événement comme pièces jointes : elles suivent l'événement sur tous tes appareils et apparaissent aussi dans Google Agenda. L'accès demandé (`drive.file`) ne permet de voir que les fichiers créés par l'appli, pas le reste de ton Drive. Les grandes photos sont réduites à 2560 px avant l'envoi. Une image déjà affichée reste consultable hors ligne. Retirer une image d'un événement ne la supprime pas du Drive. En mode local, les images restent dans le navigateur.
- Mode local (sans compte Google) avec des exemples, dont une garde alternée : pratique pour essayer.
- Installable sur téléphone et ordinateur (PWA), s'ouvre hors ligne avec les derniers événements chargés.
- Interface sombre uniquement.

## Lancer en local

Aucune dépendance, aucun build. Il faut juste Node.js.

```powershell
npm start
```

Puis ouvrir http://localhost:8080. Tests : `npm test`.

## Connecter Google Agenda (une seule fois, environ 10 minutes)

L'appli parle directement à l'API Google Calendar depuis ton navigateur. Il te faut ton propre « ID client OAuth » (gratuit) :

1. Va sur https://console.cloud.google.com/ et crée un projet (par exemple « Agenda »).
2. **API et services > Bibliothèque** : cherche « Google Calendar API » et clique sur **Activer**. Fais de même pour « Google Drive API » (pour les images).
3. **Google Auth Platform** (ou « Écran de consentement OAuth ») :
   - Type d'utilisateur : **Externe**, nom de l'appli « Agenda », ton adresse e-mail.
   - **Accès aux données** : ajoute les champs d'application
     `.../auth/calendar.events`, `.../auth/calendar.calendarlist.readonly` et `.../auth/drive.file` (images).
   - **Audience > Utilisateurs de test** : ajoute ton adresse Gmail. Le mode « Test » suffit pour la connexion d'une heure. Pour la connexion permanente (voir plus bas), clique sur **Publier l'application** pour passer « En production » : en mode Test, Google coupe l'accès au bout de 7 jours. Pas besoin de faire valider l'appli par Google pour un usage perso.
4. **Clients > Créer un client** : type **Application Web**.
   - **Origines JavaScript autorisées** : ajoute `http://localhost:8080` et, si tu la publies, `https://cryborg.github.io` (l'origine seule, sans `/Agenda`). L'origine exacte est affichée dans les paramètres de l'appli, avec un clic pour la copier.
   - **URI de redirection autorisés** : seulement pour la connexion permanente. Ajoute `http://localhost:8080/oauth.html` et `https://cryborg.github.io/Agenda/oauth.html`. L'adresse exacte est aussi affichée dans les paramètres de l'appli.
5. Copie l'**ID client** (`xxxx.apps.googleusercontent.com`), ouvre l'appli, bouton **Paramètres** (roue dentée), colle-le et enregistre. Pour la connexion permanente, colle aussi le **secret client** (`GOCSPX-…`, visible dans la fiche du client).
6. Clique sur **Connecter Google Agenda** dans la barre latérale. Google affichera un avertissement « appli non validée » : c'est normal pour une appli perso en mode Test, clique sur *Continuer*.

L'ID client n'est pas un secret : il ne donne accès à rien sans ta connexion.

### À savoir sur la connexion

Si tu étais déjà connecté avant l'arrivée des images, le premier clic sur **Ajouter une image** rouvre la fenêtre Google pour autoriser Drive (une seule fois).

**Sans secret client**, Google ne délivre que des jetons d'une heure. Quand il expire, un bandeau propose **Se reconnecter** (un clic, la fenêtre Google se ferme toute seule). Les événements restent affichés en attendant.

**Avec le secret client**, l'appli utilise le flux « code d'autorisation » et reçoit un jeton de rafraîchissement : l'accès est renouvelé en silence, toutes les heures, jusqu'à ce que tu cliques sur **Déconnecter** (qui le révoque). Tout se passe dans le navigateur, sans serveur : le secret et le jeton restent dans le stockage local de l'appareil, jamais dans le code publié. Contrepartie : quelqu'un qui récupère ce stockage (accès à ton appareil) aurait un accès durable à ton agenda, jusqu'à la déconnexion ou la révocation dans ton compte Google (Sécurité > Applications tierces).

## Mettre en ligne (pour l'utiliser sur le téléphone)

Le site est 100 % statique, avec des chemins relatifs. Avec GitHub Pages :

1. Pousse le dépôt sur GitHub.
2. **Settings > Pages** : source « Deploy from a branch », branche `main`, dossier `/ (root)`.
3. Ajoute `https://cryborg.github.io` aux origines JavaScript autorisées de l'ID client.
4. Sur le téléphone, ouvre l'adresse dans Chrome puis menu **Ajouter à l'écran d'accueil**.

## Organisation du code

| Fichier | Rôle |
| --- | --- |
| `js/layout.js` | Placement des événements (bandeau proportionnel, rails, colonnes). Sans DOM, testé. |
| `js/recur.js` | Règles de récurrence (préréglages, expansion pour le mode local). |
| `js/store-google.js` | Connexion OAuth (Google Identity Services, ou flux « code » avec jeton de rafraîchissement si un secret client est fourni) et API Calendar v3. |
| `js/oauth.js` + `oauth.html` | Page de retour de la connexion avec secret client : échange du code contre les jetons. |
| `js/store-local.js` | Agenda local stocké dans le navigateur, même interface que Google. |
| `js/images.js` | Images des événements : réduction avant envoi, copie locale (IndexedDB) pour l'affichage et le hors ligne. |
| `js/people.js` | Registre local des personnes (noms, couleurs). |
| `js/app.js` | Interface : vues, éditeur, filtres, synchro. |
| `sw.js` | Service worker (hors ligne). |
