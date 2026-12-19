// Shared state + sync for maimai Live Assistant (control.html <-> overlay.html)
// Sync: public MQTT broker over WSS. State is a retained message, so an overlay that
// (re)loads mid-stream gets the latest values at once. Effects are one-shot messages.
// shortcut: free public broker, no auth or SLA; move to a private broker if it ever drops out.
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];

const DEFAULT_STATE = {
  live: true,
  name: 'Angus',
  rating: 16590,
  missions: [
    { t: 'Play 10 songs', d: 0, n: 10 },
    { t: 'Get 1 AP', d: 0, n: 1 },
    { t: 'Rating +10', d: 0, n: 10 }
  ],
  bubble: "Welcome! Let's play maimai~",
  comp: 'clock',       // clock | pink | mint | sky | custom
  img: '',             // custom companion image (data:image/... or https://)
  side: 'right',       // left | right
  scale: 1,
  hudTop: 0,           // px offset for top HUD
  compBottom: 0,       // px offset for companion
  showHud: true,
  showMission: true,
  showComp: true,
  autoSleep: true,     // doze off after a few idle minutes
  ts: 0
};

const COMPS = ['clock', 'pink', 'mint', 'sky', 'custom'];
const clampNum = (v, lo, hi, dflt) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt; };
const str = (v, max, dflt) => (typeof v === 'string' ? v.slice(0, max) : dflt);

// Trust boundary: anything arriving from the broker or URL is cleaned here.
function cleanState(s) {
  const d = DEFAULT_STATE;
  if (!s || typeof s !== 'object') return { ...d };
  const img = str(s.img, 600000, '');
  return {
    live: !!s.live,
    name: str(s.name, 24, d.name),
    rating: Math.round(clampNum(s.rating, 0, 99999, d.rating)),
    missions: (Array.isArray(s.missions) ? s.missions : d.missions).slice(0, 3).map(m => ({
      t: str(m && m.t, 30, ''),
      d: Math.round(clampNum(m && m.d, 0, 9999, 0)),
      n: Math.round(clampNum(m && m.n, 1, 9999, 1))
    })),
    bubble: str(s.bubble, 80, ''),
    comp: COMPS.includes(s.comp) ? s.comp : d.comp,
    img: /^data:image\/(png|jpeg|webp|gif);base64,/.test(img) || /^https:\/\//.test(img) ? img : '',
    side: s.side === 'left' ? 'left' : 'right',
    scale: clampNum(s.scale, 0.4, 2, 1),
    hudTop: Math.round(clampNum(s.hudTop, 0, 600, 0)),
    compBottom: Math.round(clampNum(s.compBottom, 0, 800, 0)),
    showHud: s.showHud !== false,
    showMission: s.showMission !== false,
    showComp: s.showComp !== false,
    autoSleep: s.autoSleep !== false,
    ts: clampNum(s.ts, 0, 1e15, 0)
  };
}

// URL fallback: state (without the custom image) packed into ?s=, works with no broker.
const b64e = o => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64d = t => { try { return JSON.parse(decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/'))))); } catch { return null; } };

function newRoom() {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), b => a[b % a.length]).join('');
}

// onStatus('connecting'|'online'|'offline'), onState(state), onFx(fx)
function connectSync(room, { onStatus = () => {}, onState = () => {}, onFx = () => {} } = {}) {
  const base = 'maimai-live-assistant/' + room;
  let i = 0, client = null, timer = null;
  const open = () => {
    if (!window.mqtt) { onStatus('offline'); return; }
    onStatus('connecting');
    client = mqtt.connect(BROKERS[i], { reconnectPeriod: 0, connectTimeout: 8000, clientId: 'mla_' + Math.random().toString(16).slice(2) });
    client.on('connect', () => {
      onStatus('online');
      client.subscribe([base + '/state', base + '/fx']);
    });
    client.on('message', (topic, buf) => {
      let msg; try { msg = JSON.parse(buf.toString()); } catch { return; }
      if (topic.endsWith('/state')) onState(cleanState(msg));
      else if (msg && typeof msg.fx === 'string' && Date.now() - (Number(msg.at) || 0) < 15000) onFx(msg);
    });
    const retry = () => {
      if (timer) return;
      onStatus('offline');
      try { client.end(true); } catch {}
      i = (i + 1) % BROKERS.length;   // rotate to the other broker
      timer = setTimeout(() => { timer = null; open(); }, 3000);
    };
    client.on('close', retry);
    client.on('error', retry);
  };
  open();
  return {
    sendState: s => client && client.connected && client.publish(base + '/state', JSON.stringify(s), { retain: true, qos: 1 }),
    sendFx: fx => client && client.connected && client.publish(base + '/fx', JSON.stringify({ ...fx, at: Date.now() }), { qos: 0 }),
    isOnline: () => !!(client && client.connected)
  };
}

// Original placeholder companion (not a maimai character). Colors per preset.
const COMP_COLORS = {
  pink: { hair: '#ff7eb6', hair2: '#e0558f', eye: '#7b3fe4', dress: '#ffd1e6', ribbon: '#ff4f9a' },
  mint: { hair: '#5fd3b7', hair2: '#33a88d', eye: '#1f7a8c', dress: '#d6fff4', ribbon: '#1fb592' },
  sky: { hair: '#6ab8ff', hair2: '#3c88d8', eye: '#2b4fd1', dress: '#dbeeff', ribbon: '#3a7bff' }
};
function companionSVG(preset) {
  const c = COMP_COLORS[preset] || COMP_COLORS.pink;
  return `<svg viewBox="0 0 200 240" xmlns="http://www.w3.org/2000/svg" class="comp-svg">
  <ellipse cx="100" cy="232" rx="46" ry="7" fill="rgba(0,0,0,.18)" class="shadow"/>
  <g class="body">
    <path d="M62 150 Q100 132 138 150 L150 212 Q100 226 50 212 Z" fill="${c.dress}" stroke="${c.hair2}" stroke-width="3"/>
    <path d="M84 150 L100 166 L116 150" fill="none" stroke="${c.ribbon}" stroke-width="5" stroke-linecap="round"/>
    <g class="arm-l"><path d="M64 156 Q46 176 52 196" fill="none" stroke="#ffe3d3" stroke-width="10" stroke-linecap="round"/></g>
    <g class="arm-r"><path d="M136 156 Q154 176 148 196" fill="none" stroke="#ffe3d3" stroke-width="10" stroke-linecap="round"/></g>
  </g>
  <g class="head">
    <path d="M38 92 Q34 150 58 160 L60 96 Z M162 92 Q166 150 142 160 L140 96 Z" fill="${c.hair2}"/>
    <circle cx="100" cy="88" r="58" fill="#ffe9dc"/>
    <path d="M42 86 Q46 26 100 26 Q154 26 158 86 Q140 60 118 64 Q112 48 100 66 Q86 50 76 66 Q56 60 42 86 Z" fill="${c.hair}"/>
    <path d="M140 34 l14 -14 l4 18 z M60 34 l-14 -14 l-4 18 z" fill="${c.ribbon}"/>
    <g class="eyes">
      <ellipse cx="78" cy="96" rx="9" ry="12" fill="${c.eye}"/><circle cx="81" cy="91" r="3.5" fill="#fff"/>
      <ellipse cx="122" cy="96" rx="9" ry="12" fill="${c.eye}"/><circle cx="125" cy="91" r="3.5" fill="#fff"/>
    </g>
    <ellipse cx="66" cy="114" rx="8" ry="4.5" fill="#ffb3c8" opacity=".8"/>
    <ellipse cx="134" cy="114" rx="8" ry="4.5" fill="#ffb3c8" opacity=".8"/>
    <path class="mouth" d="M93 116 Q100 123 107 116" fill="none" stroke="#c0466e" stroke-width="3" stroke-linecap="round"/>
  </g>
</svg>`;
}

const FX_TEXT = {
  FC: { big: 'FULL COMBO!', line: 'Full combo! Amazing!' },
  FCP: { big: 'FULL COMBO+', line: 'FC+! So steady~' },
  AP: { big: 'ALL PERFECT!', line: 'ALL PERFECT!! Flawless!' },
  APP: { big: 'ALL PERFECT+', line: "AP+... that's insane!" },
  NEW: { big: 'NEW RECORD!', line: 'New personal best!' },
  UP: { big: 'RATING UP!', line: 'Rating went up!' }
};
