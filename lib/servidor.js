'use strict';
/**
 * Barbearia Premium — servidor.
 * Roda de dois jeitos com o mesmo código:
 *   • Na Vercel (função serverless em api/index.js) com banco no Turso.
 *   • No seu computador (npm start) com um arquivo SQLite local.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { criarLocal, criarRemoto } = require('./db');

// ───────────────────────── Configuração ─────────────────────────
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const NA_VERCEL = !!process.env.VERCEL;
const BASE_URL = (
  process.env.BASE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${PORT}`)
).replace(/\/$/, '');
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const SENHA_OBRIGATORIA = NA_VERCEL || process.env.REQUIRE_PASSWORD === '1';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const TWILIO_ACCOUNT_SID = (process.env.TWILIO_ACCOUNT_SID || '').trim();
const TWILIO_AUTH_TOKEN = (process.env.TWILIO_AUTH_TOKEN || '').trim();
const TWILIO_FROM = (process.env.TWILIO_FROM || '').trim();
const SMS_WEBHOOK_URL = (process.env.SMS_WEBHOOK_URL || '').trim();
const SMS_WEBHOOK_TOKEN = (process.env.SMS_WEBHOOK_TOKEN || '').trim();
const TIMEZONE = 'America/Sao_Paulo';
const COMISSAO_PERCENT = 40;
const SLOTS = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
const DIAS_PERMITIDOS = [2, 3, 4, 5, 6]; // terça (2) a sábado (6) — domingos (0) e segundas (1) fechados por padrão
const AGENDA_INICIO_PADRAO = '2026-12-04';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);

// ───────────────────────── Banco de dados ─────────────────────────
let db = null;
let pronto = null;

const all = async (sql, ...a) => (await db.execute(sql, a)).rows;
const get = async (sql, ...a) => (await db.execute(sql, a)).rows[0];
const run = (sql, ...a) => db.execute(sql, a);
const S = (sql, ...args) => ({ sql, args });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS servicos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    categoria TEXT NOT NULL CHECK (categoria IN ('procedimento','combo','assinatura')),
    preco INTEGER NOT NULL,
    a_partir INTEGER NOT NULL DEFAULT 0,
    itens TEXT,
    descricao TEXT,
    ordem INTEGER NOT NULL DEFAULT 0,
    ativo INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS barbeiros (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    telefone TEXT,
    email_google TEXT,
    google_refresh_token TEXT,
    google_conectado_em TEXT,
    ativo INTEGER NOT NULL DEFAULT 1,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS agendamentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    barbeiro_id INTEGER NOT NULL REFERENCES barbeiros(id),
    data TEXT NOT NULL,
    horario TEXT NOT NULL,
    cliente_nome TEXT NOT NULL,
    cliente_telefone TEXT,
    observacao TEXT,
    status TEXT NOT NULL DEFAULT 'agendado' CHECK (status IN ('agendado','concluido','cancelado')),
    google_event_id TEXT,
    google_erro TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now')),
    atualizado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ux_agenda_slot ON agendamentos (barbeiro_id, data, horario) WHERE status <> 'cancelado'`,
  `CREATE INDEX IF NOT EXISTS ix_agenda_data ON agendamentos (data)`,
  `CREATE TABLE IF NOT EXISTS agendamento_itens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
    servico_id INTEGER REFERENCES servicos(id),
    nome TEXT NOT NULL,
    preco INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessoes (
    token TEXT PRIMARY KEY,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS meta (chave TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS clientes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    telefone TEXT NOT NULL UNIQUE,
    senha_hash TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS sessoes_clientes (
    token TEXT PRIMARY KEY,
    cliente_id INTEGER NOT NULL REFERENCES clientes(id),
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS configuracoes (
    chave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS codigos_recuperacao (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id INTEGER NOT NULL REFERENCES clientes(id),
    codigo_hash TEXT NOT NULL,
    tentativas INTEGER NOT NULL DEFAULT 0,
    expira_em TEXT NOT NULL,
    usado INTEGER NOT NULL DEFAULT 0,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

/** Atualiza bancos que já existiam antes da área do cliente (colunas novas em agendamentos). */
async function migrar() {
  const cols = (await all('PRAGMA table_info(agendamentos)')).map((c) => c.name);
  const novas = [];
  if (!cols.includes('cliente_id')) novas.push('ALTER TABLE agendamentos ADD COLUMN cliente_id INTEGER REFERENCES clientes(id)');
  if (!cols.includes('origem')) novas.push("ALTER TABLE agendamentos ADD COLUMN origem TEXT NOT NULL DEFAULT 'admin'");
  for (const sql of novas) {
    try { await run(sql); } catch (e) { if (!/duplicate column/i.test(String(e.message))) throw e; } // outra instância já criou
  }
  await run('CREATE INDEX IF NOT EXISTS ix_agenda_cliente ON agendamentos (cliente_id)');
}

async function seed() {
  const ja = await get('SELECT (SELECT COUNT(*) FROM servicos) AS n, (SELECT COUNT(*) FROM meta WHERE chave = ?) AS m', 'seed');
  if (ja.n > 0 || ja.m > 0) {
    await run("INSERT OR IGNORE INTO meta (chave) VALUES ('seed')");
    return;
  }
  const procedimentos = [
    ['Corte de cabelo', 45, 0], ['Barba', 40, 0], ['Sobrancelha', 10, 0],
    ['Remoção de pelos do nariz', 25, 0], ['Remoção de pelos da orelha', 25, 0],
    ['Hidratação capilar', 35, 0], ['Limpeza de pele', 35, 0], ['Raspar', 30, 0],
    ['Alisamento capilar', 30, 0], ['Luzes', 90, 1], ['Coloração de cabelo', 25, 1],
    ['Selagem capilar', 100, 1], ['Nevou', 200, 1],
  ];
  const combos = [
    ['Combo Essencial Premium', 105, ['Corte', 'Barba', 'Sobrancelha', 'Remoção fios nasais']],
    ['Combo Clássico Premium', 185, ['Corte', 'Barba', 'Sobrancelha', 'Selagem']],
    ['Combo Master Premium', 235, ['Corte', 'Sobrancelha', 'Selagem', 'Barba', 'Remoção de pelos do nariz', 'Limpeza de pele']],
  ];
  // Cada linha só entra se a marca "seed" ainda não existe: duas partidas simultâneas não duplicam nada.
  const ins = (nome, cat, preco, ap, itens, ordem) =>
    S(
      `INSERT INTO servicos (nome, categoria, preco, a_partir, itens, ordem)
       SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM meta WHERE chave = 'seed')`,
      nome, cat, preco, ap, itens, ordem
    );
  const stmts = [
    ...procedimentos.map(([n, p, ap], i) => ins(n, 'procedimento', p * 100, ap, null, i + 1)),
    ...combos.map(([n, p, it], i) => ins(n, 'combo', p * 100, 0, JSON.stringify(it), 100 + i)),
    ins('Assina Corte', 'assinatura', 156 * 100, 0, JSON.stringify(['Plano de assinatura de cortes', 'O cliente corta uma vez por semana']), 200),
    S("INSERT OR IGNORE INTO meta (chave) VALUES ('seed')"),
  ];
  await db.batch(stmts);
}

/** Abre o banco, cria as tabelas e os serviços iniciais (uma vez por instância). */
function iniciarBanco() {
  if (!pronto) {
    pronto = (async () => {
      if (!db) {
        if (process.env.TURSO_DATABASE_URL) db = criarRemoto(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN);
        else if (NA_VERCEL) throw new HttpError(503, 'Banco de dados não configurado: defina TURSO_DATABASE_URL e TURSO_AUTH_TOKEN na Vercel.');
        else db = criarLocal(DATA_DIR);
      }
      await db.batch(SCHEMA.map((sql) => S(sql)));
      await migrar();
      await seed();
    })().catch((e) => {
      pronto = null; // tenta de novo na próxima requisição
      db = null;
      if (e instanceof HttpError) throw e;
      console.error('Falha ao conectar no banco de dados:', e);
      throw new HttpError(503, `Não foi possível conectar ao banco de dados (Turso): ${explicarErroBanco(e)}`);
    });
  }
  return pronto;
}

/** Traduz os erros mais comuns do Turso em instruções que dá para seguir. */
function explicarErroBanco(e) {
  const msg = String(e?.message || e);
  if (/401|unauthori[sz]ed|jwt|token/i.test(msg)) return 'token inválido ou expirado. Gere um novo token no painel do Turso e atualize TURSO_AUTH_TOKEN na Vercel (depois faça Redeploy).';
  if (/404|not found/i.test(msg)) return 'banco não encontrado. Confira se TURSO_DATABASE_URL está exatamente igual à URL mostrada no Turso.';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|fetch failed/i.test(msg)) return 'endereço do banco inacessível. Confira TURSO_DATABASE_URL (deve começar com libsql://).';
  if (/URL_INVALID|invalid url/i.test(msg)) return 'TURSO_DATABASE_URL inválida. Use a URL que começa com libsql://.';
  return msg.slice(0, 300);
}

// ───────────────────────── Utilidades ─────────────────────────
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z'));
const diaSemana = (s) => new Date(s + 'T12:00:00Z').getUTCDay();
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const comissaoDe = (centavos) => Math.round((centavos * COMISSAO_PERCENT) / 100);
const emailValido = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

const servicoOut = (r) => ({ ...r, itens: r.itens ? JSON.parse(r.itens) : [], a_partir: !!r.a_partir, ativo: !!r.ativo });
const barbeiroOut = (r) => ({
  id: r.id,
  nome: r.nome,
  telefone: r.telefone,
  email_google: r.email_google,
  ativo: !!r.ativo,
  google_conectado: !!r.google_refresh_token,
  google_conectado_em: r.google_conectado_em,
});

const traduzirErro = (e) =>
  e instanceof HttpError ? e : /UNIQUE/i.test(String(e.message)) ? new HttpError(409, 'Esse horário já está ocupado para este barbeiro.') : e;

// ───────────────────────── Clientes ─────────────────────────
const DIAS_ANTECEDENCIA = 60; // até quantos dias à frente o cliente pode agendar

/** Deixa só os dígitos do telefone (DDD + número). Aceita +55. Devolve '' se não for um telefone válido. */
function normalizarTelefone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  return d.length === 10 || d.length === 11 ? d : '';
}
const formatarTelefone = (d) =>
  d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;

function hashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(senha, salt, 32).toString('hex')}`;
}
function confereSenha(senha, salvo) {
  if (!salvo || !salvo.includes(':')) return false;
  const [salt, h] = salvo.split(':');
  const esperado = Buffer.from(h, 'hex');
  const calculado = crypto.scryptSync(senha, salt, esperado.length);
  return crypto.timingSafeEqual(calculado, esperado);
}

/** Data e hora atuais no horário de Brasília (o servidor da Vercel roda em UTC). */
function agoraSP() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return { data: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
}
const somaDiasData = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
/** O horário já passou (ou começa agora)? */
const horarioPassou = (data, horario) => { const a = agoraSP(); return data < a.data || (data === a.data && horario <= a.hora); };

/** Liga ao cliente os atendimentos antigos que tinham o mesmo telefone mas ainda não estavam vinculados. */
async function vincularHistorico(clienteId, tel) {
  const soltos = await all('SELECT id, cliente_telefone FROM agendamentos WHERE cliente_id IS NULL AND cliente_telefone IS NOT NULL');
  const ids = soltos.filter((a) => normalizarTelefone(a.cliente_telefone) === tel).map((a) => a.id);
  if (ids.length) await db.batch(ids.map((id) => S('UPDATE agendamentos SET cliente_id = ? WHERE id = ? AND cliente_id IS NULL', clienteId, id)));
}

/** Acha o cliente pelo telefone ou cria a ficha dele (sem senha) — usado quando a barbearia agenda pelo painel. */
async function clientePorTelefone(tel, nome) {
  let c = await get('SELECT id FROM clientes WHERE telefone = ?', tel);
  if (c) return c.id;
  await run('INSERT OR IGNORE INTO clientes (nome, telefone) VALUES (?, ?)', nome, tel);
  c = await get('SELECT id FROM clientes WHERE telefone = ?', tel);
  await vincularHistorico(c.id, tel);
  return c.id;
}

const clienteOut = (c) => ({ id: c.id, nome: c.nome, telefone: formatarTelefone(c.telefone), tem_conta: !!c.senha_hash, criado_em: c.criado_em });
/** O que o cliente pode ver de um atendimento (sem dados internos do Google etc.). */
const agendamentoDoCliente = (a) => ({
  id: a.id, data: a.data, horario: a.horario, status: a.status, barbeiro_nome: a.barbeiro_nome, observacao: a.observacao,
  itens: a.itens.map((i) => ({ nome: i.nome, preco: i.preco })), total: a.total,
  pode_cancelar: a.status === 'agendado' && !horarioPassou(a.data, a.horario),
});

async function clienteDaSessao(req) {
  const token = req.headers['x-cliente-token'];
  if (!token) throw new HttpError(401, 'Entre na sua conta para continuar.');
  const c = await get(
    "SELECT c.* FROM sessoes_clientes s JOIN clientes c ON c.id = s.cliente_id WHERE s.token = ? AND s.criado_em > datetime('now','-90 days')",
    String(token)
  );
  if (!c) throw new HttpError(401, 'Sua sessão expirou. Entre de novo.');
  return c;
}
async function abrirSessaoCliente(clienteId) {
  const token = crypto.randomBytes(24).toString('hex');
  await run('INSERT INTO sessoes_clientes (token, cliente_id) VALUES (?, ?)', token, clienteId);
  await run("DELETE FROM sessoes_clientes WHERE criado_em < datetime('now','-90 days')");
  return token;
}

async function agendamentosComItens(where, params) {
  const [rows, itens] = await Promise.all([
    all(
      `SELECT a.*, b.nome AS barbeiro_nome FROM agendamentos a
       JOIN barbeiros b ON b.id = a.barbeiro_id
       WHERE ${where} ORDER BY a.data, a.horario, a.id`,
      ...params
    ),
    all(
      `SELECT i.* FROM agendamento_itens i
       WHERE i.agendamento_id IN (SELECT a.id FROM agendamentos a WHERE ${where}) ORDER BY i.id`,
      ...params
    ),
  ]);
  const byAg = new Map();
  for (const it of itens) {
    if (!byAg.has(it.agendamento_id)) byAg.set(it.agendamento_id, []);
    byAg.get(it.agendamento_id).push(it);
  }
  return rows.map((r) => {
    const its = byAg.get(r.id) || [];
    const total = its.reduce((s, i) => s + i.preco, 0);
    return { ...r, itens: its, total, comissao: comissaoDe(total) };
  });
}

// ───────────────────────── Google Agenda ─────────────────────────
const googleConfigurado = () => !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);

async function googleAccessToken(refreshToken) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || 'Falha ao renovar acesso do Google');
  return j.access_token;
}

function eventoGoogle(ag) {
  const [h, m] = ag.horario.split(':').map(Number);
  const dataFim = h + 1 >= 24 ? somaDiasData(ag.data, 1) : ag.data;
  const fim = `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
  const servicos = ag.itens.map((i) => i.nome).join(', ');
  return {
    summary: `💈 ${ag.cliente_nome} — ${servicos || 'Atendimento'}`,
    description:
      `Barbearia Premium\nCliente: ${ag.cliente_nome}${ag.cliente_telefone ? ` (${ag.cliente_telefone})` : ''}\n` +
      `Serviços: ${servicos}\nTotal: R$ ${(ag.total / 100).toFixed(2).replace('.', ',')}` +
      (ag.observacao ? `\nObs.: ${ag.observacao}` : ''),
    start: { dateTime: `${ag.data}T${ag.horario}:00`, timeZone: TIMEZONE },
    end: { dateTime: `${dataFim}T${fim}`, timeZone: TIMEZONE },
  };
}

/** Remove um evento da agenda de um barbeiro específico (quando o atendimento troca de barbeiro). */
async function removerEventoGoogle(barbeiroId, eventId) {
  try {
    if (!googleConfigurado()) return;
    const b = await get('SELECT google_refresh_token FROM barbeiros WHERE id = ?', barbeiroId);
    if (!b?.google_refresh_token) return;
    const token = await googleAccessToken(b.google_refresh_token);
    await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch { /* melhor esforço */ }
}

/** Cria/atualiza/remove o evento no Google Agenda do barbeiro. Nunca derruba o agendamento. */
async function sincronizarGoogle(agendamentoId) {
  try {
    if (!googleConfigurado()) return;
    const [ag] = await agendamentosComItens('a.id = ?', [agendamentoId]);
    if (!ag) return;
    const barbeiro = await get('SELECT * FROM barbeiros WHERE id = ?', ag.barbeiro_id);
    if (!barbeiro?.google_refresh_token) return;
    const token = await googleAccessToken(barbeiro.google_refresh_token);
    const base = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    if (ag.status === 'cancelado') {
      if (ag.google_event_id) {
        const r = await fetch(`${base}/${ag.google_event_id}`, { method: 'DELETE', headers });
        if (!r.ok && r.status !== 404 && r.status !== 410) throw new Error(`Google respondeu ${r.status}`);
        await run('UPDATE agendamentos SET google_event_id = NULL, google_erro = NULL WHERE id = ?', ag.id);
      }
      return;
    }
    const corpo = JSON.stringify(eventoGoogle(ag));
    let r;
    if (ag.google_event_id) r = await fetch(`${base}/${ag.google_event_id}`, { method: 'PUT', headers, body: corpo });
    if (!r || r.status === 404 || r.status === 410) r = await fetch(base, { method: 'POST', headers, body: corpo });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `Google respondeu ${r.status}`);
    await run('UPDATE agendamentos SET google_event_id = ?, google_erro = NULL WHERE id = ?', j.id, ag.id);
  } catch (e) {
    try {
      await run('UPDATE agendamentos SET google_erro = ? WHERE id = ?', String(e.message).slice(0, 300), agendamentoId);
    } catch { /* ignora */ }
  }
}

// ───────────────────────── Autenticação simples ─────────────────────────
const safeEq = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
async function autenticado(req) {
  if (!ADMIN_PASSWORD) return true;
  const token = req.headers['x-token'];
  if (!token) return false;
  return !!(await get("SELECT 1 AS ok FROM sessoes WHERE token = ? AND criado_em > datetime('now','-30 days')", String(token)));
}

// ───────────────────────── Configuração da agenda & SMS ─────────────────────────
const smsConfigurado = () => !!((TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM) || SMS_WEBHOOK_URL);
const isHora = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const limparHorarios = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map((x) => str(x, 10)).filter(isHora))].sort();
function slotsDoBarbeiroNoDia(cfg, barbeiroId, data) {
  const bid = String(barbeiroId);
  const chave = `${bid}|${data}`;
  if (Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, chave)) return cfg.horarios_por_dia[chave];
  if (Object.prototype.hasOwnProperty.call(cfg.horarios_barbeiro, bid)) return cfg.horarios_barbeiro[bid];
  return cfg.slots;
}

/** Lê as regras de abertura/fechamento e horários por barbeiro (editáveis pelo admin). */
async function lerConfigAgenda() {
  const rows = await all('SELECT chave, valor FROM configuracoes');
  const map = Object.fromEntries(rows.map((r) => [r.chave, r.valor]));
  let dias = DIAS_PERMITIDOS;
  if (map.dias_atendimento) {
    try {
      const arr = JSON.parse(map.dias_atendimento);
      if (Array.isArray(arr)) dias = [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
    } catch { /* usa padrão */ }
  }
  let datas_fechadas = [];
  if (map.datas_fechadas) {
    try {
      const arr = JSON.parse(map.datas_fechadas);
      if (Array.isArray(arr)) datas_fechadas = [...new Set(arr.filter(isDate))].sort();
    } catch { /* vazio */ }
  }
  let slots = SLOTS;
  if (map.horarios_atendimento) {
    try {
      const arr = JSON.parse(map.horarios_atendimento);
      if (Array.isArray(arr)) slots = limparHorarios(arr);
    } catch { /* usa padrão */ }
  }
  const horarios_barbeiro = {};
  if (map.horarios_barbeiro) {
    try {
      const obj = JSON.parse(map.horarios_barbeiro);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if (/^\d+$/.test(k) && Array.isArray(v)) horarios_barbeiro[k] = limparHorarios(v);
        }
      }
    } catch { /* vazio */ }
  }
  const horarios_por_dia = {};
  if (map.horarios_por_dia) {
    try {
      const obj = JSON.parse(map.horarios_por_dia);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if (/^\d+\|\d{4}-\d{2}-\d{2}$/.test(k) && Array.isArray(v)) horarios_por_dia[k] = limparHorarios(v);
        }
      }
    } catch { /* vazio */ }
  }
  const agenda_aberta = map.agenda_aberta === undefined ? true : map.agenda_aberta !== '0';
  const agenda_inicio = map.agenda_inicio !== undefined ? (isDate(map.agenda_inicio) ? map.agenda_inicio : '') : AGENDA_INICIO_PADRAO;
  const hoje = agoraSP().data;
  const data_minima = agenda_inicio && agenda_inicio > hoje ? agenda_inicio : hoje;
  return { agenda_aberta, agenda_inicio, data_minima, dias, datas_fechadas, slots, horarios_barbeiro, horarios_por_dia };
}

/** Envia SMS via Twilio ou Webhook configurado. Fora da Vercel, simula localmente para testes. */
async function enviarSms(tel, mensagem) {
  const destino = `+55${tel}`;
  if (TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM) {
    const auth = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: destino, From: TWILIO_FROM, Body: mensagem }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('Erro Twilio SMS:', r.status, j);
      throw new HttpError(502, 'Não foi possível enviar o SMS agora. Tente novamente em instantes.');
    }
    return { local: false };
  }
  if (SMS_WEBHOOK_URL) {
    const headers = { 'Content-Type': 'application/json' };
    if (SMS_WEBHOOK_TOKEN) headers.Authorization = `Bearer ${SMS_WEBHOOK_TOKEN}`;
    const r = await fetch(SMS_WEBHOOK_URL, { method: 'POST', headers, body: JSON.stringify({ telefone: destino, mensagem }) });
    if (!r.ok) {
      console.error('Erro Webhook SMS:', r.status);
      throw new HttpError(502, 'Não foi possível enviar o SMS agora. Tente novamente em instantes.');
    }
    return { local: false };
  }
  if (!NA_VERCEL) {
    console.log(`[SMS LOCAL] Para ${destino}: ${mensagem}`);
    return { local: true };
  }
  throw new HttpError(503, 'O envio de SMS ainda não foi configurado no servidor. Fale com a barbearia para redefinir sua senha.');
}

// ───────────────────────── Regras de agendamento ─────────────────────────
async function validarSlot({ barbeiro_id, data, horario }, ignorarId = null, horarioAtual = null) {
  if (!isDate(data)) throw bad('Data inválida.');
  const cfg = await lerConfigAgenda();
  if (!cfg.dias.includes(diaSemana(data))) throw bad('A barbearia não atende neste dia da semana.');
  if (cfg.datas_fechadas.includes(data)) throw bad('A agenda está fechada nesta data.');
  if (!Number.isInteger(barbeiro_id)) throw bad('Barbeiro não encontrado.');
  const b = await get('SELECT id FROM barbeiros WHERE id = ? AND ativo = 1', barbeiro_id);
  if (!b) throw bad('Barbeiro não encontrado.');
  const permitidos = slotsDoBarbeiroNoDia(cfg, barbeiro_id, data);
  if (!permitidos.includes(horario) && horario !== horarioAtual) throw bad('Horário não disponível para este barbeiro neste dia.');
  const ocupado = await get(
    "SELECT id FROM agendamentos WHERE barbeiro_id = ? AND data = ? AND horario = ? AND status <> 'cancelado' AND id <> ?",
    barbeiro_id, data, horario, ignorarId ?? -1
  );
  if (ocupado) throw new HttpError(409, 'Esse horário já está ocupado para este barbeiro.');
}

async function montarItens(itens, { precoLivre = true, apenasAtivos = false } = {}) {
  if (!Array.isArray(itens) || itens.length === 0) throw bad('Selecione ao menos um serviço.');
  const out = [];
  for (const it of itens) {
    const s = await get('SELECT * FROM servicos WHERE id = ?', Number(it?.servico_id));
    if (!s || (apenasAtivos && !s.ativo)) throw bad('Serviço inválido.');
    let preco = s.preco;
    // só os serviços "a partir de" aceitam valor ajustado na hora (e só pela barbearia); os demais usam o preço da tabela
    if (precoLivre && s.a_partir && it.preco !== undefined && it.preco !== null) {
      preco = Math.round(Number(it.preco));
      if (!Number.isFinite(preco) || preco < 0) throw bad('Valor inválido.');
    }
    out.push({ servico_id: s.id, nome: s.nome, preco });
  }
  return out;
}

// ───────────────────────── Rotas da API ─────────────────────────
const routes = [];
const route = (method, pattern, handler, { publica = false, semBanco = false } = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, handler, publica, semBanco });
};

route('GET', '/api/config', async () => ({
  slots: SLOTS,
  dias: DIAS_PERMITIDOS,
  comissao_percent: COMISSAO_PERCENT,
  google_configurado: googleConfigurado(),
  exige_senha: !!ADMIN_PASSWORD,
}), { publica: true, semBanco: true });

// Diagnóstico: abra /api/status no navegador para ver o que está faltando (não mostra nenhum segredo).
route('GET', '/api/status', async () => {
  const out = {
    na_vercel: NA_VERCEL,
    node: process.version,
    variaveis: {
      TURSO_DATABASE_URL: !!process.env.TURSO_DATABASE_URL,
      TURSO_AUTH_TOKEN: !!process.env.TURSO_AUTH_TOKEN,
      ADMIN_PASSWORD: !!ADMIN_PASSWORD,
      GOOGLE_CLIENT_ID: !!GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: !!GOOGLE_CLIENT_SECRET,
      SMS_CONFIGURADO: smsConfigurado(),
    },
  };
  try {
    await iniciarBanco();
    await get('SELECT 1 AS ok');
    out.banco = { ok: true, modo: db.modo };
  } catch (e) {
    out.banco = { ok: false, erro: e.message };
  }
  return out;
}, { publica: true, semBanco: true });

route('POST', '/api/login', async ({ body }) => {
  if (!ADMIN_PASSWORD) return { token: 'local' };
  if (!safeEq(str(body.senha, 200), ADMIN_PASSWORD)) {
    await new Promise((r) => setTimeout(r, 600)); // atrasa tentativas erradas
    throw new HttpError(401, 'Senha incorreta.');
  }
  const token = crypto.randomBytes(24).toString('hex');
  await run('INSERT INTO sessoes (token) VALUES (?)', token);
  await run("DELETE FROM sessoes WHERE criado_em < datetime('now','-30 days')");
  return { token };
}, { publica: true });

// Serviços
route('GET', '/api/servicos', async () => (await all('SELECT * FROM servicos WHERE ativo = 1 ORDER BY ordem, id')).map(servicoOut));

route('POST', '/api/servicos', async ({ body }) => {
  const nome = str(body.nome, 80);
  if (!nome) throw bad('Informe o nome.');
  const categoria = ['procedimento', 'combo', 'assinatura'].includes(body.categoria) ? body.categoria : 'procedimento';
  const preco = Math.round(Number(body.preco));
  if (!Number.isFinite(preco) || preco < 0) throw bad('Preço inválido.');
  const itens = Array.isArray(body.itens) ? JSON.stringify(body.itens.map((i) => str(i, 80)).filter(Boolean)) : null;
  const { m } = await get('SELECT COALESCE(MAX(ordem),0)+1 AS m FROM servicos');
  const r = await run(
    'INSERT INTO servicos (nome, categoria, preco, a_partir, itens, ordem) VALUES (?,?,?,?,?,?)',
    nome, categoria, preco, body.a_partir ? 1 : 0, itens, m
  );
  return servicoOut(await get('SELECT * FROM servicos WHERE id = ?', r.lastInsertRowid));
});

route('PUT', '/api/servicos/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM servicos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Serviço não encontrado.');
  const nome = str(body.nome ?? atual.nome, 80);
  const preco = body.preco === undefined ? atual.preco : Math.round(Number(body.preco));
  if (!nome || !Number.isFinite(preco) || preco < 0) throw bad('Dados inválidos.');
  const itens = Array.isArray(body.itens) ? JSON.stringify(body.itens.map((i) => str(i, 80)).filter(Boolean)) : atual.itens;
  await run(
    'UPDATE servicos SET nome = ?, preco = ?, a_partir = ?, itens = ? WHERE id = ?',
    nome, preco, body.a_partir === undefined ? atual.a_partir : body.a_partir ? 1 : 0, itens, atual.id
  );
  return servicoOut(await get('SELECT * FROM servicos WHERE id = ?', atual.id));
});

route('DELETE', '/api/servicos/:id', async ({ params }) => {
  await run('UPDATE servicos SET ativo = 0 WHERE id = ?', Number(params.id)); // nunca apaga: histórico preservado
  return { ok: true };
});

// Barbeiros
route('GET', '/api/barbeiros', async () => (await all('SELECT * FROM barbeiros WHERE ativo = 1 ORDER BY nome')).map(barbeiroOut));

route('POST', '/api/barbeiros', async ({ body }) => {
  const nome = str(body.nome, 80);
  if (!nome) throw bad('Informe o nome do barbeiro.');
  const email = str(body.email_google, 120).toLowerCase();
  if (email && !emailValido(email)) throw bad('E-mail inválido.');
  const r = await run('INSERT INTO barbeiros (nome, telefone, email_google) VALUES (?,?,?)', nome, str(body.telefone, 30) || null, email || null);
  return barbeiroOut(await get('SELECT * FROM barbeiros WHERE id = ?', r.lastInsertRowid));
});

route('PUT', '/api/barbeiros/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM barbeiros WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Barbeiro não encontrado.');
  const nome = str(body.nome ?? atual.nome, 80);
  const email = str(body.email_google ?? atual.email_google ?? '', 120).toLowerCase();
  if (!nome) throw bad('Informe o nome.');
  if (email && !emailValido(email)) throw bad('E-mail inválido.');
  const trocouEmail = email !== (atual.email_google || '');
  await run(
    'UPDATE barbeiros SET nome = ?, telefone = ?, email_google = ?, google_refresh_token = ?, google_conectado_em = ? WHERE id = ?',
    nome,
    str(body.telefone ?? atual.telefone ?? '', 30) || null,
    email || null,
    trocouEmail ? null : atual.google_refresh_token,
    trocouEmail ? null : atual.google_conectado_em,
    atual.id
  );
  return barbeiroOut(await get('SELECT * FROM barbeiros WHERE id = ?', atual.id));
});

route('DELETE', '/api/barbeiros/:id', async ({ params }) => {
  await run('UPDATE barbeiros SET ativo = 0 WHERE id = ?', Number(params.id)); // histórico e comissões continuam salvos
  return { ok: true };
});

// Google OAuth por barbeiro
route('GET', '/api/google/url', async ({ query }) => {
  if (!googleConfigurado()) throw bad('Google Agenda ainda não foi configurado no servidor (veja o README).');
  const b = await get('SELECT * FROM barbeiros WHERE id = ? AND ativo = 1', Number(query.get('barbeiro_id')));
  if (!b) throw bad('Barbeiro não encontrado.');
  if (!b.email_google) throw bad('Cadastre o e-mail Google do barbeiro primeiro.');
  const p = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${BASE_URL}/oauth2callback`,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/calendar.events',
    access_type: 'offline',
    prompt: 'consent',
    login_hint: b.email_google,
    state: String(b.id),
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${p}` };
});

route('POST', '/api/google/desconectar/:id', async ({ params }) => {
  await run('UPDATE barbeiros SET google_refresh_token = NULL, google_conectado_em = NULL WHERE id = ?', Number(params.id));
  return { ok: true };
});

// Agenda e agendamentos
route('GET', '/api/agenda/config', async () => lerConfigAgenda());

route('PUT', '/api/agenda/config', async ({ body }) => {
  const atual = await lerConfigAgenda();
  const agenda_aberta = body.agenda_aberta === undefined ? atual.agenda_aberta : !!body.agenda_aberta;
  let agenda_inicio = atual.agenda_inicio;
  if (body.agenda_inicio !== undefined) {
    const v = str(body.agenda_inicio, 20);
    if (v && !isDate(v)) throw bad('Data de abertura inválida.');
    agenda_inicio = v;
  }
  let dias = atual.dias;
  if (body.dias !== undefined) {
    if (!Array.isArray(body.dias)) throw bad('Dias da semana inválidos.');
    dias = [...new Set(body.dias.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort();
  }
  let datas_fechadas = atual.datas_fechadas;
  if (body.datas_fechadas !== undefined) {
    if (!Array.isArray(body.datas_fechadas)) throw bad('Lista de datas fechadas inválida.');
    datas_fechadas = [...new Set(body.datas_fechadas.map((d) => str(d, 20)).filter(isDate))].sort();
  }
  let slots = atual.slots;
  if (body.slots !== undefined) {
    if (!Array.isArray(body.slots)) throw bad('Lista de horários inválida.');
    slots = limparHorarios(body.slots);
    if (!slots.length) throw bad('Deixe pelo menos um horário padrão.');
  }
  const upsert = (k, v) => S('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor', k, v);
  await db.batch([
    upsert('agenda_aberta', agenda_aberta ? '1' : '0'),
    upsert('agenda_inicio', agenda_inicio),
    upsert('dias_atendimento', JSON.stringify(dias)),
    upsert('datas_fechadas', JSON.stringify(datas_fechadas)),
    upsert('horarios_atendimento', JSON.stringify(slots)),
  ]);
  return lerConfigAgenda();
});

/** Adiciona/remove horários de um barbeiro específico (em uma data ou no padrão dele quando data é omitida). */
route('PUT', '/api/agenda/horarios', async ({ body }) => {
  const barbeiroId = Number(body.barbeiro_id);
  if (!Number.isInteger(barbeiroId)) throw bad('Barbeiro inválido.');
  const b = await get('SELECT id FROM barbeiros WHERE id = ? AND ativo = 1', barbeiroId);
  if (!b) throw bad('Barbeiro não encontrado.');
  const data = body.data ? str(body.data, 20) : null;
  if (data && !isDate(data)) throw bad('Data inválida.');
  const atual = await lerConfigAgenda();
  const bid = String(barbeiroId);

  if (data) {
    const porDia = { ...atual.horarios_por_dia };
    const chave = `${bid}|${data}`;
    if (body.slots === null) delete porDia[chave];
    else {
      if (!Array.isArray(body.slots)) throw bad('Lista de horários inválida.');
      porDia[chave] = limparHorarios(body.slots);
    }
    await run(
      'INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor',
      'horarios_por_dia',
      JSON.stringify(porDia)
    );
  } else {
    const porBarbeiro = { ...atual.horarios_barbeiro };
    if (body.slots === null) delete porBarbeiro[bid];
    else {
      if (!Array.isArray(body.slots)) throw bad('Lista de horários inválida.');
      const limpos = limparHorarios(body.slots);
      if (!limpos.length) throw bad('Deixe pelo menos um horário padrão para o barbeiro.');
      porBarbeiro[bid] = limpos;
    }
    await run(
      'INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor',
      'horarios_barbeiro',
      JSON.stringify(porBarbeiro)
    );
  }
  const novo = await lerConfigAgenda();
  return {
    barbeiro_id: barbeiroId,
    data,
    slots: data ? slotsDoBarbeiroNoDia(novo, barbeiroId, data) : (novo.horarios_barbeiro[bid] || novo.slots),
    config_agenda: novo,
  };
});

route('GET', '/api/agenda', async ({ query }) => {
  const data = query.get('data');
  if (!isDate(data)) throw bad('Data inválida.');
  const [lista, ags, cfg] = await Promise.all([
    all('SELECT * FROM barbeiros WHERE ativo = 1 ORDER BY nome'),
    agendamentosComItens("a.data = ? AND a.status <> 'cancelado'", [data]),
    lerConfigAgenda(),
  ]);
  const atende = cfg.dias.includes(diaSemana(data)) && !cfg.datas_fechadas.includes(data);
  const slots_por_barbeiro = {};
  const personalizado_por_barbeiro = {};
  const todosSlots = new Set(ags.map((a) => a.horario));
  for (const b of lista) {
    const bid = String(b.id);
    const s = slotsDoBarbeiroNoDia(cfg, b.id, data);
    slots_por_barbeiro[bid] = s;
    personalizado_por_barbeiro[bid] = {
      dia: Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, `${bid}|${data}`),
      padrao: Object.prototype.hasOwnProperty.call(cfg.horarios_barbeiro, bid),
    };
    for (const hr of s) todosSlots.add(hr);
  }
  return {
    data, atende,
    slots: [...todosSlots].sort(),
    slots_por_barbeiro,
    personalizado_por_barbeiro,
    barbeiros: lista.map(barbeiroOut),
    agendamentos: ags,
    config_agenda: cfg,
  };
});

route('GET', '/api/agendamentos', async ({ query }) => {
  const de = query.get('de'), ate = query.get('ate');
  if (!isDate(de) || !isDate(ate)) throw bad('Período inválido.');
  const params = [de, ate];
  let where = 'a.data BETWEEN ? AND ?';
  if (query.get('barbeiro_id')) { where += ' AND a.barbeiro_id = ?'; params.push(Number(query.get('barbeiro_id'))); }
  return agendamentosComItens(where, params);
});

route('POST', '/api/agendamentos', async ({ body }, ctx) => {
  const dados = { barbeiro_id: Number(body.barbeiro_id), data: body.data, horario: body.horario };
  const nome = str(body.cliente_nome, 100);
  if (!nome) throw bad('Informe o nome do cliente.');
  await validarSlot(dados);
  const itens = await montarItens(body.itens);
  const tel = normalizarTelefone(body.cliente_telefone);
  const cliente_id = tel ? await clientePorTelefone(tel, nome) : null; // guarda o atendimento na ficha do cliente
  const id = await gravarAgendamento({
    ...dados, nome, telefone: str(body.cliente_telefone, 30) || null, observacao: str(body.observacao, 300) || null,
    itens, cliente_id, origem: 'admin',
  });
  ctx.depois = () => sincronizarGoogle(id);
  return (await agendamentosComItens('a.id = ?', [id]))[0];
});

/** Grava o atendimento com todos os serviços numa transação só (usado pelo painel e pela área do cliente). */
async function gravarAgendamento(d) {
  // O índice único (barbeiro + data + horário) é a trava final contra dois clientes no mesmo horário.
  const slot = "(SELECT id FROM agendamentos WHERE barbeiro_id = ? AND data = ? AND horario = ? AND status <> 'cancelado')";
  let res;
  try {
    res = await db.batch([
      S(
        'INSERT INTO agendamentos (barbeiro_id, data, horario, cliente_nome, cliente_telefone, observacao, cliente_id, origem) VALUES (?,?,?,?,?,?,?,?)',
        d.barbeiro_id, d.data, d.horario, d.nome, d.telefone, d.observacao, d.cliente_id, d.origem
      ),
      ...d.itens.map((i) =>
        S(
          `INSERT INTO agendamento_itens (agendamento_id, servico_id, nome, preco) VALUES (${slot}, ?, ?, ?)`,
          d.barbeiro_id, d.data, d.horario, i.servico_id, i.nome, i.preco
        )
      ),
    ]);
  } catch (e) {
    throw traduzirErro(e);
  }
  return res[0].lastInsertRowid;
}

route('PUT', '/api/agendamentos/:id', async ({ params, body }, ctx) => {
  const atual = await get('SELECT * FROM agendamentos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Agendamento não encontrado.');
  const novo = {
    barbeiro_id: body.barbeiro_id !== undefined ? Number(body.barbeiro_id) : atual.barbeiro_id,
    data: body.data ?? atual.data,
    horario: body.horario ?? atual.horario,
  };
  const status = body.status ?? atual.status;
  if (!['agendado', 'concluido', 'cancelado'].includes(status)) throw bad('Status inválido.');
  if (status !== 'cancelado') await validarSlot(novo, atual.id, novo.data === atual.data ? atual.horario : null);
  const nome = str(body.cliente_nome ?? atual.cliente_nome, 100);
  if (!nome) throw bad('Informe o nome do cliente.');
  const itens = body.itens ? await montarItens(body.itens) : null;
  const telBruto = str(body.cliente_telefone ?? atual.cliente_telefone ?? '', 30);
  const telNorm = normalizarTelefone(telBruto);
  const cliente_id = telNorm ? await clientePorTelefone(telNorm, nome) : atual.cliente_id;

  const stmts = [
    S(
      `UPDATE agendamentos SET barbeiro_id=?, data=?, horario=?, cliente_nome=?, cliente_telefone=?, observacao=?, status=?, cliente_id=?, atualizado_em=datetime('now') WHERE id=?`,
      novo.barbeiro_id, novo.data, novo.horario, nome,
      telBruto || null,
      str(body.observacao ?? atual.observacao ?? '', 300) || null,
      status, cliente_id, atual.id
    ),
  ];
  if (itens) {
    stmts.push(S('DELETE FROM agendamento_itens WHERE agendamento_id = ?', atual.id));
    for (const i of itens) {
      stmts.push(S('INSERT INTO agendamento_itens (agendamento_id, servico_id, nome, preco) VALUES (?,?,?,?)', atual.id, i.servico_id, i.nome, i.preco));
    }
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    throw traduzirErro(e);
  }

  const trocou = novo.barbeiro_id !== atual.barbeiro_id;
  ctx.depois = async () => {
    if (trocou && atual.google_event_id) {
      await removerEventoGoogle(atual.barbeiro_id, atual.google_event_id);
      await run('UPDATE agendamentos SET google_event_id = NULL WHERE id = ?', atual.id);
    }
    await sincronizarGoogle(atual.id);
  };
  return (await agendamentosComItens('a.id = ?', [atual.id]))[0];
});

route('DELETE', '/api/agendamentos/:id', async ({ params }, ctx) => {
  const atual = await get('SELECT id FROM agendamentos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Agendamento não encontrado.');
  // cancelamento lógico: o registro continua salvo
  await run("UPDATE agendamentos SET status = 'cancelado', atualizado_em = datetime('now') WHERE id = ?", atual.id);
  ctx.depois = () => sincronizarGoogle(atual.id);
  return { ok: true };
});

// ───────────── Área do cliente (página /agendar) ─────────────
// Rotas "publica" não exigem a senha da barbearia; as do cliente exigem o login dele (x-cliente-token).

route('GET', '/api/publico/info', async () => {
  const [servicos, barbeiros, cfg] = await Promise.all([
    all('SELECT * FROM servicos WHERE ativo = 1 ORDER BY ordem, id'),
    all('SELECT id, nome FROM barbeiros WHERE ativo = 1 ORDER BY nome'),
    lerConfigAgenda(),
  ]);
  return {
    servicos: servicos.map(servicoOut).map(({ id, nome, categoria, preco, a_partir, itens }) => ({ id, nome, categoria, preco, a_partir, itens })),
    barbeiros,
    slots: cfg.slots,
    dias: cfg.dias,
    hoje: agoraSP().data,
    agenda_aberta: cfg.agenda_aberta,
    agenda_inicio: cfg.agenda_inicio,
    data_minima: cfg.data_minima,
    datas_fechadas: cfg.datas_fechadas,
    dias_antecedencia: DIAS_ANTECEDENCIA,
    sms_configurado: smsConfigurado(),
  };
}, { publica: true });

/** Horários livres de um dia (de um barbeiro ou de qualquer um). Não mostra quem está agendado. */
route('GET', '/api/publico/horarios', async ({ query }) => {
  const data = query.get('data');
  if (!isDate(data)) throw bad('Data inválida.');
  const barbeiroId = query.get('barbeiro_id') ? Number(query.get('barbeiro_id')) : null;
  const cfg = await lerConfigAgenda();
  if (!cfg.agenda_aberta) {
    return { data, atende: false, agenda_fechada: true, fora_do_prazo: false, data_minima: cfg.data_minima, horarios: [] };
  }
  const diaFechado = cfg.datas_fechadas.includes(data);
  const atende = cfg.dias.includes(diaSemana(data)) && !diaFechado;
  const foraDoPrazo = data < cfg.data_minima || data > somaDiasData(cfg.data_minima, DIAS_ANTECEDENCIA);
  if (!atende || foraDoPrazo) {
    return { data, atende, dia_fechado: diaFechado, agenda_fechada: false, fora_do_prazo: foraDoPrazo, data_minima: cfg.data_minima, horarios: [] };
  }
  const barbeiros = (await all('SELECT id FROM barbeiros WHERE ativo = 1')).map((b) => b.id).filter((id) => !barbeiroId || id === barbeiroId);
  if (barbeiroId && !barbeiros.length) throw bad('Barbeiro não encontrado.');
  const ocupados = await all("SELECT barbeiro_id, horario FROM agendamentos WHERE data = ? AND status <> 'cancelado'", data);
  const ocupado = new Set(ocupados.map((o) => `${o.barbeiro_id}|${o.horario}`));
  const slotsPorB = new Map(barbeiros.map((b) => [b, new Set(slotsDoBarbeiroNoDia(cfg, b, data))]));
  const uniao = [...new Set(barbeiros.flatMap((b) => [...slotsPorB.get(b)]))].sort();
  const horarios = uniao.map((h) => ({
    horario: h,
    livre: !horarioPassou(data, h) && barbeiros.some((b) => slotsPorB.get(b).has(h) && !ocupado.has(`${b}|${h}`)),
  }));
  return { data, atende, dia_fechado: false, agenda_fechada: false, fora_do_prazo: false, data_minima: cfg.data_minima, horarios };
}, { publica: true });

route('POST', '/api/cliente/cadastro', async ({ body }) => {
  const nome = str(body.nome, 100);
  const tel = normalizarTelefone(body.telefone);
  const senha = typeof body.senha === 'string' ? body.senha : '';
  if (!nome) throw bad('Informe seu nome.');
  if (!tel) throw bad('Informe um celular válido com DDD, por exemplo (11) 91234-5678.');
  if (senha.length < 6 || senha.length > 100) throw bad('A senha precisa ter pelo menos 6 caracteres.');
  const existe = await get('SELECT * FROM clientes WHERE telefone = ?', tel);
  let id;
  if (existe?.senha_hash) throw new HttpError(409, 'Já existe um cadastro com esse celular. Use "Entrar" com a sua senha.');
  if (existe) {
    // a barbearia já tinha a ficha (agendou pelo painel): o cliente só cria a senha e passa a ver o histórico
    await run('UPDATE clientes SET nome = ?, senha_hash = ? WHERE id = ? AND senha_hash IS NULL', nome, hashSenha(senha), existe.id);
    id = existe.id;
  } else {
    try {
      id = (await run('INSERT INTO clientes (nome, telefone, senha_hash) VALUES (?, ?, ?)', nome, tel, hashSenha(senha))).lastInsertRowid;
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'Já existe um cadastro com esse celular. Use "Entrar" com a sua senha.');
      throw e;
    }
  }
  await vincularHistorico(id, tel);
  const c = await get('SELECT * FROM clientes WHERE id = ?', id);
  return { token: await abrirSessaoCliente(id), cliente: clienteOut(c) };
}, { publica: true });

route('POST', '/api/cliente/login', async ({ body }) => {
  const tel = normalizarTelefone(body.telefone);
  const senha = typeof body.senha === 'string' ? body.senha.slice(0, 100) : '';
  const c = tel ? await get('SELECT * FROM clientes WHERE telefone = ?', tel) : null;
  if (!c || !confereSenha(senha, c.senha_hash)) {
    await espera(600); // atrasa tentativas erradas
    throw new HttpError(401, c && !c.senha_hash ? 'Esse celular ainda não tem senha. Use "Criar cadastro".' : 'Celular ou senha incorretos.');
  }
  return { token: await abrirSessaoCliente(c.id), cliente: clienteOut(c) };
}, { publica: true });

route('POST', '/api/cliente/sair', async ({ req }) => {
  const token = req.headers['x-cliente-token'];
  if (token) await run('DELETE FROM sessoes_clientes WHERE token = ?', String(token));
  return { ok: true };
}, { publica: true });

route('POST', '/api/cliente/esqueci-senha', async ({ body }) => {
  const tel = normalizarTelefone(body.telefone);
  if (!tel) throw bad('Informe um celular válido com DDD, por exemplo (11) 91234-5678.');
  const c = await get('SELECT * FROM clientes WHERE telefone = ?', tel);
  if (!c || !c.senha_hash) {
    await espera(400);
    throw new HttpError(404, 'Não encontramos uma conta com esse celular. Verifique o número ou clique em "Criar cadastro".');
  }
  const recente = await get("SELECT id FROM codigos_recuperacao WHERE cliente_id = ? AND criado_em > datetime('now','-60 seconds')", c.id);
  if (recente) throw new HttpError(429, 'Aguarde 1 minuto antes de pedir um novo código.');

  const codigo = String(crypto.randomInt(0, 100000)).padStart(5, '0');
  await db.batch([
    S('UPDATE codigos_recuperacao SET usado = 1 WHERE cliente_id = ? AND usado = 0', c.id),
    S("INSERT INTO codigos_recuperacao (cliente_id, codigo_hash, expira_em) VALUES (?, ?, datetime('now','+15 minutes'))", c.id, hashSenha(codigo)),
  ]);
  try {
    const envio = await enviarSms(tel, `Barbearia Premium: seu código de verificação é ${codigo}. Válido por 15 minutos.`);
    return { ok: true, telefone: formatarTelefone(tel), ...(envio.local ? { modo_local: true, codigo_local: codigo } : {}) };
  } catch (e) {
    await run('UPDATE codigos_recuperacao SET usado = 1 WHERE cliente_id = ? AND usado = 0', c.id);
    throw e;
  }
}, { publica: true });

route('POST', '/api/cliente/redefinir-senha', async ({ body }) => {
  const tel = normalizarTelefone(body.telefone);
  const codigo = String(body.codigo || '').replace(/\D/g, '');
  const novaSenha = typeof body.nova_senha === 'string' ? body.nova_senha : '';
  if (!tel) throw bad('Informe um celular válido com DDD.');
  if (codigo.length !== 5) throw bad('Informe o código de 5 dígitos enviado por SMS.');
  if (novaSenha.length < 6 || novaSenha.length > 100) throw bad('A nova senha precisa ter pelo menos 6 caracteres.');
  const c = await get('SELECT * FROM clientes WHERE telefone = ?', tel);
  if (!c) { await espera(500); throw bad('Código inválido ou expirado. Peça um novo código.'); }
  const reg = await get(
    "SELECT * FROM codigos_recuperacao WHERE cliente_id = ? AND usado = 0 AND expira_em > datetime('now') ORDER BY id DESC LIMIT 1",
    c.id
  );
  if (!reg) { await espera(500); throw bad('Código inválido ou expirado. Peça um novo código.'); }
  if (reg.tentativas >= 5) {
    await run('UPDATE codigos_recuperacao SET usado = 1 WHERE id = ?', reg.id);
    throw bad('Muitas tentativas erradas. Peça um novo código.');
  }
  if (!confereSenha(codigo, reg.codigo_hash)) {
    const novasTent = reg.tentativas + 1;
    await run('UPDATE codigos_recuperacao SET tentativas = ?, usado = ? WHERE id = ?', novasTent, novasTent >= 5 ? 1 : 0, reg.id);
    await espera(500);
    throw bad(novasTent >= 5 ? 'Muitas tentativas erradas. Peça um novo código.' : 'Código incorreto. Confira o SMS e tente de novo.');
  }
  await db.batch([
    S('UPDATE clientes SET senha_hash = ? WHERE id = ?', hashSenha(novaSenha), c.id),
    S('UPDATE codigos_recuperacao SET usado = 1 WHERE id = ?', reg.id),
    S('DELETE FROM sessoes_clientes WHERE cliente_id = ?', c.id),
  ]);
  const atualizado = await get('SELECT * FROM clientes WHERE id = ?', c.id);
  return { ok: true, token: await abrirSessaoCliente(c.id), cliente: clienteOut(atualizado) };
}, { publica: true });

route('GET', '/api/cliente/eu', async ({ req }) => {
  const c = await clienteDaSessao(req);
  const ags = await agendamentosComItens('a.cliente_id = ?', [c.id]);
  return { cliente: clienteOut(c), agendamentos: ags.map(agendamentoDoCliente) };
}, { publica: true });

route('POST', '/api/cliente/agendamentos', async ({ req, body }, ctx) => {
  const c = await clienteDaSessao(req);
  const { data, horario } = body;
  if (!isDate(data)) throw bad('Escolha a data.');
  const cfg = await lerConfigAgenda();
  if (!cfg.agenda_aberta) throw new HttpError(403, 'A agenda online está temporariamente fechada pela barbearia.');
  if (data < cfg.data_minima) {
    throw bad(
      cfg.agenda_inicio && cfg.agenda_inicio > agoraSP().data
        ? `Os agendamentos online estão liberados a partir de ${cfg.agenda_inicio.split('-').reverse().join('/')}.`
        : 'Essa data já passou. Escolha outra.'
    );
  }
  if (!cfg.dias.includes(diaSemana(data))) throw bad('A barbearia não atende neste dia da semana.');
  if (cfg.datas_fechadas.includes(data)) throw bad('A barbearia não abrirá nesta data. Escolha outro dia.');
  if (!isHora(horario)) throw bad('Escolha um horário válido.');
  if (horarioPassou(data, horario)) throw bad('Esse horário já passou. Escolha outro.');
  if (data > somaDiasData(cfg.data_minima, DIAS_ANTECEDENCIA)) throw bad(`Dá para agendar com até ${DIAS_ANTECEDENCIA} dias de antecedência.`);

  // quantos serviços quiser (sem limite); repetidos contam uma vez só
  const ids = [...new Set((Array.isArray(body.servicos) ? body.servicos : []).map(Number).filter(Number.isInteger))];
  const itens = await montarItens(ids.map((servico_id) => ({ servico_id })), { precoLivre: false, apenasAtivos: true });

  const jaTem = await get("SELECT id FROM agendamentos WHERE cliente_id = ? AND data = ? AND horario = ? AND status <> 'cancelado'", c.id, data, horario);
  if (jaTem) throw new HttpError(409, 'Você já tem um atendimento marcado nesse dia e horário.');

  // barbeiro escolhido ou, sem preferência, qualquer um que atenda nesse horário e esteja livre
  let candidatos;
  if (body.barbeiro_id) {
    candidatos = [Number(body.barbeiro_id)];
    if (!(await get('SELECT id FROM barbeiros WHERE id = ? AND ativo = 1', candidatos[0]))) throw bad('Barbeiro não encontrado.');
    if (!slotsDoBarbeiroNoDia(cfg, candidatos[0], data).includes(horario)) throw bad('Esse horário não está disponível para este barbeiro neste dia.');
  } else {
    candidatos = (await all(
      "SELECT id FROM barbeiros WHERE ativo = 1 AND id NOT IN (SELECT barbeiro_id FROM agendamentos WHERE data = ? AND horario = ? AND status <> 'cancelado')",
      data, horario
    ))
      .map((b) => b.id)
      .filter((bid) => slotsDoBarbeiroNoDia(cfg, bid, data).includes(horario))
      .sort(() => Math.random() - 0.5);
  }
  const base = {
    data, horario, nome: c.nome, telefone: formatarTelefone(c.telefone), observacao: str(body.observacao, 300) || null,
    itens, cliente_id: c.id, origem: 'cliente',
  };
  let id = null;
  for (const barbeiro_id of candidatos) {
    try { id = await gravarAgendamento({ ...base, barbeiro_id }); break; } catch (e) { if (e.status !== 409) throw e; } // alguém pegou antes: tenta o próximo
  }
  if (!id) throw new HttpError(409, 'Esse horário acabou de ser ocupado. Escolha outro.');
  ctx.depois = () => sincronizarGoogle(id);
  return agendamentoDoCliente((await agendamentosComItens('a.id = ?', [id]))[0]);
}, { publica: true });

route('POST', '/api/cliente/agendamentos/:id/cancelar', async ({ req, params }, ctx) => {
  const c = await clienteDaSessao(req);
  const a = await get('SELECT * FROM agendamentos WHERE id = ? AND cliente_id = ?', Number(params.id), c.id);
  if (!a) throw new HttpError(404, 'Agendamento não encontrado.');
  if (a.status !== 'agendado') throw bad(a.status === 'cancelado' ? 'Esse agendamento já foi cancelado.' : 'Esse atendimento já foi realizado.');
  if (horarioPassou(a.data, a.horario)) throw bad('O horário desse atendimento já passou. Fale com a barbearia.');
  await run("UPDATE agendamentos SET status = 'cancelado', atualizado_em = datetime('now') WHERE id = ? AND status = 'agendado'", a.id);
  ctx.depois = () => sincronizarGoogle(a.id);
  return { ok: true };
}, { publica: true });

// ───────────── Clientes (painel da barbearia) ─────────────
route('GET', '/api/clientes', async ({ query }) => {
  const busca = str(query.get('busca') || '', 60);
  const digitos = busca.replace(/\D/g, '');
  const params = [];
  let where = '1=1';
  if (busca) {
    where = '(c.nome LIKE ?' + (digitos ? ' OR c.telefone LIKE ?' : '') + ')';
    params.push(`%${busca}%`);
    if (digitos) params.push(`%${digitos}%`);
  }
  const rows = await all(
    `SELECT c.*,
       (SELECT COUNT(*) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'concluido') AS concluidos,
       (SELECT COUNT(*) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'agendado' AND a.data >= ?) AS proximos,
       (SELECT COUNT(*) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'cancelado') AS cancelados,
       (SELECT MAX(a.data) FROM agendamentos a WHERE a.cliente_id = c.id AND a.status = 'concluido') AS ultimo,
       (SELECT COALESCE(SUM(i.preco), 0) FROM agendamento_itens i JOIN agendamentos a ON a.id = i.agendamento_id
          WHERE a.cliente_id = c.id AND a.status = 'concluido') AS total_gasto
     FROM clientes c WHERE ${where} ORDER BY c.nome COLLATE NOCASE LIMIT 500`,
    agoraSP().data, ...params
  );
  return rows.map((r) => ({ ...clienteOut(r), concluidos: r.concluidos, proximos: r.proximos, cancelados: r.cancelados, ultimo: r.ultimo, total_gasto: r.total_gasto }));
});

route('GET', '/api/clientes/:id', async ({ params }) => {
  const c = await get('SELECT * FROM clientes WHERE id = ?', Number(params.id));
  if (!c) throw new HttpError(404, 'Cliente não encontrado.');
  const ags = await agendamentosComItens('a.cliente_id = ?', [c.id]);
  return { cliente: clienteOut(c), agendamentos: ags };
});

route('PUT', '/api/clientes/:id', async ({ params, body }) => {
  const c = await get('SELECT * FROM clientes WHERE id = ?', Number(params.id));
  if (!c) throw new HttpError(404, 'Cliente não encontrado.');
  const nome = str(body.nome ?? c.nome, 100);
  const tel = body.telefone === undefined ? c.telefone : normalizarTelefone(body.telefone);
  if (!nome) throw bad('Informe o nome.');
  if (!tel) throw bad('Celular inválido. Use DDD + número.');
  const stmts = [S('UPDATE clientes SET nome = ?, telefone = ? WHERE id = ?', nome, tel, c.id)];
  if (body.nova_senha) {
    if (String(body.nova_senha).length < 6) throw bad('A nova senha precisa ter pelo menos 6 caracteres.');
    stmts.push(S('UPDATE clientes SET senha_hash = ? WHERE id = ?', hashSenha(String(body.nova_senha).slice(0, 100)), c.id));
    stmts.push(S('DELETE FROM sessoes_clientes WHERE cliente_id = ?', c.id)); // desconecta os aparelhos antigos
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'Já existe outro cliente com esse celular.');
    throw e;
  }
  return clienteOut(await get('SELECT * FROM clientes WHERE id = ?', c.id));
});

// Relatório de comissões
route('GET', '/api/relatorio', async ({ query }) => {
  const de = query.get('de'), ate = query.get('ate');
  if (!isDate(de) || !isDate(ate)) throw bad('Período inválido.');
  const [ags, todos] = await Promise.all([
    agendamentosComItens("a.data BETWEEN ? AND ? AND a.status <> 'cancelado'", [de, ate]),
    all('SELECT * FROM barbeiros'),
  ]);
  const porBarbeiro = new Map();
  for (const b of todos) {
    porBarbeiro.set(b.id, {
      barbeiro_id: b.id, nome: b.nome, ativo: !!b.ativo,
      concluidos: 0, faturado: 0, comissao: 0,
      agendados: 0, previsto: 0, comissao_prevista: 0,
    });
  }
  for (const a of ags) {
    const r = porBarbeiro.get(a.barbeiro_id);
    if (a.status === 'concluido') { r.concluidos++; r.faturado += a.total; r.comissao += a.comissao; }
    else { r.agendados++; r.previsto += a.total; r.comissao_prevista += a.comissao; }
  }
  const lista = [...porBarbeiro.values()].filter((r) => r.ativo || r.concluidos || r.agendados);
  const soma = (k) => lista.reduce((s, r) => s + r[k], 0);
  return {
    de, ate, comissao_percent: COMISSAO_PERCENT, barbeiros: lista,
    totais: { concluidos: soma('concluidos'), faturado: soma('faturado'), comissao: soma('comissao'), agendados: soma('agendados'), previsto: soma('previsto'), comissao_prevista: soma('comissao_prevista') },
    atendimentos: ags,
  };
});

// ───────────────────────── Servidor HTTP ─────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

function lerCorpo(req) {
  // Na Vercel o corpo já pode vir lido em req.body; no servidor local lemos o fluxo.
  if (req.body !== undefined && req.body !== null) {
    const b = req.body;
    if (Buffer.isBuffer(b) || typeof b === 'string') {
      try { return Promise.resolve(JSON.parse(String(b) || '{}')); } catch { return Promise.reject(bad('JSON inválido.')); }
    }
    return Promise.resolve(b);
  }
  return new Promise((resolve, reject) => {
    let total = 0;
    const partes = [];
    req.on('data', (c) => {
      total += c.length;
      if (total > 1e6) { reject(new HttpError(413, 'Corpo muito grande.')); req.destroy(); return; }
      partes.push(c);
    });
    req.on('end', () => {
      if (!partes.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(partes).toString('utf8'))); } catch { reject(bad('JSON inválido.')); }
    });
    req.on('error', reject);
  });
}

const json = (res, status, obj) => {
  const s = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
};

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function callbackGoogle(url, res) {
  const volta = (q) => { res.writeHead(302, { Location: `/?google=${q}` }); res.end(); };
  try {
    await iniciarBanco();
    const code = url.searchParams.get('code');
    const id = Number(url.searchParams.get('state'));
    if (!code || !id) return volta('erro');
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: `${BASE_URL}/oauth2callback`, grant_type: 'authorization_code',
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) return volta('erro');
    await run("UPDATE barbeiros SET google_refresh_token = ?, google_conectado_em = datetime('now') WHERE id = ?", j.refresh_token, id);
    // envia ao Google os agendamentos futuros que já existiam (aguarda, pois na Vercel nada roda depois da resposta)
    const futuros = await all("SELECT id FROM agendamentos WHERE barbeiro_id = ? AND status = 'agendado' AND data >= date('now','-1 day') LIMIT 40", id);
    await Promise.race([(async () => { for (const f of futuros) await sincronizarGoogle(f.id); })(), espera(15000)]);
    volta('ok');
  } catch {
    volta('erro');
  }
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/oauth2callback') return await callbackGoogle(url, res);

    if (url.pathname.startsWith('/api/')) {
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'Rota não encontrada.');
      if (!r.publica || url.pathname === '/api/login') {
        if (SENHA_OBRIGATORIA && !ADMIN_PASSWORD) {
          throw new HttpError(503, 'O sistema está sem senha de acesso. Defina ADMIN_PASSWORD nas variáveis de ambiente e publique de novo.');
        }
      }
      if (!r.semBanco) await iniciarBanco();
      if (!r.publica && !(await autenticado(req))) throw new HttpError(401, 'Faça login.');
      const params = {};
      const m = url.pathname.match(r.re);
      r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await lerCorpo(req);
      const ctx = {};
      const out = await r.handler({ params, body, query: url.searchParams, req }, ctx);
      // Na Vercel nada roda depois da resposta; por isso a sincronização com o Google termina antes de responder.
      if (ctx.depois) {
        try { await Promise.race([ctx.depois(), espera(8000)]); } catch { /* o agendamento já está salvo */ }
      }
      return json(res, 200, out);
    }

    // arquivos estáticos (no computador local; na Vercel eles vêm direto da pasta public)
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    else if (rel.endsWith('/')) rel += 'index.html';
    else if (!path.extname(rel)) {
      const comoDir = path.normalize(path.join(PUBLIC_DIR, rel, 'index.html'));
      rel = comoDir.startsWith(PUBLIC_DIR + path.sep) && fs.existsSync(comoDir) ? `${rel}/index.html` : `${rel}.html`;
    }
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new HttpError(404, 'Não encontrado.');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { erro: e.message });
    console.error(e);
    json(res, 500, { erro: 'Erro interno do servidor.' });
  }
}

const server = http.createServer(handler);

if (require.main === module) {
  iniciarBanco()
    .then(() => {
      server.listen(PORT, () => {
        console.log(`💈 Barbearia Premium rodando em ${BASE_URL}`);
        console.log(`   Banco de dados: ${db.modo}`);
        if (!ADMIN_PASSWORD) console.log('   Aviso: ADMIN_PASSWORD não definida — acesso sem senha (use só localmente).');
        if (!googleConfigurado()) console.log('   Google Agenda: desativado (defina GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET).');
      });
    })
    .catch((e) => {
      console.error('Não foi possível iniciar o banco de dados:', e.message);
      process.exit(1);
    });
  const sair = () => { server.close(); try { db?.close(); } catch { /* ok */ } process.exit(0); };
  process.on('SIGINT', sair);
  process.on('SIGTERM', sair);
}

// Exporta a própria função: assim, mesmo que alguém use este arquivo como entrada, ele é um handler válido.
module.exports = handler;
module.exports.handler = handler;
module.exports.server = server;
