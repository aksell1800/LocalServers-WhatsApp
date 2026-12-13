// WhatsApp connection (pairing code), buttons and configuration
import fs from 'node:fs';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, generateWAMessageFromContent, Browsers } from '@whiskeysockets/baileys';
import pino from 'pino';
import { createBot, panelClient } from './flow.js';

process.chdir(new URL('.', import.meta.url).pathname);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f)); } catch (e) { if (e.code === 'ENOENT') return d; throw e; } };
const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2), { mode: 0o600 });

async function setup() {
  const old = read('config.json', {});
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q, def = '') => (await rl.question(`${q}${def ? ` [${def}]` : ''}: `)).trim() || def;
  const digits = v => v.replace(/\D/g, '').replace(/^0/, '62');
  const panelUrl = (await ask('Panel URL', old.panelUrl || 'http://localhost:3000')).replace(/\/+$/, '');
  const cfg = {
    panelUrl,
    publicUrl: await ask('Panel URL shown to users', old.publicUrl || panelUrl),
    panelUser: await ask('Panel admin username', old.panelUser || 'admin'),
    panelPassword: await ask('Panel admin password', old.panelPassword),
    botNumber: digits(await ask('Bot WhatsApp number (628xxx)', old.botNumber)),
    ownerNumber: digits(await ask('Owner WhatsApp number (628xxx)', old.ownerNumber)),
    buttons: old.buttons ?? true,
  };
  rl.close();
  write('config.json', cfg);
  return cfg;
}

const cfg = process.argv.includes('--setup') || !fs.existsSync('config.json') ? await setup() : read('config.json');
const data = { allowed: [], creators: {}, ...read('data.json', {}) };
const store = { data, save: () => write('data.json', data) };

let sock;
const menus = new Map(); // chat -> { key, ids } of the current menu
const sent = new Set(); // ids of the bot's own messages, so it never answers itself
const started = Math.floor(Date.now() / 1000);
const newId = () => { const id = '3EB0' + crypto.randomBytes(9).toString('hex').toUpperCase(); sent.add(id); if (sent.size > 500) sent.delete(sent.values().next().value); return id; };
const userOf = jid => jid?.split('@')[0].split(':')[0];
// "Message yourself" chat of the linked number
const isSelf = chat => [userOf(sock.user?.id), userOf(sock.user?.lid)].includes(userOf(chat));

// WhatsApp needs these extra nodes to render native buttons
const NODES = [
  { tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] },
  { tag: 'bot', attrs: { biz_bot: '1' } },
];

async function sendButtons(chat, text, options) {
  const button = (name, params) => ({ name, buttonParamsJson: JSON.stringify(params) });
  const buttons = options.length <= 3
    ? options.map(o => button('quick_reply', { display_text: o.label, id: o.id }))
    : [button('single_select', { title: 'Choose', sections: [{ title: 'Menu', rows: options.map(o => ({ title: o.label, id: o.id })) }] })];
  const msg = generateWAMessageFromContent(chat, { interactiveMessage: { body: { text }, footer: { text: 'LocalServers' }, nativeFlowMessage: { buttons } } }, { userJid: sock.user.id });
  sent.add(msg.key.id);
  await sock.relayMessage(chat, msg.message, { messageId: msg.key.id, additionalNodes: NODES });
  return msg.key;
}

// keep = result message that stays in the chat; otherwise it replaces the previous menu
async function send(chat, text, options, keep) {
  const old = menus.get(chat);
  menus.delete(chat);
  for (const k of old?.keys || []) await sock.sendMessage(chat, { delete: k }).catch(() => {});
  if (keep) return sock.sendMessage(chat, { text }, { messageId: newId() });
  // the numbered list always works, even on devices that do not show buttons
  const ids = options?.map(o => o.id) || [];
  const input = ids.length > 0 && ids.every(x => ['home', 'back', 'rand'].includes(x)); // waiting for typed input
  let full = text;
  if (input) full += `\n\n_Type your answer, or reply "back"${ids.includes('rand') ? ' or "random"' : ''}._`;
  else if (options) full += `\n\n${options.map((o, i) => `*${i + 1}.* ${o.label}`).join('\n')}\n\n_Tap a button or reply with a number._`;
  let key;
  // self chat: send the text list too, because buttons on your own messages may not show
  let extra;
  if (cfg.buttons && options && isSelf(chat)) extra = await sendButtons(chat, 'Choose an option', options).catch(e => console.log('Buttons failed:', e.message));
  else if (cfg.buttons && options) key = await sendButtons(chat, full, options).catch(e => console.log('Buttons failed:', e.message));
  if (!key) key = (await sock.sendMessage(chat, { text: full }, { messageId: newId() })).key;
  menus.set(chat, { keys: [key, extra].filter(Boolean), ids, input });
}

const handle = createBot({ api: panelClient(cfg), store, send, publicUrl: cfg.publicUrl, owner: cfg.ownerNumber });

function parse(m) {
  const msg = m.message?.ephemeralMessage?.message || m.message;
  if (!msg) return {};
  let choice = msg.templateButtonReplyMessage?.selectedId || msg.buttonsResponseMessage?.selectedButtonId || msg.listResponseMessage?.singleSelectReply?.selectedRowId;
  const flow = msg.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (flow) try { choice = JSON.parse(flow).id; } catch {}
  return { choice, text: msg.conversation || msg.extendedTextMessage?.text || '' };
}

async function numberOf(key) {
  let jid = [key.remoteJidAlt, key.remoteJid].find(j => j?.endsWith('@s.whatsapp.net'));
  if (!jid) jid = await sock.signalRepository.lidMapping.getPNForLID(key.remoteJid);
  return jid?.split('@')[0].split(':')[0];
}

async function onMessage(m) {
  const chat = m.key.remoteJid;
  if (!chat || !(chat.endsWith('@s.whatsapp.net') || chat.endsWith('@lid'))) return; // private chats only
  // your own messages count only in "Message yourself", never in chats with other people
  const self = isSelf(chat);
  if (sent.has(m.key.id) || (m.key.fromMe && !self) || Number(m.messageTimestamp) < started) return;
  let { choice, text } = parse(m);
  const id = self ? cfg.ownerNumber : await numberOf(m.key);
  if (!id || (!choice && !text)) return;
  const current = menus.get(chat);
  const word = text.trim().toLowerCase();
  if (!choice && current?.input) {
    if (word === 'back') choice = current.ids.find(x => x !== 'rand');
    if (word === 'random' && current.ids.includes('rand')) choice = 'rand';
  } else if (!choice && /^\d{1,2}$/.test(word)) choice = current?.ids[+word - 1]; // a typed number picks a menu entry
  if (choice === 'rand') return handle({ chat, id, text: crypto.randomBytes(6).toString('hex') });
  await handle({ chat, id, text, choice });
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({ auth: state, version, logger: pino({ level: 'silent' }), browser: Browsers.ubuntu('Chrome') });
  let asked = false;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !asked && !state.creds.registered) {
      asked = true;
      try {
        const code = await sock.requestPairingCode(cfg.botNumber);
        console.log(`\nPairing code: ${code}\nWhatsApp > Linked devices > Link a device > Link with phone number instead\n`);
      } catch (e) { console.log('Pairing failed:', e.message); }
    }
    if (connection === 'open') console.log('WhatsApp connected. Send .menu from the owner number.');
    if (connection === 'close') {
      if (lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut) return console.log('Logged out. Delete the auth folder and start again.');
      setTimeout(connect, 3000);
    }
  });
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      if (type !== 'notify' && !m.key.fromMe) continue; // self-chat messages can arrive as "append"
      try { await onMessage(m); }
      catch (e) { console.log(e.message); await send(m.key.remoteJid, '⚠️ ' + e.message, null, true).catch(() => {}); }
    }
  });
}
connect();
