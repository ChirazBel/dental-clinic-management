# Guide d'utilisation

> Version 0.2 — phase 2 (comptes, sauvegardes chiffrées et restauration). Ce guide décrit uniquement ce qui fonctionne aujourd'hui. Il sera complété à chaque phase et traduit en arabe et en anglais avant la mise en service (phase 9). Le guide complet de l'administrateur (gestion des comptes, garde du code de récupération) arrive avec la PR 2c.
>
> **Avertissement :** cette version ne doit pas être utilisée avec de vraies données de patients. La revue juridique et la revue de sécurité ne sont pas encore terminées.

## 1. Démarrage

Au premier lancement, l'application crée sur l'ordinateur une base de données locale **chiffrée**. La clé de chiffrement est générée automatiquement et protégée par le système d'exploitation (Windows ou macOS) : la base ne peut pas être lue si elle est copiée sur un autre ordinateur ou un autre compte.

Avant d'afficher l'assistant de configuration, l'application vérifie que le système a bien enregistré cette clé et qu'elle peut être relue : l'écran « Sécurisation de la clé de chiffrement » s'affiche pendant quelques secondes (jusqu'à environ 15 secondes sous Windows). Si la vérification échoue, la configuration reste bloquée et un message explique quoi faire : cliquer sur « Réessayer », ouvrir une session avec son propre compte Windows et vérifier l'espace disque, ou, sous macOS, autoriser l'accès au trousseau. Aucune donnée n'a encore été saisie à ce stade : rien n'est perdu. Si l'ordinateur s'éteint pendant ce premier démarrage, il suffit de relancer l'application.

**Lancez toujours l'application normalement** : depuis le menu Démarrer, le raccourci du bureau créé par l'installation (Windows) ou le dossier Applications, le Dock ou le Launchpad (macOS). Par sécurité, l'application installée refuse de démarrer si on lui ajoute des paramètres (par exemple un raccourci dont la « Cible » a été modifiée) : certains paramètres pourraient affaiblir la protection de la clé de chiffrement ou permettre à un autre programme de contrôler la fenêtre. Elle affiche alors « Lancement refusé » et ne crée ni ne lit aucune donnée. Dans ce cas, relancez-la depuis le menu Démarrer ou le dossier Applications et faites vérifier le raccourci par votre support informatique : quelqu'un l'a peut-être modifié. Pour la même raison, l'application refuse de démarrer si le système ne protège pas réellement la clé (par exemple un trousseau qui n'est pas réellement disponible) : le message « Démarrage impossible » s'affiche et rien n'est créé.

L'application fonctionne **sans connexion Internet**. Le bandeau en bas de la fenêtre le rappelle : « Mode hors ligne : toutes les fonctions locales restent disponibles ».

## 2. Écran principal

- **Menu de gauche** (à droite en arabe) : accès aux modules. Les modules marqués d'un badge « P2 », « P3 », etc. sont en préparation ; leur page indique la phase prévue et ne permet aucune saisie.
- **En-tête** : titre de la page, choix rapide de la langue (FR · ع · EN) et bouton de changement de thème clair/sombre.
- **Tableau de bord** : date du jour (heure de Tunis) et état du poste de travail :
  - base de données locale et version du schéma ;
  - chiffrement au repos ;
  - identifiant unique du poste (utilisé plus tard pour la synchronisation) ;
  - synchronisation (pas encore configurable) et nombre de modifications en attente d'envoi ;
  - version de l'application.

## 3. Paramètres

Menu **Paramètres** :

- **Langue de l'interface** : Français, العربية ou English. Le changement est immédiat, sans redémarrage. En arabe, toute l'interface passe de droite à gauche.
- **Thème** : Clair, Sombre ou Système (suit le réglage de Windows/macOS).

Ces préférences sont enregistrées sur ce poste et conservées après redémarrage. À partir de la phase 2, elles seront propres à chaque utilisateur.

## 4. Sauvegardes chiffrées

Menu **Sauvegardes** (administrateurs uniquement ; les autres utilisateurs voient l'état des sauvegardes sur le tableau de bord et doivent prévenir l'administrateur).

### 4.1 Principe
- Chaque sauvegarde est un fichier `dcm-backup-AAAAMMJJTHHMMSSZ-xxxxxxxx.dcmbackup`, **entièrement chiffré**. Il ne peut être ouvert qu'avec le **code de récupération** du cabinet (ou par l'installation qui l'a créé).
- Une sauvegarde n'est déclarée réussie qu'**après avoir été relue, déchiffrée et vérifiée** en entier. Un fichier inachevé (coupure de courant, disque débranché) porte l'extension `.partial` ; il est ignoré puis supprimé automatiquement.
- Toute modification d'un fichier de sauvegarde (même d'un seul octet) est détectée : le fichier est alors refusé.
- Aucune sauvegarde n'est envoyée sur Internet.

### 4.2 Choisir un dossier de sauvegarde
- À la fin de la configuration du cabinet, **Choisir un dossier de sauvegarde** ajoute le premier dossier et fait immédiatement une première sauvegarde vérifiée.
- Ensuite : **Sauvegardes → Dossiers de sauvegarde → Ajouter un dossier**. Préférez un **disque externe ou une clé USB** rangés hors du cabinet. Un dossier réseau peut recevoir des sauvegardes, jamais la base de données elle-même.
- Le dossier des données de l'application ne peut pas servir de dossier de sauvegarde.
- Retirer un dossier demande de confirmer son mot de passe ; les fichiers déjà écrits restent dans le dossier.

### 4.3 Sauvegarde automatique et manuelle
- **Sauvegarder maintenant** fait une sauvegarde vérifiée dans chaque dossier accessible.
- La sauvegarde automatique a lieu **chaque jour à l'heure choisie** (heure de Tunis, 13:00 par défaut) tant que l'application est ouverte ; si l'heure est passée alors que l'application était fermée, elle est faite au démarrage suivant. Un échec est retenté une heure plus tard.
- Conservation des sauvegardes automatiques : **7 quotidiennes, 4 hebdomadaires, 12 mensuelles** par dossier. Les sauvegardes manuelles ne sont jamais supprimées automatiquement.
- À la fermeture, si la dernière sauvegarde vérifiée a plus de 24 heures, l'application propose d'en faire une.
- L'**historique** indique pour chaque sauvegarde son état (vérifiée, échouée, supprimée par la conservation, fichier introuvable) ; **Vérifier à nouveau** relit un fichier existant.

### 4.4 Tableau de bord : « Protection des données »
- **Vert** : une sauvegarde vérifiée de moins de 26 heures.
- **Orange** : dernière sauvegarde entre 26 et 72 heures, dernière tentative échouée, dossier inaccessible (disque débranché ?) ou code de récupération changé depuis la dernière sauvegarde.
- **Rouge** : aucun dossier, aucune sauvegarde réussie, plus de 72 heures sans sauvegarde, ou code de récupération non confirmé.

## 5. Restaurer une sauvegarde

La restauration **remplace toutes les données de cet ordinateur** par celles de la sauvegarde. Trois points d'entrée :

1. **Nouvel ordinateur ou réinstallation** : au premier lancement, **Restaurer une sauvegarde** (au lieu de configurer un nouveau cabinet).
2. **Administrateur** : **Sauvegardes → Restaurer une sauvegarde** (confirmation du mot de passe demandée).
3. **Écran de récupération** : affiché automatiquement si les données ne peuvent pas être ouvertes (voir §6).

Étapes : choisir le fichier `.dcmbackup` → vérifier la date et la version affichées → saisir le **code de récupération** (demandé si cet ordinateur ne connaît pas la sauvegarde ; majuscules et minuscules indifférentes) → cocher la confirmation → **Restaurer** → **Redémarrer maintenant**.

- La sauvegarde est entièrement déchiffrée et vérifiée **avant** de toucher aux données actuelles. En cas de mauvais code, de fichier endommagé ou d'une sauvegarde d'une version plus récente de l'application, rien n'est modifié.
- Les données actuelles sont mises de côté et ne sont supprimées qu'**au démarrage suivant le redémarrage réussi**. Si le redémarrage échoue ou si l'ordinateur s'éteint pendant la restauration, l'application termine la restauration ou **remet les anciennes données** au démarrage suivant ; elle n'est jamais laissée sans base de données.
- Après la restauration, connectez-vous avec un compte **de la sauvegarde**. Un message confirme la restauration. L'ordinateur reçoit un nouvel identifiant de poste.
- Les sauvegardes faites sous Windows se restaurent sous macOS et inversement.
- Après plusieurs codes erronés, la saisie est bloquée quelques minutes.

## 6. Écran de récupération

Au démarrage, l'application vérifie l'intégrité de la base (vérification rapide à chaque démarrage, complète une fois par semaine et après un arrêt brutal). Si les données ne peuvent pas être utilisées, l'écran **Récupération des données** s'affiche au lieu de l'application, avec la raison :

- clé de chiffrement de cet ordinateur absente ou illisible (par exemple après un changement de compte Windows ou macOS) ;
- base de données illisible ou endommagée ;
- échec de la vérification d'intégrité ;
- échec de la mise à jour de la base ;
- restauration précédente interrompue dont le journal est illisible.

**Rien n'est effacé.** La seule action proposée est de restaurer la dernière sauvegarde avec le code de récupération (§5). Sans sauvegarde ni code, ne réinstallez pas l'application et contactez le support : les fichiers actuels sont conservés.

Si le système d'exploitation ne peut pas protéger la clé de chiffrement (`os_protection_unavailable`), l'application affiche un message puis se ferme sans rien modifier : contactez le support technique.

## 7. Ce qui n'existe pas encore

Pas de synchronisation entre ordinateurs, et aucun module de gestion (patients, rendez-vous, dossiers dentaires, finances, documents, stock). Les pages correspondantes l'indiquent clairement et ne permettent aucune saisie. Le journal d'audit sera consultable avec la PR 2c.
