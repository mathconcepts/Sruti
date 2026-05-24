# Baileys Session Recovery Runbook

Baileys is a reverse-engineered WhatsApp Web library. It maintains a persistent session on disk so the bot doesn't need to re-pair after every restart. This runbook covers what to do when the session breaks.

---

## Normal Restart

After a normal process restart (deploy, crash, OOM), Baileys re-uses the session files in `data/baileys_auth/`. No action needed — the bot reconnects automatically within 10 seconds.

**Signs of a normal restart:**
```
WARN  {"statusCode":503} "WhatsApp connection closed" shouldReconnect=true
INFO  "WhatsApp connection established"
```

---

## Session Expired / Logged Out

WhatsApp can invalidate a session if:
- The bot was offline for more than ~14 days
- The bot's WhatsApp account was used on another device (Web)
- WhatsApp flagged the account for suspicious activity

**Signs of a logged-out session:**
```
WARN  {"statusCode":401} "WhatsApp connection closed" shouldReconnect=false
```
Or the bot simply stops responding with no reconnect attempt.

### Recovery steps

1. **Stop the process:**
   ```bash
   docker compose stop sruti
   # or: systemctl stop sruti
   ```

2. **Delete the stale session:**
   ```bash
   rm -rf ./data/baileys_auth/
   ```

3. **Restart and scan the new QR:**
   ```bash
   docker compose start sruti
   docker compose logs -f sruti
   ```
   A QR code will appear in the logs (ASCII art). Open WhatsApp on the bot's phone, go to **Linked Devices → Link a Device**, and scan the QR.

4. **Verify:**
   ```bash
   # Send a test message to the SLMTS group from a different number
   # The bot should classify it within 5 seconds
   docker compose logs --tail 20 sruti
   ```

---

## Account Banned

Baileys operates in WhatsApp's Terms of Service gray zone. Accounts have been banned for:
- High message volume from a single number
- Unusual behaviour (joining many groups, rapid message sending)
- WhatsApp Web multi-device abuse detection

**Signs of a ban:**
- QR scan succeeds but the connection immediately drops with code 401
- The bot's phone number shows "This phone number is banned from WhatsApp"

### Mitigation

1. **Use a dedicated bot number** — never the same number you use personally
2. **Start with a new SIM** if banned — SIM bans are number-specific, not device-specific
3. **Switch adapter** — if WhatsApp bans are recurrent, switch to the Signal adapter:
   ```bash
   # In .env:
   CHANNEL_PROVIDER=signal
   SIGNAL_PHONE=+91XXXXXXXXXX
   ```
   See `docs/adapters/signal.md` for Signal setup.

---

## Fly.io Specific

On Fly.io, Baileys session files are stored in the attached persistent volume (`sruti_data`). The volume survives restarts and deploys.

### Verify volume is attached

```bash
fly volumes list -a sruti-slmts
fly status -a sruti-slmts
```

### Emergency session reset on Fly

```bash
# SSH into the machine
fly ssh console -a sruti-slmts

# Inside the machine:
rm -rf /app/data/baileys_auth/
exit

# Restart to trigger QR re-pair
fly restart -a sruti-slmts
fly logs -a sruti-slmts
```

---

## Raspberry Pi Specific

Session files live at `./data/baileys_auth/` relative to the project directory. If the Pi loses power without a clean shutdown, the session files may be corrupted.

**Check for corruption:**
```bash
ls -la ./data/baileys_auth/
# Should show: creds.json, session-*.json files
# If the directory is empty or creds.json is 0 bytes → corrupted
```

**Fix:**
```bash
rm -rf ./data/baileys_auth/
bun run dev
# Scan QR code
```

---

## Alert: Admin DM on Session Loss

When Sruti detects a disconnection it cannot auto-recover from (`shouldReconnect=false`), it attempts to send a WhatsApp DM to the admin number configured in `schools/{id}/config.yaml`:

```yaml
admin:
  jid: "91XXXXXXXXXX@s.whatsapp.net"
```

The DM reads:
> ⚠️ *Sruti session lost* — please restart and scan a new QR code to reconnect.

This DM may not arrive if the account itself is banned (the send will fail silently). In that case, rely on log monitoring.

---

## Log Monitoring

Set up a simple uptime check:
```bash
# Check that the process is alive every 5 minutes
# Add to crontab: */5 * * * * /usr/local/bin/sruti-healthcheck.sh

#!/bin/bash
if ! curl -sf http://localhost:3001/api/health > /dev/null; then
  echo "Sruti is down" | mail -s "Sruti alert" admin@example.com
fi
```
