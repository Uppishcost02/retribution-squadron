# RSQ Command • Railway setup

Built for [Uppishcost02/retribution-squadron](https://github.com/Uppishcost02/retribution-squadron) at commit `9a92582b6e738045169dca9d7f83807ac3416910`. This is a modified noncommercial MyRSI.org distribution. Keep LICENCE.md, attribution and the existing credits.

## 1. Install the code

Use one of these methods. Work on a staging branch first.

- **Existing fork** — In GitHub Desktop clone your fork, create a branch named `rsq-command` and choose Show in Explorer. Extract the **changes** ZIP at the repository root next to package.json. Allow replacements only on the matching base revision. Review the diff, commit and push the branch. If your project has moved ahead, merge your changes instead of blindly replacing files.
- **Full source** — Extract the **source** ZIP to an empty directory. It already includes the changes. Follow DEPLOYMENT_GUIDE.md for the website, Supabase schema and Discord login. Keep all application secrets in Railway Variables. No inventory files or live credentials are bundled.

Use the website service, one replica, always running. This version starts the Discord gateway inside the Node server and reuses My RSI Org's backend functions. No additional public endpoint or Supabase migration is required. Attach a persistent Railway volume at `/data` before enabling the integration. It stores member activity, restrictions, approvals, transaction references and IDs of managed channels. Back it up. Never share a volume across orgs. Do not enable service sleeping or run a second gateway copy.

Build with Node 24.22.3 or newer on the Node 24 line, install dev dependencies at build time and use `npm run build` then `npm start`. Set `NODE_OPTIONS=--max-old-space-size=6144` for a builder with sufficient memory. Use `/healthz` for website health. Look separately for **RSQ ready** in the deployment logs. A healthy website alone does not confirm Discord connectivity.

## 2. Prepare a private test server

In the [Discord Developer Portal](https://discord.com/developers/applications) create a bot application for RSQ Command. A separate bot avoids competing with another integration. Enable Server Members Intent and Presence Intent. Message Content is unnecessary. Invite the bot with bot and applications.commands scopes. Give View Channels, Send Messages, Manage Roles and Manage Channels where needed. Use channel overrides to limit management to the operations category. No Administrator permission is needed.

Enable Discord Developer Mode and copy IDs as text. Create Active, Inactive and Command Staff roles. Put Command Staff above the bot and managed roles below it. Give Active to members you want tracked. Keep inactive members able to run commands in a help channel. Hide restricted channels from everyone except appropriate member roles. Discord permissions are additive, so check other access-granting roles too.

Use a private audit channel, a members-only news channel, a recognition channel and a dedicated members-only voice category. All four voice rooms inherit the same access, including the room called Command. Restrict that category appropriately. Avoid mapping any managed role through My RSI Org's other two-way Discord sync. Never map a rank or certificate to a role with staff or sensitive permissions.

## 3. Configure Railway

Keep your website's original configuration intact. Add these variables to the web service. Replace example values with real IDs, leave unused optional channels blank and keep ID strings quoted inside JSON. RSQ_TOKEN is the bot token, distinct from the OAuth client secret.

```dotenv
RSQ_ENABLED=true
RSQ_LIVE=false
RSQ_ENFORCE=false
RSQ_DIR=/data/rsq
RSQ_TOKEN=
RSQ_GUILD=
RSQ_ACTIVE_ROLE=
RSQ_INACTIVE_ROLE=
RSQ_STAFF_ROLE=
RSQ_LOG=
RSQ_NEWS=
RSQ_AWARDS=
RSQ_VOICE_CATEGORY=
RSQ_DAYS=30
RSQ_EXEMPT=
RSQ_STRIP=
RSQ_RANK_ORDER=
RSQ_RANKS={}
RSQ_CERTS={}
```

- RSQ_GUILD is the Discord server ID. RSQ_LOG is required for live mode. RSQ_NEWS, RSQ_AWARDS and RSQ_VOICE_CATEGORY each enable one optional feature.
- RSQ_EXEMPT accepts comma-separated Discord **user** IDs. Server owner, Discord administrators, staff and website system admins are exempt from automatic role changes and inactivity enforcement. Staff must also have Active and a linked, non-client website account to use the staff commands.
- RSQ_STRIP accepts extra Discord **role** IDs to revoke on inactivity. They stay removed after recovery until leadership grants them manually. Keep IDs distinct across all mappings. Do not assign the same role as both Active and a mapped rank.
- Read website IDs with `select id,name from public.ranks order by id;` and `select id,name from public.certifications order by id;` in Supabase. Set RSQ_RANK_ORDER from lowest to highest website rank ID, for example `4,7,9`. This is required for promotion detection. A first assignment to a configured rank also counts. RSQ_RANKS and RSQ_CERTS map website IDs to Discord role IDs, for example `{"4":"123456789012345678"}`. Never use example IDs as real mappings. Certificate shout-outs work even without a role map.

## 4. Test and enable

1. Have a test member sign into My RSI Org with Discord, promote them above Client, assign Active in Discord and enable Warehouse in My RSI Org. Confirm `/activity` works after a minute. Preview registers guild commands and tracks activity locally. It does not send announcements, change roles or write warehouse transactions.
2. Set RSQ_LIVE=true in staging. This enables real changes including **mapped rank and certificate reconciliation**. Review permissions, role hierarchy and mappings first. The bot compares member snapshots every minute. Existing awards establish a baseline. Brief changes between polls can be missed.
3. Test one new Member announcement using the Discord checkbox. It adds a visible [Discord] title prefix. Only new eligible notices since the first live scan are posted, once per ID. Text is capped at 1,950 characters and mass mentions are suppressed. Confirm the correct audience. Test a rank change and certificate assignment.
4. Schedule an ordinary clearance-zero, non-joint operation in My RSI Org. Staging, Command, Alpha and Bravo open 30 minutes early. An Active operation remains open until concluded. Scheduled operations without an end fall back to six hours after start. Discord scheduled external events without an existing voice channel also qualify. Avoid scheduling the same event twice. Cleanup waits 15 minutes after the end is detected and skips occupied or moved rooms. Only recorded bot-created channel IDs in that category qualify.
5. Confirm a stock change and verify the movement in the website. Test a denied user. Check the private audit channel.
6. Review `/personnel` status for members before enabling RSQ_ENFORCE=true. Preview time counts toward inactivity. Members already over the threshold can be restricted immediately. Use a fresh staging volume for tests and start production monitoring with a clean dedicated volume.

## Commands

| Command | Purpose |
|---|---|
| /inventory catalog, locations | Look up item and location IDs |
| /inventory open | Create empty stock for an existing catalog item and location |
| /inventory search | Browse stock by name, quality, or warehouse and get stock IDs |
| /inventory add, remove | Restock or make a downward adjustment |
| /inventory transfer | Move between matching catalog stock IDs |
| /inventory request | Submit a withdrawal for website review |
| /inventory history | List recent movements |
| /activity | Check observed idle time and leave |
| /leave, /reactivate | Send a request to the staff log |
| /personnel | Staff status, restore, approve-leave, end-leave or deny |

Use positive whole catalog units. Decide on mSCU before importing fractional SCU. The bot does not import old JSON automatically. Warehouse view permission is required, plus warehouse manage for changes or warehouse request for withdrawals. Confirmations expire after 60 seconds and check identity and stock again. If a write times out, inspect history before retrying.

## Activity and recovery

Publish the policy to members before launch. Discord messages and typing in visible guild channels, presence in a non-AFK voice room, visible Star Citizen play and warehouse commands reset the clock. Voice presence is sampled once per minute and does not prove someone spoke. Invisible or hidden game activity cannot be seen. No voice recording or message content is stored. Review local data retention and restrict access to the volume. Approved leave pauses and resets idle time. Disconnected gaps are excluded. Warnings are attempted by DM 16, 9 and 3 days before the deadline. Closed DMs are logged.

Enforcement blocks authenticated website API access and sign-in, including existing sessions on their next request. It leaves public pages available. Previously loaded data and already-issued realtime subscriptions can persist until refresh or token expiry. Standard access returns after a staff member uses `/personnel member:@member action:restore`. The website rank and certifications remain on record. No automatic bans, kicks or deletions of personnel records.

For emergency recovery set RSQ_ENFORCE=false and redeploy to lift the website gate. This does not reverse Discord role changes. Restore affected members through staff commands while live, then verify role assignments. Set RSQ_LIVE=false to pause live automation, or RSQ_ENABLED=false to stop the bot. Clean up any remaining temporary rooms manually if shutting down permanently.

## Local checks

```powershell
npm ci
$env:NODE_OPTIONS="--max-old-space-size=6144"
npm run build
node --test rsq/verify.mjs
npm test -- tests/cov-db-warehouse-stock.test.ts tests/cov3-actions-logistics-warehouse.test.ts tests/sec-warehouse.test.ts tests/cov3-actions-core-auth.test.ts tests/sec-authz-core.test.ts
```

Run offline tests in a clean shell with no production credentials. Use a staging server to verify actual Discord permissions, presence visibility, Supabase joins, role changes and Railway persistence before production.
