# Sauvegarde et déménagement de la base

## Pourquoi
La base PostgreSQL **gratuite** de Render est **supprimée environ 44 jours après sa création** (30 jours, puis 14 jours de grâce) et n'a **aucune sauvegarde**. Pour ne jamais perdre les comptes :
1. sauvegarder chaque jour, de façon chiffrée ;
2. avant l'échéance, soit passer la base de Render en offre payante, soit la déménager vers une base gratuite sans expiration (par exemple Neon).

## Sauvegarde quotidienne (GitHub Actions)
1. Render → `momentum-db` → **Connect** → **External Database URL** : copie l'adresse.
2. GitHub → dépôt `momentum-cloud` → Settings → Secrets and variables → Actions → New repository secret :
   - `DATABASE_URL` = l'adresse externe copiée ;
   - `BACKUP_PASSPHRASE` = une phrase secrète d'au moins 12 caractères. **Garde-la dans un gestionnaire de mots de passe : sans elle, une sauvegarde est inutilisable.**
3. Actions → « Sauvegarde de la base » → Run workflow, pour vérifier. Ensuite elle tourne chaque nuit à 3 h 17 UTC.
4. Les fichiers `.mbk` sont dans l'onglet Artifacts de chaque exécution (30 jours). Télécharge-en un de temps en temps ailleurs.

## Sauvegarde à la main
```bash
BACKUP_PASSPHRASE='...' DATABASE_URL='postgres://...' npm run backup -- momentum.mbk
```

## Restauration / déménagement vers une nouvelle base
1. Crée une base PostgreSQL vide (Neon, Supabase, Render payant…) et copie son adresse.
2. Restaure :
```bash
BACKUP_PASSPHRASE='...' DATABASE_URL='<adresse de la NOUVELLE base>' npm run restore -- momentum.mbk
```
La commande crée le schéma puis charge toutes les données. Elle refuse une base qui contient déjà des comptes.
3. Render → `momentum-cloud` → Environment → remplace `DATABASE_URL` par l'adresse de la nouvelle base → Save. Le serveur redémarre sur la nouvelle base.
4. Vérifie : `https://momentum-cloud.onrender.com/health` répond `"ok": true`, puis connecte-toi dans l'app.

Le fichier contient les e-mails et les mots de passe hachés : il est chiffré en AES-256-GCM, ne le partage pas.

## Moving to another database (e.g. Render → Neon)

1. Create the new, empty Postgres (Neon: project `momentum`, direct connection string).
2. On the Render service, set `MIGRATE_FROM_URL` to the **old** database URL, then change `DATABASE_URL` to the **new** one.
3. On boot the server creates the schema on the new database and copies every table, but only if the new database has no users yet. The deploy log shows `Database move done: …`.
4. Remove `MIGRATE_FROM_URL`. (Leaving it is harmless: a database that already has users is never touched.)
