# Guide de récupération de l'administrateur

> Version 0.3 — phase 2. Également disponible en [arabe](ADMIN_RECOVERY_GUIDE.ar.md) et en [anglais](ADMIN_RECOVERY_GUIDE.en.md) ; en cas de différence, la version française fait foi.
>
> Ce guide décrit des procédures techniques. **Il ne constitue pas un avis juridique** : les obligations légales du cabinet (conservation des dossiers, déclaration d'incident, protection des données personnelles en Tunisie) relèvent d'un conseil juridique et sont suivies dans `docs/OPEN_QUESTIONS.md`.
>
> **Avertissement :** cette version ne doit pas être utilisée avec de vraies données de patients tant que les revues juridique et de sécurité ne sont pas terminées.

## 1. Les deux clés du cabinet

Les données du cabinet sont protégées par deux mécanismes :

1. **Sur cet ordinateur**, la base de données est chiffrée avec une clé que le système d'exploitation protège (Windows : votre compte utilisateur ; macOS : le trousseau). Copiée ailleurs, la base est illisible.
2. **Le code de récupération** (cinq groupes de six caractères, par exemple `XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX`) est la seule clé qui permet :
   - de **restaurer une sauvegarde sur un autre ordinateur** (nouvel ordinateur, réinstallation, passage de Windows à macOS) ;
   - de **réinitialiser le mot de passe d'un administrateur** quand plus aucun administrateur ne peut se connecter.

**Il n'existe aucune autre clé, y compris chez le développeur du logiciel.** Personne ne peut « débloquer » les données à votre place.

## 2. Garder le code de récupération

Le code est affiché **une seule fois**, à la configuration du cabinet ou lors de son remplacement. L'application vérifie votre copie en demandant deux groupes.

À faire :
- Recopiez-le **à la main, sur papier**, lisiblement (les tirets et les majuscules/minuscules n'ont pas d'importance à la saisie).
- Rangez-le **hors de l'ordinateur et hors de vue** : coffre, tiroir fermé à clé, enveloppe scellée. Le titulaire du cabinet décide qui le garde ; une seconde copie dans un autre lieu sûr (domicile du titulaire, par exemple) protège contre un incendie ou un vol au cabinet.
- Notez sur l'enveloppe la **date** du code (pas le code lui-même à l'extérieur).
- **Conservez aussi les anciens codes** tant que des sauvegardes faites avec eux existent (voir §3).

À ne jamais faire :
- photographier le code, l'enregistrer dans l'ordinateur, un téléphone, un e-mail, une messagerie ou un service en ligne ;
- le ranger avec le disque de sauvegarde (un voleur aurait alors les deux) ;
- le communiquer par téléphone ou message à quelqu'un qui dit être « le support ».

## 3. Remplacer le code (rotation)

Remplacez le code s'il a pu être vu par une autre personne, si une personne qui le connaissait quitte le cabinet, ou s'il est perdu **alors qu'un administrateur peut encore se connecter**.

1. **Administration → Code de récupération → Générer un nouveau code de récupération** (confirmation de votre mot de passe).
2. Recopiez le nouveau code, cochez les deux confirmations, saisissez les groupes demandés, puis **Vérifier et terminer**. Tant que ce n'est pas fait, l'ancien code reste valable.
3. **Immédiatement : Sauvegardes → Sauvegarder maintenant.** Les sauvegardes déjà faites restent protégées par l'**ancien** code ; seule une nouvelle sauvegarde est protégée par le nouveau. Le tableau de bord passe à l'orange (« Le code de récupération a changé : faites une sauvegarde avec le nouveau code. ») jusqu'à cette sauvegarde.
4. Gardez l'ancien code, marqué « ancien, valable pour les sauvegardes jusqu'au JJ/MM/AAAA », tant que ces anciennes sauvegardes sont conservées.

L'opération est inscrite au journal d'audit (sans le code).

## 4. Situations et procédures

| Situation | Que faire |
|---|---|
| Un utilisateur a oublié son mot de passe | Un administrateur : **Administration → Utilisateurs → Réinitialiser le mot de passe**. L'utilisateur choisit un nouveau mot de passe à la connexion suivante. |
| Un compte est bloqué après des essais erronés | Attendre la fin du blocage (30 minutes au plus) ou **Débloquer** dans Administration. |
| Un administrateur a oublié son mot de passe, un autre administrateur peut se connecter | L'autre administrateur réinitialise son mot de passe. |
| **Aucun administrateur** ne peut se connecter | §5 : code de récupération sur l'écran de connexion. |
| Code perdu, un administrateur peut se connecter | Remplacer le code (§3) **puis sauvegarder immédiatement**. |
| Code perdu **et** aucun administrateur ne peut se connecter | **Irrécupérable** (§7). |
| Ordinateur volé ou perdu | La base est illisible sans le compte Windows/macOS de l'ordinateur. Restaurer la dernière sauvegarde sur un autre ordinateur (§6), puis **changer tous les mots de passe** et **remplacer le code de récupération** (§3) s'il était rangé avec l'ordinateur. Vérifier le journal (§8). |
| Disque en panne, nouvel ordinateur, Windows réinstallé, compte utilisateur changé | Installer l'application → au premier lancement **Restaurer une sauvegarde** → code de récupération (§6). |
| Passage de Windows à macOS (ou l'inverse) | Comme ci-dessus : les sauvegardes sont compatibles. |
| L'écran **Récupération des données** s'affiche au démarrage | Les données actuelles ne sont pas effacées. Restaurer la dernière sauvegarde depuis cet écran avec le code. Ne pas réinstaller l'application avant. |
| Coupure de courant pendant une sauvegarde | Rien à faire : le fichier inachevé est ignoré et supprimé, la sauvegarde suivante a lieu normalement. |
| Coupure de courant pendant une restauration | Relancer l'application : elle termine la restauration ou remet les anciennes données. |
| Disque de sauvegarde endommagé | La vérification le signale. Utiliser une sauvegarde plus ancienne ou un autre dossier de sauvegarde. |
| Logiciel malveillant (rançongiciel) sur l'ordinateur | Débrancher l'ordinateur du réseau, ne pas brancher le disque de sauvegarde dessus, contacter le support. D'où la règle : **garder un disque de sauvegarde débranché, hors du cabinet, et l'alterner** avec un autre. |
| « Démarrage impossible » ou « Lancement refusé » | L'application ne crée ni ne lit aucune donnée dans ce cas. Relancer depuis le menu Démarrer / le dossier Applications ; si le message persiste, contacter le support. |

## 5. Réinitialiser l'accès administrateur avec le code

À utiliser uniquement si **aucun** administrateur ne peut se connecter.

1. Sur l'écran de connexion : **Aucun administrateur ne peut se connecter ? Utiliser le code de récupération**.
2. Saisissez le code de récupération, l'**identifiant** d'un compte administrateur et un nouveau mot de passe, puis **Définir le nouveau mot de passe**.
3. Connectez-vous avec ce compte. Comme pour la connexion, après 5 codes erronés la saisie est bloquée, de 1 minute jusqu’à 30 minutes.
4. Ensuite : vérifiez le journal d'audit (§8) et remplacez le code (§3) si quelqu'un d'autre a pu le voir pendant l'opération.

La réinitialisation, réussie ou non, est inscrite au journal d'audit (sans le code ni le mot de passe).

## 6. Restaurer sur un nouvel ordinateur

1. Branchez le disque de sauvegarde et installez l'application.
2. Au premier lancement : **Restaurer une sauvegarde** au lieu de configurer un nouveau cabinet.
3. Choisissez le fichier `.dcmbackup` le plus récent, vérifiez la date affichée, saisissez le code de récupération **valable pour cette sauvegarde** (§3), confirmez, puis **Redémarrer maintenant**. Si vous copiez une sauvegarde **automatique** sur un autre disque, copiez aussi le dossier `dcm-documents` rangé à côté : il contient les radiographies, photos et PDF des patients. Une sauvegarde **manuelle** contient tout en un seul fichier.
4. Connectez-vous avec un compte de la sauvegarde. L'ordinateur reçoit un nouvel identifiant.
5. **Sauvegardes** : vérifiez le dossier de sauvegarde puis **Sauvegarder maintenant**.

Les modifications faites après la sauvegarde restaurée sont perdues : d'où l'importance de la sauvegarde quotidienne.

## 7. Le cas irrécupérable

Si le code de récupération est perdu **et** qu'aucun administrateur ne peut se connecter, ou si l'ordinateur est perdu **et** que le code est perdu, **les données ne peuvent pas être récupérées**, ni par le cabinet ni par le développeur. C'est voulu : sans cette règle, un voleur pourrait lui aussi récupérer les données.

Pour que cela n'arrive jamais :
- au moins **deux comptes administrateur** pour des personnes de confiance différentes, si l'organisation du cabinet le permet ;
- le code rangé en lieu sûr (§2), vérifié de temps en temps (l'enveloppe est-elle toujours là ?) ;
- une sauvegarde quotidienne, et un disque gardé hors du cabinet.

## 8. Après un incident : vérifier le journal d'audit

**Journal d'audit → Vérifier maintenant**, avec le disque de sauvegarde branché :
- « Aucune altération trouvée : le journal concorde avec les sauvegardes lues » : le journal, les enregistrements de sauvegarde et les fichiers de sauvegarde lus concordent. Ce n'est pas une garantie absolue : une personne qui contrôle l'ordinateur et efface aussi les sauvegardes récentes et leurs traces ne laisserait rien de discordant. Seul un disque gardé débranché pendant l'incident peut le révéler : branchez-le et vérifiez à nouveau ;
- « À examiner : des sauvegardes récentes sont endommagées ou manquantes » : traiter comme un incident possible, car une sauvegarde endommagée ou supprimée peut masquer une suppression d'entrées. Conserver les fichiers concernés, vérifier dans **Sauvegardes**, prévenir le titulaire du cabinet ;
- « Aucune incohérence interne trouvée, mais le journal n'a pu être comparé à aucune sauvegarde » : brancher le disque de sauvegarde ou faire une sauvegarde, puis vérifier à nouveau ;
- « Altération du journal détectée » : ne rien modifier, garder toutes les sauvegardes et l'ordinateur en l'état, prévenir le titulaire du cabinet et le support. Les obligations éventuelles de déclaration relèvent d'un conseil juridique.

La page **Sécurité** indique aussi le résultat enregistré de la dernière vérification et sa date : c'est un résultat passé, pas un état actuel.
