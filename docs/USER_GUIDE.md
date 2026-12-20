# Guide d'utilisation

> Version 0.1 — phase 1 (fondations). Ce guide décrit uniquement ce qui fonctionne aujourd'hui. Il sera complété à chaque phase et traduit en arabe et en anglais avant la mise en service (phase 9).
>
> **Avertissement :** cette version ne doit pas être utilisée avec de vraies données de patients. L'authentification des utilisateurs, les sauvegardes et la revue juridique ne sont pas encore terminées.

## 1. Démarrage

Au premier lancement, l'application crée sur l'ordinateur une base de données locale **chiffrée**. La clé de chiffrement est générée automatiquement et protégée par le système d'exploitation (Windows ou macOS) : la base ne peut pas être lue si elle est copiée sur un autre ordinateur ou un autre compte.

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

## 4. En cas de problème

Si la base de données ne peut pas être ouverte (clé indisponible ou fichier endommagé), l'application affiche un message en français, en arabe et en anglais puis se ferme, sans rien modifier. Contactez le support technique. La restauration à partir d'une sauvegarde sera disponible en phase 2.
