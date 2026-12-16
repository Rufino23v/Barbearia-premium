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
const { gerarPdfCaixa } = require('./pdf');

// ───────────────────────── Configuração ─────────────────────────
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const NA_VERCEL = !!process.env.VERCEL;
const BASE_URL = (
  process.env.BASE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${PORT}`)
).replace(/\/$/, '');
/** Usa o domínio real acessado pelo navegador (evita redirect_uri antigo/errado na Vercel). */
function baseUrlDoPedido(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').split(',')[0].trim();
  if (host) {
    const proto = String(req?.headers?.['x-forwarded-proto'] || (NA_VERCEL ? 'https' : 'http')).split(',')[0].trim();
    return `${proto}://${host}`;
  }
  return BASE_URL;
}
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || '').trim();
const SENHA_OBRIGATORIA = NA_VERCEL || process.env.REQUIRE_PASSWORD === '1';
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const TIMEZONE = 'America/Sao_Paulo';
/** Escalonamento padrão de comissão sobre serviços (valores em centavos) — editável no painel. */
const COMISSAO_PADRAO = {
  faixas: [
    { min: 0, pct: 40 },        // até R$ 3.299,99
    { min: 330000, pct: 42 },   // R$ 3.300 a R$ 4.299,99
    { min: 430000, pct: 45 },   // a partir de R$ 4.300
  ],
  base: 'anterior', // 'anterior' = faixa definida pelo faturamento do mês anterior | 'atual' = pelo próprio mês
  produto_pct: 20,  // comissão sobre venda de produtos (barbeiro ou recepcionista)
};
const FORMAS_PAGAMENTO = ['debito', 'credito', 'pix', 'dinheiro', 'link_pagamento'];
const DIAS_PRECO_ALTO = [4, 5, 6]; // quinta a sábado usam o "preço de quinta a sábado" quando cadastrado
const SLOTS = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
const DIAS_PERMITIDOS = [2, 3, 4, 5, 6]; // terça (2) a sábado (6) — domingos (0) e segundas (1) fechados por padrão
const AGENDA_INICIO_PADRAO = '2026-12-04';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

class HttpError extends Error {
  constructor(status, message, codigo) {
    super(message);
    this.status = status;
    if (codigo) this.codigo = codigo;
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
  `CREATE TABLE IF NOT EXISTS produtos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    preco INTEGER NOT NULL,
    ordem INTEGER NOT NULL DEFAULT 0,
    ativo INTEGER NOT NULL DEFAULT 1,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS recepcionistas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    telefone TEXT,
    ativo INTEGER NOT NULL DEFAULT 1,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS vendas_produtos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    agendamento_id INTEGER REFERENCES agendamentos(id) ON DELETE CASCADE,
    produto_id INTEGER REFERENCES produtos(id),
    nome TEXT NOT NULL,
    preco_unit INTEGER NOT NULL,
    quantidade INTEGER NOT NULL,
    total INTEGER NOT NULL,
    vendedor_tipo TEXT NOT NULL CHECK (vendedor_tipo IN ('barbeiro','recepcionista')),
    vendedor_id INTEGER NOT NULL,
    comissao_percent REAL NOT NULL,
    forma_pagamento TEXT NOT NULL,
    cliente_nome TEXT,
    criado_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS ix_vendas_data ON vendas_produtos (data)`,
  `CREATE INDEX IF NOT EXISTS ix_vendas_ag ON vendas_produtos (agendamento_id)`,
  `CREATE TABLE IF NOT EXISTS caixas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto','fechado')),
    valor_abertura INTEGER NOT NULL DEFAULT 0,
    valor_contado INTEGER,
    observacao TEXT,
    relatorio TEXT,
    aberto_em TEXT NOT NULL DEFAULT (datetime('now')),
    fechado_em TEXT,
    reaberto_em TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS pagamentos_comissoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    membro_tipo TEXT NOT NULL CHECK (membro_tipo IN ('barbeiro','recepcionista','todos')),
    membro_id INTEGER,
    membro_nome TEXT NOT NULL,
    periodo_de TEXT NOT NULL,
    periodo_ate TEXT NOT NULL,
    valor INTEGER NOT NULL,
    observacao TEXT,
    pago_em TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
];

async function adicionarColunas(tabela, colunas) {
  const cols = (await all(`PRAGMA table_info(${tabela})`)).map((c) => c.name);
  for (const [nome, ddl] of colunas) {
    if (cols.includes(nome)) continue;
    try { await run(`ALTER TABLE ${tabela} ADD COLUMN ${nome} ${ddl}`); } catch (e) { if (!/duplicate column/i.test(String(e.message))) throw e; } // outra instância já criou
  }
}

/** Atualiza bancos antigos (colunas novas) sem perder nada. */
async function migrar() {
  await adicionarColunas('agendamentos', [
    ['cliente_id', 'INTEGER REFERENCES clientes(id)'],
    ['origem', "TEXT NOT NULL DEFAULT 'admin'"],
    ['forma_pagamento', 'TEXT'],
    ['concluido_em', 'TEXT'],
    ['desconto', 'INTEGER NOT NULL DEFAULT 0'],
    ['gorjeta', 'INTEGER NOT NULL DEFAULT 0'],
    ['pagamentos', 'TEXT'],
    ['bebidas', 'TEXT'],
    ['comissao_paga_em', 'TEXT'],
    ['pagamento_comissao_id', 'INTEGER'],
  ]);
  await adicionarColunas('vendas_produtos', [
    ['comissao_paga_em', 'TEXT'],
    ['pagamento_comissao_id', 'INTEGER'],
  ]);
  await adicionarColunas('clientes', [['data_nascimento', 'TEXT']]);
  await adicionarColunas('servicos', [['preco_qui_sab', 'INTEGER']]);
  await adicionarColunas('produtos', [
    ['categoria', "TEXT NOT NULL DEFAULT 'produto'"],
    ['estoque', 'INTEGER NOT NULL DEFAULT 0'],
  ]);
  await adicionarColunas('caixas', [['relatorio_pdf', 'TEXT']]);
  await run('CREATE INDEX IF NOT EXISTS ix_agenda_cliente ON agendamentos (cliente_id)');
}

/** Produtos iniciais, subtópico Bebidas (sem comissão), estoque histórico e preços de corte/barba. */
async function seedV2() {
  const feitos = new Set((await all("SELECT chave FROM meta WHERE chave IN ('seed_produtos','precos_semana_v1','bebidas_v1','estoque_v1')")).map((r) => r.chave));
  const stmts = [];
  if (!feitos.has('seed_produtos')) {
    const produtos = [
      ['Balm', 45, 'produto'], ['Pomada Matte', 40, 'produto'], ['Pomada Neutra', 40, 'produto'], ['Pomada em pó', 40, 'produto'],
      ['Leave-in', 70, 'produto'], ['Curls', 75, 'produto'], ['Óleo vegetal', 40, 'produto'],
      ['Shampoo Menthol', 45, 'produto'], ['Shampoo Anticaspa', 45, 'produto'], ['Condicionador Force', 45, 'produto'],
      ['Refrigerante', 6, 'bebida'], ['Energético', 15, 'bebida'], ['Água', 5, 'bebida'],
    ];
    produtos.forEach(([nome, preco, cat], i) => stmts.push(S(
      `INSERT INTO produtos (nome, preco, categoria, ordem) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM meta WHERE chave = 'seed_produtos')`,
      nome, preco * 100, cat, i + 1
    )));
    stmts.push(S("INSERT OR IGNORE INTO meta (chave) VALUES ('seed_produtos')"));
  }
  if (!feitos.has('bebidas_v1')) {
    // Move refrigerante, energético e água para o subtópico não comissionado "Bebidas" (inclusive em bancos já existentes)
    stmts.push(S(
      `UPDATE produtos SET categoria = 'bebida'
       WHERE lower(nome) IN ('refrigerante','energético','energetico','água','agua')
          OR lower(nome) LIKE 'refrigerante%' OR lower(nome) LIKE 'energético%' OR lower(nome) LIKE 'energetico%'
          OR lower(nome) LIKE 'água%' OR lower(nome) LIKE 'agua%'`
    ));
    // Garante que Água exista em Bebidas caso ainda não estivesse cadastrada
    stmts.push(S(
      `INSERT INTO produtos (nome, preco, categoria, ordem)
       SELECT 'Água', 500, 'bebida', COALESCE((SELECT MAX(ordem) FROM produtos), 0) + 1
       WHERE NOT EXISTS (SELECT 1 FROM produtos WHERE lower(nome) IN ('água','agua') AND ativo = 1)`
    ));
    stmts.push(S("INSERT OR IGNORE INTO meta (chave) VALUES ('bebidas_v1')"));
  }
  if (!feitos.has('estoque_v1')) {
    // Adapta o estoque às vendas já registradas no banco de dados antes desta atualização
    stmts.push(S(
      `UPDATE produtos SET estoque = estoque - COALESCE((SELECT SUM(quantidade) FROM vendas_produtos WHERE produto_id = produtos.id), 0)`
    ));
    stmts.push(S("INSERT OR IGNORE INTO meta (chave) VALUES ('estoque_v1')"));
  }
  if (!feitos.has('precos_semana_v1')) {
    const nao = "AND NOT EXISTS (SELECT 1 FROM meta WHERE chave = 'precos_semana_v1')";
    stmts.push(S(`UPDATE servicos SET preco = 4500, preco_qui_sab = 5000 WHERE categoria = 'procedimento' AND lower(nome) IN ('corte de cabelo','corte') ${nao}`));
    stmts.push(S(`UPDATE servicos SET preco = 4000, preco_qui_sab = 4500 WHERE categoria = 'procedimento' AND lower(nome) = 'barba' ${nao}`));
    stmts.push(S("INSERT OR IGNORE INTO meta (chave) VALUES ('precos_semana_v1')"));
  }
  if (stmts.length) await db.batch(stmts);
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

const SCHEMA_VERSAO = 'schema_v7';

/** Abre o banco, cria as tabelas e os serviços iniciais (uma vez por instância). */
function iniciarBanco() {
  if (!pronto) {
    pronto = (async () => {
      if (!db) {
        if (process.env.TURSO_DATABASE_URL) db = criarRemoto(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN);
        else if (NA_VERCEL) throw new HttpError(503, 'Banco de dados não configurado: defina TURSO_DATABASE_URL e TURSO_AUTH_TOKEN na Vercel.');
        else db = criarLocal(DATA_DIR);
      }
      // Caminho rápido: se o banco já está na versão atual, faz apenas 1 consulta leve em vez de 8.
      const jaPronto = await get('SELECT 1 AS ok FROM meta WHERE chave = ?', SCHEMA_VERSAO).catch(() => null);
      if (jaPronto) return;
      await db.batch(SCHEMA.map((sql) => S(sql)));
      await migrar();
      await seed();
      await seedV2();
      await run('INSERT OR IGNORE INTO meta (chave) VALUES (?)', SCHEMA_VERSAO);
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
const comissaoDe = (centavos, pct = 40) => Math.round((centavos * pct) / 100);
const emailValido = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
const isDataNascimento = (s) => isDate(s) && s >= '1900-01-01' && s <= agoraSP().data;

function mesAnterior(ym) {
  const [ano, mes] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(ano, mes - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function faixaComissao(faturamentoCentavos) {
  let pct = COMISSAO_PADRAO.faixas[0].pct;
  for (const f of COMISSAO_PADRAO.faixas) {
    if (faturamentoCentavos >= f.min) pct = f.pct;
  }
  return pct;
}

/** Calcula o % de comissão de cada barbeiro em um determinado mês (YYYY-MM) com base no faturamento de serviços do mês anterior. */
async function comissoesBarbeirosNoMes(ym) {
  const prev = mesAnterior(ym);
  const rows = await all(
    `SELECT a.barbeiro_id, COALESCE(SUM(i.preco), 0) AS faturado
     FROM agendamentos a
     JOIN agendamento_itens i ON i.agendamento_id = a.id
     WHERE a.status = 'concluido' AND a.data >= ? AND a.data <= ?
     GROUP BY a.barbeiro_id`,
    `${prev}-01`, `${prev}-31`
  );
  const mapa = new Map();
  for (const r of rows) {
    const fat = Number(r.faturado || 0);
    mapa.set(r.barbeiro_id, { pct: faixaComissao(fat), faturamento_mes_anterior: fat, mes_referencia: prev });
  }
  return { prev, mapa };
}

function precoServicoNaData(servico, data) {
  if (servico.preco_qui_sab != null && isDate(data) && DIAS_PRECO_ALTO.includes(diaSemana(data))) {
    return Number(servico.preco_qui_sab);
  }
  return Number(servico.preco);
}

function validarFormaPagamento(v, obrigatoria = false) {
  const limpo = str(v, 20).toLowerCase();
  if (!limpo) {
    if (obrigatoria) throw bad('Selecione a forma de pagamento (débito, crédito, pix ou dinheiro).');
    return null;
  }
  if (!FORMAS_PAGAMENTO.includes(limpo)) throw bad('Forma de pagamento inválida. Use débito, crédito, pix, dinheiro ou link de pagamento.');
  return limpo;
}

const servicoOut = (r) => ({
  ...r,
  preco_qui_sab: r.preco_qui_sab == null ? null : Number(r.preco_qui_sab),
  itens: r.itens ? JSON.parse(r.itens) : [],
  a_partir: !!r.a_partir,
  ativo: !!r.ativo,
});
const produtoOut = (r) => ({
  id: r.id,
  nome: r.nome,
  preco: r.preco,
  categoria: r.categoria || 'produto',
  comissionado: (r.categoria || 'produto') !== 'bebida',
  estoque: Number(r.estoque || 0),
  ordem: r.ordem,
  ativo: !!r.ativo,
});

/** Gera statements SQL para ajustar o estoque de um mapa { produto_id -> delta }. */
function stmtsAjusteEstoque(deltas) {
  const out = [];
  for (const [pid, delta] of deltas.entries()) {
    if (pid && delta) out.push(S('UPDATE produtos SET estoque = estoque + ? WHERE id = ?', delta, pid));
  }
  return out;
}
const recepcionistaOut = (r) => ({ id: r.id, nome: r.nome, telefone: r.telefone, ativo: !!r.ativo });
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

const clienteOut = (c) => ({
  id: c.id,
  nome: c.nome,
  telefone: formatarTelefone(c.telefone),
  data_nascimento: c.data_nascimento || null,
  tem_conta: !!(c.data_nascimento || c.senha_hash),
  criado_em: c.criado_em,
});
/** O que o cliente pode ver de um atendimento (sem dados internos do Google etc.). */
const agendamentoDoCliente = (a) => {
  const bebs = a.status === 'concluido'
    ? (a.produtos || []).filter((p) => p.comissao_percent === 0).map((p) => ({ nome: `${p.quantidade}× ${p.nome}`, preco: p.total }))
    : (a.bebidas_agendadas || []).map((b) => ({ nome: `${b.quantidade}× ${b.nome}`, preco: b.total }));
  return {
    id: a.id, data: a.data, horario: a.horario, status: a.status, barbeiro_nome: a.barbeiro_nome, observacao: a.observacao,
    itens: [...a.itens.map((i) => ({ nome: i.nome, preco: i.preco })), ...bebs],
    bebidas: a.bebidas_agendadas || [],
    total: a.total + bebs.reduce((s, b) => s + b.preco, 0),
    pode_cancelar: a.status === 'agendado' && !horarioPassou(a.data, a.horario),
  };
};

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

async function agendamentosComItens(where, params, cacheMeses = null) {
  const [rows, itens, vendas] = await Promise.all([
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
    all(
      `SELECT v.*,
              CASE WHEN v.vendedor_tipo = 'barbeiro' THEN (SELECT nome FROM barbeiros WHERE id = v.vendedor_id)
                   ELSE (SELECT nome FROM recepcionistas WHERE id = v.vendedor_id) END AS vendedor_nome
       FROM vendas_produtos v
       WHERE v.agendamento_id IN (SELECT a.id FROM agendamentos a WHERE ${where}) ORDER BY v.id`,
      ...params
    ),
  ]);
  if (!rows.length) return [];
  const byAg = new Map();
  for (const it of itens) {
    if (!byAg.has(it.agendamento_id)) byAg.set(it.agendamento_id, []);
    byAg.get(it.agendamento_id).push(it);
  }
  const prodByAg = new Map();
  for (const v of vendas) {
    if (!prodByAg.has(v.agendamento_id)) prodByAg.set(v.agendamento_id, []);
    prodByAg.get(v.agendamento_id).push({
      ...v,
      comissao: comissaoDe(v.total, v.comissao_percent),
    });
  }
  // Cache de faixas de comissão por mês (YYYY-MM), reaproveitando se já vier calculado
  const mesesUnicos = [...new Set(rows.map((r) => r.data.slice(0, 7)))];
  const porMes = cacheMeses instanceof Map ? cacheMeses : new Map();
  const faltando = mesesUnicos.filter((ym) => !porMes.has(ym));
  if (faltando.length) {
    await Promise.all(faltando.map(async (ym) => {
      porMes.set(ym, await comissoesBarbeirosNoMes(ym));
    }));
  }

  return rows.map((r) => {
    const its = byAg.get(r.id) || [];
    const prods = prodByAg.get(r.id) || [];
    const total_bruto = its.reduce((s, i) => s + i.preco, 0);
    const desconto = Math.max(0, Math.min(total_bruto, Number(r.desconto) || 0));
    const gorjeta = Math.max(0, Number(r.gorjeta) || 0);
    const total = Math.max(0, total_bruto - desconto);
    const total_produtos = prods.reduce((s, p) => s + p.total, 0);
    let pagamentos = null;
    if (r.pagamentos) {
      try {
        const parsed = JSON.parse(r.pagamentos);
        if (Array.isArray(parsed) && parsed.length) pagamentos = parsed;
      } catch { /* ignora */ }
    }
    let bebidas_agendadas = [];
    if (r.bebidas) {
      try {
        const parsed = JSON.parse(r.bebidas);
        if (Array.isArray(parsed)) bebidas_agendadas = parsed;
      } catch { /* ignora */ }
    }
    const total_bebidas_agendadas = bebidas_agendadas.reduce((s, b) => s + (Number(b.total) || 0), 0);
    const infoMes = porMes.get(r.data.slice(0, 7));
    const faixa = infoMes?.mapa.get(r.barbeiro_id) || { pct: COMISSAO_PADRAO.faixas[0].pct, faturamento_mes_anterior: 0, mes_referencia: infoMes?.prev };
    const comissao = comissaoDe(total, faixa.pct);
    const comissao_produtos = prods.reduce((s, p) => s + p.comissao, 0);
    return {
      ...r,
      itens: its,
      produtos: prods,
      bebidas_agendadas,
      total_bebidas_agendadas,
      desconto,
      gorjeta,
      pagamentos,
      total_bruto,
      total,
      total_produtos,
      total_geral: r.status === 'concluido' ? total + total_produtos + gorjeta : total + total_bebidas_agendadas,
      comissao_percent: faixa.pct,
      comissao,
      comissao_produtos,
    };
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
const cacheSessoes = new Map(); // token -> timestamp limite (60s)
async function autenticado(req) {
  if (!ADMIN_PASSWORD) return true;
  const token = req.headers['x-token'];
  if (!token) return false;
  const k = String(token);
  const agora = Date.now();
  const exp = cacheSessoes.get(k);
  if (exp && exp > agora) return true;
  const ok = !!(await get("SELECT 1 AS ok FROM sessoes WHERE token = ? AND criado_em > datetime('now','-30 days')", k));
  if (ok) {
    if (cacheSessoes.size > 500) cacheSessoes.clear();
    cacheSessoes.set(k, agora + 60_000);
  }
  return ok;
}

// ───────────────────────── Configuração da agenda ─────────────────────────
const isHora = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const limparHorarios = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map((x) => str(x, 10)).filter(isHora))].sort();
function slotsDoBarbeiroNoDia(cfg, barbeiroId, data) {
  const bid = String(barbeiroId);
  const chave = `${bid}|${data}`;
  if (Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, chave)) return cfg.horarios_por_dia[chave];
  if (Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, data)) return cfg.horarios_por_dia[data];
  if (Object.prototype.hasOwnProperty.call(cfg.horarios_barbeiro, bid)) return cfg.horarios_barbeiro[bid];
  return cfg.slots;
}

function diaAtende(cfg, data) {
  if (cfg.datas_liberadas.includes(data)) return true;
  if (cfg.datas_fechadas.includes(data)) return false;
  return cfg.dias.includes(diaSemana(data));
}

let cacheConfigAgenda = null; // { valor, expira, hoje }
function invalidarCacheConfigAgenda() { cacheConfigAgenda = null; }

/** Lê as regras de abertura/fechamento e horários por barbeiro (com cache curto de 30s). */
async function lerConfigAgenda() {
  const hoje = agoraSP().data;
  if (cacheConfigAgenda && cacheConfigAgenda.expira > Date.now() && cacheConfigAgenda.hoje === hoje) {
    return cacheConfigAgenda.valor;
  }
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
  let datas_liberadas = [];
  if (map.datas_liberadas) {
    try {
      const arr = JSON.parse(map.datas_liberadas);
      if (Array.isArray(arr)) datas_liberadas = [...new Set(arr.filter(isDate))].sort();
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
          if ((/^\d+\|\d{4}-\d{2}-\d{2}$/.test(k) || isDate(k)) && Array.isArray(v)) horarios_por_dia[k] = limparHorarios(v);
        }
      }
    } catch { /* vazio */ }
  }
  const agenda_aberta = map.agenda_aberta === undefined ? true : map.agenda_aberta !== '0';
  const agenda_inicio = map.agenda_inicio !== undefined ? (isDate(map.agenda_inicio) ? map.agenda_inicio : '') : AGENDA_INICIO_PADRAO;
  const data_minima = agenda_inicio && agenda_inicio > hoje ? agenda_inicio : hoje;
  const valor = { agenda_aberta, agenda_inicio, data_minima, dias, datas_fechadas, datas_liberadas, slots, horarios_barbeiro, horarios_por_dia };
  cacheConfigAgenda = { valor, hoje, expira: Date.now() + 30_000 };
  return valor;
}

// ───────────────────────── Regras de agendamento, vendas e caixa ─────────────────────────
async function validarSlot({ barbeiro_id, data, horario }, ignorarId = null, horarioAtual = null) {
  if (!isDate(data)) throw bad('Data inválida.');
  if (!Number.isInteger(barbeiro_id)) throw bad('Barbeiro não encontrado.');
  // Roda as 3 verificações em paralelo (1 ida ao banco em vez de 3 em fila)
  const [cfg, b, ocupado] = await Promise.all([
    lerConfigAgenda(),
    get('SELECT id FROM barbeiros WHERE id = ? AND ativo = 1', barbeiro_id),
    get(
      "SELECT id FROM agendamentos WHERE barbeiro_id = ? AND data = ? AND horario = ? AND status <> 'cancelado' AND id <> ?",
      barbeiro_id, data, horario, ignorarId ?? -1
    ),
  ]);
  if (!diaAtende(cfg, data)) {
    throw bad(cfg.datas_fechadas.includes(data) ? 'A agenda está fechada nesta data.' : 'A barbearia não atende neste dia da semana.');
  }
  if (!b) throw bad('Barbeiro não encontrado.');
  const permitidos = slotsDoBarbeiroNoDia(cfg, barbeiro_id, data);
  if (!permitidos.includes(horario) && horario !== horarioAtual) throw bad('Horário não disponível para este barbeiro neste dia.');
  if (ocupado) throw new HttpError(409, 'Esse horário já está ocupado para este barbeiro.');
}

async function montarItens(itens, { precoLivre = true, apenasAtivos = false, data = null, permitirVazio = false } = {}) {
  if (!Array.isArray(itens) || itens.length === 0) {
    if (permitirVazio) return [];
    throw bad('Selecione ao menos um serviço.');
  }
  const idsUnicos = [...new Set(itens.map((it) => Number(it?.servico_id)).filter(Number.isInteger))];
  if (!idsUnicos.length) throw bad('Serviço inválido.');
  // Busca todos os serviços selecionados em 1 única query (em vez de 1 query por serviço)
  const rows = await all(`SELECT * FROM servicos WHERE id IN (${idsUnicos.map(() => '?').join(',')})`, ...idsUnicos);
  const mapa = new Map(rows.map((s) => [s.id, s]));
  const out = [];
  for (const it of itens) {
    const s = mapa.get(Number(it?.servico_id));
    if (!s || (apenasAtivos && !s.ativo)) throw bad('Serviço inválido.');
    let preco = precoServicoNaData(s, data);
    // só os serviços "a partir de" aceitam valor ajustado na hora (e só pela barbearia); os demais usam o preço da tabela
    if (precoLivre && s.a_partir && it.preco !== undefined && it.preco !== null) {
      preco = Math.round(Number(it.preco));
      if (!Number.isFinite(preco) || preco < 0) throw bad('Valor inválido.');
    }
    out.push({ servico_id: s.id, nome: s.nome, preco });
  }
  return out;
}

async function validarVendedor(tipo, id) {
  if (tipo !== 'barbeiro' && tipo !== 'recepcionista') throw bad('Tipo de vendedor inválido.');
  const nid = Number(id);
  if (!Number.isInteger(nid)) throw bad('Vendedor inválido.');
  const tab = tipo === 'barbeiro' ? 'barbeiros' : 'recepcionistas';
  const v = await get(`SELECT id, nome FROM ${tab} WHERE id = ?`, nid);
  if (!v) throw bad(tipo === 'barbeiro' ? 'Barbeiro vendedor não encontrado.' : 'Recepcionista não encontrado.');
  return v;
}

/** Valida produtos e bebidas opcionais escolhidos no momento do agendamento. */
async function montarBebidasAgendamento(lista, { permitirProdutos = false } = {}) {
  if (!Array.isArray(lista) || !lista.length) return [];
  const porId = new Map();
  for (const it of lista) {
    const pid = Number(it?.produto_id ?? it?.id);
    const qtd = Math.round(Number(it?.quantidade ?? 1));
    if (!Number.isInteger(pid) || !Number.isInteger(qtd) || qtd < 1 || qtd > 99) {
      throw bad(permitirProdutos ? 'Produto, bebida ou quantidade inválida.' : 'Bebida ou quantidade inválida.');
    }
    porId.set(pid, Math.min(99, (porId.get(pid) || 0) + qtd));
  }
  const ids = [...porId.keys()];
  const filtroCat = permitirProdutos ? '' : " AND categoria = 'bebida'";
  const rows = await all(`SELECT * FROM produtos WHERE id IN (${ids.map(() => '?').join(',')}) AND ativo = 1${filtroCat}`, ...ids);
  const mapa = new Map(rows.map((p) => [p.id, p]));
  const out = [];
  for (const [pid, qtd] of porId.entries()) {
    const p = mapa.get(pid);
    if (!p) throw bad(permitirProdutos ? 'Produto ou bebida inválida.' : 'Bebida inválida.');
    out.push({ produto_id: p.id, nome: p.nome, categoria: p.categoria || 'produto', preco_unit: p.preco, quantidade: qtd, total: p.preco * qtd });
  }
  return out;
}

async function montarProdutosVenda(lista, { data, formaPadrao = null, vendedorTipoPadrao = 'barbeiro', vendedorIdPadrao = null, clienteNome = null } = {}) {
  if (!Array.isArray(lista) || !lista.length) return [];
  const out = [];
  for (const it of lista) {
    const p = await get('SELECT * FROM produtos WHERE id = ?', Number(it?.produto_id));
    if (!p) throw bad('Produto inválido.');
    const qtd = Math.round(Number(it?.quantidade ?? 1));
    if (!Number.isInteger(qtd) || qtd < 1 || qtd > 99) throw bad('Quantidade de produto inválida.');
    const forma = validarFormaPagamento(it?.forma_pagamento || formaPadrao, true);
    const vTipo = it?.vendedor_tipo || vendedorTipoPadrao;
    const vId = Number(it?.vendedor_id ?? vendedorIdPadrao);
    await validarVendedor(vTipo, vId);
    const preco_unit = p.preco;
    const ehBebida = (p.categoria || 'produto') === 'bebida';
    out.push({
      data,
      produto_id: p.id,
      nome: p.nome,
      preco_unit,
      quantidade: qtd,
      total: preco_unit * qtd,
      vendedor_tipo: vTipo,
      vendedor_id: vId,
      comissao_percent: ehBebida ? 0 : COMISSAO_PADRAO.produto_pct,
      forma_pagamento: forma,
      cliente_nome: str(it?.cliente_nome ?? clienteNome ?? '', 100) || null,
    });
  }
  return out;
}

// ───────────────────────── Clientes novos e serviços extras ─────────────────────────
const normalizarTexto = (s) =>
  String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const REGRAS_SERVICOS_EXTRAS = [
  { chave: 'sobrancelha', padrao: /\bsobrancelha/i, rotulo: 'Sobrancelha' },
  { chave: 'depilacao_nasal', padrao: /\b(depilacao\s+nasal|nariz|nasal|nasais)\b/i, rotulo: 'Depilação nasal' },
  { chave: 'depilacao_orelha', padrao: /\b(depilacao\s+(de\s+)?orelha|orelha)\b/i, rotulo: 'Depilação de orelha' },
  { chave: 'limpeza_de_pele', padrao: /limpeza\s+de\s+pele/i, rotulo: 'Limpeza de pele' },
  { chave: 'hidratacao', padrao: /\bhidratacao/i, rotulo: 'Hidratação' },
  { chave: 'nevou', padrao: /\bnevou\b/i, rotulo: 'Nevou' },
  { chave: 'luzes', padrao: /\bluzes\b/i, rotulo: 'Luzes' },
  { chave: 'selagem', padrao: /\bselagem/i, rotulo: 'Selagem' },
  { chave: 'alisamento', padrao: /\balisamento/i, rotulo: 'Alisamento' },
  { chave: 'penteado', padrao: /\bpenteado/i, rotulo: 'Penteado' },
];

function regraServicoExtra(nome) {
  const n = normalizarTexto(nome);
  if (!n) return null;
  return REGRAS_SERVICOS_EXTRAS.find((r) => r.padrao.test(n)) || null;
}

function extrairExtrasDeItens(itens, servicosById, nomeCadastradoPorChave) {
  const extras = [];
  for (const it of (itens || [])) {
    const regra = regraServicoExtra(it.nome);
    if (regra) {
      extras.push({
        chave: regra.chave,
        nome: nomeCadastradoPorChave.get(regra.chave) || it.nome || regra.rotulo,
        preco: Number(it.preco || 0),
        via_combo: false,
      });
      continue;
    }
    const srv = it.servico_id ? servicosById.get(Number(it.servico_id)) : null;
    if (srv && srv.categoria === 'combo' && srv.itens) {
      let subItens = [];
      try { subItens = JSON.parse(srv.itens); } catch { subItens = []; }
      if (Array.isArray(subItens)) {
        for (const sub of subItens) {
          const rSub = regraServicoExtra(sub);
          if (rSub) {
            extras.push({
              chave: rSub.chave,
              nome: nomeCadastradoPorChave.get(rSub.chave) || rSub.rotulo,
              preco: 0,
              via_combo: true,
            });
          }
        }
      }
    }
  }
  return extras;
}

function indexarServicosExtras(servicosRows) {
  const servicosById = new Map();
  const nomeCadastradoPorChave = new Map();
  const cadastrados = [];
  for (const s of servicosRows) {
    servicosById.set(Number(s.id), s);
    if (s.ativo && s.categoria !== 'combo') {
      const r = regraServicoExtra(s.nome);
      if (r) {
        if (!nomeCadastradoPorChave.has(r.chave)) nomeCadastradoPorChave.set(r.chave, s.nome);
        cadastrados.push({ id: s.id, nome: s.nome, preco: Number(s.preco || 0), chave: r.chave });
      }
    }
  }
  return { servicosById, nomeCadastradoPorChave, cadastrados };
}

function chaveClienteAtendimento(a) {
  if (a.cliente_id) return `id:${a.cliente_id}`;
  const tel = normalizarTelefone(a.cliente_telefone);
  if (tel) return `tel:${tel}`;
  const nome = normalizarTexto(a.cliente_nome);
  return nome ? `nome:${nome}` : `ag:${a.id}`;
}

/** Retorna um Set com os IDs de agendamentos concluídos que foram a 1ª vez de cada cliente na barbearia. */
async function idsPrimeiraVezClientes() {
  const rows = await all(
    `SELECT id, cliente_id, cliente_telefone, cliente_nome
     FROM agendamentos
     WHERE status = 'concluido'
     ORDER BY data ASC, horario ASC, id ASC`
  );
  const vistos = new Set();
  const primeiros = new Set();
  for (const r of rows) {
    const ch = chaveClienteAtendimento(r);
    if (!vistos.has(ch)) {
      vistos.add(ch);
      primeiros.add(r.id);
    }
  }
  return primeiros;
}

/** Contabiliza todos os serviços extras já realizados no banco de dados por cada barbeiro. */
async function extrasHistoricoBanco(servicosById, nomeCadastradoPorChave) {
  const rows = await all(
    `SELECT a.barbeiro_id, i.servico_id, i.nome, i.preco
     FROM agendamentos a
     JOIN agendamento_itens i ON i.agendamento_id = a.id
     WHERE a.status = 'concluido'`
  );
  const porBarbeiro = new Map();
  const somar = (mapa, ex) => {
    let cur = mapa.get(ex.nome);
    if (!cur) { cur = { nome: ex.nome, qtd: 0, valor: 0 }; mapa.set(ex.nome, cur); }
    cur.qtd += 1;
    cur.valor += ex.preco;
  };
  const geralPorTipo = new Map();
  let geralQtd = 0;
  let geralValor = 0;
  for (const r of rows) {
    const extras = extrairExtrasDeItens([r], servicosById, nomeCadastradoPorChave);
    if (!extras.length) continue;
    let b = porBarbeiro.get(r.barbeiro_id);
    if (!b) { b = { qtd: 0, valor: 0, por_tipo: new Map() }; porBarbeiro.set(r.barbeiro_id, b); }
    for (const ex of extras) {
      b.qtd += 1;
      b.valor += ex.preco;
      somar(b.por_tipo, ex);
      geralQtd += 1;
      geralValor += ex.preco;
      somar(geralPorTipo, ex);
    }
  }
  return {
    porBarbeiro,
    geral: {
      qtd: geralQtd,
      valor: geralValor,
      por_tipo: [...geralPorTipo.values()].sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome)),
    },
  };
}

/** Monta o resumo contábil e de comissões de um dia específico (usado no Caixa aberto e no fechamento). */
async function montarResumoCaixa(data) {
  const [ags, vendas, barbeiros, recepcionistas, infoMes, servicosRows, primeirosIds] = await Promise.all([
    agendamentosComItens("a.data = ? AND a.status = 'concluido'", [data]),
    all(
      `SELECT v.*,
              CASE WHEN v.vendedor_tipo = 'barbeiro' THEN (SELECT nome FROM barbeiros WHERE id = v.vendedor_id)
                   ELSE (SELECT nome FROM recepcionistas WHERE id = v.vendedor_id) END AS vendedor_nome
       FROM vendas_produtos v
       WHERE v.data = ? ORDER BY v.id`,
      data
    ),
    all('SELECT id, nome, ativo FROM barbeiros'),
    all('SELECT id, nome, ativo FROM recepcionistas'),
    comissoesBarbeirosNoMes(data.slice(0, 7)),
    all('SELECT id, nome, categoria, preco, itens, ativo FROM servicos'),
    idsPrimeiraVezClientes(),
  ]);
  const { servicosById, nomeCadastradoPorChave, cadastrados: servicosExtrasCadastrados } = indexarServicosExtras(servicosRows);
  const histExtras = await extrasHistoricoBanco(servicosById, nomeCadastradoPorChave);

  const porForma = {};
  for (const f of [...FORMAS_PAGAMENTO, 'nao_informado']) {
    porForma[f] = { servicos: 0, produtos: 0, total: 0, qtd: 0 };
  }
  const somarForma = (forma, campo, valor) => {
    const k = FORMAS_PAGAMENTO.includes(forma) ? forma : 'nao_informado';
    porForma[k][campo] += valor;
    porForma[k].total += valor;
    porForma[k].qtd += 1;
  };

  const barbMap = new Map();
  for (const b of barbeiros) {
    const faixa = infoMes.mapa.get(b.id) || { pct: COMISSAO_PADRAO.faixas[0].pct, faturamento_mes_anterior: 0, mes_referencia: infoMes.prev };
    const hEx = histExtras.porBarbeiro.get(b.id);
    barbMap.set(b.id, {
      barbeiro_id: b.id, nome: b.nome, ativo: !!b.ativo,
      comissao_percent: faixa.pct,
      qtd_servicos: 0, faturado_servicos: 0, comissao_servicos: 0,
      qtd_produtos: 0, faturado_produtos: 0, comissao_produtos: 0,
      clientes_novos: 0,
      qtd_extras: 0, faturado_extras: 0,
      qtd_extras_historico: hEx ? hEx.qtd : 0,
      gorjetas: 0,
      comissao_total: 0,
    });
  }
  const recMap = new Map();
  for (const r of recepcionistas) {
    recMap.set(r.id, {
      recepcionista_id: r.id, nome: r.nome, ativo: !!r.ativo,
      comissao_percent: COMISSAO_PADRAO.produto_pct,
      qtd_produtos: 0, faturado_produtos: 0, comissao_produtos: 0,
    });
  }

  let totalServicos = 0;
  let totalServicosBruto = 0;
  let totalDescontos = 0;
  let totalGorjetas = 0;
  let clientesNovosDia = 0;
  let totalExtrasDiaQtd = 0;
  let totalExtrasDiaValor = 0;
  const extrasDiaPorTipo = new Map();
  const agsDivididos = new Set();
  const servicosPrestados = ags.map((a) => {
    const ehNovo = primeirosIds.has(a.id);
    if (ehNovo) clientesNovosDia += 1;
    const extrasAtend = extrairExtrasDeItens(a.itens, servicosById, nomeCadastradoPorChave);
    for (const ex of extrasAtend) {
      totalExtrasDiaQtd += 1;
      totalExtrasDiaValor += ex.preco;
      let cur = extrasDiaPorTipo.get(ex.nome);
      if (!cur) { cur = { nome: ex.nome, qtd: 0, valor: 0 }; extrasDiaPorTipo.set(ex.nome, cur); }
      cur.qtd += 1;
      cur.valor += ex.preco;
    }

    totalServicos += a.total;
    totalServicosBruto += a.total_bruto;
    totalDescontos += a.desconto;
    totalGorjetas += a.gorjeta;
    const valorServEGorj = a.total + a.gorjeta;
    if (a.pagamentos && a.pagamentos.length) {
      // Na divisão, a soma das parcelas já engloba serviços + gorjeta + produtos vinculados ao atendimento
      agsDivididos.add(a.id);
      const totalAlvo = valorServEGorj + a.total_produtos;
      let restServ = valorServEGorj;
      let restProd = a.total_produtos;
      a.pagamentos.forEach((p, idx) => {
        const k = FORMAS_PAGAMENTO.includes(p.forma) ? p.forma : 'nao_informado';
        let parteServ = 0;
        let parteProd = 0;
        if (idx === a.pagamentos.length - 1 || totalAlvo <= 0) {
          parteServ = Math.max(0, Math.min(p.valor, restServ));
          parteProd = Math.max(0, p.valor - parteServ);
        } else {
          parteServ = Math.min(restServ, Math.round((p.valor * valorServEGorj) / totalAlvo));
          parteProd = Math.min(restProd, p.valor - parteServ);
          if (parteServ + parteProd < p.valor) parteServ += p.valor - (parteServ + parteProd);
        }
        restServ -= parteServ;
        restProd -= parteProd;
        porForma[k].servicos += parteServ;
        porForma[k].produtos += parteProd;
        porForma[k].total += p.valor;
        porForma[k].qtd += 1;
      });
    } else {
      somarForma(a.forma_pagamento, 'servicos', valorServEGorj);
    }
    const b = barbMap.get(a.barbeiro_id);
    if (b) {
      b.qtd_servicos += 1;
      b.faturado_servicos += a.total;
      b.comissao_servicos += a.comissao;
      b.gorjetas += a.gorjeta;
      b.comissao_total += a.comissao;
      if (ehNovo) b.clientes_novos += 1;
      if (extrasAtend.length) {
        b.qtd_extras += extrasAtend.length;
        b.faturado_extras += extrasAtend.reduce((s, e) => s + e.preco, 0);
      }
    }
    return {
      agendamento_id: a.id,
      horario: a.horario,
      cliente_nome: a.cliente_nome,
      cliente_novo: ehNovo,
      extras: extrasAtend,
      barbeiro_id: a.barbeiro_id,
      barbeiro_nome: a.barbeiro_nome,
      itens: a.itens.map((i) => ({ nome: i.nome, preco: i.preco })),
      total_bruto: a.total_bruto,
      desconto: a.desconto,
      gorjeta: a.gorjeta,
      total: a.total,
      comissao_percent: a.comissao_percent,
      comissao: a.comissao,
      forma_pagamento: a.forma_pagamento || null,
      pagamentos: a.pagamentos || null,
    };
  });

  let totalProdutos = 0;
  const produtosAdquiridos = vendas.map((v) => {
    const com = comissaoDe(v.total, v.comissao_percent);
    totalProdutos += v.total;
    if (!v.agendamento_id || !agsDivididos.has(v.agendamento_id)) {
      somarForma(v.forma_pagamento, 'produtos', v.total);
    }
    if (v.comissao_percent > 0) {
      if (v.vendedor_tipo === 'barbeiro') {
        const b = barbMap.get(v.vendedor_id);
        if (b) {
          b.qtd_produtos += v.quantidade;
          b.faturado_produtos += v.total;
          b.comissao_produtos += com;
          b.comissao_total += com;
        }
      } else {
        const r = recMap.get(v.vendedor_id);
        if (r) {
          r.qtd_produtos += v.quantidade;
          r.faturado_produtos += v.total;
          r.comissao_produtos += com;
        }
      }
    }
    return {
      id: v.id,
      agendamento_id: v.agendamento_id || null,
      produto_id: v.produto_id,
      nome: v.nome,
      quantidade: v.quantidade,
      preco_unit: v.preco_unit,
      total: v.total,
      vendedor_tipo: v.vendedor_tipo,
      vendedor_id: v.vendedor_id,
      vendedor_nome: v.vendedor_nome || '—',
      comissao_percent: v.comissao_percent,
      comissao: com,
      forma_pagamento: v.forma_pagamento,
      cliente_nome: v.cliente_nome || null,
    };
  });

  const comissoesBarbeiros = [...barbMap.values()].filter((b) => b.qtd_servicos || b.qtd_produtos);
  const comissoesRecepcionistas = [...recMap.values()].filter((r) => r.qtd_produtos);
  const totalComissoes =
    comissoesBarbeiros.reduce((s, b) => s + b.comissao_total, 0) +
    comissoesRecepcionistas.reduce((s, r) => s + r.comissao_produtos, 0);

  return {
    data,
    total_servicos_bruto: totalServicosBruto,
    total_descontos: totalDescontos,
    total_servicos: totalServicos,
    total_gorjetas: totalGorjetas,
    total_produtos: totalProdutos,
    total_dia: totalServicos + totalProdutos + totalGorjetas,
    total_comissoes: totalComissoes,
    lucro_barbearia: totalServicos + totalProdutos - totalComissoes,
    clientes_novos: clientesNovosDia,
    total_extras_qtd: totalExtrasDiaQtd,
    total_extras_valor: totalExtrasDiaValor,
    servicos_extras: [...extrasDiaPorTipo.values()].sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome)),
    servicos_extras_cadastrados: servicosExtrasCadastrados,
    por_forma: porForma,
    servicos_prestados: servicosPrestados,
    produtos_adquiridos: produtosAdquiridos,
    comissoes_barbeiros: comissoesBarbeiros,
    comissoes_recepcionistas: comissoesRecepcionistas,
  };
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
  dias_preco_alto: DIAS_PRECO_ALTO,
  comissao_faixas: COMISSAO_PADRAO.faixas,
  comissao_produto_percent: COMISSAO_PADRAO.produto_pct,
  formas_pagamento: FORMAS_PAGAMENTO,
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
  await db.batch([
    S('INSERT INTO sessoes (token) VALUES (?)', token),
    S("DELETE FROM sessoes WHERE criado_em < datetime('now','-30 days')"),
  ]);
  cacheSessoes.set(token, Date.now() + 60_000);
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
  let preco_qui_sab = null;
  if (body.preco_qui_sab !== undefined && body.preco_qui_sab !== null && body.preco_qui_sab !== '') {
    preco_qui_sab = Math.round(Number(body.preco_qui_sab));
    if (!Number.isFinite(preco_qui_sab) || preco_qui_sab < 0) throw bad('Preço de quinta a sábado inválido.');
  }
  const itens = Array.isArray(body.itens) ? JSON.stringify(body.itens.map((i) => str(i, 80)).filter(Boolean)) : null;
  const { m } = await get('SELECT COALESCE(MAX(ordem),0)+1 AS m FROM servicos');
  const r = await run(
    'INSERT INTO servicos (nome, categoria, preco, preco_qui_sab, a_partir, itens, ordem) VALUES (?,?,?,?,?,?,?)',
    nome, categoria, preco, preco_qui_sab, body.a_partir ? 1 : 0, itens, m
  );
  return servicoOut(await get('SELECT * FROM servicos WHERE id = ?', r.lastInsertRowid));
});

route('PUT', '/api/servicos/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM servicos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Serviço não encontrado.');
  const nome = str(body.nome ?? atual.nome, 80);
  const preco = body.preco === undefined ? atual.preco : Math.round(Number(body.preco));
  if (!nome || !Number.isFinite(preco) || preco < 0) throw bad('Dados inválidos.');
  let preco_qui_sab = atual.preco_qui_sab;
  if (body.preco_qui_sab !== undefined) {
    if (body.preco_qui_sab === null || body.preco_qui_sab === '') preco_qui_sab = null;
    else {
      preco_qui_sab = Math.round(Number(body.preco_qui_sab));
      if (!Number.isFinite(preco_qui_sab) || preco_qui_sab < 0) throw bad('Preço de quinta a sábado inválido.');
    }
  }
  const itens = Array.isArray(body.itens) ? JSON.stringify(body.itens.map((i) => str(i, 80)).filter(Boolean)) : atual.itens;
  await run(
    'UPDATE servicos SET nome = ?, preco = ?, preco_qui_sab = ?, a_partir = ?, itens = ? WHERE id = ?',
    nome, preco, preco_qui_sab, body.a_partir === undefined ? atual.a_partir : body.a_partir ? 1 : 0, itens, atual.id
  );
  return servicoOut(await get('SELECT * FROM servicos WHERE id = ?', atual.id));
});

route('DELETE', '/api/servicos/:id', async ({ params }) => {
  await run('UPDATE servicos SET ativo = 0 WHERE id = ?', Number(params.id)); // nunca apaga: histórico preservado
  return { ok: true };
});

// Produtos
route('GET', '/api/produtos', async () => (await all('SELECT * FROM produtos WHERE ativo = 1 ORDER BY ordem, id')).map(produtoOut));

route('POST', '/api/produtos', async ({ body }) => {
  const nome = str(body.nome, 80);
  if (!nome) throw bad('Informe o nome do produto.');
  const preco = Math.round(Number(body.preco));
  if (!Number.isFinite(preco) || preco < 0) throw bad('Preço inválido.');
  const categoria = body.categoria === 'bebida' ? 'bebida' : 'produto';
  const { m } = await get('SELECT COALESCE(MAX(ordem),0)+1 AS m FROM produtos');
  const r = await run('INSERT INTO produtos (nome, preco, categoria, ordem) VALUES (?,?,?,?)', nome, preco, categoria, m);
  return produtoOut(await get('SELECT * FROM produtos WHERE id = ?', r.lastInsertRowid));
});

route('PUT', '/api/produtos/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM produtos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Produto não encontrado.');
  const nome = str(body.nome ?? atual.nome, 80);
  const preco = body.preco === undefined ? atual.preco : Math.round(Number(body.preco));
  const categoria = body.categoria === undefined ? (atual.categoria || 'produto') : (body.categoria === 'bebida' ? 'bebida' : 'produto');
  if (!nome || !Number.isFinite(preco) || preco < 0) throw bad('Dados inválidos.');
  await run('UPDATE produtos SET nome = ?, preco = ?, categoria = ? WHERE id = ?', nome, preco, categoria, atual.id);
  return produtoOut(await get('SELECT * FROM produtos WHERE id = ?', atual.id));
});

route('DELETE', '/api/produtos/:id', async ({ params }) => {
  await run('UPDATE produtos SET ativo = 0 WHERE id = ?', Number(params.id)); // histórico preservado
  return { ok: true };
});

// Recepcionistas
route('GET', '/api/recepcionistas', async () => (await all('SELECT * FROM recepcionistas WHERE ativo = 1 ORDER BY nome')).map(recepcionistaOut));

route('POST', '/api/recepcionistas', async ({ body }) => {
  const nome = str(body.nome, 80);
  if (!nome) throw bad('Informe o nome do(a) recepcionista.');
  const r = await run('INSERT INTO recepcionistas (nome, telefone) VALUES (?,?)', nome, str(body.telefone, 30) || null);
  return recepcionistaOut(await get('SELECT * FROM recepcionistas WHERE id = ?', r.lastInsertRowid));
});

route('PUT', '/api/recepcionistas/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM recepcionistas WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Recepcionista não encontrado.');
  const nome = str(body.nome ?? atual.nome, 80);
  if (!nome) throw bad('Informe o nome.');
  await run('UPDATE recepcionistas SET nome = ?, telefone = ? WHERE id = ?', nome, str(body.telefone ?? atual.telefone ?? '', 30) || null, atual.id);
  return recepcionistaOut(await get('SELECT * FROM recepcionistas WHERE id = ?', atual.id));
});

route('DELETE', '/api/recepcionistas/:id', async ({ params }) => {
  await run('UPDATE recepcionistas SET ativo = 0 WHERE id = ?', Number(params.id)); // histórico e comissões preservados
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
route('GET', '/api/google/url', async ({ req, query }) => {
  if (!googleConfigurado()) throw bad('Google Agenda ainda não foi configurado no servidor (veja o README).');
  const b = await get('SELECT * FROM barbeiros WHERE id = ? AND ativo = 1', Number(query.get('barbeiro_id')));
  if (!b) throw bad('Barbeiro não encontrado.');
  if (!b.email_google) throw bad('Cadastre o e-mail Google do barbeiro primeiro.');
  const p = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${baseUrlDoPedido(req)}/oauth2callback`,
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
  let datas_liberadas = atual.datas_liberadas;
  if (body.datas_liberadas !== undefined) {
    if (!Array.isArray(body.datas_liberadas)) throw bad('Lista de datas liberadas inválida.');
    datas_liberadas = [...new Set(body.datas_liberadas.map((d) => str(d, 20)).filter(isDate))].sort();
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
    upsert('datas_liberadas', JSON.stringify(datas_liberadas)),
    upsert('horarios_atendimento', JSON.stringify(slots)),
  ]);
  invalidarCacheConfigAgenda();
  return lerConfigAgenda();
});

/** Libera (ou revoga a liberação avulsa de) um dia específico sem alterar o bloqueio dos demais dias. */
route('PUT', '/api/agenda/liberar-dia', async ({ body }) => {
  const data = str(body.data, 20);
  if (!isDate(data)) throw bad('Data inválida.');
  const liberar = body.liberar !== false;
  const atual = await lerConfigAgenda();
  const lib = new Set(atual.datas_liberadas);
  const fech = new Set(atual.datas_fechadas);
  if (liberar) {
    lib.add(data);
    fech.delete(data);
  } else {
    lib.delete(data);
  }
  const upsert = (k, v) => S('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor', k, v);
  await db.batch([
    upsert('datas_liberadas', JSON.stringify([...lib].sort())),
    upsert('datas_fechadas', JSON.stringify([...fech].sort())),
  ]);
  invalidarCacheConfigAgenda();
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
  invalidarCacheConfigAgenda();
  const novo = await lerConfigAgenda();
  return {
    barbeiro_id: barbeiroId,
    data,
    slots: data ? slotsDoBarbeiroNoDia(novo, barbeiroId, data) : (novo.horarios_barbeiro[bid] || novo.slots),
    config_agenda: novo,
  };
});

/** Bloqueia ou libera horários de forma geral (para todos os barbeiros: em um dia específico ou no padrão geral). */
route('PUT', '/api/agenda/horarios-geral', async ({ body }) => {
  const data = body.data ? str(body.data, 20) : null;
  if (data && !isDate(data)) throw bad('Data inválida.');
  const atual = await lerConfigAgenda();
  const upsert = (k, v) => S('INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor', k, v);

  if (data) {
    const porDia = { ...atual.horarios_por_dia };
    // remove ajustes individuais desse dia para a regra geral valer para todos os barbeiros
    for (const k of Object.keys(porDia)) {
      if (k.endsWith(`|${data}`)) delete porDia[k];
    }
    if (body.slots === null) delete porDia[data];
    else {
      if (!Array.isArray(body.slots)) throw bad('Lista de horários inválida.');
      porDia[data] = limparHorarios(body.slots);
    }
    await run(
      'INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor',
      'horarios_por_dia',
      JSON.stringify(porDia)
    );
  } else {
    const novosSlots = body.slots === null ? SLOTS : limparHorarios(body.slots);
    if (!Array.isArray(body.slots) && body.slots !== null) throw bad('Lista de horários inválida.');
    await db.batch([
      upsert('horarios_atendimento', JSON.stringify(novosSlots)),
      upsert('horarios_barbeiro', JSON.stringify({})),
    ]);
  }
  invalidarCacheConfigAgenda();
  const novo = await lerConfigAgenda();
  return { data, slots: data ? (novo.horarios_por_dia[data] ?? novo.slots) : novo.slots, config_agenda: novo };
});

route('GET', '/api/agenda', async ({ query }) => {
  const data = query.get('data');
  if (!isDate(data)) throw bad('Data inválida.');
  const ym = data.slice(0, 7);
  const [lista, cfg, infoMes] = await Promise.all([
    all('SELECT * FROM barbeiros WHERE ativo = 1 ORDER BY nome'),
    lerConfigAgenda(),
    comissoesBarbeirosNoMes(ym),
  ]);
  const ags = await agendamentosComItens("a.data = ? AND a.status <> 'cancelado'", [data], new Map([[ym, infoMes]]));
  const atende = diaAtende(cfg, data);
  const dia_liberado_avulso = cfg.datas_liberadas.includes(data);
  const slots_por_barbeiro = {};
  const personalizado_por_barbeiro = {};
  const comissao_por_barbeiro = {};
  const todosSlots = new Set(ags.map((a) => a.horario));
  for (const b of lista) {
    const bid = String(b.id);
    const s = slotsDoBarbeiroNoDia(cfg, b.id, data);
    slots_por_barbeiro[bid] = s;
    personalizado_por_barbeiro[bid] = {
      dia: Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, `${bid}|${data}`),
      padrao: Object.prototype.hasOwnProperty.call(cfg.horarios_barbeiro, bid),
    };
    comissao_por_barbeiro[bid] = (infoMes.mapa.get(b.id)?.pct) ?? COMISSAO_PADRAO.faixas[0].pct;
    for (const hr of s) todosSlots.add(hr);
  }
  return {
    data, atende, dia_liberado_avulso,
    slots: [...todosSlots].sort(),
    slots_por_barbeiro,
    personalizado_por_barbeiro,
    horarios_geral_dia: Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, data),
    comissao_por_barbeiro,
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
  let nome = str(body.cliente_nome, 100);
  let telefone = str(body.cliente_telefone, 30) || null;
  let cliente_id = null;
  if (body.cliente_id) {
    const c = await get('SELECT * FROM clientes WHERE id = ?', Number(body.cliente_id));
    if (!c) throw bad('Cliente selecionado não encontrado.');
    nome = c.nome;
    telefone = formatarTelefone(c.telefone);
    cliente_id = c.id;
  } else {
    if (!nome) throw bad('Selecione um cliente cadastrado ou cadastre um novo cliente.');
    const tel = normalizarTelefone(body.cliente_telefone);
    if (tel) cliente_id = await clientePorTelefone(tel, nome);
  }
  await validarSlot(dados);
  const [itens, bebidas] = await Promise.all([
    montarItens(body.itens, { data: dados.data, permitirVazio: true }),
    montarBebidasAgendamento(body.bebidas, { permitirProdutos: true }),
  ]);
  if (!itens.length && !bebidas.length) throw bad('Selecione ao menos um serviço, produto ou bebida.');
  const id = await gravarAgendamento({
    ...dados, nome, telefone, observacao: str(body.observacao, 300) || null,
    itens, bebidas, cliente_id, origem: 'admin',
  });
  ctx.depois = () => sincronizarGoogle(id);
  return (await agendamentosComItens('a.id = ?', [id]))[0];
});

/** Grava o atendimento com todos os serviços numa transação só (usado pelo painel e pela área do cliente). */
async function gravarAgendamento(d) {
  // O índice único (barbeiro + data + horário) é a trava final contra dois clientes no mesmo horário.
  const slot = "(SELECT id FROM agendamentos WHERE barbeiro_id = ? AND data = ? AND horario = ? AND status <> 'cancelado')";
  const bebidasJson = d.bebidas && d.bebidas.length ? JSON.stringify(d.bebidas) : null;
  let res;
  try {
    res = await db.batch([
      S(
        'INSERT INTO agendamentos (barbeiro_id, data, horario, cliente_nome, cliente_telefone, observacao, cliente_id, origem, bebidas) VALUES (?,?,?,?,?,?,?,?,?)',
        d.barbeiro_id, d.data, d.horario, d.nome, d.telefone, d.observacao, d.cliente_id, d.origem, bebidasJson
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
  const itens = body.itens !== undefined ? await montarItens(body.itens, { data: novo.data, permitirVazio: true }) : null;
  const telBruto = str(body.cliente_telefone ?? atual.cliente_telefone ?? '', 30);
  const telNorm = normalizarTelefone(telBruto);
  const cliente_id = telNorm ? await clientePorTelefone(telNorm, nome) : atual.cliente_id;

  // Desconto (em centavos) e gorjeta (em centavos)
  let totalBrutoServ = 0;
  if (itens) {
    totalBrutoServ = itens.reduce((s, i) => s + i.preco, 0);
  } else {
    const itsAtuais = await all('SELECT preco FROM agendamento_itens WHERE agendamento_id = ?', atual.id);
    totalBrutoServ = itsAtuais.reduce((s, i) => s + i.preco, 0);
  }
  let desconto = status === 'concluido'
    ? (body.desconto !== undefined ? Math.round(Number(body.desconto)) : (Number(atual.desconto) || 0))
    : (status === 'agendado' ? 0 : (Number(atual.desconto) || 0));
  if (!Number.isFinite(desconto) || desconto < 0) throw bad('Desconto inválido.');
  if (desconto > totalBrutoServ) throw bad('O desconto não pode ser maior que o valor dos serviços.');

  let gorjeta = status === 'concluido'
    ? (body.gorjeta !== undefined ? Math.round(Number(body.gorjeta)) : (Number(atual.gorjeta) || 0))
    : (status === 'agendado' ? 0 : (Number(atual.gorjeta) || 0));
  if (!Number.isFinite(gorjeta) || gorjeta < 0) throw bad('Gorjeta inválida.');

  const totalLiqServ = Math.max(0, totalBrutoServ - desconto);

  // Calcula os produtos do atendimento antes de validar a divisão de pagamento,
  // pois o valor total dividido engloba serviços líquidos + gorjeta + produtos.
  const formaFallbackProd = FORMAS_PAGAMENTO.includes(body.forma_pagamento)
    ? body.forma_pagamento
    : (Array.isArray(body.pagamentos) && body.pagamentos[0] && FORMAS_PAGAMENTO.includes(body.pagamentos[0].forma)
        ? body.pagamentos[0].forma
        : (FORMAS_PAGAMENTO.includes(atual.forma_pagamento) ? atual.forma_pagamento : 'pix'));

  let produtosVenda = null;
  let totalProdutosAtend = 0;
  if (body.produtos !== undefined) {
    if (!Array.isArray(body.produtos)) throw bad('Lista de produtos inválida.');
    if (body.produtos.length > 0 && status !== 'concluido') {
      throw bad('Produtos só podem ser adicionados ao concluir o atendimento.');
    }
    produtosVenda = status === 'concluido'
      ? await montarProdutosVenda(body.produtos, {
          data: novo.data,
          formaPadrao: formaFallbackProd,
          vendedorTipoPadrao: 'barbeiro',
          vendedorIdPadrao: novo.barbeiro_id,
          clienteNome: nome,
        })
      : [];
    totalProdutosAtend = produtosVenda.reduce((s, p) => s + p.total, 0);
  } else if (status === 'concluido') {
    const prodsAtuais = await all('SELECT total FROM vendas_produtos WHERE agendamento_id = ?', atual.id);
    totalProdutosAtend = prodsAtuais.reduce((s, p) => s + p.total, 0);
  }

  const valorEsperadoAtend = totalLiqServ + gorjeta + totalProdutosAtend;

  // Pagamento único ou dividido entre várias formas
  let formaPagamento = null;
  let pagamentosJson = null;
  if (status === 'concluido') {
    if (Array.isArray(body.pagamentos) && body.pagamentos.length > 0) {
      const listaPag = body.pagamentos.map((p) => ({
        forma: validarFormaPagamento(p?.forma, true),
        valor: Math.round(Number(p?.valor)),
      }));
      if (listaPag.some((p) => !Number.isFinite(p.valor) || p.valor <= 0)) {
        throw bad('Informe valores válidos maiores que zero na divisão de pagamento.');
      }
      const somaPag = listaPag.reduce((s, p) => s + p.valor, 0);
      if (valorEsperadoAtend > 0 && somaPag !== valorEsperadoAtend) {
        throw bad(`A soma das formas de pagamento (R$ ${(somaPag / 100).toFixed(2).replace('.', ',')}) deve ser igual ao total do atendimento com serviços e produtos (R$ ${(valorEsperadoAtend / 100).toFixed(2).replace('.', ',')}).`);
      }
      // Agrupa parcelas da mesma forma
      const agr = new Map();
      for (const p of listaPag) agr.set(p.forma, (agr.get(p.forma) || 0) + p.valor);
      const unificado = [...agr.entries()].map(([forma, valor]) => ({ forma, valor }));
      if (unificado.length === 1) {
        formaPagamento = unificado[0].forma;
        pagamentosJson = null;
      } else {
        formaPagamento = 'dividido';
        pagamentosJson = JSON.stringify(unificado);
      }
    } else if (body.pagamentos === null) {
      formaPagamento = validarFormaPagamento(body.forma_pagamento ?? atual.forma_pagamento, true);
      pagamentosJson = null;
    } else {
      const formaBruta = body.forma_pagamento !== undefined ? body.forma_pagamento : atual.forma_pagamento;
      if (formaBruta === 'dividido' && atual.pagamentos) {
        formaPagamento = 'dividido';
        pagamentosJson = atual.pagamentos;
      } else {
        formaPagamento = validarFormaPagamento(formaBruta, true);
        pagamentosJson = null;
      }
    }
  } else if (status === 'agendado') {
    formaPagamento = null;
    pagamentosJson = null;
  } else {
    formaPagamento = atual.forma_pagamento || null;
    pagamentosJson = atual.pagamentos || null;
  }

  const concluidoEm = status === 'concluido' ? (atual.concluido_em || new Date().toISOString()) : null;
  let bebidasJson = atual.bebidas || null;
  if (body.bebidas !== undefined) {
    const bebs = await montarBebidasAgendamento(body.bebidas, { permitirProdutos: true });
    bebidasJson = bebs.length ? JSON.stringify(bebs) : null;
  }

  const stmts = [
    S(
      `UPDATE agendamentos SET barbeiro_id=?, data=?, horario=?, cliente_nome=?, cliente_telefone=?, observacao=?, status=?, cliente_id=?, forma_pagamento=?, desconto=?, gorjeta=?, pagamentos=?, bebidas=?, concluido_em=?, atualizado_em=datetime('now') WHERE id=?`,
      novo.barbeiro_id, novo.data, novo.horario, nome,
      telBruto || null,
      str(body.observacao ?? atual.observacao ?? '', 300) || null,
      status, cliente_id, formaPagamento, desconto, gorjeta, pagamentosJson, bebidasJson, concluidoEm, atual.id
    ),
  ];
  if (itens) {
    stmts.push(S('DELETE FROM agendamento_itens WHERE agendamento_id = ?', atual.id));
    for (const i of itens) {
      stmts.push(S('INSERT INTO agendamento_itens (agendamento_id, servico_id, nome, preco) VALUES (?,?,?,?)', atual.id, i.servico_id, i.nome, i.preco));
    }
  }
  if (status === 'cancelado' || status === 'agendado' || produtosVenda !== null) {
    // Calcula o delta líquido de estoque (devolve vendas antigas deste atendimento e desconta as novas)
    const antigas = await all('SELECT produto_id, quantidade FROM vendas_produtos WHERE agendamento_id = ?', atual.id);
    const deltas = new Map();
    for (const a of antigas) {
      if (a.produto_id) deltas.set(a.produto_id, (deltas.get(a.produto_id) || 0) + Number(a.quantidade || 0));
    }
    stmts.push(S('DELETE FROM vendas_produtos WHERE agendamento_id = ?', atual.id));
    if (status === 'concluido' && produtosVenda !== null) {
      for (const p of produtosVenda) {
        if (p.produto_id) deltas.set(p.produto_id, (deltas.get(p.produto_id) || 0) - Number(p.quantidade || 0));
        stmts.push(S(
          `INSERT INTO vendas_produtos (data, agendamento_id, produto_id, nome, preco_unit, quantidade, total, vendedor_tipo, vendedor_id, comissao_percent, forma_pagamento, cliente_nome)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          p.data, atual.id, p.produto_id, p.nome, p.preco_unit, p.quantidade, p.total,
          p.vendedor_tipo, p.vendedor_id, p.comissao_percent, p.forma_pagamento, p.cliente_nome
        ));
      }
    }
    stmts.push(...stmtsAjusteEstoque(deltas));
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

route('PUT', '/api/agendamentos/:id/pagamento', async ({ params, body }) => {
  const atual = await get('SELECT * FROM agendamentos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Agendamento não encontrado.');
  if (atual.status !== 'concluido') throw bad('Só é possível alterar o pagamento de atendimentos concluídos.');
  const forma = validarFormaPagamento(body.forma_pagamento, true);
  await run("UPDATE agendamentos SET forma_pagamento = ?, pagamentos = NULL, atualizado_em = datetime('now') WHERE id = ?", forma, atual.id);
  return { ok: true, id: atual.id, forma_pagamento: forma };
});

route('DELETE', '/api/agendamentos/:id', async ({ params }, ctx) => {
  const atual = await get('SELECT id FROM agendamentos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Agendamento não encontrado.');
  // cancelamento lógico: o registro continua salvo (mas remove vendas vinculadas e devolve ao estoque)
  const antigas = await all('SELECT produto_id, quantidade FROM vendas_produtos WHERE agendamento_id = ?', atual.id);
  const deltas = new Map();
  for (const a of antigas) {
    if (a.produto_id) deltas.set(a.produto_id, (deltas.get(a.produto_id) || 0) + Number(a.quantidade || 0));
  }
  await db.batch([
    S("UPDATE agendamentos SET status = 'cancelado', atualizado_em = datetime('now') WHERE id = ?", atual.id),
    S('DELETE FROM vendas_produtos WHERE agendamento_id = ?', atual.id),
    ...stmtsAjusteEstoque(deltas),
  ]);
  ctx.depois = () => sincronizarGoogle(atual.id);
  return { ok: true };
});

// ───────────── Vendas de produtos (avulsas / Caixa) ─────────────
route('POST', '/api/vendas-produtos', async ({ body }) => {
  const data = isDate(body.data) ? body.data : agoraSP().data;
  const lista = Array.isArray(body.itens) ? body.itens : [body];
  const vendas = await montarProdutosVenda(lista, {
    data,
    formaPadrao: body.forma_pagamento || null,
    vendedorTipoPadrao: body.vendedor_tipo || 'barbeiro',
    vendedorIdPadrao: body.vendedor_id,
    clienteNome: body.cliente_nome || null,
  });
  if (!vendas.length) throw bad('Informe ao menos um produto.');
  const deltas = new Map();
  for (const p of vendas) {
    if (p.produto_id) deltas.set(p.produto_id, (deltas.get(p.produto_id) || 0) - Number(p.quantidade || 0));
  }
  const res = await db.batch([
    ...vendas.map((p) => S(
      `INSERT INTO vendas_produtos (data, agendamento_id, produto_id, nome, preco_unit, quantidade, total, vendedor_tipo, vendedor_id, comissao_percent, forma_pagamento, cliente_nome)
       VALUES (?,NULL,?,?,?,?,?,?,?,?,?,?)`,
      p.data, p.produto_id, p.nome, p.preco_unit, p.quantidade, p.total,
      p.vendedor_tipo, p.vendedor_id, p.comissao_percent, p.forma_pagamento, p.cliente_nome
    )),
    ...stmtsAjusteEstoque(deltas),
  ]);
  return { ok: true, ids: res.slice(0, vendas.length).map((r) => r.lastInsertRowid) };
});

route('PUT', '/api/vendas-produtos/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM vendas_produtos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Venda não encontrada.');
  const forma = validarFormaPagamento(body.forma_pagamento ?? atual.forma_pagamento, true);
  await run('UPDATE vendas_produtos SET forma_pagamento = ? WHERE id = ?', forma, atual.id);
  return { ok: true, id: atual.id, forma_pagamento: forma };
});

route('DELETE', '/api/vendas-produtos/:id', async ({ params }) => {
  const atual = await get('SELECT * FROM vendas_produtos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Venda não encontrada.');
  const stmts = [S('DELETE FROM vendas_produtos WHERE id = ?', atual.id)];
  if (atual.produto_id && atual.quantidade) {
    stmts.push(S('UPDATE produtos SET estoque = estoque + ? WHERE id = ?', Number(atual.quantidade), atual.produto_id));
  }
  await db.batch(stmts);
  return { ok: true };
});

// ───────────── Estoque (Produtos e Bebidas + extrato de vendas) ─────────────
route('GET', '/api/estoque', async () => {
  const [itens, vendidosRows, extrato] = await Promise.all([
    all('SELECT * FROM produtos WHERE ativo = 1 ORDER BY ordem, id'),
    all('SELECT produto_id, COALESCE(SUM(quantidade), 0) AS qtd FROM vendas_produtos WHERE produto_id IS NOT NULL GROUP BY produto_id'),
    all(
      `SELECT v.id, v.data, v.produto_id, v.nome, v.quantidade, v.preco_unit, v.total, v.cliente_nome, v.forma_pagamento,
              v.vendedor_tipo, v.vendedor_id, v.criado_em,
              COALESCE(p.categoria, CASE WHEN v.comissao_percent = 0 THEN 'bebida' ELSE 'produto' END) AS categoria,
              CASE WHEN v.vendedor_tipo = 'barbeiro' THEN (SELECT nome FROM barbeiros WHERE id = v.vendedor_id)
                   ELSE (SELECT nome FROM recepcionistas WHERE id = v.vendedor_id) END AS vendedor_nome
       FROM vendas_produtos v
       LEFT JOIN produtos p ON p.id = v.produto_id
       ORDER BY v.data DESC, v.id DESC LIMIT 500`
    ),
  ]);
  const vendMap = new Map(vendidosRows.map((r) => [r.produto_id, Number(r.qtd || 0)]));
  const todos = itens.map((r) => ({ ...produtoOut(r), total_vendido: vendMap.get(r.id) || 0 }));
  return {
    produtos: todos.filter((p) => p.categoria !== 'bebida'),
    bebidas: todos.filter((p) => p.categoria === 'bebida'),
    extrato,
  };
});

route('PUT', '/api/estoque/:id', async ({ params, body }) => {
  const atual = await get('SELECT * FROM produtos WHERE id = ?', Number(params.id));
  if (!atual) throw new HttpError(404, 'Item não encontrado.');
  let novoEstoque;
  if (body.delta !== undefined) {
    const d = Math.round(Number(body.delta));
    if (!Number.isFinite(d)) throw bad('Quantidade inválida.');
    novoEstoque = Number(atual.estoque || 0) + d;
  } else if (body.estoque !== undefined) {
    const v = Math.round(Number(body.estoque));
    if (!Number.isFinite(v)) throw bad('Quantidade de estoque inválida.');
    novoEstoque = v;
  } else {
    throw bad('Informe o estoque ou a quantidade a adicionar.');
  }
  await run('UPDATE produtos SET estoque = ? WHERE id = ?', novoEstoque, atual.id);
  return produtoOut(await get('SELECT * FROM produtos WHERE id = ?', atual.id));
});

// ───────────── Caixa diário e extrato ─────────────
route('GET', '/api/caixa', async ({ query }) => {
  const data = query.get('data') || agoraSP().data;
  if (!isDate(data)) throw bad('Data inválida.');
  const [caixa, resumo] = await Promise.all([
    get('SELECT * FROM caixas WHERE data = ?', data),
    montarResumoCaixa(data),
  ]);
  let relatorio_salvo = null;
  if (caixa?.relatorio) {
    try { relatorio_salvo = JSON.parse(caixa.relatorio); } catch { relatorio_salvo = null; }
  }
  return {
    data,
    caixa: caixa ? { ...caixa, relatorio: relatorio_salvo, relatorio_pdf: undefined, tem_pdf: !!(caixa.status === 'fechado' && (caixa.relatorio_pdf || caixa.relatorio)) } : null,
    resumo,
  };
});

route('POST', '/api/caixa/abrir', async ({ body }) => {
  const data = body.data || agoraSP().data;
  if (!isDate(data)) throw bad('Data inválida.');
  const existe = await get('SELECT * FROM caixas WHERE data = ?', data);
  if (existe) {
    if (existe.status === 'aberto') throw new HttpError(409, 'O caixa deste dia já está aberto.');
    throw new HttpError(409, 'O caixa deste dia já foi fechado. Use "Reabrir caixa" se precisar ajustar.');
  }
  const valorAbertura = body.valor_abertura ? Math.round(Number(body.valor_abertura)) : 0;
  if (!Number.isFinite(valorAbertura) || valorAbertura < 0) throw bad('Valor de abertura inválido.');
  const obs = str(body.observacao || '', 300) || null;
  await run(
    "INSERT INTO caixas (data, status, valor_abertura, observacao, aberto_em) VALUES (?, 'aberto', ?, ?, datetime('now'))",
    data, valorAbertura, obs
  );
  const caixa = await get('SELECT * FROM caixas WHERE data = ?', data);
  const resumo = await montarResumoCaixa(data);
  return { data, caixa: { ...caixa, relatorio: null }, resumo };
});

route('POST', '/api/caixa/fechar', async ({ body }) => {
  const data = body.data || agoraSP().data;
  if (!isDate(data)) throw bad('Data inválida.');
  const existe = await get('SELECT * FROM caixas WHERE data = ?', data);
  if (!existe) throw bad('Abra o caixa deste dia antes de fechar.');
  if (existe.status === 'fechado') throw new HttpError(409, 'O caixa deste dia já está fechado.');
  const valorContado = body.valor_contado !== undefined && body.valor_contado !== null && body.valor_contado !== ''
    ? Math.round(Number(body.valor_contado)) : null;
  if (valorContado !== null && (!Number.isFinite(valorContado) || valorContado < 0)) throw bad('Valor contado inválido.');
  const obs = body.observacao !== undefined ? (str(body.observacao, 300) || null) : existe.observacao;

  const resumo = await montarResumoCaixa(data);
  const relatorio = {
    ...resumo,
    valor_abertura: existe.valor_abertura,
    valor_contado: valorContado,
    observacao: obs,
    fechado_em: new Date().toISOString(),
  };
  const pdfBuffer = gerarPdfCaixa(relatorio);
  const pdfBase64 = pdfBuffer.toString('base64');
  await run(
    "UPDATE caixas SET status = 'fechado', valor_contado = ?, observacao = ?, relatorio = ?, relatorio_pdf = ?, fechado_em = datetime('now') WHERE id = ?",
    valorContado, obs, JSON.stringify(relatorio), pdfBase64, existe.id
  );
  const caixa = await get('SELECT * FROM caixas WHERE id = ?', existe.id);
  return { data, caixa: { ...caixa, relatorio, relatorio_pdf: undefined, tem_pdf: true }, resumo };
});

route('GET', '/api/caixa/pdf', async ({ query }) => {
  const data = query.get('data');
  if (!isDate(data)) throw bad('Data inválida.');
  const cx = await get('SELECT * FROM caixas WHERE data = ?', data);
  if (!cx || cx.status !== 'fechado') throw new HttpError(404, 'O caixa deste dia ainda não foi fechado.');
  let buf = null;
  if (cx.relatorio_pdf) {
    buf = Buffer.from(cx.relatorio_pdf, 'base64');
  } else if (cx.relatorio) {
    const rel = JSON.parse(cx.relatorio);
    buf = gerarPdfCaixa(rel);
    await run('UPDATE caixas SET relatorio_pdf = ? WHERE id = ?', buf.toString('base64'), cx.id);
  } else {
    throw new HttpError(404, 'Relatório PDF indisponível para esta data.');
  }
  return {
    __raw: true,
    contentType: 'application/pdf',
    headers: { 'Content-Disposition': `inline; filename="caixa-${data}.pdf"` },
    body: buf,
  };
});

route('POST', '/api/caixa/reabrir', async ({ body }) => {
  const data = body.data || agoraSP().data;
  if (!isDate(data)) throw bad('Data inválida.');
  const existe = await get('SELECT * FROM caixas WHERE data = ?', data);
  if (!existe) throw new HttpError(404, 'Caixa não encontrado para esta data.');
  if (existe.status === 'aberto') return { data, caixa: { ...existe, relatorio: null }, resumo: await montarResumoCaixa(data) };
  await run("UPDATE caixas SET status = 'aberto', reaberto_em = datetime('now') WHERE id = ?", existe.id);
  const caixa = await get('SELECT * FROM caixas WHERE id = ?', existe.id);
  const resumo = await montarResumoCaixa(data);
  return { data, caixa: { ...caixa, relatorio: null }, resumo };
});

route('GET', '/api/caixa/extrato', async ({ query }) => {
  const de = query.get('de');
  const ate = query.get('ate');
  const filtro = isDate(de) && isDate(ate);

  const [caixas, datasAg, datasProd] = await Promise.all([
    filtro
      ? all('SELECT * FROM caixas WHERE data BETWEEN ? AND ? ORDER BY data DESC', de, ate)
      : all('SELECT * FROM caixas ORDER BY data DESC LIMIT 120'),
    filtro
      ? all("SELECT DISTINCT data FROM agendamentos WHERE status = 'concluido' AND data BETWEEN ? AND ? ORDER BY data DESC", de, ate)
      : all("SELECT DISTINCT data FROM agendamentos WHERE status = 'concluido' ORDER BY data DESC LIMIT 120"),
    filtro
      ? all('SELECT DISTINCT data FROM vendas_produtos WHERE data BETWEEN ? AND ? ORDER BY data DESC', de, ate)
      : all('SELECT DISTINCT data FROM vendas_produtos ORDER BY data DESC LIMIT 120'),
  ]);

  const caixaPorData = new Map(caixas.map((c) => [c.data, c]));
  const todasDatas = [...new Set([...caixas.map((c) => c.data), ...datasAg.map((d) => d.data), ...datasProd.map((d) => d.data)])]
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 120);

  const dias = await Promise.all(todasDatas.map(async (d) => {
    const cx = caixaPorData.get(d);
    if (cx && cx.status === 'fechado' && cx.relatorio) {
      try {
        const rel = JSON.parse(cx.relatorio);
        return {
          data: d,
          status: 'fechado',
          tem_pdf: !!(cx.relatorio_pdf || cx.relatorio),
          aberto_em: cx.aberto_em,
          fechado_em: cx.fechado_em,
          valor_abertura: cx.valor_abertura,
          total_servicos: rel.total_servicos || 0,
          total_produtos: rel.total_produtos || 0,
          total_dia: rel.total_dia || 0,
          total_comissoes: rel.total_comissoes || 0,
          qtd_servicos: (rel.servicos_prestados || []).length,
          qtd_produtos: (rel.produtos_adquiridos || []).reduce((s, p) => s + (p.quantidade || 1), 0),
          por_forma: rel.por_forma || {},
        };
      } catch { /* fallback para cálculo ao vivo */ }
    }
    const r = await montarResumoCaixa(d);
    return {
      data: d,
      status: cx ? cx.status : 'nao_aberto',
      aberto_em: cx?.aberto_em || null,
      fechado_em: cx?.fechado_em || null,
      valor_abertura: cx?.valor_abertura || 0,
      total_servicos: r.total_servicos,
      total_produtos: r.total_produtos,
      total_dia: r.total_dia,
      total_comissoes: r.total_comissoes,
      qtd_servicos: r.servicos_prestados.length,
      qtd_produtos: r.produtos_adquiridos.reduce((s, p) => s + (p.quantidade || 1), 0),
      por_forma: r.por_forma,
    };
  }));

  return { dias };
});

// ───────────── Área do cliente (página /agendar) ─────────────
// Rotas "publica" não exigem a senha da barbearia; as do cliente exigem o login dele (x-cliente-token).

route('GET', '/api/publico/info', async () => {
  const [servicos, barbeiros, bebidas, cfg] = await Promise.all([
    all('SELECT * FROM servicos WHERE ativo = 1 ORDER BY ordem, id'),
    all('SELECT id, nome FROM barbeiros WHERE ativo = 1 ORDER BY nome'),
    all("SELECT id, nome, preco FROM produtos WHERE ativo = 1 AND categoria = 'bebida' ORDER BY ordem, id"),
    lerConfigAgenda(),
  ]);
  return {
    servicos: servicos.map(servicoOut).map(({ id, nome, categoria, preco, preco_qui_sab, a_partir, itens }) => ({
      id, nome, categoria, preco, preco_qui_sab, a_partir, itens,
    })),
    bebidas,
    barbeiros,
    slots: cfg.slots,
    dias: cfg.dias,
    dias_preco_alto: DIAS_PRECO_ALTO,
    hoje: agoraSP().data,
    agenda_aberta: cfg.agenda_aberta,
    agenda_inicio: cfg.agenda_inicio,
    data_minima: cfg.data_minima,
    datas_fechadas: cfg.datas_fechadas,
    datas_liberadas: cfg.datas_liberadas,
    dias_antecedencia: DIAS_ANTECEDENCIA,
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
  const diaLiberado = cfg.datas_liberadas.includes(data);
  const diaFechado = !diaLiberado && cfg.datas_fechadas.includes(data);
  const atende = diaAtende(cfg, data);
  const hojeSP = agoraSP().data;
  const foraDoPrazo = (diaLiberado ? data < hojeSP : data < cfg.data_minima) || data > somaDiasData(cfg.data_minima, DIAS_ANTECEDENCIA);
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
  const nasc = str(body.data_nascimento, 20);
  if (!nome) throw bad('Informe seu nome completo.');
  if (!tel) throw bad('Informe um celular válido com DDD, por exemplo (11) 91234-5678.');
  if (!isDataNascimento(nasc)) throw bad('Informe uma data de nascimento válida.');
  const existe = await get('SELECT * FROM clientes WHERE telefone = ?', tel);
  let id;
  if (existe?.data_nascimento) {
    throw new HttpError(409, 'Já existe um cadastro com esse celular. Use "Entrar" com seu celular e data de nascimento.');
  }
  if (existe) {
    // a barbearia já tinha a ficha (ou cadastro antigo sem data de nascimento): completa o cadastro
    await run('UPDATE clientes SET nome = ?, data_nascimento = ? WHERE id = ?', nome, nasc, existe.id);
    id = existe.id;
  } else {
    try {
      id = (await run('INSERT INTO clientes (nome, telefone, data_nascimento) VALUES (?, ?, ?)', nome, tel, nasc)).lastInsertRowid;
    } catch (e) {
      if (/UNIQUE/i.test(String(e.message))) {
        throw new HttpError(409, 'Já existe um cadastro com esse celular. Use "Entrar" com seu celular e data de nascimento.');
      }
      throw e;
    }
  }
  await vincularHistorico(id, tel);
  const c = await get('SELECT * FROM clientes WHERE id = ?', id);
  return { token: await abrirSessaoCliente(id), cliente: clienteOut(c) };
}, { publica: true });

route('POST', '/api/cliente/login', async ({ body }) => {
  const tel = normalizarTelefone(body.telefone);
  const nasc = str(body.data_nascimento, 20);
  if (!tel) throw bad('Informe um celular válido com DDD.');
  if (!isDataNascimento(nasc)) throw bad('Informe sua data de nascimento.');
  const c = await get('SELECT * FROM clientes WHERE telefone = ?', tel);
  if (!c) {
    await espera(400);
    throw new HttpError(401, 'Não encontramos um cadastro com esse celular. Clique em "Criar cadastro".');
  }
  if (!c.data_nascimento) {
    await espera(400);
    throw new HttpError(401, 'Complete seu cadastro informando seu nome e data de nascimento em "Criar cadastro".');
  }
  if (c.data_nascimento !== nasc) {
    await espera(500);
    throw new HttpError(401, 'Celular ou data de nascimento não conferem.');
  }
  return { token: await abrirSessaoCliente(c.id), cliente: clienteOut(c) };
}, { publica: true });

route('POST', '/api/cliente/sair', async ({ req }) => {
  const token = req.headers['x-cliente-token'];
  if (token) await run('DELETE FROM sessoes_clientes WHERE token = ?', String(token));
  return { ok: true };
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
  const diaLiberado = cfg.datas_liberadas.includes(data);
  if (diaLiberado ? data < agoraSP().data : data < cfg.data_minima) {
    throw bad(
      !diaLiberado && cfg.agenda_inicio && cfg.agenda_inicio > agoraSP().data
        ? `Os agendamentos online estão liberados a partir de ${cfg.agenda_inicio.split('-').reverse().join('/')}.`
        : 'Essa data já passou. Escolha outra.'
    );
  }
  if (!diaAtende(cfg, data)) {
    throw bad(cfg.datas_fechadas.includes(data) ? 'A barbearia não abrirá nesta data. Escolha outro dia.' : 'A barbearia não atende neste dia da semana.');
  }
  if (!isHora(horario)) throw bad('Escolha um horário válido.');
  if (horarioPassou(data, horario)) throw bad('Esse horário já passou. Escolha outro.');
  if (data > somaDiasData(cfg.data_minima, DIAS_ANTECEDENCIA)) throw bad(`Dá para agendar com até ${DIAS_ANTECEDENCIA} dias de antecedência.`);

  // quantos serviços quiser (sem limite); repetidos contam uma vez só — preço conforme o dia da semana
  const ids = [...new Set((Array.isArray(body.servicos) ? body.servicos : []).map(Number).filter(Number.isInteger))];
  const [itens, bebidas] = await Promise.all([
    montarItens(ids.map((servico_id) => ({ servico_id })), { precoLivre: false, apenasAtivos: true, data }),
    montarBebidasAgendamento(body.bebidas),
  ]);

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
    itens, bebidas, cliente_id: c.id, origem: 'cliente',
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

route('POST', '/api/clientes', async ({ body }) => {
  const nome = str(body.nome, 100);
  const tel = normalizarTelefone(body.telefone);
  const nasc = str(body.data_nascimento, 20);
  if (!nome) throw bad('Informe o nome do cliente.');
  if (!tel) throw bad('Celular inválido. Use DDD + número.');
  if (!isDataNascimento(nasc)) throw bad('Informe uma data de nascimento válida.');
  let id;
  try {
    id = (await run('INSERT INTO clientes (nome, telefone, data_nascimento) VALUES (?, ?, ?)', nome, tel, nasc)).lastInsertRowid;
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'Já existe um cliente cadastrado com esse celular.');
    throw e;
  }
  await vincularHistorico(id, tel);
  return clienteOut(await get('SELECT * FROM clientes WHERE id = ?', id));
});

route('PUT', '/api/clientes/:id', async ({ params, body }) => {
  const c = await get('SELECT * FROM clientes WHERE id = ?', Number(params.id));
  if (!c) throw new HttpError(404, 'Cliente não encontrado.');
  const nome = str(body.nome ?? c.nome, 100);
  const tel = body.telefone === undefined ? c.telefone : normalizarTelefone(body.telefone);
  let nasc = c.data_nascimento || null;
  if (body.data_nascimento !== undefined) {
    const v = str(body.data_nascimento, 20);
    if (v && !isDataNascimento(v)) throw bad('Data de nascimento inválida.');
    nasc = v || null;
  }
  if (!nome) throw bad('Informe o nome.');
  if (!tel) throw bad('Celular inválido. Use DDD + número.');
  try {
    await run('UPDATE clientes SET nome = ?, telefone = ?, data_nascimento = ? WHERE id = ?', nome, tel, nasc, c.id);
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'Já existe outro cliente com esse celular.');
    throw e;
  }
  return clienteOut(await get('SELECT * FROM clientes WHERE id = ?', c.id));
});

route('DELETE', '/api/clientes/:id', async ({ params }) => {
  const id = Number(params.id);
  const c = await get('SELECT * FROM clientes WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Cliente não encontrado.');
  await db.batch([
    S('UPDATE agendamentos SET cliente_id = NULL WHERE cliente_id = ?', id),
    S('DELETE FROM sessoes_clientes WHERE cliente_id = ?', id),
    S('DELETE FROM codigos_recuperacao WHERE cliente_id = ?', id),
    S('DELETE FROM clientes WHERE id = ?', id),
  ]);
  return { ok: true, id };
});

// Relatório de comissões (escalonado por faturamento do mês anterior + 20% produtos para barbeiros e recepcionistas)
route('GET', '/api/relatorio', async ({ query }) => {
  const de = query.get('de'), ate = query.get('ate');
  if (!isDate(de) || !isDate(ate)) throw bad('Período inválido.');
  const mesRef = ate.slice(0, 7);
  const [ags, vendas, todosBarbeiros, todosRecep, infoMes, fatMesAtualRows, pagamentosComissoes, servicosRows, primeirosIds] = await Promise.all([
    agendamentosComItens("a.data BETWEEN ? AND ? AND a.status <> 'cancelado'", [de, ate]),
    all(
      `SELECT v.*,
              CASE WHEN v.vendedor_tipo = 'barbeiro' THEN (SELECT nome FROM barbeiros WHERE id = v.vendedor_id)
                   ELSE (SELECT nome FROM recepcionistas WHERE id = v.vendedor_id) END AS vendedor_nome
       FROM vendas_produtos v
       WHERE v.data BETWEEN ? AND ? ORDER BY v.data, v.id`,
      de, ate
    ),
    all('SELECT * FROM barbeiros'),
    all('SELECT * FROM recepcionistas'),
    comissoesBarbeirosNoMes(mesRef),
    all(
      `SELECT a.barbeiro_id, COALESCE(SUM(i.preco), 0) AS faturado
       FROM agendamentos a
       JOIN agendamento_itens i ON i.agendamento_id = a.id
       WHERE a.status = 'concluido' AND a.data >= ? AND a.data <= ?
       GROUP BY a.barbeiro_id`,
      `${mesRef}-01`, `${mesRef}-31`
    ),
    all('SELECT * FROM pagamentos_comissoes ORDER BY pago_em DESC, id DESC LIMIT 100'),
    all('SELECT id, nome, categoria, preco, itens, ativo FROM servicos'),
    idsPrimeiraVezClientes(),
  ]);
  const { servicosById, nomeCadastradoPorChave, cadastrados: servicosExtrasCadastrados } = indexarServicosExtras(servicosRows);
  const histExtras = await extrasHistoricoBanco(servicosById, nomeCadastradoPorChave);

  const fatMesAtual = new Map(fatMesAtualRows.map((r) => [r.barbeiro_id, Number(r.faturado || 0)]));
  const porBarbeiro = new Map();
  const extrasPeriodoPorBarb = new Map();
  for (const b of todosBarbeiros) {
    const faixa = infoMes.mapa.get(b.id) || { pct: COMISSAO_PADRAO.faixas[0].pct, faturamento_mes_anterior: 0, mes_referencia: infoMes.prev };
    const fatAtual = fatMesAtual.get(b.id) || 0;
    const hEx = histExtras.porBarbeiro.get(b.id);
    extrasPeriodoPorBarb.set(b.id, new Map());
    porBarbeiro.set(b.id, {
      id: b.id, barbeiro_id: b.id, nome: b.nome, ativo: !!b.ativo,
      comissao_percent: faixa.pct,
      faturamento_mes_anterior: faixa.faturamento_mes_anterior,
      faturamento_mes_atual: fatAtual,
      proxima_faixa_percent: faixaComissao(fatAtual),
      concluidos: 0, faturado_servicos: 0, comissao_servicos: 0,
      qtd_produtos: 0, faturado_produtos: 0, comissao_produtos: 0,
      clientes_novos: 0,
      qtd_extras: 0, faturado_extras: 0, extras_por_tipo: [],
      qtd_extras_historico: hEx ? hEx.qtd : 0,
      faturado_extras_historico: hEx ? hEx.valor : 0,
      extras_historico_por_tipo: hEx ? [...hEx.por_tipo.values()].sort((x, y) => y.qtd - x.qtd || x.nome.localeCompare(y.nome)) : [],
      faturado: 0, comissao: 0, comissao_paga: 0, ticket_medio: 0,
      agendados: 0, previsto: 0, comissao_prevista: 0,
    });
  }
  const porRecep = new Map();
  for (const r of todosRecep) {
    porRecep.set(r.id, {
      id: r.id, recepcionista_id: r.id, nome: r.nome, ativo: !!r.ativo,
      comissao_percent: COMISSAO_PADRAO.produto_pct,
      qtd_produtos: 0, faturado_produtos: 0, comissao_produtos: 0, comissao_paga: 0,
    });
  }

  const extrasPeriodoGeral = new Map();
  for (const a of ags) {
    const r = porBarbeiro.get(a.barbeiro_id);
    const extrasAtend = extrairExtrasDeItens(a.itens, servicosById, nomeCadastradoPorChave);
    a.extras = extrasAtend;
    a.cliente_novo = a.status === 'concluido' && primeirosIds.has(a.id);
    if (!r) continue;
    if (a.status === 'concluido') {
      r.concluidos++;
      r.faturado_servicos += a.total;
      r.faturado += a.total;
      if (a.cliente_novo) r.clientes_novos += 1;
      if (extrasAtend.length) {
        const bExMap = extrasPeriodoPorBarb.get(a.barbeiro_id);
        for (const ex of extrasAtend) {
          r.qtd_extras += 1;
          r.faturado_extras += ex.preco;
          let curB = bExMap.get(ex.nome);
          if (!curB) { curB = { nome: ex.nome, qtd: 0, valor: 0 }; bExMap.set(ex.nome, curB); }
          curB.qtd += 1; curB.valor += ex.preco;
          let curG = extrasPeriodoGeral.get(ex.nome);
          if (!curG) { curG = { nome: ex.nome, qtd: 0, valor: 0 }; extrasPeriodoGeral.set(ex.nome, curG); }
          curG.qtd += 1; curG.valor += ex.preco;
        }
      }
      if (a.comissao_paga_em) {
        r.comissao_paga += a.comissao;
      } else {
        r.comissao_servicos += a.comissao;
        r.comissao += a.comissao;
      }
    } else {
      r.agendados++;
      r.previsto += a.total;
      r.comissao_prevista += a.comissao;
    }
  }

  const vendasOut = vendas.map((v) => {
    const com = comissaoDe(v.total, v.comissao_percent);
    if (v.comissao_percent > 0) {
      if (v.vendedor_tipo === 'barbeiro') {
        const r = porBarbeiro.get(v.vendedor_id);
        if (r) {
          r.qtd_produtos += v.quantidade;
          r.faturado_produtos += v.total;
          r.faturado += v.total;
          if (v.comissao_paga_em) {
            r.comissao_paga += com;
          } else {
            r.comissao_produtos += com;
            r.comissao += com;
          }
        }
      } else {
        const r = porRecep.get(v.vendedor_id);
        if (r) {
          r.qtd_produtos += v.quantidade;
          r.faturado_produtos += v.total;
          if (v.comissao_paga_em) {
            r.comissao_paga += com;
          } else {
            r.comissao_produtos += com;
          }
        }
      }
    }
    return { ...v, comissao: com };
  });

  for (const r of porBarbeiro.values()) {
    r.ticket_medio = r.concluidos > 0 ? Math.round(r.faturado / r.concluidos) : 0;
    const bExMap = extrasPeriodoPorBarb.get(r.id);
    r.extras_por_tipo = bExMap ? [...bExMap.values()].sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome)) : [];
  }

  const listaBarbeiros = [...porBarbeiro.values()].filter((r) => r.ativo || r.concluidos || r.agendados || r.qtd_produtos || r.qtd_extras_historico);
  const listaRecep = [...porRecep.values()].filter((r) => r.ativo || r.qtd_produtos);
  const somaB = (k) => listaBarbeiros.reduce((s, r) => s + r[k], 0);
  const somaR = (k) => listaRecep.reduce((s, r) => s + r[k], 0);

  const comissaoBarbeiros = somaB('comissao');
  const comissaoRecep = somaR('comissao_produtos');
  const comissaoPagaTotal = somaB('comissao_paga') + somaR('comissao_paga');
  return {
    de, ate,
    mes_referencia: mesRef,
    mes_anterior: infoMes.prev,
    faixas: COMISSAO_PADRAO.faixas,
    comissao_produto_percent: COMISSAO_PADRAO.produto_pct,
    barbeiros: listaBarbeiros,
    recepcionistas: listaRecep,
    servicos_extras_cadastrados: servicosExtrasCadastrados,
    servicos_extras_periodo: [...extrasPeriodoGeral.values()].sort((a, b) => b.qtd - a.qtd || a.nome.localeCompare(b.nome)),
    servicos_extras_historico: histExtras.geral,
    totais: {
      concluidos: somaB('concluidos'),
      faturado_servicos: somaB('faturado_servicos'),
      comissao_servicos: somaB('comissao_servicos'),
      qtd_produtos: somaB('qtd_produtos') + somaR('qtd_produtos'),
      faturado_produtos: somaB('faturado_produtos') + somaR('faturado_produtos'),
      comissao_produtos: somaB('comissao_produtos') + comissaoRecep,
      faturado: somaB('faturado') + somaR('faturado_produtos'),
      clientes_novos: somaB('clientes_novos'),
      qtd_extras: somaB('qtd_extras'),
      faturado_extras: somaB('faturado_extras'),
      qtd_extras_historico: histExtras.geral.qtd,
      comissao_barbeiros: comissaoBarbeiros,
      comissao_recepcionistas: comissaoRecep,
      comissao: comissaoBarbeiros + comissaoRecep,
      comissao_paga: comissaoPagaTotal,
      agendados: somaB('agendados'),
      previsto: somaB('previsto'),
      comissao_prevista: somaB('comissao_prevista'),
    },
    atendimentos: ags,
    vendas_produtos: vendasOut,
    pagamentos_comissoes: pagamentosComissoes,
  };
});

/** Registra o pagamento de comissões (zera o saldo pendente do membro ou de toda a equipe no período). */
route('POST', '/api/comissoes/pagar', async ({ body }) => {
  const de = str(body.de, 20), ate = str(body.ate, 20);
  if (!isDate(de) || !isDate(ate)) throw bad('Período inválido.');
  const tipo = ['barbeiro', 'recepcionista', 'todos'].includes(body.membro_tipo) ? body.membro_tipo : 'todos';
  const membroId = tipo === 'todos' ? null : Number(body.membro_id);
  if (tipo !== 'todos' && !Number.isInteger(membroId)) throw bad('Membro da equipe inválido.');
  const obs = str(body.observacao || '', 250) || null;

  let membroNome = 'Toda a equipe';
  if (tipo === 'barbeiro') {
    const b = await get('SELECT nome FROM barbeiros WHERE id = ?', membroId);
    if (!b) throw new HttpError(404, 'Barbeiro não encontrado.');
    membroNome = b.nome;
  } else if (tipo === 'recepcionista') {
    const r = await get('SELECT nome FROM recepcionistas WHERE id = ?', membroId);
    if (!r) throw new HttpError(404, 'Recepcionista não encontrado.');
    membroNome = r.nome;
  }

  // Calcula exatamente o valor pendente (comissao_paga_em IS NULL) no período
  let agsPendentes = [];
  if (tipo === 'todos') {
    agsPendentes = await agendamentosComItens("a.data BETWEEN ? AND ? AND a.status = 'concluido' AND a.comissao_paga_em IS NULL", [de, ate]);
  } else if (tipo === 'barbeiro') {
    agsPendentes = await agendamentosComItens("a.data BETWEEN ? AND ? AND a.status = 'concluido' AND a.comissao_paga_em IS NULL AND a.barbeiro_id = ?", [de, ate, membroId]);
  }

  let vendasPendentes = [];
  if (tipo === 'todos') {
    vendasPendentes = await all('SELECT * FROM vendas_produtos WHERE data BETWEEN ? AND ? AND comissao_percent > 0 AND comissao_paga_em IS NULL', de, ate);
  } else {
    vendasPendentes = await all(
      'SELECT * FROM vendas_produtos WHERE data BETWEEN ? AND ? AND comissao_percent > 0 AND comissao_paga_em IS NULL AND vendedor_tipo = ? AND vendedor_id = ?',
      de, ate, tipo, membroId
    );
  }

  const totalServCom = agsPendentes.reduce((s, a) => s + a.comissao, 0);
  const totalProdCom = vendasPendentes.reduce((s, v) => s + comissaoDe(v.total, v.comissao_percent), 0);
  const valorTotal = totalServCom + totalProdCom;
  if (valorTotal <= 0) throw bad('Não há comissões pendentes para pagar neste período.');

  const agoraIso = new Date().toISOString();
  const ins = await run(
    'INSERT INTO pagamentos_comissoes (membro_tipo, membro_id, membro_nome, periodo_de, periodo_ate, valor, observacao, pago_em) VALUES (?,?,?,?,?,?,?,?)',
    tipo, membroId, membroNome, de, ate, valorTotal, obs, agoraIso
  );
  const pagId = ins.lastInsertRowid;

  const stmts = [];
  if (agsPendentes.length) {
    const ids = agsPendentes.map((a) => a.id);
    stmts.push(S(`UPDATE agendamentos SET comissao_paga_em = ?, pagamento_comissao_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, agoraIso, pagId, ...ids));
  }
  if (vendasPendentes.length) {
    const ids = vendasPendentes.map((v) => v.id);
    stmts.push(S(`UPDATE vendas_produtos SET comissao_paga_em = ?, pagamento_comissao_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, agoraIso, pagId, ...ids));
  }
  if (stmts.length) await db.batch(stmts);

  return { ok: true, id: pagId, membro_nome: membroNome, valor: valorTotal, pago_em: agoraIso };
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

async function callbackGoogle(req, url, res) {
  const volta = (q, motivo) => {
    const qs = motivo ? `?google=${q}&motivo=${encodeURIComponent(motivo)}` : `?google=${q}`;
    res.writeHead(302, { Location: `/${qs}` });
    res.end();
  };
  try {
    await iniciarBanco();
    const erroGoogle = url.searchParams.get('error');
    if (erroGoogle) return volta('erro', erroGoogle);
    const code = url.searchParams.get('code');
    const id = Number(url.searchParams.get('state'));
    if (!code || !id) return volta('erro', 'codigo_ausente');
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: `${baseUrlDoPedido(req)}/oauth2callback`, grant_type: 'authorization_code',
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('Google OAuth token erro:', r.status, j);
      return volta('erro', j.error || `http_${r.status}`);
    }
    if (!j.refresh_token) {
      console.error('Google OAuth sem refresh_token:', Object.keys(j));
      return volta('erro', 'sem_refresh_token');
    }
    await run("UPDATE barbeiros SET google_refresh_token = ?, google_conectado_em = datetime('now') WHERE id = ?", j.refresh_token, id);
    // envia ao Google os agendamentos futuros que já existiam (aguarda, pois na Vercel nada roda depois da resposta)
    const futuros = await all("SELECT id FROM agendamentos WHERE barbeiro_id = ? AND status = 'agendado' AND data >= date('now','-1 day') LIMIT 40", id);
    await Promise.race([(async () => { for (const f of futuros) await sincronizarGoogle(f.id); })(), espera(15000)]);
    volta('ok');
  } catch (e) {
    console.error('Google OAuth exceção:', e);
    volta('erro', 'excecao');
  }
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/oauth2callback') return await callbackGoogle(req, url, res);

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
      // Sincronização com o Google Agenda roda sem travar a resposta sempre que o ambiente suportar waitUntil (Vercel) ou localmente.
      if (ctx.depois && googleConfigurado()) {
        const tarefa = Promise.resolve().then(ctx.depois).catch(() => { /* o agendamento já está salvo */ });
        const ctxVercel = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
        if (ctxVercel && typeof ctxVercel.waitUntil === 'function') {
          ctxVercel.waitUntil(tarefa);
        } else if (NA_VERCEL) {
          await Promise.race([tarefa, espera(3000)]);
        }
      }
      if (out && out.__raw) {
        res.writeHead(200, { 'Content-Type': out.contentType, 'Cache-Control': 'no-store', ...(out.headers || {}) });
        return res.end(out.body);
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
