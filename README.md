# LocalServers WhatsApp Bot

A companion bot for [LocalServers](https://github.com/aksell1800/LocalServers). It manages the panel over its web API, using [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys). Node.js 20 or newer.

```bash
npm install
npm start          # first run asks for the settings, then prints a pairing code
npm run setup      # change the settings later
```

**Panel URL** defaults to `http://localhost:3000`. If the bot runs on a different machine than the panel, use the panel's address instead, for example its Tailscale IP: `http://100.x.x.x:3000`.

Send `.menu` or `/menu` from the owner number. The owner can use `/allow 628xxx` and `/disallow 628xxx`. With only one number, set both to the same number and send `.menu` in the "Message yourself" chat (buttons may not show there; numbers always work).

If buttons do not appear, set `"buttons": false` in `config.json`. The numbered menu keeps working.

**Notes**
- This uses Baileys, an unofficial WhatsApp library. The bot number can be banned, so do not use your main number.
- `config.json` holds the panel admin password and `auth/` holds the WhatsApp session. Never commit or share them.
- Allowed users get Member accounts, which can run commands on the panel device. Only allow people you trust.
