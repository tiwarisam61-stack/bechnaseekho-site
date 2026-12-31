# CRM backup

Supabase's Free plan makes no backups, so the CRM makes its own every night after 2:00 AM IST.

- `scripts/crm-backup/nightly.mjs` runs on the CRM's Netlify site. It looks every hour and works once a night, so a failed night is tried again an hour later.
- It copies all CRM data, the files in Supabase Storage, and the statements that build the tables, functions and permissions again. Staff passwords and stored secrets are not copied.
- Each copy is locked with `public-key.mjs` before it is stored in Netlify Blobs (store `crm-backups`). The newest 14 nights are kept.
- Only the owner's private key file (`crm-backup-key.pem`) opens a copy. It is not in this repository or on any server. Without it, the copies cannot be opened.
- Management sees the last backup under Settings & Audit, and a warning on the dashboard when it is overdue.

## Packaging

Bundle the job into the CRM's Netlify package, next to `crm-daily-summary.mjs`. It is not in `netlify/functions`, so the website never runs it:

    esbuild scripts/crm-backup/nightly.mjs --bundle --platform=node --format=esm --outfile=<package>/functions/crm-nightly-backup.mjs

`@netlify/blobs` must be resolvable (`NODE_PATH`).

## Restoring

1. Download the night and its files: `netlify blobs:get crm-backups nightly/<date>.locked --output <file>`, and each `files/<id>` listed in `nightly/<date>.json` into one folder.
2. `node scripts/crm-backup/restore.mjs <private key> <night.locked> <files folder> <new folder>` writes `restore.sql` and the files.
3. Run `restore.sql` in an empty Supabase project, upload the files to the same buckets, and point the CRM at the new project. Never run it on the live project.

The output holds candidate data that is not locked. Delete it when the restore is finished.
