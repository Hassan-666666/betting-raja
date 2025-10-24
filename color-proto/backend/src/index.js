/**
 * Simple play-money color prediction backend
 * - Uses SQLite (file) so it's easy to run via Docker Compose
 * - Minimal auth (email/password), JWT tokens
 * - Rounds scheduler (creates a round every 30 seconds)
 * - Place bets, simple settlement using provably-fair serverSeed (revealed)
 *
 * NOTE: This is a demo/prototype. Do NOT use for real-money gambling.
 */
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const { Database } = require('better-sqlite3');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

const DB_FILE = process.env.DB_FILE || './data/db.sqlite';
const JWT_SECRET = process.env.JWT_SECRET || 'DemoJWTSecretReplaceMe';
const PORT = process.env.PORT || 4000;

if(!fs.existsSync(path.dirname(DB_FILE))){
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
}
const db = new Database(DB_FILE);

// init tables
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  name TEXT,
  role TEXT DEFAULT 'player',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  balance_cents INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  wallet_id TEXT,
  amount_cents INTEGER,
  type TEXT,
  balance_after INTEGER,
  meta_json TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  starts_at TEXT,
  ends_at TEXT,
  status TEXT,
  seed_hash TEXT,
  server_seed TEXT,
  outcome TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS bets (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  round_id TEXT,
  choice TEXT,
  amount_cents INTEGER,
  payout_cents INTEGER DEFAULT 0,
  status TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  amount_cents INTEGER,
  type TEXT,
  provider TEXT,
  status TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

// helper queries
const createUserStmt = db.prepare('INSERT INTO users (id,email,password_hash,name,role) VALUES (?,?,?,?,?)');
const getUserByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
const getUserById = db.prepare('SELECT * FROM users WHERE id = ?');
const createWalletStmt = db.prepare('INSERT INTO wallets (id,user_id,balance_cents) VALUES (?,?,?)');
const getWalletByUser = db.prepare('SELECT * FROM wallets WHERE user_id = ?');
const updateWallet = db.prepare('UPDATE wallets SET balance_cents = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
const insertLedger = db.prepare('INSERT INTO ledger_entries (id,wallet_id,amount_cents,type,balance_after,meta_json) VALUES (?,?,?,?,?,?)');
const insertBet = db.prepare('INSERT INTO bets (id,user_id,round_id,choice,amount_cents,status) VALUES (?,?,?,?,?,?)');
const getOpenRound = db.prepare('SELECT * FROM rounds WHERE status = "open" ORDER BY starts_at DESC LIMIT 1');
const insertRound = db.prepare('INSERT INTO rounds (id,starts_at,ends_at,status,seed_hash,server_seed) VALUES (?,?,?,?,?,?)');
const getRounds = db.prepare('SELECT * FROM rounds ORDER BY created_at DESC LIMIT 20');
const getBetsByRound = db.prepare('SELECT * FROM bets WHERE round_id = ? AND status = "placed"');

function createServerSeed(){ return crypto.randomBytes(32).toString('hex'); }
function seedHash(seed){ return crypto.createHash('sha256').update(seed).digest('hex'); }
function computeOutcome(serverSeed){ const h = crypto.createHash('sha256').update(serverSeed).digest('hex'); const n = parseInt(h.slice(0,8),16); return ['RED','GREEN','YELLOW'][n % 3]; }

// create demo admin if missing
(function ensureAdmin(){
  const admin = getUserByEmail.get('admin@demo');
  if(!admin){
    const id = uuidv4();
    const hash = bcrypt.hashSync('DemoPass!23', 10);
    createUserStmt.run(id, 'admin@demo', hash, 'Admin', 'admin');
    createWalletStmt.run(uuidv4(), id, 100000); // give admin some play balance
    console.log('Created demo admin -> admin@demo / DemoPass!23');
  }
  const user = getUserByEmail.get('player@demo');
  if(!user){
    const id = uuidv4();
    const hash = bcrypt.hashSync('playerpass', 10);
    createUserStmt.run(id, 'player@demo', hash, 'Player', 'player');
    createWalletStmt.run(uuidv4(), id, 10000); // player gets 100
    console.log('Created demo player -> player@demo / playerpass');
  }
})();

const app = express();
app.use(cors());
app.use(express.json());

// auth
app.post('/auth/signup', async (req,res)=>{
  const { email, password, name } = req.body;
  if(!email || !password) return res.status(400).json({ error: 'email/password required' });
  if(getUserByEmail.get(email)) return res.status(400).json({ error: 'email exists' });
  const id = uuidv4();
  const hash = await bcrypt.hash(password, 10);
  createUserStmt.run(id, email, hash, name||'', 'player');
  createWalletStmt.run(uuidv4(), id, 1000); // starter credits
  res.json({ ok: true });
});

app.post('/auth/login', async (req,res)=>{
  const { email, password } = req.body;
  const user = getUserByEmail.get(email);
  if(!user) return res.status(400).json({ error: 'invalid' });
  const ok = await bcrypt.compare(password, user.password_hash);
  if(!ok) return res.status(400).json({ error: 'invalid' });
  const token = jwt.sign({ uid: user.id, role: user.role, email: user.email }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

function authMiddleware(req,res,next){
  const h = req.headers.authorization;
  if(!h) return res.status(401).json({ error: 'auth required' });
  const token = h.replace('Bearer ','').trim();
  try{
    const data = jwt.verify(token, JWT_SECRET);
    req.user = data; next();
  }catch(e){ return res.status(401).json({ error: 'invalid token' }); }
}

// public: rounds list
app.get('/bets/rounds', (req,res)=>{
  const rows = getRounds.all();
  res.json({ rows });
});

// wallet
app.get('/wallet', authMiddleware, (req,res)=>{
  const w = getWalletByUser.get(req.user.uid);
  res.json({ wallet: w });
});

// place bet
app.post('/bets/place', authMiddleware, (req,res)=>{
  const { roundId, choice, amount_cents } = req.body;
  if(!roundId || !choice || !amount_cents) return res.status(400).json({ error: 'missing' });
  const w = getWalletByUser.get(req.user.uid);
  if(!w) return res.status(400).json({ error: 'wallet_missing' });
  if(w.balance_cents < amount_cents) return res.status(400).json({ error: 'insufficient' });
  // deduct & ledger
  const newBal = w.balance_cents - amount_cents;
  updateWallet.run(newBal, w.id);
  const lid = uuidv4();
  insertLedger.run(lid, w.id, -amount_cents, 'bet', newBal, JSON.stringify({ roundId, choice }));
  const bid = uuidv4();
  insertBet.run(bid, req.user.uid, roundId, choice, amount_cents, 'placed');
  res.json({ ok: true });
});

// admin routes (simple role check)
function adminOnly(req,res,next){
  authMiddleware(req,res,()=>{
    if(req.user.role !== 'admin') return res.status(403).json({ error: 'admin only' });
    next();
  });
}

// create round (admin)
app.post('/admin/create-round', adminOnly, (req,res)=>{
  const startsAt = new Date();
  const endsAt = new Date(Date.now() + 25000); // 25s rounds
  const serverSeed = createServerSeed();
  const sh = seedHash(serverSeed);
  const id = uuidv4();
  insertRound.run(id, startsAt.toISOString(), endsAt.toISOString(), 'open', sh, serverSeed);
  res.json({ id, seed_hash: sh, startsAt, endsAt });
});

// settle round (admin)
app.post('/admin/settle/:roundId', adminOnly, (req,res)=>{
  const rid = req.params.roundId;
  const round = db.prepare('SELECT * FROM rounds WHERE id = ?').get(rid);
  if(!round) return res.status(404).json({ error: 'not found' });
  if(round.status === 'settled') return res.status(400).json({ error: 'already settled' });
  // compute outcome using stored server_seed
  const outcome = computeOutcome(round.server_seed);
  db.prepare('UPDATE rounds SET outcome = ?, status = ? WHERE id = ?').run(outcome, 'settled', rid);
  // settle winning bets: simple 2x payout for correct bet (demo)
  const bets = getBetsByRound.all(rid);
  for(const b of bets){
    const userWallet = getWalletByUser.get(b.user_id);
    if(b.choice === outcome){
      const payout = Math.floor(b.amount_cents * 2);
      const newBal = userWallet.balance_cents + payout;
      updateWallet.run(newBal, userWallet.id);
      insertLedger.run(uuidv4(), userWallet.id, payout, 'payout', newBal, JSON.stringify({ roundId: rid, betId: b.id }));
      db.prepare('UPDATE bets SET payout_cents = ?, status = ? WHERE id = ?').run(payout, 'won', b.id);
    }else{
      db.prepare('UPDATE bets SET status = ? WHERE id = ?').run('lost', b.id);
    }
  }
  res.json({ ok: true, outcome });
});

app.get('/_health', (req,res)=>res.json({ ok: true }));

app.listen(PORT, ()=>{
  console.log('Backend running on', PORT);
  // scheduler: create automatic rounds every 30s
  setInterval(()=>{
    // create open round valid for 25s
    const startsAt = new Date();
    const endsAt = new Date(Date.now() + 25000);
    const serverSeed = createServerSeed();
    const sh = seedHash(serverSeed);
    const id = uuidv4();
    insertRound.run(id, startsAt.toISOString(), endsAt.toISOString(), 'open', sh, serverSeed);
    console.log('Auto-created round', id);
  }, 30000);
});
