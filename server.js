import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8080);
const ARENA = 165;
const ROADS = [-82.5, 0, 82.5];
const MAX_LOADOUT_PTS = 9;

const AMMO_STATS = {
  apfsds: { dmg: 42, speed: 96, grav: 1.8, cool: 0.88, splash: 0, cost: 2 },
  he: { dmg: 34, speed: 68, grav: 4.4, cool: 1.2, splash: 6, cost: 3 },
  heat: { dmg: 54, speed: 78, grav: 2.9, cool: 1.32, splash: 2, cost: 3 },
  rapid: { dmg: 15, speed: 92, grav: 2.1, cool: 0.28, splash: 0, cost: 2 }
};
const BARREL_STATS = {
  standard: { dmgM: 1, coolM: 1, spdM: 1, splashAdd: 0, cost: 2 },
  heavy: { dmgM: 1.35, coolM: 1.45, spdM: 0.82, splashAdd: 1.5, cost: 4 },
  sniper: { dmgM: 1.12, coolM: 1.22, spdM: 1.35, splashAdd: 0, cost: 3 },
  twin: { dmgM: 0.55, coolM: 0.58, spdM: 1, splashAdd: 0, cost: 3 }
};
const STYLE_STATS = {
  t72: { hp: 100, cost: 3 },
  abrams: { hp: 125, cost: 4 },
  leopard: { hp: 120, cost: 4 },
  merkava: { hp: 135, cost: 4 },
  type90: { hp: 95, cost: 3 },
  light: { hp: 75, cost: 2 }
};

const R = (a, b) => a + Math.random() * (b - a);
const clamp = (n, min, max) => Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : 0;
const normA = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const safeStr = (v, fb, max = 16) => (typeof v === 'string' && /^[a-z0-9_-]+$/i.test(v)) ? v.slice(0, max) : fb;
const safeName = (v) => (typeof v === 'string' && v.trim()) ? v.trim().slice(0, 18) : 'Commander';
const normalizePlayerName = (v) => safeName(v).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || safeName(v).toLowerCase().replace(/\s+/g, '');
function claimUniqueName(requested, currentPlayer) {
  const base = safeName(requested);
  const taken = new Set();
  for (const room of rooms.values()) {
    for (const player of room.players.values()) {
      if (player !== currentPlayer && player.nameClaimed) taken.add(normalizePlayerName(player.name));
    }
  }
  if (!taken.has(normalizePlayerName(base))) return base;
  for (let suffix = 2; ; suffix++) {
    const tag = ` (${suffix})`;
    const candidate = `${base.slice(0, 18 - tag.length).trimEnd()}${tag}`;
    if (!taken.has(normalizePlayerName(candidate))) return candidate;
  }
}

function validateLoadout(ammo, barrel, style) {
  let a = AMMO_STATS[ammo] ? ammo : 'apfsds';
  let b = BARREL_STATS[barrel] ? barrel : 'standard';
  let s = STYLE_STATS[style] ? style : 't72';
  if (AMMO_STATS[a].cost + BARREL_STATS[b].cost + STYLE_STATS[s].cost > MAX_LOADOUT_PTS) {
    a = 'apfsds'; b = 'standard'; s = 't72';
  }
  return { a, b, s };
}

// In-memory rooms (no database needed)
const rooms = new Map();
let nextId = 1;

function getRoom(roomId, mode) {
  const id = safeStr(roomId, 'public', 16).toLowerCase();
  let rm = rooms.get(id);
  if (!rm) {
    rm = {
      id,
      mode: mode === 'pvp' ? 'pvp' : 'coop',
      players: new Map(),
      enemies: [],
      bullets: [],
      wave: 1,
      wavePending: false,
      nextEnemyId: 1
    };
    rooms.set(id, rm);
  }
  return rm;
}

const broadcastRoom = (rm, data) => {
  const msg = JSON.stringify(data);
  for (const client of rm.players.values()) {
    if (client.ws.readyState === 1) client.ws.send(msg);
  }
};

function spawnWave(rm, n) {
  if (rm.mode === 'pvp') return;
  for (let i = 0; i < n; i++) {
    let sx, sz, tries = 0;
    do {
      const r = ROADS[Math.floor(Math.random() * ROADS.length)], tt = R(-ARENA + 12, ARENA - 12);
      if (Math.random() < 0.5) { sx = r + R(-4, 4); sz = tt; } else { sx = tt; sz = r + R(-4, 4); }
    } while (Math.hypot(sx, sz) < 42 && ++tries < 40);
    const maxHp = 60 + rm.wave * 10;
    rm.enemies.push({
      id: rm.nextEnemyId++, x: sx, z: sz, heading: R(0, 6.28), aim: 0, v: 0,
      hp: maxHp, max: maxHp, name: `Iron Legion #${i + 1}`,
      cool: R(1, 3), strafe: Math.random() < 0.5 ? 1 : -1, timer: R(0, 5), dead: false
    });
  }
  broadcastRoom(rm, { type: 'wave', wave: rm.wave, msg: `Assault wave ${rm.wave} — Iron Legion inbound!` });
}

function randomSpawn() {
  const r = ROADS[Math.floor(Math.random() * ROADS.length)], tt = R(-ARENA + 20, ARENA - 20);
  return Math.random() < 0.5 ? { x: r, z: tt } : { x: tt, z: r };
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  if (pathname === '/' || pathname === '/game.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(await readFile(new URL('./game.html', import.meta.url)));
    return;
  }
  res.writeHead(404); res.end('Not found');
});

const wss = new WebSocketServer({ server });
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const rm = getRoom(url.searchParams.get('room') || 'public', url.searchParams.get('mode') || 'coop');
  const id = String(nextId++);
  const sp = rm.mode === 'pvp' ? randomSpawn() : { x: R(-6, 6), z: R(-6, 6) };
  const player = {
    id, ws, x: sp.x, z: sp.z, heading: 0, aim: 0, pitch: 0, v: 0,
    hp: 100, maxHp: 100, kills: 0, dead: false, respawnAt: 0,
    name: 'Commander', nameClaimed: false, skin: 'woodland', flag: 'VN', barrel: 'standard', style: 't72', ammo: 'apfsds',
    lastShotAt: 0
  };
  rm.players.set(id, player);
  if (rm.mode === 'coop' && rm.enemies.length === 0 && !rm.wavePending) {
    rm.wave = 1;
    spawnWave(rm, 3);
  }
  ws.send(JSON.stringify({ type: 'welcome', id, wave: rm.wave, room: rm.id, mode: rm.mode }));

  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
      return;
    }
    if (msg.type === 'chat' && typeof msg.text === 'string') {
      const text = msg.text.trim().slice(0, 80);
      if (text) broadcastRoom(rm, { type: 'chat', name: player.name, flag: player.flag, text });
      return;
    }
    if (msg.type === 'state') {
      player.x = clamp(msg.x, -ARENA + 3, ARENA - 3);
      player.z = clamp(msg.z, -ARENA + 3, ARENA - 3);
      player.heading = clamp(msg.heading, -100, 100);
      player.aim = clamp(msg.aim, -100, 100);
      player.pitch = clamp(msg.pitch, -0.18, 0.36);
      player.v = clamp(msg.v, -22, 22);
      const requestedName = safeName(msg.name);
      if (!player.nameClaimed || normalizePlayerName(requestedName) !== normalizePlayerName(player.name)) {
        const assignedName = claimUniqueName(requestedName, player);
        player.name = assignedName;
        player.nameClaimed = true;
        ws.send(JSON.stringify({ type: 'nameAssigned', name: assignedName, changed: normalizePlayerName(assignedName) !== normalizePlayerName(requestedName) }));
      }
      player.skin = safeStr(msg.skin, 'woodland');
      player.flag = safeStr(msg.flag, 'VN');
      const valid = validateLoadout(safeStr(msg.ammo, 'apfsds'), safeStr(msg.barrel, 'standard'), safeStr(msg.style, 't72'));
      const newMax = STYLE_STATS[valid.s].hp;
      if (newMax !== player.maxHp) {
        player.maxHp = newMax;
        player.hp = Math.min(player.hp, player.maxHp);
      }
      player.ammo = valid.a; player.barrel = valid.b; player.style = valid.s;
      return;
    }
    if (msg.type === 'shot' && !player.dead) {
      const am = AMMO_STATS[player.ammo] || AMMO_STATS.apfsds;
      const br = BARREL_STATS[player.barrel] || BARREL_STATS.standard;
      const coolMs = am.cool * br.coolM * 1000 * 0.85;
      const now = Date.now();
      if (now - player.lastShotAt < coolMs) return;
      player.lastShotAt = now;
      const aim = clamp(Number(msg.aim), -100, 100);
      const pitch = clamp(Number(msg.pitch), -0.18, 0.36);
      const sx = clamp(Number(msg.x), -ARENA - 2, ARENA + 2);
      const sy = clamp(Number(msg.y ?? 1.65), 0.5, 4);
      const sz = clamp(Number(msg.z), -ARENA - 2, ARENA + 2);
      const spd = am.speed * br.spdM;
      const dmg = Math.round(am.dmg * br.dmgM);
      const splash = (am.splash > 0 || br.splashAdd > 0) ? am.splash + br.splashAdd : 0;
      rm.bullets.push({
        x: sx, y: sy, z: sz,
        vx: Math.sin(aim) * Math.cos(pitch) * spd, vy: Math.sin(pitch) * spd, vz: Math.cos(aim) * Math.cos(pitch) * spd,
        grav: am.grav, splash, dmg, ownerId: id, isP: true, life: 3
      });
      broadcastRoom(rm, { type: 'shot', id, aim, pitch, ammo: player.ammo });
    }
  });

  ws.on('close', () => {
    rm.players.delete(id);
    if (rm.players.size === 0) rooms.delete(rm.id);
  });
});

// 20 Hz server simulation loop per active room
const DT = 0.05;
setInterval(() => {
  const now = Date.now();
  for (const rm of rooms.values()) {
    if (rm.players.size === 0) continue;
    const alivePlayers = [...rm.players.values()].filter(p => !p.dead);

    // Respawn dead players after 4-5s
    for (const p of rm.players.values()) {
      if (p.dead && p.respawnAt && now >= p.respawnAt) {
        p.dead = false; p.hp = p.maxHp; p.respawnAt = 0;
        const sp = rm.mode === 'pvp' ? randomSpawn() : null;
        broadcastRoom(rm, { type: 'respawn', id: p.id, hp: p.hp, maxHp: p.maxHp, x: sp?.x, z: sp?.z });
      }
    }

    // Co-op AI enemies
    if (rm.mode === 'coop') {
      for (const e of rm.enemies) {
        if (e.dead || alivePlayers.length === 0) continue;
        let target = alivePlayers[0], bestD = Infinity;
        for (const p of alivePlayers) {
          const d = Math.hypot(p.x - e.x, p.z - e.z);
          if (d < bestD) { bestD = d; target = p; }
        }
        const dx = target.x - e.x, dz = target.z - e.z, dist = bestD;
        const want = Math.atan2(dx, dz);
        e.timer += DT; if (e.timer > 4) { e.timer = 0; e.strafe *= Math.random() < 0.5 ? -1 : 1; }
        const des = want + (dist < 35 ? e.strafe * 1.1 : 0);
        const da = normA(des - e.heading);
        const th = dist > 30 ? 1 : (dist < 18 ? -0.5 : 0.4);
        const turn = Math.max(-1, Math.min(1, da * 2));
        e.heading += turn * DT * 1.6;
        e.v += (th * (Math.abs(da) > 1.2 ? 0.2 : 1) * (6 + rm.wave * 0.4) - e.v) * Math.min(1, DT * 2.5);
        e.x = clamp(e.x + Math.sin(e.heading) * e.v * DT, -ARENA + 3, ARENA - 3);
        e.z = clamp(e.z + Math.cos(e.heading) * e.v * DT, -ARENA + 3, ARENA - 3);
        e.aim += normA(want - e.aim) * Math.min(1, DT * 2.2);
        e.cool -= DT;
        if (dist < 65 && Math.abs(normA(want - e.aim)) < 0.08 && e.cool <= 0) {
          e.cool = 2.2;
          const mx = e.x + Math.sin(e.aim) * 4.2, mz = e.z + Math.cos(e.aim) * 4.2;
          rm.bullets.push({
            x: mx, y: 1.65, z: mz,
            vx: Math.sin(e.aim) * 85, vy: 0, vz: Math.cos(e.aim) * 85,
            grav: 2.4, splash: 0, dmg: 8 + rm.wave, ownerId: e.id, isP: false, life: 3
          });
          broadcastRoom(rm, { type: 'enemyShot', id: e.id, aim: e.aim, pitch: 0 });
        }
      }
    }

    // Sub-stepped bullet collision
    for (let i = rm.bullets.length - 1; i >= 0; i--) {
      const b = rm.bullets[i];
      b.life -= DT;
      let hit = false, directId = null;
      for (let step = 0; step < 2 && !hit; step++) {
        const sdt = DT * 0.5;
        b.vy -= b.grav * sdt;
        b.x += b.vx * sdt; b.y += b.vy * sdt; b.z += b.vz * sdt;
        if (Math.abs(b.x) > ARENA || Math.abs(b.z) > ARENA || b.y < 0) { hit = true; break; }
        if (b.isP && rm.mode === 'coop') {
          for (const e of rm.enemies) {
            if (e.dead) continue;
            if (Math.hypot(b.x - e.x, b.z - e.z) < 2.2 && b.y < 2.6) {
              hit = true; directId = e.id; e.hp -= b.dmg;
              const killed = e.hp <= 0;
              if (killed) {
                e.dead = true;
                const shooter = rm.players.get(b.ownerId);
                if (shooter) {
                  shooter.kills++;
                  broadcastRoom(rm, { type: 'killFeed', killer: `[${shooter.flag}] ${shooter.name}`, victim: e.name });
                }
              }
              broadcastRoom(rm, { type: 'hit', targetId: e.id, isEnemy: true, x: b.x, y: b.y, z: b.z, dead: killed, killerId: b.ownerId, big: b.splash >= 5 });
              break;
            }
          }
        } else if (b.isP && rm.mode === 'pvp') {
          for (const p of rm.players.values()) {
            if (p.dead || p.id === b.ownerId) continue;
            if (Math.hypot(b.x - p.x, b.z - p.z) < 2.2 && b.y < 2.6) {
              hit = true; directId = p.id; p.hp = Math.max(0, p.hp - b.dmg);
              const killed = p.hp <= 0;
              if (killed) {
                p.dead = true; p.respawnAt = now + 4000;
                const shooter = rm.players.get(b.ownerId);
                if (shooter) {
                  shooter.kills++;
                  broadcastRoom(rm, { type: 'killFeed', killer: `[${shooter.flag}] ${shooter.name}`, victim: `[${p.flag}] ${p.name}` });
                }
              }
              broadcastRoom(rm, { type: 'hit', targetId: p.id, isEnemy: false, x: b.x, y: b.y, z: b.z, dead: killed, hp: p.hp, killerId: b.ownerId, big: b.splash >= 5 });
              break;
            }
          }
        } else if (!b.isP) {
          for (const p of rm.players.values()) {
            if (p.dead) continue;
            if (Math.hypot(b.x - p.x, b.z - p.z) < 2.1 && b.y < 2.6) {
              hit = true; p.hp = Math.max(0, p.hp - b.dmg);
              const killed = p.hp <= 0;
              if (killed) {
                p.dead = true; p.respawnAt = now + 5000;
                broadcastRoom(rm, { type: 'killFeed', killer: 'Iron Legion', victim: `[${p.flag}] ${p.name}` });
              }
              broadcastRoom(rm, { type: 'hit', targetId: p.id, isEnemy: false, x: b.x, y: b.y, z: b.z, dead: killed, hp: p.hp });
              break;
            }
          }
        }
      }
      if (hit && b.splash > 0 && b.isP) {
        const list = rm.mode === 'pvp' ? [...rm.players.values()] : rm.enemies;
        for (const t of list) {
          if (t.dead || t.id === directId || (rm.mode === 'pvp' && t.id === b.ownerId)) continue;
          const d = Math.hypot(b.x - t.x, b.z - t.z);
          if (d < b.splash) {
            t.hp = Math.max(0, t.hp - b.dmg * (1 - d / b.splash) * 0.8);
            const killed = t.hp <= 0;
            if (killed) {
              t.dead = true;
              if (rm.mode === 'pvp') t.respawnAt = now + 4000;
              const shooter = rm.players.get(b.ownerId);
              if (shooter) {
                shooter.kills++;
                broadcastRoom(rm, { type: 'killFeed', killer: `[${shooter.flag}] ${shooter.name}`, victim: rm.mode === 'pvp' ? `[${t.flag}] ${t.name}` : t.name });
              }
            }
            broadcastRoom(rm, { type: 'hit', targetId: t.id, isEnemy: rm.mode === 'coop', x: t.x, y: 1.2, z: t.z, dead: killed, hp: t.hp, killerId: b.ownerId, big: true });
          }
        }
      }
      if (hit || b.life <= 0) rm.bullets.splice(i, 1);
    }

    // Co-op Wave progression
    if (rm.mode === 'coop') {
      const aliveEnemies = rm.enemies.filter(e => !e.dead).length;
      if (aliveEnemies === 0 && !rm.wavePending) {
        rm.wavePending = true;
        broadcastRoom(rm, { type: 'waveClear', wave: rm.wave });
        for (const p of rm.players.values()) {
          p.dead = false; p.hp = Math.min(p.maxHp, p.hp + 25); p.respawnAt = 0;
        }
        setTimeout(() => {
          if (rm.players.size === 0) { rm.wavePending = false; return; }
          rm.wave = rm.wave >= 5 ? 1 : rm.wave + 1;
          rm.enemies.length = 0;
          spawnWave(rm, 2 + rm.wave);
          rm.wavePending = false;
        }, 2600);
      }
    }

    broadcastRoom(rm, {
      type: 'snapshot',
      wave: rm.wave,
      mode: rm.mode,
      room: rm.id,
      players: [...rm.players.values()].map(p => ({
        id: p.id, x: p.x, z: p.z, heading: p.heading, aim: p.aim, pitch: p.pitch,
        hp: p.hp, maxHp: p.maxHp, kills: p.kills, dead: p.dead,
        name: p.name, skin: p.skin, flag: p.flag, barrel: p.barrel, style: p.style, ammo: p.ammo
      })),
      enemies: rm.mode === 'coop' ? rm.enemies.filter(e => !e.dead).map(e => ({
        id: e.id, x: e.x, z: e.z, heading: e.heading, aim: e.aim, hp: e.hp, max: e.max, name: e.name
      })) : []
    });
  }
}, 50);

server.listen(PORT, () => console.log(`Steel Front server running at http://localhost:${PORT}`));
