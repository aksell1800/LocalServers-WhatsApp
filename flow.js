// Menu logic and panel API client. No WhatsApp code here.
const PER = 10;
const EGGS = ['node', 'python', 'vanilla', 'paper', 'purpur', 'spigot', 'fabric', 'bedrock'];
const MC = EGGS.slice(2);
const LIMITS = { limit: ['RAM', 'MB', 128, 4096], cpuLimit: ['CPU', '%', 10, 400], diskLimit: ['Disk', 'MB', 100, 10240] };
const opt = (id, label) => ({ id, label });
const BACK = opt('back', '↩️ Back'), HOME = opt('home', '🏠 Menu');

export function panelClient({ panelUrl, panelUser, panelPassword }) {
  let cookie = '';
  const call = async (path, body, retry = true) => {
    const r = await fetch(panelUrl + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    }).catch(() => { throw new Error('Cannot reach the panel at ' + panelUrl); });
    if (r.status === 401 && retry && path !== '/login') { await login(); return call(path, body, false); }
    if (!r.ok) throw new Error(await r.text());
    if (path === '/login') cookie = r.headers.get('set-cookie').split(';')[0];
    return r.json();
  };
  const login = () => call('/login', { username: panelUser, password: panelPassword });
  return call;
}

export function createBot({ api, store, send, publicUrl, owner }) {
  const states = new Map();
  const isOwner = id => id === owner;
  const can = id => isOwner(id) || store.data.allowed.includes(id);
  // non-owners only see accounts they created, and servers assigned to those accounts
  const myUsers = async id => (await api('/users')).filter(u => isOwner(id) || store.data.creators[u.id] === id);
  const myServers = async id => {
    const mine = new Set((await myUsers(id)).map(u => u.id));
    return (await api('/servers')).filter(s => isOwner(id) || (s.users || []).some(u => mine.has(u)));
  };
  const size = (v, unit) => (v ? v + unit : 'Unlimited');

  const home = (chat, id) => {
    states.delete(id);
    return send(chat, '*LocalServers Admin Bot*\n🤖 Status: Online\n👤 Developer: @aksellsky\n\nCreate users and servers from WhatsApp.', [
      opt('acc', '👤 Create Account'), opt('srv', '🖥 Create Server'), opt('sl:0', '📋 Server List'), opt('ul:0', '👥 User List'),
      ...(isOwner(id) ? [opt('access', '🔑 Access List')] : [])]);
  };

  const paged = (chat, title, items, page, prefix, extra) => {
    const max = Math.max(0, Math.ceil(items.length / PER) - 1);
    page = Math.min(Math.max(0, page || 0), max);
    return send(chat, `${title} (${items.length})${items.length ? '' : '\nNothing here yet.'}`, [
      ...items.slice(page * PER, page * PER + PER),
      ...(page > 0 ? [opt(`${prefix}:${page - 1}`, '⬅️ Previous')] : []),
      ...(page < max ? [opt(`${prefix}:${page + 1}`, '➡️ Next')] : []), extra]);
  };

  async function menu(chat, id) {
    const s = states.get(id); s.wait = null;
    const user = s.user && (await myUsers(id)).find(u => u.id === s.user);
    const mc = MC.includes(s.type);
    return send(chat, `*Server Configuration*\nName: ${s.name || '-'}\nEgg: ${s.type || '-'}\n` +
      (mc ? `Version: ${s.version || '-'}\nEULA: ${s.eula ? 'Accepted' : 'Not accepted'} (aka.ms/MinecraftEULA)\n` : '') +
      `RAM: ${size(s.limit, ' MB')}\nCPU: ${size(s.cpuLimit, '%')}\nDisk: ${size(s.diskLimit, ' MB')}\nUser: ${user ? user.username : '-'}`, [
      opt('name', '✏️ Name'), opt('egg', '🥚 Egg'),
      ...(mc ? [opt('ver:0', '📦 Version'), opt('eula', (s.eula ? '☑️' : '⬜') + ' Accept EULA')] : []),
      opt('l:limit', '🧠 RAM'), opt('l:cpuLimit', '⚙️ CPU'), opt('l:diskLimit', '💾 Disk'), opt('user:0', '👤 User'),
      opt('go', '✅ Create Server'), opt('home', '❌ Cancel')]);
  }

  async function makeAccount(chat, id, password) {
    const s = states.get(id);
    const list = await api('/users', { username: s.username, password, role: 'member' });
    const u = list.find(x => x.username === s.username);
    store.data.creators[u.id] = id; store.save(); states.delete(id);
    await send(chat, `✅ *Account created*\nUsername: ${u.username}\nPassword: ${password}\nPanel: ${publicUrl}\n\nPlease change the password after signing in.`, null, true);
    return home(chat, id);
  }

  async function watchInstall(chat, serverId, name) {
    for (let i = 0; i < 180; i++) {
      await new Promise(r => setTimeout(r, 10000));
      const s = (await api('/servers')).find(x => x.id === serverId);
      if (!s) return;
      if (s.status !== 'installing') return send(chat, `📦 Installation of "${name}" has finished. Check the console in the panel.`, null, true);
    }
  }

  async function action(chat, id, data) {
    const [a, val] = data.split(':');
    if (a === 'home') return home(chat, id);
    if (a === 'acc') { states.set(id, { wait: 'username' }); return send(chat, 'Enter a username (3-24 characters: letters, numbers, . _ -)', [HOME]); }
    if (a === 'srv') { states.set(id, { flow: 'srv', limit: 1024, cpuLimit: 100, diskLimit: 2048 }); return menu(chat, id); }
    if (a === 'sl') return paged(chat, '📋 *Server List*', (await myServers(id)).map(x => opt('sv:' + x.id, `${x.status === 'running' ? '🟢' : '🔴'} ${x.name}`)), +val, 'sl', HOME);
    if (a === 'ul') return paged(chat, '👥 *User List*', (await myUsers(id)).map(u => opt('us:' + u.id, u.username)), +val, 'ul', HOME);
    if (a === 'sv') {
      const x = (await myServers(id)).find(x => x.id === val);
      if (!x) return home(chat, id);
      const names = (await api('/users')).filter(u => (x.users || []).includes(u.id)).map(u => u.username);
      return send(chat, `🖥 *${x.name}*\nStatus: ${x.status}\nEgg: ${x.type}${x.mcver ? ' ' + x.mcver : ''}\nRAM: ${size(x.limit, ' MB')}\nCPU: ${size(x.cpuLimit, '%')}\nDisk: ${size(x.diskLimit, ' MB')}\nUser: ${names.join(', ') || '-'}`, [opt('sl:0', '↩️ Back'), HOME]);
    }
    if (a === 'us') {
      const u = (await myUsers(id)).find(u => u.id === val);
      if (!u) return home(chat, id);
      return send(chat, `👤 *${u.username}*\nRole: ${u.role}`, [opt('ul:0', '↩️ Back'), HOME]);
    }
    if (a === 'access' && isOwner(id)) return send(chat, `*Authorized numbers*\n${store.data.allowed.join('\n') || '(none)'}\n\n/allow 628xxx\n/disallow 628xxx`, [HOME]);

    // everything below belongs to the server wizard
    const s = states.get(id);
    if (!s || s.flow !== 'srv') return home(chat, id);
    if (a === 'back') return menu(chat, id);
    if (a === 'name') { s.wait = 'srvname'; return send(chat, 'Enter a server name (max. 40 characters)', [BACK]); }
    if (a === 'egg') return send(chat, 'Select an egg', [...EGGS.map(e => opt('e:' + e, e)), BACK]);
    if (a === 'e' && EGGS.includes(val)) { Object.assign(s, { type: val, version: null, eula: false }); return menu(chat, id); }
    if (a === 'ver' && MC.includes(s.type)) {
      s.versions = await api('/mc?egg=' + s.type);
      return paged(chat, `Select a ${s.type} version`, s.versions.map(v => opt('v:' + v, v)), +val, 'ver', BACK);
    }
    if (a === 'v' && s.versions?.includes(val)) { s.version = val; return menu(chat, id); }
    if (a === 'eula') { s.eula = !s.eula; return menu(chat, id); }
    if (a === 'l' && LIMITS[val]) {
      const [n, u, min, max] = LIMITS[val]; s.wait = val;
      return send(chat, `Enter the ${n} limit in ${u}. Minimum ${min}${isOwner(id) ? ', or 0 for unlimited' : ', maximum ' + max}.`, [BACK]);
    }
    if (a === 'user') {
      const l = await myUsers(id);
      return paged(chat, l.length ? 'Who will this server belong to?' : 'Create an account first', l.map(u => opt('u:' + u.id, u.username)), +val, 'user', BACK);
    }
    if (a === 'u' && (await myUsers(id)).some(u => u.id === val)) { s.user = val; return menu(chat, id); }
    if (a === 'go') {
      const miss = [!s.name && 'Name', !s.type && 'Egg', MC.includes(s.type) && !s.version && 'Version', !s.user && 'User'].filter(Boolean);
      if (miss.length) { await send(chat, 'Missing fields: ' + miss.join(', '), null, true); return menu(chat, id); }
      states.delete(id);
      const made = await api('/servers', { name: s.name, type: s.type, version: s.version, eula: s.eula, limit: s.limit, cpuLimit: s.cpuLimit, diskLimit: s.diskLimit, users: [s.user] });
      await send(chat, `✅ *Server "${made.name}" created*\nPanel: ${publicUrl}`, null, true);
      if (MC.includes(s.type)) watchInstall(chat, made.id, made.name).catch(() => {});
      return home(chat, id);
    }
    return menu(chat, id);
  }

  // text = typed message, choice = id of a tapped button (or of a typed number)
  return async function handle({ chat, id, text = '', choice }) {
    const [cmd, arg] = text.trim().split(/\s+/);
    const c = /^[./]/.test(cmd) ? cmd.slice(1).toLowerCase() : '';
    if (c === 'id') return send(chat, 'Your number: ' + id, null, true);
    if (!can(id)) {
      if (c === 'menu' || c === 'start') return send(chat, `⛔ Access denied.\nAsk the owner to send: /allow ${id}`, null, true);
      return; // stay silent for ordinary chats
    }
    if (c === 'menu' || c === 'start' || c === 'cancel') return home(chat, id);
    if (c === 'allow' || c === 'disallow') {
      if (!isOwner(id)) return send(chat, '⛔ This command is restricted to the owner.', null, true);
      const num = (arg || '').replace(/\D/g, '');
      if (num.length < 8) return send(chat, `Usage: /${c} 628123456789`, null, true);
      store.data.allowed = store.data.allowed.filter(x => x !== num);
      if (c === 'allow') store.data.allowed.push(num); else states.delete(num);
      store.save();
      return send(chat, c === 'allow' ? `✅ Access granted to ${num}` : `🚫 Access revoked for ${num}`, null, true);
    }
    if (choice) return action(chat, id, choice);
    const s = states.get(id);
    if (!s?.wait) return; // only react to commands, buttons and expected input
    const value = text.trim();
    if (s.wait === 'username') {
      if (!/^[A-Za-z0-9_.-]{3,24}$/.test(value)) return send(chat, 'Invalid username. Please try again.', [HOME]);
      s.username = value; s.wait = 'password';
      return send(chat, 'Enter a password (min. 6 characters), or generate a random one.', [opt('rand', '🎲 Random password'), HOME]);
    }
    if (s.wait === 'password') return makeAccount(chat, id, value);
    if (s.wait === 'srvname') { s.name = value.slice(0, 40); return menu(chat, id); }
    const [n, , min, max] = LIMITS[s.wait];
    const v = /^\d+$/.test(value) ? +value : NaN;
    if (!(v === 0 && isOwner(id)) && !(v >= min && (isOwner(id) || v <= max))) return send(chat, `Invalid ${n} value. Please try again.`, [BACK]);
    s[s.wait] = v;
    return menu(chat, id);
  };
}
