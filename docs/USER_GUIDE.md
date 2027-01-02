# Guide d'utilisation

> Version 0.23 — phases 3 et 4 en cours : dossiers des patients avec antécédents médicaux, allergies, schéma dentaire, plans de traitement, soins réalisés, examens et notes cliniques et documents (§12) et rendez-vous avec liste d'attente et rappels (§13), en plus des comptes et rôles, sauvegardes chiffrées, administration et journal d'audit. Ce guide décrit uniquement ce qui fonctionne aujourd'hui. Il sera complété à chaque phase et traduit en arabe et en anglais avant la mise en service (phase 9). Les procédures de secours de l'administrateur (code de récupération, perte d'accès, ordinateur volé) sont détaillées dans le **guide de récupération de l'administrateur** : [`ADMIN_RECOVERY_GUIDE.fr.md`](ADMIN_RECOVERY_GUIDE.fr.md) (également en [arabe](ADMIN_RECOVERY_GUIDE.ar.md) et en [anglais](ADMIN_RECOVERY_GUIDE.en.md)).
>
> **Avertissement :** cette version ne doit pas être utilisée avec de vraies données de patients. La revue juridique et la revue de sécurité ne sont pas encore terminées.

## 1. Démarrage

Au premier lancement, l'application crée sur l'ordinateur une base de données locale **chiffrée**. La clé de chiffrement est générée automatiquement et protégée par le système d'exploitation (Windows ou macOS) : la base ne peut pas être lue si elle est copiée sur un autre ordinateur ou un autre compte.

Avant d'afficher l'assistant de configuration, l'application vérifie que le système a bien enregistré cette clé et qu'elle peut être relue : l'écran « Sécurisation de la clé de chiffrement » s'affiche pendant quelques secondes (jusqu'à environ 15 secondes sous Windows). Si la vérification échoue, la configuration reste bloquée et un message explique quoi faire : cliquer sur « Réessayer », ouvrir une session avec son propre compte Windows et vérifier l'espace disque, ou, sous macOS, autoriser l'accès au trousseau. Aucune donnée n'a encore été saisie à ce stade : rien n'est perdu. Si l'ordinateur s'éteint pendant ce premier démarrage, il suffit de relancer l'application.

**Lancez toujours l'application normalement** : depuis le menu Démarrer, le raccourci du bureau créé par l'installation (Windows) ou le dossier Applications, le Dock ou le Launchpad (macOS). Par sécurité, l'application installée refuse de démarrer si on lui ajoute des paramètres (par exemple un raccourci dont la « Cible » a été modifiée) : certains paramètres pourraient affaiblir la protection de la clé de chiffrement ou permettre à un autre programme de contrôler la fenêtre. Elle affiche alors « Lancement refusé » et ne crée ni ne lit aucune donnée. Dans ce cas, relancez-la depuis le menu Démarrer ou le dossier Applications et faites vérifier le raccourci par votre support informatique : quelqu'un l'a peut-être modifié. Pour la même raison, l'application refuse de démarrer si le système ne protège pas réellement la clé (par exemple un trousseau qui n'est pas réellement disponible) : le message « Démarrage impossible » s'affiche et rien n'est créé.

L'application fonctionne **sans connexion Internet**. Le bandeau en bas de la fenêtre le rappelle : « Mode hors ligne : toutes les fonctions locales restent disponibles ».

## 2. Comptes, connexion et verrouillage

### 2.1 Un compte par personne
Chaque membre du cabinet a **son propre compte** (identifiant et mot de passe). Ne partagez jamais un compte : le journal d'audit enregistre qui a fait quoi. Les comptes sont créés par un administrateur (§5.1).

Rôles (un compte peut en avoir plusieurs) :

| Rôle | Peut |
|---|---|
| **Dentiste** | dossiers cliniques, plans de traitement, facturation et rapports financiers |
| **Assistant(e) dentaire** | consulter les dossiers cliniques, documents et stock ; écrire en clinique selon les options choisies par l'administrateur |
| **Secrétaire / accueil** | patients, coordonnées, rendez-vous, factures et encaissements ; aucun accès clinique |
| **Administrateur** | comptes, paramètres, journal d'audit, sauvegardes et code de récupération ; aucun accès clinique à lui seul |

Le menu n'affiche que les pages autorisées pour vos rôles ; l'application vérifie de toute façon chaque action.

### 2.2 Se connecter
- Saisissez votre identifiant et votre mot de passe puis **Se connecter**.
- Après **5 essais erronés**, le compte est bloqué **1 minute**, puis le blocage double à chaque nouvel échec, jusqu'à **30 minutes**. Un administrateur peut débloquer le compte (§5.1).
- **Mot de passe oublié ?** Demandez à un administrateur de le réinitialiser. Si **aucun administrateur** ne peut plus se connecter : lien « Aucun administrateur ne peut se connecter ? Utiliser le code de récupération » (voir le guide de récupération).
- À la première connexion avec un mot de passe provisoire, l'application demande d'en choisir un nouveau.

### 2.3 Mot de passe
- **Au moins 12 caractères** (128 au maximum). Les lettres arabes et accentuées sont acceptées. Une phrase de plusieurs mots est la plus facile à retenir.
- Refusés : mots de passe trop courants, trop répétitifs, contenant l'identifiant ou le nom du cabinet.
- Pour le changer : **Paramètres → Changer le mot de passe**.

### 2.4 Verrouillage et fin de session
- La session se **verrouille après 5 minutes d'inactivité** de l'ordinateur, et immédiatement quand l'ordinateur est verrouillé ou mis en veille. L'écran verrouillé n'affiche que votre nom ; **Déverrouiller** demande votre mot de passe. **Changer d'utilisateur** ferme votre session.
- Une session dure **12 heures au maximum** ; il faut ensuite se reconnecter.
- Pour les actions sensibles (restauration, nouveau code de récupération, changement de rôles, réinitialisation du mot de passe d'un autre utilisateur, retrait d'un dossier de sauvegarde), l'application demande de **confirmer votre mot de passe** s'il n'a pas été saisi dans les 5 dernières minutes.
- Le bouton de déconnexion se trouve en haut à droite (à gauche en arabe).

## 3. Écran principal

- **Menu de gauche** (à droite en arabe) : accès aux modules autorisés pour vos rôles. Les modules marqués d'un badge « P3 », « P4 », etc. sont en préparation ; leur page indique la phase prévue et ne permet aucune saisie.
- **En-tête** : titre de la page, choix rapide de la langue (FR · ع · EN), thème clair/sombre, nom de l'utilisateur connecté, boutons de verrouillage et de déconnexion.
- **Notifications** : la confirmation d'une action (« Informations du cabinet enregistrées. ») s'affiche quelques secondes en bas de l'écran ; un message d'erreur reste affiché jusqu'à ce que vous le fermiez. Les lecteurs d'écran les annoncent.
- **Tableau de bord** : date du jour (heure de Tunis) et état du poste de travail :
  - base de données locale et version du schéma ;
  - chiffrement au repos ;
  - identifiant unique du poste (utilisé plus tard pour la synchronisation) ;
  - synchronisation (pas encore configurable) et nombre de modifications en attente d'envoi ;
  - version de l'application ;
  - **Protection des données** (état des sauvegardes et du code de récupération, §8.4).

## 4. Paramètres

Menu **Paramètres** :

- **Langue de l'interface** : Français, العربية ou English. Le changement est immédiat, sans redémarrage. En arabe, toute l'interface passe de droite à gauche.
- **Thème** : Clair, Sombre ou Système (suit le réglage de Windows/macOS).
- **Numérotation des dents** (dentiste et assistant(e)) : FDI, universelle (américaine) ou Palmer, avec un exemple. Le schéma dentaire, les plans et les soins réalisés la suivent. **Les numéros écrits dans les notes et les examens ne sont pas convertis** : si vous changez de numérotation, précisez-la dans vos textes ou nommez la dent en toutes lettres.
- **Changer le mot de passe** (§2.3).

La langue, le thème et la numérotation des dents sont **propres à chaque utilisateur** : ils reviennent à chaque connexion. L'écran de connexion garde la langue choisie pour le poste lors de la configuration.

## 5. Administration

Menu **Administration** (administrateurs).

### 5.1 Utilisateurs
- **Ajouter un utilisateur** : nom affiché, identifiant (3 à 32 caractères : lettres latines minuscules, chiffres, point, tiret, tiret bas), mot de passe provisoire et rôles. Communiquez le mot de passe provisoire **en personne** ; l'utilisateur devra le changer à sa première connexion.
- Pour chaque compte : modifier le nom affiché ou les rôles, **Réinitialiser le mot de passe** (nouveau mot de passe provisoire), **Débloquer** un compte bloqué après des essais erronés, **Désactiver** / **Réactiver**. Un compte désactivé ne peut plus se connecter ; sa session en cours se ferme. Les comptes ne sont jamais supprimés, pour que le journal d'audit reste lisible.
- Vous ne pouvez pas retirer votre propre rôle d'administrateur : un autre administrateur doit le faire. L'application refuse toute modification qui laisserait le cabinet sans administrateur actif.

### 5.2 Droits cliniques de l'assistant(e)
Choisissez ce que les comptes assistant(e) peuvent écrire en aidant au traitement (antécédents, schéma dentaire et soins réalisés, examens et notes cliniques). L'assistant(e) n'a jamais accès aux rapports financiers, à l'administration des utilisateurs ni aux sauvegardes.

### 5.3 Informations du cabinet
Nom (français et/ou arabe ; au moins l'un des deux), adresses, ville, téléphone, e-mail, matricule fiscal et numéro de convention CNAM. Les erreurs (e-mail invalide, caractères non autorisés dans le téléphone, texte trop long) s'affichent sous le champ concerné avant l'enregistrement. Chaque modification est inscrite au journal d'audit avec **le nom des champs modifiés, jamais leur contenu**.

### 5.4 Horaires d'ouverture, périodes et jours de fermeture
- **Horaires d'ouverture** : cochez les jours ouverts, puis indiquez l'ouverture, la fermeture et, s'il y en a une, la pause. Pour une journée continue, laissez la pause vide. **Copier le premier jour ouvert sur les autres** évite de tout retaper.
- **Horaires d'une période** : pour le Ramadan ou l'été, **Ajouter une période**, donnez-lui un nom, un premier et un dernier jour, puis changez les horaires proposés (ce sont les horaires habituels). Ils s'appliquent ces jours-là seulement, et les horaires habituels reprennent ensuite. Deux périodes ne peuvent pas partager un même jour. Les dates sont à saisir chaque année ; pour le Ramadan, corrigez-les dès l'annonce officielle avec **Modifier**. La liste indique combien de rendez-vous déjà pris se trouvent en dehors de ces horaires : l'application ne les déplace pas.
- **Ajouter les jours fériés** propose les jours fériés tunisiens de l'année. Décochez ceux où le cabinet travaille. Les dates des fêtes religieuses sont des **estimations** : corrigez-les dès l'annonce officielle. Si la fermeture est déjà enregistrée, retirez-la puis ajoutez-la avec la bonne date.
- **Ajouter une fermeture** : congé, formation ou autre, sur un ou plusieurs jours. Le nom, facultatif, s'affiche dans le calendrier.
- Une fermeture ne déplace et n'annule aucun rendez-vous. Le nombre de rendez-vous déjà pris ces jours-là est indiqué : l'accueil doit prévenir les patients.

### 5.5 Types de rendez-vous
- **Types de rendez-vous** : par exemple contrôle, détartrage ou urgence. **Ajouter un type** demande un nom, une durée habituelle et une couleur. Le nom est visible par l'accueil et l'assistant(e).
- Changer la durée d'un type ne change aucun rendez-vous déjà pris. Un nouveau nom ou une nouvelle couleur s'affiche aussi sur les rendez-vous existants.
- **Retirer** un type : il n'est plus proposé, mais les rendez-vous qui l'ont déjà le gardent.

### 5.6 Code de récupération
**Générer un nouveau code de récupération** remplace le code du cabinet (confirmation du mot de passe demandée). Lisez d'abord le guide de récupération : après un changement de code, **faites tout de suite une sauvegarde** (§8.3), car les anciennes sauvegardes restent protégées par l'ancien code.

### 5.7 Actes du cabinet
- **Actes du cabinet** : la liste des actes que le cabinet pratique. **Ajouter un acte** demande un nom en français ou en arabe et une catégorie ; le nom anglais, les honoraires habituels, le code du cabinet et le code CNAM sont facultatifs. L'application ne propose aucun acte ni aucun montant.
- Les honoraires se saisissent en dinars : `60`, `62,5` ou `62,500`. Le montant compris s'affiche sous le champ : vérifiez-le, car `1.500` vaut un dinar et demi. Laissez le champ vide si le montant varie ; `0` veut dire gratuit.
- Deux actes ne peuvent pas avoir le même nom ni le même code. **Retirer** un acte : il n'est plus proposé.
- Le dentiste choisit dans cette liste pour rédiger un plan de traitement (§12.11). Changer des honoraires ou retirer un acte ne change aucun plan déjà rédigé. La liste servira aussi aux factures, qui n'existent pas encore.

## 6. Sécurité

Menu **Sécurité** (administrateurs). Cette page est **en lecture seule** : elle montre la configuration réellement en vigueur sur cet ordinateur, relue à chaque ouverture et avec **Vérifier à nouveau**. Les règles sont fixées par le logiciel et ne peuvent pas être assouplies.

- **Protection des données** : chiffrement de la base, protection de la clé par le système (Windows : compte utilisateur ; macOS : trousseau) et **résultat d'un contrôle fait à l'instant** (le système chiffre puis déchiffre un test). « Protection insuffisante » indique la raison ; contactez alors le support et n'utilisez pas l'ordinateur pour de vraies données.
- **Règles en vigueur** : longueur des mots de passe, méthode de stockage des mots de passe, blocage après échecs, verrouillage après inactivité, durée maximale de session, durée de validité d'une confirmation de mot de passe.
- **Code de récupération** : configuré ou non, dates de création et de remplacement. **Le code lui-même n'est jamais affiché.**
- **Comptes et journal** : comptes actifs, administrateurs, comptes bloqués, mots de passe provisoires, et date et résultat de la dernière vérification du journal.

## 7. Journal d'audit

Menu **Journal d'audit** (administrateurs). Le journal enregistre les connexions et échecs de connexion, verrouillages, refus d'accès, sauvegardes, restaurations, opérations sur le code de récupération, vérifications du journal et toutes les modifications de données. Il ne contient **que des identifiants et des noms de champs, jamais les valeurs saisies** (pas de nom de patient, pas de mot de passe). Il ne peut être ni modifié ni effacé depuis l'application.

### 7.1 Consulter
- Les entrées les plus récentes s'affichent en premier ; **Afficher les entrées plus anciennes** charge la suite.
- Filtres : dates (jours de Tunis), utilisateur (ou « Système » pour les opérations automatiques), type d'action (connexions et accès, sauvegardes, restaurations, code de récupération, vérifications du journal, modifications de données) et, si plusieurs ordinateurs ont écrit dans le journal, ordinateur.
- La colonne **Détails** affiche les informations autorisées (par exemple les champs modifiés). « Détails non affichés : N » signale des informations que la page n'affiche pas par sécurité.
- Ouvrir ou filtrer le journal n'est pas enregistré dans le journal.

### 7.2 Vérifier l'intégrité
**Vérifier maintenant** contrôle que le journal n'a pas été modifié, raccourci ou remplacé, en le comparant aux sauvegardes chiffrées (branchez le disque de sauvegarde avant). Chaque vérification est elle-même inscrite au journal.

- **Aucune altération trouvée : le journal concorde avec les sauvegardes lues** : le journal, les enregistrements de sauvegarde et les fichiers de sauvegarde lus concordent. La page indique séparément la dernière sauvegarde enregistrée dans le journal et la dernière sauvegarde confirmée par lecture de son fichier.
- **À examiner : des sauvegardes récentes sont endommagées ou manquantes** : un fichier de sauvegarde récent du cabinet est endommagé ou non authentifié, ou une sauvegarde récente enregistrée est absente d'un dossier branché. Il ne confirme rien, et il peut masquer une suppression d'entrées : conservez les fichiers, vérifiez-les dans **Sauvegardes** et prévenez le responsable du cabinet.
- **Aucune incohérence interne trouvée, mais le journal n'a pu être comparé à aucune sauvegarde** : aucune sauvegarde n'existe encore, ou aucun fichier de sauvegarde n'a pu être lu (disque débranché). Faites une sauvegarde ou branchez le disque, puis vérifiez à nouveau.
- **Altération du journal détectée** : la raison et la date de la première entrée concernée s'affichent. **Ne modifiez rien sur l'ordinateur, conservez toutes les sauvegardes et prévenez le responsable du cabinet** : une altération peut signaler un accès non autorisé.

Limites :
- les entrées postérieures à la dernière sauvegarde lue ne peuvent être contrôlées que pour leur cohérence interne, jusqu'à la sauvegarde suivante. Des sauvegardes régulières renforcent donc aussi la protection du journal ;
- la vérification ne protège pas contre une personne qui contrôle l'ordinateur et qui efface aussi les sauvegardes récentes et leurs traces : rien ne serait alors discordant sur l'ordinateur. Seul un disque de sauvegarde gardé débranché, puis rebranché pour la vérification, peut le révéler, pour les entrées qu'il contient ;
- la page **Sécurité** affiche le résultat **enregistré** de la dernière vérification, pas un état actuel.

## 8. Sauvegardes chiffrées

Menu **Sauvegardes** (administrateurs uniquement ; les autres utilisateurs voient l'état des sauvegardes sur le tableau de bord et doivent prévenir l'administrateur).

### 8.1 Principe
- Chaque sauvegarde est un fichier `dcm-backup-AAAAMMJJTHHMMSSZ-xxxxxxxx.dcmbackup`, **entièrement chiffré**. Il ne peut être ouvert qu'avec le **code de récupération** du cabinet (ou par l'installation qui l'a créé).
- Une sauvegarde n'est déclarée réussie qu'**après avoir été relue, déchiffrée et vérifiée** en entier. Un fichier inachevé (coupure de courant, disque débranché) porte l'extension `.partial` ; il est ignoré puis supprimé automatiquement.
- Toute modification d'un fichier de sauvegarde (même d'un seul octet) est détectée : le fichier est alors refusé.
- Aucune sauvegarde n'est envoyée sur Internet.

### 8.2 Choisir un dossier de sauvegarde
- À la fin de la configuration du cabinet, **Choisir un dossier de sauvegarde** ajoute le premier dossier et fait immédiatement une première sauvegarde vérifiée.
- Ensuite : **Sauvegardes → Dossiers de sauvegarde → Ajouter un dossier**. Préférez un **disque externe ou une clé USB** rangés hors du cabinet. Un dossier réseau peut recevoir des sauvegardes, jamais la base de données elle-même.
- Le dossier des données de l'application ne peut pas servir de dossier de sauvegarde.
- Retirer un dossier demande de confirmer son mot de passe ; les fichiers déjà écrits restent dans le dossier.

### 8.3 Sauvegarde automatique et manuelle
- **Sauvegarder maintenant** fait une sauvegarde vérifiée dans chaque dossier accessible. Vous pouvez continuer à travailler pendant ce temps. Cette sauvegarde manuelle est **un seul fichier complet**, documents des patients compris : c'est celle à choisir pour emporter une copie ailleurs.
- La sauvegarde automatique a lieu **chaque jour à l'heure choisie** (heure de Tunis, 13:00 par défaut) tant que l'application est ouverte ; si l'heure est passée alors que l'application était fermée, elle est faite au démarrage suivant. Un échec est retenté une heure plus tard.
- Conservation des sauvegardes automatiques : **7 quotidiennes, 4 hebdomadaires, 12 mensuelles** par dossier. Les sauvegardes manuelles ne sont jamais supprimées automatiquement.
- Les sauvegardes automatiques rangent les documents des patients (radiographies, photos, PDF) **une seule fois**, chiffrés, dans le dossier `dcm-documents` à côté des fichiers `.dcmbackup`. **Ne supprimez pas ce dossier et ne le séparez pas des sauvegardes.** À chaque sauvegarde automatique, tous ces documents sont relus ; un document manquant ou endommagé est remis en place.
- Si le disque n'a plus assez de place, la sauvegarde est refusée avant d'écrire quoi que ce soit, et l'historique le dit.
- À la fermeture, si la dernière sauvegarde vérifiée a plus de 24 heures, l'application propose d'en faire une. Elle compte comme une sauvegarde automatique.
- **Documents perdus** : **Vérifier et remettre en place** contrôle le fichier de chaque document de cet ordinateur, et remet ceux qui manquent ou sont endommagés à partir des dossiers de sauvegarde. Rien d'autre n'est modifié, et aucun code n'est demandé. Si des documents restent introuvables, branchez le disque manquant et recommencez, ou choisissez un autre fichier de sauvegarde.
- L'**historique** indique pour chaque sauvegarde son état (vérifiée, échouée, supprimée par la conservation, fichier introuvable, documents manquants) ; **Vérifier à nouveau** relit un fichier existant.

### 8.4 Tableau de bord : « Protection des données »
- **Vert** : une sauvegarde vérifiée de moins de 26 heures.
- **Orange** : dernière sauvegarde entre 26 et 72 heures, dernière tentative échouée, dossier inaccessible (disque débranché ?) ou code de récupération changé depuis la dernière sauvegarde.
- **Rouge** : aucun dossier, aucune sauvegarde réussie, plus de 72 heures sans sauvegarde, ou code de récupération non confirmé.

## 9. Restaurer une sauvegarde

La restauration **remplace toutes les données de cet ordinateur** par celles de la sauvegarde. Trois points d'entrée :

1. **Nouvel ordinateur ou réinstallation** : au premier lancement, **Restaurer une sauvegarde** (au lieu de configurer un nouveau cabinet).
2. **Administrateur** : **Sauvegardes → Restaurer une sauvegarde** (confirmation du mot de passe demandée).
3. **Écran de récupération** : affiché automatiquement si les données ne peuvent pas être ouvertes (voir §10).

Étapes : choisir le fichier `.dcmbackup` → vérifier la date et la version affichées → saisir le **code de récupération** (demandé si cet ordinateur ne connaît pas la sauvegarde ; majuscules et minuscules indifférentes) → cocher la confirmation → **Restaurer** → **Redémarrer maintenant**.

- La sauvegarde est entièrement déchiffrée et vérifiée **avant** de toucher aux données actuelles. En cas de mauvais code, de fichier endommagé ou d'une sauvegarde d'une version plus récente de l'application, rien n'est modifié.
- Si la sauvegarde est automatique, le dossier `dcm-documents` doit être à côté du fichier choisi. S'il n'y est pas, l'application le dit ; copiez-le au même endroit et recommencez. Si des documents sont introuvables, rien n'est restauré, sauf si vous cochez **Restaurer sans les documents introuvables**.
- Les données actuelles sont mises de côté et ne sont supprimées qu'**au démarrage suivant le redémarrage réussi**. Si le redémarrage échoue ou si l'ordinateur s'éteint pendant la restauration, l'application termine la restauration ou **remet les anciennes données** au démarrage suivant ; elle n'est jamais laissée sans base de données.
- Après la restauration, connectez-vous avec un compte **de la sauvegarde**. Un message confirme la restauration. L'ordinateur reçoit un nouvel identifiant de poste.
- Les sauvegardes faites sous Windows se restaurent sous macOS et inversement.
- Après plusieurs codes erronés, la saisie est bloquée quelques minutes.

## 10. Écran de récupération

Au démarrage, l'application vérifie l'intégrité de la base (vérification rapide à chaque démarrage, complète une fois par semaine et après un arrêt brutal). Si les données ne peuvent pas être utilisées, l'écran **Récupération des données** s'affiche au lieu de l'application, avec la raison :

- clé de chiffrement de cet ordinateur absente ou illisible (par exemple après un changement de compte Windows ou macOS) ;
- base de données illisible ou endommagée ;
- échec de la vérification d'intégrité ;
- échec de la mise à jour de la base ;
- restauration précédente interrompue dont le journal est illisible.

**Rien n'est effacé.** La seule action proposée est de restaurer la dernière sauvegarde avec le code de récupération (§9). Sans sauvegarde ni code, ne réinstallez pas l'application et contactez le support : les fichiers actuels sont conservés.

Si le système d'exploitation ne peut pas protéger la clé de chiffrement (`os_protection_unavailable`), l'application affiche un message puis se ferme sans rien modifier : contactez le support technique.

## 11. Ce qui n'existe pas encore

Pas de synchronisation entre ordinateurs. Les patients (dossier administratif, antécédents médicaux, allergies, schéma dentaire, plans de traitement, soins réalisés, examens et notes cliniques, documents) sont décrits au §12 et les rendez-vous au §13. Le schéma dentaire, les plans de traitement et les notes cliniques se trouvent dans le dossier du patient ; la page du menu **Dossiers dentaires** n'existe pas encore. Les autres modules de gestion (finances, ordonnances et certificats, stock) ne sont pas disponibles. Les pages correspondantes l'indiquent clairement et ne permettent aucune saisie. Pas de code PIN de déverrouillage rapide (question ouverte Q-B9).

## 12. Patients

Menu **Patients** (dentiste et accueil ; consultation seule pour l'assistant(e)). **N'enregistrez que des patients fictifs** : la bannière en haut de la page le rappelle tant que la mise en service n'est pas autorisée.

### 12.1 Rechercher
Tapez le début du nom ou du prénom, en français ou en arabe, un téléphone, un numéro de dossier, une CIN ou un passeport. Les accents, les majuscules, les voyelles arabes et l'article « ال » ne comptent pas, et « Bensalah » trouve aussi « Ben Salah ». Sans recherche, la page affiche les dossiers modifiés récemment.

### 12.2 Enregistrer un patient
- **Nouveau patient** : le nom **et** le prénom sont obligatoires en français ou en arabe (les deux si possible). Tout le reste est facultatif.
- **Numéro de dossier** : laissez vide pour attribuer le numéro suivant (par exemple `A-00012`), ou saisissez le numéro du dossier papier existant. Un ordinateur restauré à partir d'une sauvegarde utilise une nouvelle lettre, pour ne jamais redonner un numéro déjà attribué.
- **Patient de moins de 18 ans** : l'application propose d'indiquer le responsable à contacter.
- **Notes administratives** : visibles par l'accueil. N'y écrivez aucune information médicale.
- **« Ce patient est peut-être déjà enregistré »** : rien n'est encore sauvegardé. Ouvrez le dossier proposé pour vérifier, ou confirmez qu'il s'agit d'une autre personne.

### 12.3 Modifier
Ouvrez le dossier puis **Modifier**. Si le dossier a été changé entre-temps, l'application refuse d'écraser la modification : annulez, vérifiez les nouvelles informations, puis recommencez. Chaque modification est inscrite au journal d'audit (noms des champs seulement).

### 12.4 Allergies (dentiste et assistant(e))
Un bandeau reste affiché en haut du dossier :
- **rouge** : les allergies enregistrées, de la plus grave à la moins grave ;
- **orange, « Allergies non renseignées »** : personne n'a noté de réponse, il faut interroger le patient ;
- **neutre, « Aucune allergie connue (patient interrogé) »** : le patient a été interrogé et n'en connaît aucune.

**Ajouter une allergie** demande la substance et la gravité. Une allergie ne se supprime pas : **Retirer** demande un motif (saisie par erreur, ou écartée après vérification) et elle reste visible, barrée. Après un retrait, il faut de nouveau confirmer « aucune allergie connue ».

Le bandeau est une aide : l'application ne compare pas les ordonnances aux allergies.

### 12.5 Antécédents médicaux (dentiste et assistant(e))
**Remplir le questionnaire** ou **Mettre à jour** ouvre les questions avec les dernières réponses. Laissez « Non demandé » si la question n'a pas été posée. Le VIH a sa propre question, séparée des hépatites ; une réponse donnée à l'ancienne question commune reste affichée, et il faut reposer les deux nouvelles. Chaque enregistrement crée une nouvelle version datée, avec le nom de son auteur ; les **Versions précédentes** restent consultables. L'assistant(e) ne peut modifier que si l'administrateur a activé cette option. L'accueil ne voit ni les antécédents ni les allergies.

### 12.6 Documents (dentiste et assistant(e))
Radiographies, photos et PDF du patient, en bas de son dossier. L'accueil ne les voit pas.
- **Ajouter un document** : choisissez le fichier (JPEG, PNG, WebP ou PDF, 25 Mo au maximum), puis sa catégorie. Le titre et la date sont facultatifs. Les fichiers DICOM ne sont pas acceptés : exportez-les en image depuis le logiciel de radiologie.
- Le document est copié et chiffré. **Le fichier d'origine reste où il était, non chiffré** : supprimez-le s'il n'est plus utile.
- Cliquez sur le nom d'un document pour l'afficher ; les loupes changent la taille. Un PDF protégé par un mot de passe ne peut pas être affiché.
- **Corriger** change la catégorie, le titre ou la date. **Retirer** marque un document ajouté par erreur : il reste visible, barré, avec le motif.
- Les documents font partie des sauvegardes. Si le message « Documents absents ou endommagés sur cet ordinateur » apparaît après une sauvegarde, **gardez les sauvegardes plus anciennes** : elles peuvent contenir ces documents. Pour un document précis, ouvrez-le et cliquez sur **Chercher dans les sauvegardes** ; pour tous, un administrateur utilise **Documents perdus** dans la page Sauvegardes (§8.3). Prévoyez un disque de sauvegarde assez grand : les sauvegardes automatiques gardent chaque document une seule fois (§8.3), mais chaque sauvegarde manuelle les contient tous.

### 12.7 Rendez-vous et visites
En bas du dossier : les rendez-vous **à venir**, puis l'**historique**, du plus récent au plus ancien, avec les annulations et les absences. La date de la dernière visite terminée et le nombre de rendez-vous manqués sont indiqués en haut. Cliquez sur une date pour ouvrir le rendez-vous. Un rendez-vous passé encore « Prévu » ou « Confirmé » n'a pas été suivi : ouvrez-le pour indiquer ce qui s'est passé.

### 12.8 Fusionner deux dossiers du même patient (dentiste)
Si un patient a été enregistré deux fois, ouvrez l'un de ses dossiers, puis **Fusionner un doublon**.
- Choisissez l'autre dossier parmi les **dossiers ressemblants**, ou cherchez-le. Les deux dossiers s'affichent côte à côte, avec leurs différences. Si le sexe, la date de naissance ou la pièce d'identité diffère, vérifiez bien qu'il s'agit de la même personne.
- Choisissez le **dossier à garder**, puis confirmez. Les rendez-vous, la liste d'attente, les allergies, les antécédents, le schéma dentaire, les notes cliniques et les documents des deux dossiers s'affichent ensemble. L'ancien numéro permet toujours de retrouver le patient.
- Les coordonnées du dossier gardé ne changent pas. Celles du doublon qui sont différentes s'affichent sous **Dossiers fusionnés** : recopiez-les si nécessaire avec **Modifier**.
- **« Réponses à revoir avec le patient »** : les deux dossiers avaient un questionnaire médical. Vérifiez les réponses avec le patient, puis **Mettre à jour** ; l'avertissement disparaît une fois le questionnaire enregistré.
- **Séparer** annule une fusion faite par erreur : chaque dossier retrouve ce qui y avait été enregistré. Ce qui a été ajouté depuis la fusion reste dans le dossier gardé ; vérifiez-le, surtout les allergies et les antécédents.

### 12.9 Schéma dentaire (dentiste et assistant(e))
Dans le dossier du patient, **Ouvrir le schéma**. Le schéma montre les dents comme le praticien les voit : la droite du patient est à gauche de l'écran, en arabe aussi. Les numéros sont ceux de la notation FDI, sauf si vous en choisissez une autre (§4). L'accueil n'y a pas accès.
- **Dents affichées** : permanentes, temporaires ou denture mixte. Le choix proposé suit l'âge du patient. Si un constat concerne une dent qui n'est pas affichée, un message le signale.
- **Enregistrer un constat** : cliquez sur une dent (au clavier : flèches, puis Entrée), choisissez le constat, puis les faces concernées s'il y a lieu. La **légende** explique les dessins.
- **Remplacer** : après un soin, enregistrez par exemple l'obturation et cochez la carie qu'elle remplace. Un constat incompatible avec le nouveau, comme une couronne sur une dent devenue absente, est clos en même temps ; le formulaire l'indique avant l'enregistrement.
- **Clore** : le constat n'est plus présent, ou a été enregistré par erreur. Rien n'est effacé.
- **Voir le schéma au** : choisissez une date pour revoir le schéma de ce jour-là, en lecture seule. Il montre ce qui était enregistré alors, y compris les erreurs corrigées depuis. La date est celle de l'enregistrement, pas celle du début de la maladie.
- **Historique des constats** : tout ce qui a été enregistré, avec la date et l'auteur. L'assistant(e) ne peut enregistrer que si l'administrateur a activé cette option (§5.2).

### 12.10 Notes cliniques (dentiste et assistant(e))
Dans le dossier du patient, sous **Notes cliniques**, la plus récente en premier. L'accueil ne les voit pas.
- **Nouvelle note** : écrivez le texte (5000 caractères au maximum). La visite du jour est proposée ; vous pouvez en choisir une autre, ou aucune. La note porte votre nom, la date et l'heure.
- **Une note enregistrée ne peut plus être modifiée.** Avec **Compléter ou corriger**, ajoutez un **complément** ou une **correction** : l'ajout s'affiche sous la note, avec le nom de son auteur.
- **Retrait de la note** : pour une note écrite dans le mauvais dossier ou en double. Indiquez le motif. Le texte est masqué, mais reste consultable ; le retrait est définitif.
- **Brouillon** : tant que le texte n'est pas enregistré, il est gardé et revient quand vous rouvrez le dossier, même après un verrouillage ou un redémarrage. Vous seul pouvez le voir. **Annuler** l'efface.
- L'assistant(e) ne peut écrire que si l'administrateur a activé cette option (§5.2).

### 12.11 Plans de traitement (dentiste ; consultation seule pour l'assistant(e))
Dans le dossier du patient, **Ouvrir les plans**. L'accueil n'y a pas accès.
- **Nouveau plan** : donnez un titre, choisissez un acte de la liste du cabinet (§5.7) puis **Ajouter au plan**. Pour chaque acte, indiquez l'**étape** (1 à 9) et, si besoin, la dent, les faces et d'autres honoraires que les habituels.
- **Total estimé** : la somme des honoraires. Si des honoraires restent à fixer, le total est incomplet et le plan ne peut pas être accepté. C'est une estimation : l'application n'imprime pas encore de devis et ne recueille pas de signature.
- **Proposer une autre option** : part d'une copie du plan ; les options s'affichent ensemble.
- **Le patient accepte** : enregistre l'accord avec la date et le total. **Le plan ne peut alors plus être modifié**, et les autres options encore en brouillon passent à « Non retenu ». Pour un changement, arrêtez le plan et proposez une autre option.
- **Non retenu**, **Traitement terminé**, **Traitement arrêté** : rien n'est effacé. **Reprendre le plan** annule un clic par erreur.
- **Enregistrez avant de vous absenter** : un plan non enregistré est perdu si la session se verrouille.

### 12.12 Soins réalisés (dentiste et assistant(e))
Dans le dossier du patient, sous **Soins réalisés**, le plus récent en premier. L'accueil ne les voit pas.
- **Enregistrer un soin** : choisissez un acte du plan accepté, qui remplit la dent, les faces et les honoraires, ou un acte de la liste du cabinet. Vérifiez la date et le dentiste. Le rendez-vous du patient ce jour-là est relié automatiquement.
- Un acte du plan enregistré comme réalisé porte la date « Réalisé le » dans le plan et n'est plus proposé.
- **Un soin enregistré ne peut plus être modifié.** En cas d'erreur, **Annuler ce soin** avec un motif, puis enregistrez-le de nouveau. Il reste visible, barré, et l'annulation est définitive.
- Le schéma dentaire n'est pas changé : enregistrez-y le nouveau constat (§12.9).
- L'assistant(e) ne peut enregistrer que si l'administrateur a activé l'option du schéma dentaire (§5.2). Le nom de la personne qui a enregistré le soin s'affiche.

### 12.13 Examens cliniques (dentiste et assistant(e))
Dans le dossier du patient, sous **Examens cliniques**, le plus récent en premier. L'accueil ne les voit pas.
- **Nouvel examen** : motif de consultation, examen exobuccal, muqueuses et tissus mous, gencives, occlusion, conclusion et hygiène. Remplissez ce qui est utile ; une seule rubrique suffit. Vérifiez la date et le dentiste. Le rendez-vous du patient ce jour-là est relié automatiquement.
- Les constats sur les dents s'enregistrent dans le schéma dentaire (§12.9).
- **Corriger** rouvre tout le texte. La nouvelle version s'affiche ; les précédentes restent consultables avec leur date et leur auteur.
- **Annuler cet examen** : pour un examen enregistré dans le mauvais dossier ou en double, avec un motif. Il est masqué mais reste consultable, et l'annulation est définitive.
- **Brouillon** : tant que le texte n'est pas enregistré, il est gardé et revient quand vous rouvrez le dossier, même après un verrouillage ou un redémarrage. Vous seul pouvez le voir. **Annuler** l'efface.
- L'assistant(e) ne peut écrire que si l'administrateur a activé l'option des examens et notes cliniques (§5.2).

## 13. Rendez-vous

Menu **Rendez-vous** (dentiste et accueil ; consultation seule pour l'assistant(e)). Il faut au moins un compte actif avec le rôle **Dentiste** : un administrateur le crée dans **Administration**.

### 13.1 Calendrier
- **Jour** (une colonne par dentiste), **Semaine** ou **Mois**. Les flèches passent à la période précédente ou suivante, **Aujourd'hui** revient à la date du jour, **Aller à la date** ouvre une date précise.
- S'il y a plusieurs dentistes, choisissez-en un pour ne voir que ses rendez-vous.
- Les rendez-vous annulés et les absences sont masqués ; cochez **Afficher les annulations et les absences** pour les voir.
- Le bord de début et le fond d'un rendez-vous indiquent son statut ; le bord de fin a la couleur de son type (§5.5), dont le nom est écrit avant celui du dentiste.
- Les heures sont toujours celles de Tunis.
- Les heures et les jours de fermeture sont grisés ; le nom de la fermeture s'affiche sous la date (§5.4).

### 13.2 Prendre un rendez-vous
- **Nouveau rendez-vous**, ou un clic sur une heure libre du calendrier, ou le bouton **Nouveau rendez-vous** du dossier du patient.
- Cherchez puis choisissez le patient, le dentiste, la date, l'heure (`9:30`, `9h30` ou `930`) et la durée.
- **Type** (si le cabinet en a créé, §5.5) : le type choisi propose sa durée habituelle, que vous pouvez changer.
- **Remarque** : visible par l'accueil. N'y écrivez aucune information médicale.
- **« Ce créneau est déjà occupé »** : le même dentiste ou le même patient a déjà un rendez-vous à ce moment. Rien n'est encore enregistré ; changez l'heure, ou choisissez **Enregistrer quand même**.
- **« Le cabinet est fermé ce jour-là »** ou **« En dehors des horaires d'ouverture »** : rien n'est encore enregistré. Changez l'heure, ou choisissez **Enregistrer quand même** (une urgence, par exemple).
- Un rendez-vous peut être saisi plus tôt dans la journée en cours (patient venu sans rendez-vous), mais pas un jour passé.

### 13.3 Déplacer, suivre, annuler
- **À la souris**, dans les vues Jour et Semaine : faites glisser le rendez-vous vers une autre heure, un autre jour ou un autre dentiste (vue Jour), par quarts d'heure. Faites glisser son **bord inférieur** pour changer la durée. L'application montre l'ancien et le nouvel horaire : rien n'est enregistré avant **Déplacer** ou **Changer la durée**. La touche Échap abandonne le déplacement en cours. Un horaire déjà occupé ou une fermeture demande une seconde confirmation (§13.2).
- Pour une autre semaine, une heure précise ou sans souris, ouvrez le rendez-vous depuis le calendrier :
- **Déplacer ou modifier** : possible tant que le patient n'est pas arrivé. Si vous changez la date ou l'heure d'un rendez-vous confirmé, il redevient « Prévu » : le patient doit confirmer le nouvel horaire.
- **Statuts** : prévu, confirmé, arrivé, au fauteuil, terminé. Seules les étapes possibles sont proposées : « Arrivé » à partir du jour du rendez-vous, « Absent » une fois l'heure passée. Une erreur se corrige en revenant à l'étape précédente.
- **Annuler le rendez-vous** demande un motif. Le rendez-vous reste dans l'historique et son horaire redevient libre. Il peut être remis à « Prévu ».

### 13.4 Liste d'attente
Pour un patient qui attend un rendez-vous, ou un rendez-vous plus tôt. Bouton **Liste d'attente** du calendrier ou du dossier du patient.
- **Ajouter à la liste d'attente** : dentiste (ou n'importe lequel), durée, jours souhaités, heure au plus tôt et au plus tard, priorité. Sans jour coché ni heure, tout convient. La remarque est visible par l'accueil : aucune information médicale.
- Les patients urgents sont en tête, puis ceux qui attendent depuis le plus longtemps. Un patient n'est sur la liste qu'une fois.
- **Quand un rendez-vous est annulé**, sa page affiche les patients en attente à qui cet horaire convient, avec leur téléphone. Appelez le patient, puis **Choisir**. La même liste apparaît dans **Nouveau rendez-vous** tant qu'aucun patient n'est choisi.
- Seuls les patients dont tout le rendez-vous tient avant le suivant du dentiste, pendant les heures d'ouverture, sont proposés. Rien n'est réservé ni envoyé automatiquement.
- Une fois le rendez-vous enregistré, le patient quitte la liste. Décochez la case si le patient attend encore.
- Si le patient avait déjà un autre rendez-vous, il est rappelé mais **pas annulé** : annulez-le vous-même si le nouveau le remplace.
- **Retirer** enlève un patient de la liste sans lui donner de rendez-vous.

### 13.5 Rappels
Bouton **Rappels** du calendrier : les patients à appeler avant leur rendez-vous. L'application n'envoie rien, ni SMS ni message : c'est vous qui appelez.
- La liste s'ouvre sur le prochain jour de travail : le samedi, elle montre le lundi si le cabinet est fermé le dimanche. Choisissez un autre jour avec **Rendez-vous du**.
- Chaque ligne donne l'heure et les numéros de téléphone. Le responsable du patient est en premier : pour un enfant, c'est lui qu'il faut appeler.
- **Le patient vient** : le rendez-vous passe à « Confirmé ».
- **Pas de réponse** ou **Message laissé** : l'appel est enregistré avec l'heure, et le patient reste à appeler. Dans un message, ne parlez pas des soins : une autre personne peut l'écouter.
- Pour déplacer ou annuler, cliquez sur le nom du patient, puis **Retour aux rappels**.
- Si un rendez-vous est déplacé, le patient est de nouveau à appeler.

Les fauteuils ne sont pas gérés : le cabinet n'en a qu'un, et l'application avertit déjà avant de placer deux rendez-vous du même dentiste en même temps.
