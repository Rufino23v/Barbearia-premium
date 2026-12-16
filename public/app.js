'use strict';
/* Barbearia Premium — front-end (JavaScript puro). Todos os dados vivem no servidor. */

const app = document.getElementById('app');
const state = {
  config: null, aba: 'agenda', data: hoje(), diaVisto: hoje(),
  caixaData: hoje(), caixaModo: 'dia',
  servicos: [], produtos: [], barbeiros: [], recepcionistas: [],
  clientes: [], clientesCarregados: false,
};

const FORMAS_PAG = [
  ['debito', 'Débito'],
  ['credito', 'Crédito'],
  ['pix', 'Pix'],
  ['dinheiro', 'Dinheiro'],
  ['link_pagamento', 'Link de pagamento'],
];
const NOME_FORMA = { ...Object.fromEntries(FORMAS_PAG), dividido: 'Dividido' };
const nomeForma = (f) => NOME_FORMA[f] || 'Não informado';
function textoPagamentos(s) {
  if (s && Array.isArray(s.pagamentos) && s.pagamentos.length) {
    return s.pagamentos.map((p) => `${nomeForma(p.forma)} ${brl(p.valor)}`).join(' + ');
  }
  return nomeForma(s?.forma_pagamento);
}
function precoNaData(s, dataStr) {
  const diasAlto = (state.config && state.config.dias_preco_alto) || [4, 5, 6];
  if (s.preco_qui_sab != null && dataStr && diasAlto.includes(diaSemana(dataStr))) return s.preco_qui_sab;
  return s.preco;
}
function mascaraTelefone(v) {
  const d = String(v || '').replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}
function mesExtenso(ym) {
  if (!ym) return '';
  const [a, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, 1)).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// ───────── utilidades ─────────
function h(tag, attrs, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat()) if (f != null && f !== false) el.append(f.nodeType ? f : document.createTextNode(f));
  return el;
}
const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const reais = (c) => (c / 100).toFixed(2).replace('.', ',');
function lerReais(s) {
  const n = Number(String(s).replace(/\./g, '').replace(',', '.').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}
/**
 * Data de hoje (AAAA-MM-DD) pelo relógio e fuso do aparelho que está acessando o site.
 * Atenção: precisa ser "function" (e não const) porque é usada logo no início do arquivo, em `state`.
 */
function hoje() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function inicioDoMes(d) {
  return d.slice(0, 8) + '01';
}
function somaDias(d, n) {
  const t = new Date(d + 'T12:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const diaSemana = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
const atende = (d) => state.config.dias.includes(diaSemana(d));
function proximoDiaUtil(d, passo) {
  let x = somaDias(d, passo);
  for (let i = 0; i < 7 && !atende(x); i++) x = somaDias(x, passo);
  return x;
}
const extenso = (d) =>
  new Date(d + 'T12:00:00Z').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const dataCurta = (d) => d.split('-').reverse().join('/');

function aviso(msg, erro = false) {
  const el = document.getElementById('aviso');
  el.textContent = msg;
  el.className = 'aviso' + (erro ? ' erro' : '');
  el.hidden = false;
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => (el.hidden = true), erro ? 6000 : 3000);
}

async function api(metodo, url, corpo) {
  const r = await fetch(url, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', 'x-token': localStorage.getItem('token') || '' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/api/login') { telaLogin(); throw new Error('Faça login.'); }
  if (!r.ok) throw new Error(j.erro || 'Algo deu errado. Tente de novo.');
  return j;
}

// ───────── modal ─────────
const modal = document.getElementById('modal');
function abrirModal(conteudo) {
  const corpo = document.getElementById('modal-corpo');
  corpo.replaceChildren(conteudo);
  modal.hidden = false;
  const primeiro = corpo.querySelector('input:not([type=checkbox]), select, textarea');
  if (primeiro) primeiro.focus();
}
function fecharModal() { modal.hidden = true; }
modal.addEventListener('click', (e) => { if (e.target.hasAttribute('data-fechar')) fecharModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) fecharModal(); });

// ───────── navegação ─────────
document.getElementById('abas').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-aba]');
  if (b) irPara(b.dataset.aba);
});
function irPara(aba) {
  state.aba = aba;
  document.querySelectorAll('#abas button').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === aba));
  render();
}
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  app.classList.add('carregando');
  try {
    if (state.aba === 'agenda') await telaAgenda();
    else if (state.aba === 'caixa') await telaCaixa();
    else if (state.aba === 'servicos') await telaServicos();
    else if (state.aba === 'estoque') await telaEstoque();
    else if (state.aba === 'barbeiros') await telaBarbeiros();
    else if (state.aba === 'clientes') await telaClientes();
    else await telaComissoes();
  } catch (e) {
    if (seq === renderSeq && e.message !== 'Faça login.') app.replaceChildren(h('div', { class: 'vazio' }, e.message));
  } finally {
    if (seq === renderSeq) app.classList.remove('carregando');
  }
}

// ───────── login ─────────
function telaLogin() {
  const campo = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const msg = h('p', { class: 'erro-form' });
  app.replaceChildren(
    h('form', {
      class: 'login',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const { token } = await api('POST', '/api/login', { senha: campo.value });
          localStorage.setItem('token', token);
          render();
        } catch (err) { msg.textContent = err.message; }
      },
    },
      h('img', { src: '/logo.png', alt: 'Barbearia Premium' }),
      h('label', { class: 'campo' }, 'Senha de acesso', campo),
      msg,
      h('button', { class: 'btn', type: 'submit' }, 'Entrar')
    )
  );
  campo.focus();
}

// ───────── agenda ─────────
async function telaAgenda() {
  const [ag, servs, prods] = await Promise.all([
    api('GET', `/api/agenda?data=${state.data}`),
    state.servicos.length ? Promise.resolve(null) : api('GET', '/api/servicos'),
    state.produtos.length ? Promise.resolve(null) : api('GET', '/api/produtos'),
  ]);
  state.barbeiros = ag.barbeiros;
  if (ag.config_agenda) state.config.dias = ag.config_agenda.dias;
  if (servs) state.servicos = servs;
  if (prods) state.produtos = prods;
  // Pré-carrega a lista de clientes em segundo plano para abrir o modal de agendamento na hora
  if (!state.clientesCarregados) {
    state.clientesCarregados = true;
    api('GET', '/api/clientes').then((r) => { state.clientes = r; }).catch(() => { state.clientesCarregados = false; });
  }

  const cfg = ag.config_agenda;
  const seloAgenda = cfg
    ? cfg.agenda_aberta
      ? h('span', { class: 'selo ok' }, cfg.agenda_inicio && cfg.agenda_inicio > hoje() ? `Online: abre em ${dataCurta(cfg.agenda_inicio)}` : 'Agenda online aberta')
      : h('span', { class: 'selo fechado' }, 'Agenda online fechada')
    : null;

  const inputData = h('input', {
    type: 'date', class: 'entrada', value: state.data, 'aria-label': 'Escolher data',
    onchange: (e) => { if (e.target.value) { state.data = e.target.value; render(); } },
  });
  const topo = h('div', { class: 'cabeca' },
    h('div', {},
      h('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' },
        h('h1', {}, 'Agenda'),
        seloAgenda,
        ag.dia_liberado_avulso ? h('span', { class: 'selo ok' }, 'Dia liberado avulso') : null),
      h('p', { class: 'dia-extenso' }, extenso(state.data))
    ),
    h('div', { class: 'nav-dia' },
      h('button', { class: 'btn sec', 'aria-label': 'Dia anterior', onclick: () => { state.data = proximoDiaUtil(state.data, -1); render(); } }, '‹'),
      inputData,
      h('button', { class: 'btn sec', 'aria-label': 'Próximo dia', onclick: () => { state.data = proximoDiaUtil(state.data, 1); render(); } }, '›'),
      h('button', { class: 'btn sec', onclick: () => { state.data = hoje(); render(); } }, 'Hoje'),
      ag.dia_liberado_avulso
        ? h('button', { class: 'btn perigo', onclick: async () => {
            try { await api('PUT', '/api/agenda/liberar-dia', { data: state.data, liberar: false }); aviso(`Dia ${dataCurta(state.data)} voltou ao bloqueio padrão.`); render(); }
            catch (e) { aviso(e.message, true); }
          } }, 'Bloquear este dia')
        : null,
      ag.atende && cfg ? h('button', { class: 'btn sec', onclick: () => modalHorariosGeral(ag) }, 'Bloquear / liberar horários') : null,
      cfg ? h('button', { class: 'btn sec', onclick: () => modalConfigAgenda(cfg) }, 'Configurar agenda') : null
    )
  );

  if (!ag.atende) {
    app.replaceChildren(topo, h('div', { class: 'vazio' },
      'A barbearia não atende neste dia. Você pode liberar somente este dia sem alterar o bloqueio dos demais dias.',
      h('div', { style: 'margin-top:14px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap' },
        h('button', {
          class: 'btn',
          onclick: async () => {
            try {
              await api('PUT', '/api/agenda/liberar-dia', { data: state.data, liberar: true });
              aviso(`Horários de ${dataCurta(state.data)} liberados sem alterar os demais dias.`);
              render();
            } catch (e) { aviso(e.message, true); }
          },
        }, `Liberar horários de ${dataCurta(state.data)}`))));
    return;
  }
  if (!ag.barbeiros.length) {
    app.replaceChildren(topo, h('div', { class: 'vazio' },
      'Nenhum barbeiro cadastrado ainda. ',
      h('button', { class: 'btn', onclick: () => irPara('barbeiros') }, 'Cadastrar barbeiro')));
    return;
  }
  if (!ag.slots.length) {
    app.replaceChildren(topo, h('div', { class: 'vazio' },
      'Nenhum horário liberado para este dia. ',
      h('div', { style: 'margin-top:12px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap' },
        cfg ? h('button', { class: 'btn mini', onclick: () => modalHorariosGeral(ag) }, 'Bloquear / liberar horários') : null,
        ag.barbeiros.map((b) => h('button', { class: 'btn sec mini', onclick: () => modalHorariosBarbeiro(ag, b) }, `Horários de ${b.nome}`)))));
    return;
  }

  const ativosPorB = new Map(ag.barbeiros.map((b) => [b.id, new Set((ag.slots_por_barbeiro && ag.slots_por_barbeiro[String(b.id)]) || ag.slots)]));
  const persPorB = ag.personalizado_por_barbeiro || {};
  const grade = h('div', { class: 'grade', style: `grid-template-columns: 76px repeat(${ag.barbeiros.length}, minmax(190px, 1fr))` });
  grade.append(h('div', { class: 'g-cab' }));
  for (const b of ag.barbeiros) {
    const pers = persPorB[String(b.id)];
    grade.append(h('div', { class: 'g-cab', style: 'justify-content:space-between' },
      h('span', { style: 'display:flex;align-items:center;gap:8px;min-width:0' },
        h('span', { class: 'ponto' + (b.google_conectado ? ' on' : ''), title: b.google_conectado ? 'Google Agenda conectado' : 'Google Agenda não conectado' }),
        h('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, b.nome)),
      h('button', {
        class: 'btn sec mini', type: 'button',
        title: `Adicionar ou remover horários de ${b.nome}`,
        onclick: () => modalHorariosBarbeiro(ag, b),
      }, pers?.dia ? 'Horários*' : 'Horários')
    ));
  }
  for (const slot of ag.slots) {
    grade.append(h('div', { class: 'g-hora' }, slot));
    for (const b of ag.barbeiros) {
      const ativo = ativosPorB.get(b.id).has(slot);
      const a = ag.agendamentos.find((x) => x.barbeiro_id === b.id && x.horario === slot);
      grade.append(h('div', {},
        a
          ? h('button', { class: 'card-ag' + (a.status === 'concluido' ? ' concluido' : ''), onclick: () => modalAgendamento(ag, a) },
              h('b', {}, a.cliente_nome),
              h('small', {}, (() => {
                const servTxt = a.itens.map((i) => i.nome).join(', ');
                if (a.status === 'concluido') {
                  if (servTxt) return servTxt + (a.produtos && a.produtos.length ? ` + ${a.produtos.length} prod.` : '');
                  return (a.produtos || []).map((p) => `${p.quantidade}× ${p.nome}`).join(', ') || 'Atendimento';
                }
                const bebs = a.bebidas_agendadas || [];
                if (servTxt) return servTxt + (bebs.length ? ` + ${bebs.reduce((s, b) => s + b.quantidade, 0)} prod./beb.` : '');
                return bebs.map((b) => `${b.quantidade}× ${b.nome}`).join(', ') || 'Produtos/Bebidas';
              })()),
              a.origem === 'cliente' ? h('small', { class: 'tag-online' }, 'Agendado pelo cliente') : null,
              h('div', { class: 'val' },
                brl(a.total_geral != null ? a.total_geral : a.total),
                a.status === 'concluido' ? ` · ${nomeForma(a.forma_pagamento)}` : ''))
          : ativo
            ? h('button', { class: 'livre', onclick: () => modalAgendamento(ag, null, { barbeiro_id: b.id, horario: slot }) }, 'Livre · agendar')
            : h('div', { class: 'nota', style: 'text-align:center;padding-top:16px' }, '—')
      ));
    }
  }

  const totalServ = ag.agendamentos.reduce((s, a) => s + a.total, 0);
  const totalProd = ag.agendamentos.reduce((s, a) => s + (a.total_produtos || 0), 0);
  const totalCom = ag.agendamentos.reduce((s, a) => s + a.comissao + (a.comissao_produtos || 0), 0);
  const resumo = h('div', { class: 'resumo-dia' },
    h('span', {}, h('strong', {}, ag.agendamentos.length), ag.agendamentos.length === 1 ? 'cliente no dia' : 'clientes no dia'),
    h('span', {}, h('strong', {}, brl(totalServ + totalProd)), totalProd ? 'em serviços + produtos' : 'em atendimentos'),
    h('span', {}, h('strong', {}, brl(totalCom)), 'de comissão estimada')
  );
  app.replaceChildren(topo, h('div', { class: 'grade-wrap' }, grade), resumo);
}

async function modalAgendamento(ag, existente, novo) {
  const edicao = !!existente;
  const sel = new Map(); // servico_id -> preço em centavos
  const selBebidas = new Map(); // produto_id -> quantidade
  if (edicao) {
    existente.itens.forEach((i) => i.servico_id && sel.set(i.servico_id, i.preco));
    (existente.bebidas_agendadas || []).forEach((b) => b.produto_id && selBebidas.set(b.produto_id, b.quantidade || 1));
  }
  if (!state.produtos.length) {
    try { state.produtos = await api('GET', '/api/produtos'); } catch { /* ok */ }
  }
  const produtosDisp = state.produtos.filter((p) => p.categoria !== 'bebida');
  const bebidasDisp = state.produtos.filter((p) => p.categoria === 'bebida');

  let listaClientes = state.clientes || [];
  if (!edicao && !state.clientesCarregados) {
    try { listaClientes = await api('GET', '/api/clientes'); state.clientes = listaClientes; state.clientesCarregados = true; } catch { listaClientes = []; }
  }

  const nome = h('input', { required: true, maxlength: 100, value: edicao ? existente.cliente_nome : '', autocomplete: 'off' });
  const tel = h('input', {
    type: 'tel', maxlength: 30, value: edicao ? existente.cliente_telefone || '' : '', autocomplete: 'off',
    placeholder: '(11) 91234-5678',
    oninput: (e) => { e.target.value = mascaraTelefone(e.target.value); },
  });
  const nasc = h('input', { type: 'date', required: true });
  const obs = h('textarea', { maxlength: 300 }, edicao ? existente.observacao || '' : '');
  const data = h('input', { type: 'date', value: edicao ? existente.data : ag.data, required: true });
  const selB = h('select', {}, ag.barbeiros.map((b) => h('option', { value: b.id, selected: b.id === (edicao ? existente.barbeiro_id : novo.barbeiro_id) }, b.nome)));
  const opcoesHorario = (bid) => {
    const lista = (ag.slots_por_barbeiro && ag.slots_por_barbeiro[String(bid)]) || ag.slots;
    const atualH = edicao ? existente.horario : novo.horario;
    return [...new Set([...lista, ...(atualH ? [atualH] : [])])].sort();
  };
  const selH = h('select', {}, opcoesHorario(edicao ? existente.barbeiro_id : novo.barbeiro_id)
    .map((s) => h('option', { value: s, selected: s === (edicao ? existente.horario : novo.horario) }, s)));

  const pctDoBarbeiro = () => (ag.comissao_por_barbeiro && ag.comissao_por_barbeiro[String(selB.value)]) || 40;
  const erro = h('p', { class: 'erro-form' });
  const totalEl = h('div', { class: 't' });
  const comEl = h('small', {});
  const subHorario = h('p', { class: 'modal-sub' });

  const atualizarSubHorario = () => {
    const hSel = selH.value || (edicao ? existente.horario : novo.horario);
    subHorario.replaceChildren(
      edicao ? `Agendado para ${dataCurta(data.value)} · ` : `${extenso(data.value)} · `,
      h('strong', { style: 'color:var(--ouro-claro)' }, `Início às ${hSel}`)
    );
  };

  const atualizarSoma = () => {
    const tServ = [...sel.values()].reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);
    const tProdCom = produtosDisp.reduce((s, p) => s + (selBebidas.get(p.id) || 0) * p.preco, 0);
    const tBeb = bebidasDisp.reduce((s, b) => s + (selBebidas.get(b.id) || 0) * b.preco, 0);
    const pct = pctDoBarbeiro();
    const pctProd = (state.config && state.config.comissao_produto_percent) || 20;
    const comS = Math.round((tServ * pct) / 100);
    const comP = Math.round((tProdCom * pctProd) / 100);
    totalEl.textContent = brl(tServ + tProdCom + tBeb);
    const partes = [];
    if (tServ > 0) partes.push(`Serviços ${brl(tServ)} (com. ${brl(comS)} · ${pct}%)`);
    if (tProdCom > 0) partes.push(`Produtos ${brl(tProdCom)} (com. ${brl(comP)} · ${pctProd}%)`);
    if (tBeb > 0) partes.push(`Bebidas ${brl(tBeb)} (sem com.)`);
    comEl.textContent = partes.length ? partes.join(' · ') : `Comissão: ${pct}% serviços · ${pctProd}% produtos`;
  };

  selB.addEventListener('change', () => {
    const escolhido = selH.value;
    const ops = opcoesHorario(selB.value);
    selH.replaceChildren(...ops.map((s) => h('option', { value: s, selected: s === escolhido }, s)));
    atualizarSubHorario();
    atualizarSoma();
  });
  selH.addEventListener('change', atualizarSubHorario);

  // ── Seleção de cliente cadastrado ou cadastro rápido de novo cliente (agendamento manual) ──
  let modoCliente = !edicao && listaClientes.length === 0 ? 'novo' : 'cadastrado';
  let clienteSel = null;
  const secCliente = h('div', { class: 'cliente-manual-box' });

  const normBusca = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const inputBusca = h('input', {
    type: 'search', class: 'entrada', placeholder: 'Buscar cliente por nome ou celular...', 'aria-label': 'Buscar cliente cadastrado', autocomplete: 'off',
  });
  const listaResultados = h('div', { class: 'lista-clientes-sel' });
  const pintarResultados = () => {
    const termo = normBusca(inputBusca.value.trim());
    const digitos = inputBusca.value.replace(/\D/g, '');
    const filtrados = listaClientes.filter((c) => {
      if (!termo && !digitos) return true;
      const nomeOk = termo && normBusca(c.nome).includes(termo);
      const telOk = digitos && c.telefone.replace(/\D/g, '').includes(digitos);
      return nomeOk || telOk;
    });
    if (!filtrados.length) {
      listaResultados.replaceChildren(
        h('div', { class: 'cliente-sel-vazio' },
          listaClientes.length ? 'Nenhum cliente encontrado. ' : 'Nenhum cliente cadastrado ainda. ',
          h('button', { type: 'button', class: 'btn sec mini', onclick: () => { modoCliente = 'novo'; if (inputBusca.value.trim() && !/\d{6,}/.test(inputBusca.value)) nome.value = inputBusca.value.trim(); pintarSecCliente(); nome.focus(); } }, '+ Cadastrar novo'))
      );
      return;
    }
    listaResultados.replaceChildren(...filtrados.slice(0, 40).map((c) => h('button', {
      type: 'button',
      class: 'cliente-sel-item' + (clienteSel && clienteSel.id === c.id ? ' sel' : ''),
      onclick: () => { clienteSel = c; erro.textContent = ''; pintarSecCliente(); },
    }, h('strong', {}, c.nome), h('span', {}, c.telefone))));
  };
  inputBusca.addEventListener('input', pintarResultados);

  const pintarSecCliente = () => {
    if (edicao) return;
    const abasCli = h('div', { class: 'troca-modo', style: 'margin-bottom:12px' },
      h('button', { type: 'button', class: modoCliente === 'cadastrado' ? 'ativa' : '', onclick: () => { modoCliente = 'cadastrado'; erro.textContent = ''; pintarSecCliente(); } }, `Cliente cadastrado (${listaClientes.length})`),
      h('button', { type: 'button', class: modoCliente === 'novo' ? 'ativa' : '', onclick: () => { modoCliente = 'novo'; erro.textContent = ''; pintarSecCliente(); nome.focus(); } }, '+ Novo cliente')
    );
    if (modoCliente === 'cadastrado') {
      if (clienteSel) {
        secCliente.replaceChildren(
          abasCli,
          h('div', { class: 'cliente-sel-ativo' },
            h('div', {}, h('strong', {}, clienteSel.nome), h('small', {}, clienteSel.telefone)),
            h('button', { type: 'button', class: 'btn sec mini', onclick: () => { clienteSel = null; pintarSecCliente(); inputBusca.focus(); } }, 'Trocar'))
        );
      } else {
        pintarResultados();
        secCliente.replaceChildren(abasCli, inputBusca, listaResultados);
      }
    } else {
      secCliente.replaceChildren(
        abasCli,
        h('div', { class: 'linha-campos' },
          h('label', { class: 'campo' }, 'Nome do cliente', nome),
          h('label', { class: 'campo' }, 'Celular (com DDD)', tel)),
        h('label', { class: 'campo' }, 'Data de nascimento', nasc),
        h('p', { class: 'nota', style: 'margin-top:-6px;margin-bottom:10px' }, 'O novo cliente será salvo automaticamente na aba Clientes.')
      );
    }
  };
  if (!edicao) pintarSecCliente();

  const pintores = [];
  const grupos = [['procedimento', 'Procedimentos'], ['combo', 'Combos premium'], ['assinatura', 'Assinatura']];
  const listas = grupos.map(([cat, titulo]) => {
    const itens = state.servicos.filter((s) => s.categoria === cat);
    if (!itens.length) return null;
    return h('div', { class: 'grupo-servicos' }, h('h3', {}, titulo), itens.map((s) => {
      const cb = h('input', { type: 'checkbox', checked: sel.has(s.id) });
      const preco = h('span', { class: 'p' });
      const linha = h('label', { class: 'opcao' + (sel.has(s.id) ? ' sel' : '') });
      const pintarPreco = () => {
        const pAtual = precoNaData(s, data.value);
        preco.replaceChildren();
        if (s.a_partir && sel.has(s.id)) {
          const campo = h('input', {
            class: 'ajuste', inputmode: 'decimal', value: reais(sel.get(s.id)), 'aria-label': `Valor de ${s.nome}`,
            onclick: (e) => e.stopPropagation(),
            oninput: (e) => { sel.set(s.id, lerReais(e.target.value)); atualizarSoma(); },
          });
          preco.append('R$ ', campo);
        } else preco.append((s.a_partir ? 'a partir de ' : '') + brl(pAtual));
      };
      pintores.push(() => {
        if (sel.has(s.id) && !s.a_partir) sel.set(s.id, precoNaData(s, data.value));
        pintarPreco();
      });
      cb.addEventListener('change', () => {
        if (cb.checked) sel.set(s.id, precoNaData(s, data.value)); else sel.delete(s.id);
        linha.classList.toggle('sel', cb.checked);
        pintarPreco();
        atualizarSoma();
      });
      pintarPreco();
      linha.append(cb, h('span', { class: 'n' }, s.nome, s.itens.length && cat === 'combo' ? h('small', {}, s.itens.join(' · ')) : null), preco);
      return linha;
    }));
  });

  const criarListaProdutosAg = (titulo, listaItens) => (listaItens.length
    ? h('div', { class: 'grupo-servicos' },
        h('h3', {}, titulo),
        listaItens.map((b) => {
          const marcada = selBebidas.has(b.id);
          const cb = h('input', { type: 'checkbox', checked: marcada });
          const qtd = h('input', {
            type: 'number', min: 1, max: 20, value: selBebidas.get(b.id) || 1, class: 'ajuste', style: 'width:58px', 'aria-label': `Quantidade de ${b.nome}`,
            onclick: (e) => e.stopPropagation(),
            oninput: (e) => {
              const q = Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1)));
              if (cb.checked) { selBebidas.set(b.id, q); atualizarSoma(); }
            },
          });
          const qtdWrap = h('span', { style: `display:${marcada ? 'inline-flex' : 'none'};align-items:center;gap:4px` }, '×', qtd);
          const linha = h('label', { class: 'opcao' + (marcada ? ' sel' : '') }, cb,
            h('span', { class: 'n' }, b.nome, b.estoque !== undefined ? h('small', {}, `Estoque: ${b.estoque} un.`) : null),
            qtdWrap,
            h('span', { class: 'p' }, brl(b.preco)));
          cb.addEventListener('change', () => {
            if (cb.checked) {
              const q = Math.max(1, Math.min(20, Math.round(Number(qtd.value) || 1)));
              selBebidas.set(b.id, q);
              qtdWrap.style.display = 'inline-flex';
            } else {
              selBebidas.delete(b.id);
              qtdWrap.style.display = 'none';
            }
            linha.classList.toggle('sel', cb.checked);
            atualizarSoma();
          });
          return linha;
        }))
    : null);

  const listaProdutosAg = criarListaProdutosAg('Produtos (opcional · comissão 20%)', produtosDisp);
  const listaBebidas = criarListaProdutosAg('Bebidas (opcional · sem comissão)', bebidasDisp);

  data.addEventListener('change', () => {
    pintores.forEach((fn) => fn());
    atualizarSubHorario();
    atualizarSoma();
  });

  const montarCorpo = () => {
    erro.textContent = '';
    if (!sel.size && !selBebidas.size) { erro.textContent = 'Selecione ao menos um serviço, produto ou bebida.'; return null; }
    if ([...sel.values()].some((v) => !Number.isFinite(v) || v < 0)) { erro.textContent = 'Confira o valor dos serviços "a partir de".'; return null; }
    const bebidasArr = [...selBebidas.entries()].map(([produto_id, quantidade]) => ({ produto_id, quantidade }));
    if (edicao) {
      if (!nome.value.trim()) { erro.textContent = 'Informe o nome do cliente.'; nome.focus(); return null; }
      return {
        barbeiro_id: Number(selB.value), data: data.value, horario: selH.value,
        cliente_nome: nome.value, cliente_telefone: tel.value, observacao: obs.value,
        itens: [...sel].map(([servico_id, preco]) => ({ servico_id, preco })),
        bebidas: bebidasArr,
      };
    }
    if (modoCliente === 'cadastrado') {
      if (!clienteSel) { erro.textContent = 'Selecione um cliente cadastrado na lista ou clique em "+ Novo cliente".'; inputBusca.focus(); return null; }
      return {
        barbeiro_id: Number(selB.value), data: data.value, horario: selH.value,
        cliente_id: clienteSel.id, cliente_nome: clienteSel.nome, cliente_telefone: clienteSel.telefone, observacao: obs.value,
        itens: [...sel].map(([servico_id, preco]) => ({ servico_id, preco })),
        bebidas: bebidasArr,
      };
    }
    if (!nome.value.trim()) { erro.textContent = 'Informe o nome do novo cliente.'; nome.focus(); return null; }
    if (tel.value.replace(/\D/g, '').length < 10) { erro.textContent = 'Informe o celular com DDD do novo cliente.'; tel.focus(); return null; }
    if (!nasc.value) { erro.textContent = 'Informe a data de nascimento do novo cliente.'; nasc.focus(); return null; }
    return {
      barbeiro_id: Number(selB.value), data: data.value, horario: selH.value,
      _novoCliente: { nome: nome.value.trim(), telefone: tel.value, data_nascimento: nasc.value },
      observacao: obs.value,
      itens: [...sel].map(([servico_id, preco]) => ({ servico_id, preco })),
      bebidas: bebidasArr,
    };
  };

  const btnSalvar = h('button', { class: 'btn', type: 'submit' }, edicao ? 'Salvar' : 'Agendar');

  const salvar = async (extra = {}) => {
    const corpo = montarCorpo();
    if (!corpo) return;
    btnSalvar.disabled = true;
    const rotuloOrig = btnSalvar.textContent;
    btnSalvar.textContent = 'Salvando…';
    try {
      if (edicao) {
        await api('PUT', `/api/agendamentos/${existente.id}`, { ...corpo, ...extra });
      } else {
        if (corpo._novoCliente) {
          const criado = await api('POST', '/api/clientes', corpo._novoCliente);
          corpo.cliente_id = criado.id;
          state.clientes = [...(state.clientes || []), criado].sort((a, b) => a.nome.localeCompare(b.nome));
          delete corpo._novoCliente;
        }
        await api('POST', '/api/agendamentos', { ...corpo, ...extra });
      }
      fecharModal();
      if (corpo.data !== state.data) state.data = corpo.data;
      aviso(edicao ? 'Atendimento atualizado.' : `Atendimento agendado para ${dataCurta(corpo.data)} às ${corpo.horario}.`);
      render();
    } catch (e) {
      erro.textContent = e.message;
      btnSalvar.disabled = false;
      btnSalvar.textContent = rotuloOrig;
    }
  };

  const abrirConclusao = () => {
    const corpo = montarCorpo();
    if (!corpo) return;
    modalConcluirAtendimento(ag, existente, corpo);
  };

  const resumoConcluido = edicao && existente.status === 'concluido'
    ? h('div', { class: 'prod-add-box', style: 'margin-bottom:14px' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px' },
          h('strong', {}, 'Atendimento concluído'),
          h('span', { class: 'selo ok' }, `Pagamento: ${textoPagamentos(existente)}`)),
        (existente.desconto > 0 || existente.gorjeta > 0)
          ? h('div', { style: 'margin-top:6px;font-size:13px;color:var(--ouro-claro)' },
              [existente.desconto > 0 ? `Desconto: -${brl(existente.desconto)}` : null, existente.gorjeta > 0 ? `Gorjeta: +${brl(existente.gorjeta)}` : null].filter(Boolean).join(' · '))
          : null,
        existente.produtos && existente.produtos.length
          ? h('div', { style: 'margin-top:8px;font-size:13px;color:var(--suave)' },
              'Produtos: ' + existente.produtos.map((p) => `${p.quantidade}× ${p.nome} (${brl(p.total)} · ${nomeForma(p.forma_pagamento)})`).join(', '))
          : h('div', { style: 'margin-top:4px;font-size:12px;color:var(--suave)' }, 'Nenhum produto adicionado.'))
    : null;

  const botoes = h('div', { class: 'btns' },
    edicao && h('button', { class: 'btn perigo', type: 'button', onclick: async () => {
      if (!confirm(`Cancelar o atendimento de ${existente.cliente_nome}?`)) return;
      try { await api('DELETE', `/api/agendamentos/${existente.id}`); fecharModal(); aviso('Atendimento cancelado.'); render(); }
      catch (e) { erro.textContent = e.message; }
    } }, 'Cancelar'),
    edicao && existente.status !== 'concluido' && h('button', { class: 'btn sec', type: 'button', onclick: abrirConclusao }, 'Concluir atendimento'),
    edicao && existente.status === 'concluido' && h('button', { class: 'btn sec', type: 'button', onclick: abrirConclusao }, 'Pagamento / Produtos'),
    edicao && existente.status === 'concluido' && h('button', { class: 'btn sec', type: 'button', onclick: () => salvar({ status: 'agendado' }) }, 'Reabrir'),
    btnSalvar
  );

  const form = h('form', { onsubmit: (e) => { e.preventDefault(); salvar(); }, novalidate: true },
    h('h2', { id: 'modal-titulo' }, edicao ? 'Atendimento' : 'Novo atendimento'),
    subHorario,
    resumoConcluido,
    edicao
      ? h('div', { class: 'linha-campos' },
          h('label', { class: 'campo' }, 'Nome do cliente', nome),
          h('label', { class: 'campo' }, 'Telefone (opcional)', tel))
      : secCliente,
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Barbeiro', selB),
      h('label', { class: 'campo' }, 'Horário de início', selH)),
    edicao && h('label', { class: 'campo' }, 'Data', data),
    h('p', { class: 'modal-sub', style: 'margin-bottom:8px' }, 'Serviços, produtos e bebidas (você pode agendar apenas produtos/bebidas sem serviço)'),
    listas,
    listaProdutosAg,
    listaBebidas,
    h('label', { class: 'campo' }, 'Observação (opcional)', obs),
    erro,
    h('div', { class: 'soma' }, h('div', {}, totalEl, comEl), botoes)
  );
  if (!edicao) data.type = 'hidden';
  atualizarSubHorario();
  atualizarSoma();
  abrirModal(form);
}

async function modalConcluirAtendimento(ag, existente, corpo) {
  if (!state.produtos.length) state.produtos = await api('GET', '/api/produtos');
  if (!state.recepcionistas.length) state.recepcionistas = await api('GET', '/api/recepcionistas');

  const temDivisao = Array.isArray(existente.pagamentos) && existente.pagamentos.length > 1;
  let dividir = temDivisao;
  let formaSel = !temDivisao && existente.forma_pagamento && existente.forma_pagamento !== 'dividido' ? existente.forma_pagamento : '';
  const parcelas = temDivisao
    ? existente.pagamentos.map((p) => ({ forma: p.forma, valor: p.valor }))
    : [{ forma: 'pix', valor: 0 }, { forma: 'dinheiro', valor: 0 }];

  const barbNomePadrao = ag.barbeiros.find((b) => b.id === corpo.barbeiro_id)?.nome || 'Barbeiro';
  const itensProd = existente.status === 'concluido'
    ? (existente.produtos || []).map((p) => ({
        produto_id: p.produto_id,
        nome: p.nome,
        preco_unit: p.preco_unit,
        quantidade: p.quantidade,
        comissionado: p.comissao_percent > 0,
        vendedor_tipo: p.vendedor_tipo,
        vendedor_id: p.vendedor_id,
        vendedor_nome: p.vendedor_nome,
        forma_pagamento: p.forma_pagamento,
      }))
    : (corpo.bebidas && corpo.bebidas.length
        ? corpo.bebidas.map((b) => {
            const p = state.produtos.find((x) => x.id === b.produto_id);
            return p ? {
              produto_id: p.id,
              nome: p.nome,
              preco_unit: p.preco,
              quantidade: b.quantidade || 1,
              comissionado: p.categoria !== 'bebida',
              vendedor_tipo: 'barbeiro',
              vendedor_id: corpo.barbeiro_id,
              vendedor_nome: barbNomePadrao,
              forma_pagamento: null,
            } : null;
          }).filter(Boolean)
        : (existente.bebidas_agendadas || []).map((b) => {
            const p = state.produtos.find((x) => x.id === b.produto_id);
            const ehBeb = p ? p.categoria === 'bebida' : (b.categoria === 'bebida');
            return {
              produto_id: b.produto_id,
              nome: b.nome,
              preco_unit: b.preco_unit,
              quantidade: b.quantidade || 1,
              comissionado: !ehBeb,
              vendedor_tipo: 'barbeiro',
              vendedor_id: corpo.barbeiro_id,
              vendedor_nome: barbNomePadrao,
              forma_pagamento: null,
            };
          }));

  const totalServBruto = corpo.itens.reduce((s, i) => s + i.preco, 0);
  const pctServ = (ag.comissao_por_barbeiro && ag.comissao_por_barbeiro[String(corpo.barbeiro_id)]) || 40;
  const pctProd = (state.config && state.config.comissao_produto_percent) || 20;

  const inputDesconto = h('input', {
    inputmode: 'decimal', placeholder: '0,00',
    value: existente.desconto ? reais(existente.desconto) : '',
    'aria-label': 'Desconto do estabelecimento em reais',
  });
  const inputGorjeta = h('input', {
    inputmode: 'decimal', placeholder: '0,00',
    value: existente.gorjeta ? reais(existente.gorjeta) : '',
    'aria-label': 'Gorjeta em reais',
  });

  const lerCentavosOpcional = (el) => {
    const raw = (el.value || '').trim();
    if (!raw) return 0;
    const v = lerReais(raw);
    return Number.isFinite(v) && v >= 0 ? v : NaN;
  };
  const descontoAtual = () => lerCentavosOpcional(inputDesconto);
  const gorjetaAtual = () => lerCentavosOpcional(inputGorjeta);
  const totalAtendimentoLiq = () => {
    const d = descontoAtual();
    const g = gorjetaAtual();
    const tProd = itensProd.reduce((s, p) => s + p.preco_unit * p.quantidade, 0);
    const liq = Math.max(0, totalServBruto - (Number.isFinite(d) ? d : 0));
    return liq + (Number.isFinite(g) ? g : 0) + tProd;
  };

  const erro = h('p', { class: 'erro-form' });
  const totalEl = h('div', { class: 't' });
  const subEl = h('small', {});
  const pagArea = h('div', {});
  const statusDivisao = h('p', { class: 'nota', style: 'margin:8px 0 0' });

  const atualizarStatusDivisao = () => {
    if (!dividir) return;
    const alvo = totalAtendimentoLiq();
    const soma = parcelas.reduce((s, p) => s + (Number.isFinite(p.valor) ? p.valor : 0), 0);
    const diff = alvo - soma;
    if (diff === 0) {
      statusDivisao.style.color = 'var(--ok)';
      statusDivisao.textContent = `✓ Divisão fechada: ${brl(soma)} de ${brl(alvo)}.`;
    } else if (diff > 0) {
      statusDivisao.style.color = 'var(--ouro-claro)';
      statusDivisao.textContent = `Informado: ${brl(soma)} · Falta distribuir ${brl(diff)} (total ${brl(alvo)}).`;
    } else {
      statusDivisao.style.color = 'var(--erro)';
      statusDivisao.textContent = `Informado: ${brl(soma)} · Passou ${brl(-diff)} do total (${brl(alvo)}).`;
    }
  };

  const pintarPagamento = () => {
    const abasPag = h('div', { class: 'troca-modo', style: 'margin-bottom:10px' },
      h('button', { type: 'button', class: !dividir ? 'ativa' : '', onclick: () => { dividir = false; erro.textContent = ''; pintarPagamento(); } }, 'Forma única'),
      h('button', {
        type: 'button', class: dividir ? 'ativa' : '',
        onclick: () => {
          dividir = true;
          erro.textContent = '';
          const alvo = totalAtendimentoLiq();
          if (parcelas.every((p) => !p.valor)) {
            const metade = Math.floor(alvo / 2);
            parcelas[0].valor = metade;
            if (parcelas[1]) parcelas[1].valor = alvo - metade;
          }
          pintarPagamento();
        },
      }, 'Dividir pagamento')
    );

    if (!dividir) {
      const formasWrap = h('div', { class: 'formas-grid' }, FORMAS_PAG.map(([val, label]) =>
        h('button', {
          type: 'button',
          class: 'forma-btn' + (formaSel === val ? ' sel' : ''),
          onclick: () => { formaSel = val; pintarPagamento(); },
        }, label)
      ));
      pagArea.replaceChildren(abasPag, formasWrap);
    } else {
      const linhas = parcelas.map((p, idx) => {
        const selF = h('select', {
          class: 'entrada', style: 'margin:0',
          onchange: (e) => { p.forma = e.target.value; },
        }, FORMAS_PAG.map(([v, l]) => h('option', { value: v, selected: p.forma === v }, l)));
        const inpV = h('input', {
          class: 'entrada', style: 'margin:0', inputmode: 'decimal', placeholder: '0,00',
          value: p.valor ? reais(p.valor) : '',
          'aria-label': `Valor da forma ${idx + 1}`,
          oninput: (e) => {
            const raw = e.target.value.trim();
            p.valor = raw ? lerReais(raw) : 0;
            atualizarStatusDivisao();
          },
        });
        return h('div', { class: 'divisao-linha' },
          selF,
          inpV,
          parcelas.length > 2
            ? h('button', { type: 'button', class: 'btn perigo mini', onclick: () => { parcelas.splice(idx, 1); pintarPagamento(); } }, '×')
            : null
        );
      });
      const btnAddForma = h('button', {
        type: 'button', class: 'btn sec mini',
        onclick: () => {
          const alvo = totalAtendimentoLiq();
          const soma = parcelas.reduce((s, p) => s + (Number.isFinite(p.valor) ? p.valor : 0), 0);
          const usadas = new Set(parcelas.map((p) => p.forma));
          const prox = (FORMAS_PAG.find(([v]) => !usadas.has(v)) || FORMAS_PAG[0])[0];
          parcelas.push({ forma: prox, valor: Math.max(0, alvo - soma) });
          pintarPagamento();
        },
      }, '+ Adicionar forma');
      atualizarStatusDivisao();
      pagArea.replaceChildren(abasPag, h('div', { style: 'display:grid;gap:8px;margin-bottom:8px' }, linhas), btnAddForma, statusDivisao);
    }
  };

  const listaProdEl = h('div', {});
  const atualizarTotais = () => {
    const desc = descontoAtual();
    const gorj = gorjetaAtual();
    const dVal = Number.isFinite(desc) ? Math.min(totalServBruto, desc) : 0;
    const gVal = Number.isFinite(gorj) ? gorj : 0;
    const servLiq = Math.max(0, totalServBruto - dVal);
    const tProd = itensProd.reduce((s, p) => s + p.preco_unit * p.quantidade, 0);
    const tProdCom = itensProd.reduce((s, p) => s + (p.comissionado !== false ? p.preco_unit * p.quantidade : 0), 0);
    const comS = Math.round((servLiq * pctServ) / 100);
    const comP = Math.round((tProdCom * pctProd) / 100);
    totalEl.textContent = brl(servLiq + gVal + tProd);
    const partes = [`Serviços ${brl(servLiq)} (com. ${brl(comS)})`];
    if (dVal > 0) partes.push(`Desc. -${brl(dVal)}`);
    if (gVal > 0) partes.push(`Gorjeta +${brl(gVal)}`);
    if (tProd > 0) partes.push(`Produtos/Bebidas ${brl(tProd)}` + (comP > 0 ? ` (com. ${brl(comP)})` : ' (sem com.)'));
    subEl.textContent = partes.join(' · ');
    atualizarStatusDivisao();
  };

  inputDesconto.addEventListener('input', atualizarTotais);
  inputGorjeta.addEventListener('input', atualizarTotais);
  pintarPagamento();

  const pintarListaProd = () => {
    if (!itensProd.length) {
      listaProdEl.replaceChildren(h('p', { class: 'nota' }, 'Nenhum produto ou bebida adicionado a este atendimento.'));
    } else {
      listaProdEl.replaceChildren(...itensProd.map((p, idx) => h('div', { class: 'prod-linha' },
        h('div', { class: 'info' },
          h('strong', {}, `${p.quantidade}× ${p.nome} — ${brl(p.preco_unit * p.quantidade)}`),
          h('small', {}, p.comissionado !== false
            ? `Vendedor: ${p.vendedor_nome} (${p.vendedor_tipo === 'recepcionista' ? 'Recep.' : 'Barbeiro'}) · ${p.forma_pagamento ? nomeForma(p.forma_pagamento) : (dividir ? 'Na divisão' : 'Mesma forma')} · Com. ${brl(Math.round((p.preco_unit * p.quantidade * pctProd) / 100))}`
            : `Bebida · ${p.forma_pagamento ? nomeForma(p.forma_pagamento) : (dividir ? 'Na divisão' : 'Mesma forma')} · Sem comissão`)),
        h('button', {
          type: 'button', class: 'btn perigo mini',
          onclick: () => { itensProd.splice(idx, 1); pintarListaProd(); atualizarTotais(); },
        }, 'Remover')
      )));
    }
    atualizarTotais();
  };

  // Campos para adicionar produto ou bebida
  const prodsCom = state.produtos.filter((p) => p.categoria !== 'bebida');
  const prodsBeb = state.produtos.filter((p) => p.categoria === 'bebida');
  const selProd = h('select', {},
    prodsCom.length ? h('optgroup', { label: 'Produtos (comissão 20%)' }, prodsCom.map((p) => h('option', { value: p.id }, `${p.nome} (${brl(p.preco)})`))) : null,
    prodsBeb.length ? h('optgroup', { label: 'Bebidas (sem comissão)' }, prodsBeb.map((p) => h('option', { value: p.id }, `${p.nome} (${brl(p.preco)})`))) : null
  );
  const qtdProd = h('input', { type: 'number', min: 1, max: 99, value: 1 });
  const selVendedor = h('select', {},
    h('optgroup', { label: 'Barbeiros (20%)' }, ag.barbeiros.map((b) =>
      h('option', { value: `barbeiro:${b.id}`, selected: b.id === corpo.barbeiro_id }, b.nome)
    )),
    state.recepcionistas.length
      ? h('optgroup', { label: 'Recepcionistas (20%)' }, state.recepcionistas.map((r) =>
          h('option', { value: `recepcionista:${r.id}` }, `${r.nome} (Recepcionista)`)
        ))
      : null
  );
  const selFormaProd = h('select', {},
    h('option', { value: '' }, 'Mesma do atendimento'),
    FORMAS_PAG.map(([v, l]) => h('option', { value: v }, l))
  );

  const adicionarProduto = () => {
    const pid = Number(selProd.value);
    const prod = state.produtos.find((p) => p.id === pid);
    if (!prod) return;
    const qtd = Math.max(1, Math.min(99, Math.round(Number(qtdProd.value) || 1)));
    const [vTipo, vIdStr] = selVendedor.value.split(':');
    const vId = Number(vIdStr);
    const vNome = vTipo === 'barbeiro'
      ? (ag.barbeiros.find((b) => b.id === vId)?.nome || 'Barbeiro')
      : (state.recepcionistas.find((r) => r.id === vId)?.nome || 'Recepcionista');
    itensProd.push({
      produto_id: prod.id,
      nome: prod.nome,
      preco_unit: prod.preco,
      quantidade: qtd,
      comissionado: prod.categoria !== 'bebida',
      vendedor_tipo: vTipo,
      vendedor_id: vId,
      vendedor_nome: vNome,
      forma_pagamento: selFormaProd.value || null,
    });
    qtdProd.value = 1;
    selFormaProd.value = '';
    pintarListaProd();
  };

  pintarListaProd();

  const confirmar = h('button', { class: 'btn', type: 'submit' }, existente.status === 'concluido' ? 'Salvar conclusão' : 'Confirmar conclusão');
  abrirModal(h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      const desc = descontoAtual();
      const gorj = gorjetaAtual();
      if (!Number.isFinite(desc) || desc < 0) { erro.textContent = 'Informe um desconto válido.'; return inputDesconto.focus(); }
      if (desc > totalServBruto) { erro.textContent = `O desconto não pode passar do valor dos serviços (${brl(totalServBruto)}).`; return inputDesconto.focus(); }
      if (!Number.isFinite(gorj) || gorj < 0) { erro.textContent = 'Informe uma gorjeta válida.'; return inputGorjeta.focus(); }

      let payloadPag = {};
      let formaPadraoProd = formaSel;
      if (dividir) {
        const validas = parcelas.filter((p) => Number.isFinite(p.valor) && p.valor > 0);
        if (validas.length < 2) { erro.textContent = 'Na divisão de pagamento, informe valores em pelo menos 2 formas.'; return; }
        const alvo = totalAtendimentoLiq();
        const soma = validas.reduce((s, p) => s + p.valor, 0);
        if (alvo > 0 && soma !== alvo) {
          erro.textContent = `A soma das formas (${brl(soma)}) precisa bater com o total do atendimento com serviços e produtos (${brl(alvo)}).`;
          return;
        }
        payloadPag = { pagamentos: validas, forma_pagamento: 'dividido' };
        formaPadraoProd = validas[0].forma;
      } else {
        if (!formaSel) { erro.textContent = 'Selecione a forma de pagamento.'; return; }
        payloadPag = { forma_pagamento: formaSel, pagamentos: null };
      }

      confirmar.disabled = true;
      const rotuloOrig = confirmar.textContent;
      confirmar.textContent = 'Salvando…';
      try {
        await api('PUT', `/api/agendamentos/${existente.id}`, {
          ...corpo,
          status: 'concluido',
          desconto: desc,
          gorjeta: gorj,
          ...payloadPag,
          produtos: itensProd.map((p) => ({
            produto_id: p.produto_id,
            quantidade: p.quantidade,
            vendedor_tipo: p.vendedor_tipo,
            vendedor_id: p.vendedor_id,
            forma_pagamento: p.forma_pagamento || formaPadraoProd,
          })),
        });
        fecharModal();
        aviso('Atendimento concluído e registrado no caixa.');
        render();
      } catch (err) {
        erro.textContent = err.message;
        confirmar.disabled = false;
        confirmar.textContent = rotuloOrig;
      }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Concluir atendimento'),
    h('p', { class: 'modal-sub' }, `${corpo.cliente_nome} · ${dataCurta(corpo.data)} às ${corpo.horario} · Serviços: ${brl(totalServBruto)}`),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Desconto do estabelecimento (R$)', inputDesconto),
      h('label', { class: 'campo' }, 'Gorjeta (R$, opcional)', inputGorjeta)),
    h('p', { style: 'font-size:13px;color:var(--suave);font-weight:600;margin:0 0 8px' }, 'Pagamento do atendimento'),
    pagArea,
    state.produtos.length
      ? h('div', { class: 'prod-add-box', style: 'margin-top:14px' },
          h('h3', { style: 'font-size:18px;color:var(--ouro-claro);margin-bottom:10px' }, 'Produtos adquiridos (opcional)'),
          h('div', { class: 'linha-campos' },
            h('label', { class: 'campo' }, 'Produto', selProd),
            h('label', { class: 'campo' }, 'Quantidade', qtdProd)),
          h('div', { class: 'linha-campos' },
            h('label', { class: 'campo' }, 'Quem vendeu (20% comissão)', selVendedor),
            h('label', { class: 'campo' }, 'Pagamento do produto', selFormaProd)),
          h('button', { type: 'button', class: 'btn sec mini', onclick: adicionarProduto }, '+ Adicionar produto'))
      : null,
    listaProdEl,
    erro,
    h('div', { class: 'soma' },
      h('div', {}, totalEl, subEl),
      h('div', { class: 'btns' },
        h('button', { class: 'btn sec', type: 'button', onclick: () => modalAgendamento(ag, existente) }, 'Voltar'),
        confirmar))
  ));
}

// ───────── caixa diário e extrato ─────────
async function baixarPdfCaixa(dataStr) {
  try {
    const r = await fetch(`/api/caixa/pdf?data=${encodeURIComponent(dataStr)}`, {
      headers: { 'x-token': localStorage.getItem('token') || '' },
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.erro || 'Não foi possível gerar o PDF.');
    }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caixa-${dataStr}.pdf`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch (e) {
    aviso(e.message, true);
  }
}

async function telaCaixa() {
  const modo = state.caixaModo || 'dia';
  const inputData = h('input', {
    type: 'date', class: 'entrada', value: state.caixaData, 'aria-label': 'Data do caixa',
    onchange: (e) => { if (e.target.value) { state.caixaData = e.target.value; state.caixaModo = 'dia'; render(); } },
  });

  const topo = h('div', { class: 'cabeca' },
    h('div', {},
      h('h1', {}, 'Caixa'),
      h('p', { class: 'dia-extenso' }, modo === 'dia' ? extenso(state.caixaData) : 'Extrato de fechamentos e movimentações')),
    h('div', { class: 'nav-dia' },
      modo === 'dia' ? h('button', { class: 'btn sec', 'aria-label': 'Dia anterior', onclick: () => { state.caixaData = somaDias(state.caixaData, -1); render(); } }, '‹') : null,
      modo === 'dia' ? inputData : null,
      modo === 'dia' ? h('button', { class: 'btn sec', 'aria-label': 'Próximo dia', onclick: () => { state.caixaData = somaDias(state.caixaData, 1); render(); } }, '›') : null,
      modo === 'dia' ? h('button', { class: 'btn sec', onclick: () => { state.caixaData = hoje(); render(); } }, 'Hoje') : null,
      h('button', { class: modo === 'dia' ? 'btn' : 'btn sec', onclick: () => { state.caixaModo = 'dia'; render(); } }, 'Caixa do dia'),
      h('button', { class: modo === 'extrato' ? 'btn' : 'btn sec', onclick: () => { state.caixaModo = 'extrato'; render(); } }, 'Extrato'))
  );

  if (modo === 'extrato') {
    const ext = await api('GET', '/api/caixa/extrato');
    const statusLabel = { fechado: ['Fechado', 'selo ok'], aberto: ['Aberto', 'selo aviso-cor'], nao_aberto: ['Sem fechamento', 'selo'] };
    const tabela = ext.dias.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Data', 'Status', 'Serviços', 'Produtos', 'Débito', 'Crédito', 'Pix', 'Dinheiro', 'Total do dia', 'Comissões', '']
            .map((x, i) => h('th', { class: i >= 2 && i <= 9 ? 'num' : '' }, x)))),
          h('tbody', {}, ext.dias.map((d) => {
            const [stTxt, stCls] = statusLabel[d.status] || ['—', 'selo'];
            const pf = d.por_forma || {};
            return h('tr', { class: 'clicavel', onclick: () => { state.caixaData = d.data; state.caixaModo = 'dia'; render(); } },
              h('td', {}, dataCurta(d.data)),
              h('td', {}, h('span', { class: stCls }, stTxt)),
              h('td', { class: 'num' }, brl(d.total_servicos)),
              h('td', { class: 'num' }, brl(d.total_produtos)),
              h('td', { class: 'num' }, brl(pf.debito?.total || 0)),
              h('td', { class: 'num' }, brl(pf.credito?.total || 0)),
              h('td', { class: 'num' }, brl(pf.pix?.total || 0)),
              h('td', { class: 'num' }, brl(pf.dinheiro?.total || 0)),
              h('td', { class: 'num ouro' }, brl(d.total_dia)),
              h('td', { class: 'num' }, brl(d.total_comissoes)),
              h('td', {}, h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
                h('button', { type: 'button', class: 'btn sec mini', onclick: (e) => { e.stopPropagation(); state.caixaData = d.data; state.caixaModo = 'dia'; render(); } }, 'Ver'),
                d.tem_pdf ? h('button', { type: 'button', class: 'btn mini', onclick: (e) => { e.stopPropagation(); baixarPdfCaixa(d.data); } }, 'PDF') : null))
            );
          }))))
      : h('div', { class: 'vazio' }, 'Nenhuma movimentação registrada no caixa ainda.');

    app.replaceChildren(topo, tabela);
    return;
  }

  const cx = await api('GET', `/api/caixa?data=${state.caixaData}`);
  const caixa = cx.caixa;
  const fechado = caixa?.status === 'fechado';
  const aberto = caixa?.status === 'aberto';
  const rel = fechado && caixa.relatorio ? caixa.relatorio : cx.resumo;

  const seloStatus = fechado
    ? h('span', { class: 'selo ok' }, 'Caixa fechado · Relatório salvo')
    : aberto
      ? h('span', { class: 'selo aviso-cor' }, 'Caixa aberto')
      : h('span', { class: 'selo' }, 'Caixa ainda não aberto');

  const barraInfo = h('div', {},
    seloStatus,
    caixa?.valor_abertura ? h('span', { class: 'nota', style: 'margin-left:10px' }, `Fundo de caixa: ${brl(caixa.valor_abertura)}`) : null,
    fechado && caixa?.valor_contado != null ? h('span', { class: 'nota', style: 'margin-left:10px' }, `Valor contado: ${brl(caixa.valor_contado)}`) : null,
    caixa?.observacao ? h('p', { class: 'nota', style: 'margin:6px 0 0' }, `Obs.: ${caixa.observacao}`) : null
  );

  const barraAcoes = h('div', { class: 'acoes' },
    !caixa && h('button', { class: 'btn', onclick: () => modalAbrirCaixa(state.caixaData) }, 'Abrir caixa'),
    aberto && h('button', { class: 'btn sec', onclick: () => modalVendaAvulsa(state.caixaData) }, '+ Venda de produto'),
    aberto && h('button', { class: 'btn', onclick: () => modalFecharCaixa(state.caixaData, rel) }, 'Fechar caixa'),
    fechado && caixa?.tem_pdf && h('button', { class: 'btn', onclick: () => baixarPdfCaixa(state.caixaData) }, 'Baixar PDF'),
    fechado && h('button', { class: 'btn sec', onclick: async () => {
      if (!confirm(`Reabrir o caixa de ${dataCurta(state.caixaData)} para ajustes?`)) return;
      try { await api('POST', '/api/caixa/reabrir', { data: state.caixaData }); aviso('Caixa reaberto.'); render(); }
      catch (e) { aviso(e.message, true); }
    } }, 'Reabrir caixa')
  );

  const cardsTotais = h('div', { class: 'totais' },
    h('div', { class: 'total destaque' }, h('span', {}, 'Total do dia'), h('strong', {}, brl(rel.total_dia))),
    h('div', { class: 'total' }, h('span', {}, `Serviços (${rel.servicos_prestados.length})`), h('strong', {}, brl(rel.total_servicos))),
    h('div', { class: 'total' }, h('span', {}, `Produtos (${rel.produtos_adquiridos.reduce((s, p) => s + p.quantidade, 0)})`), h('strong', {}, brl(rel.total_produtos))),
    h('div', { class: 'total' }, h('span', {}, 'Clientes novos (1ª vez)'), h('strong', {}, String(rel.clientes_novos || 0))),
    h('div', { class: 'total' }, h('span', {}, 'Serviços extras no dia'), h('strong', {}, `${rel.total_extras_qtd || 0}`), h('small', { class: 'nota' }, brl(rel.total_extras_valor || 0))),
    h('div', { class: 'total' }, h('span', {}, 'Descontos concedidos'), h('strong', {}, brl(rel.total_descontos || 0))),
    h('div', { class: 'total' }, h('span', {}, 'Gorjetas'), h('strong', {}, brl(rel.total_gorjetas || 0))),
    h('div', { class: 'total' }, h('span', {}, 'Comissões do dia'), h('strong', {}, brl(rel.total_comissoes)))
  );

  const cardsFormas = h('div', { class: 'cards-formas' }, FORMAS_PAG.map(([k, label]) => {
    const f = (rel.por_forma && rel.por_forma[k]) || { servicos: 0, produtos: 0, total: 0 };
    return h('div', { class: 'card-forma' },
      h('span', { class: 'rotulo' }, label),
      h('strong', {}, brl(f.total)),
      h('small', {}, `Serv. ${brl(f.servicos)} · Prod. ${brl(f.produtos)}`)
    );
  }));

  const seletorPagamento = (atual, onChange) => fechado
    ? h('span', { class: 'selo' }, nomeForma(atual))
    : h('select', { class: 'sel-inline', 'aria-label': 'Forma de pagamento', onchange: (e) => onChange(e.target.value) },
        !atual ? h('option', { value: '', selected: true }, 'Selecionar...') : null,
        FORMAS_PAG.map(([v, l]) => h('option', { value: v, selected: atual === v }, l))
      );

  const tabServicos = h('section', { class: 'bloco' },
    h('h2', {}, 'Serviços prestados'),
    rel.servicos_prestados.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Hora', 'Cliente', 'Barbeiro', 'Serviços', 'Pagamento', 'Valor', 'Comissão'].map((x, i) => h('th', { class: i >= 5 ? 'num' : '' }, x)))),
          h('tbody', {}, rel.servicos_prestados.map((s) => h('tr', {},
            h('td', {}, s.horario),
            h('td', {}, s.cliente_nome, s.cliente_novo ? h('span', { class: 'tag-pag', style: 'margin-left:6px' }, '1ª vez') : null),
            h('td', {}, s.barbeiro_nome),
            h('td', {},
              s.itens.length ? s.itens.map((i) => i.nome).join(', ') : h('span', { class: 'nota' }, 'Apenas produtos/bebidas'),
              s.extras && s.extras.length ? h('small', { style: 'display:block;color:var(--ouro-claro);font-size:11px;margin-top:2px' }, `Extras: ${s.extras.map((e) => e.nome).join(', ')}`) : null),
            h('td', {}, s.pagamentos && s.pagamentos.length > 1
              ? h('div', { class: 'pag-div-resumo' }, s.pagamentos.map((p) => h('span', { class: 'tag-pag' }, `${nomeForma(p.forma)} ${brl(p.valor)}`)))
              : seletorPagamento(s.forma_pagamento, async (nova) => {
                  if (!nova) return;
                  try { await api('PUT', `/api/agendamentos/${s.agendamento_id}/pagamento`, { forma_pagamento: nova }); aviso('Pagamento atualizado.'); render(); }
                  catch (e) { aviso(e.message, true); }
                })),
            h('td', { class: 'num' },
              h('div', {}, brl(s.total)),
              s.desconto > 0 ? h('small', { style: 'display:block;color:var(--erro);font-size:11px' }, `Desc. -${brl(s.desconto)}`) : null,
              s.gorjeta > 0 ? h('small', { style: 'display:block;color:var(--ok);font-size:11px' }, `Gorjeta +${brl(s.gorjeta)}`) : null),
            h('td', { class: 'num ouro' }, `${brl(s.comissao)} (${s.comissao_percent}%)`)
          )))))
      : h('div', { class: 'vazio' }, 'Nenhum serviço concluído neste dia.')
  );

  const tabProdutos = h('section', { class: 'bloco' },
    h('h2', {}, 'Produtos adquiridos'),
    rel.produtos_adquiridos.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Produto', 'Qtd', 'Cliente', 'Vendedor', 'Pagamento', 'Total', 'Comissão (20%)', !fechado ? '' : null].filter(Boolean).map((x, i) => h('th', { class: i === 1 || i === 5 || i === 6 ? 'num' : '' }, x)))),
          h('tbody', {}, rel.produtos_adquiridos.map((p) => h('tr', {},
            h('td', {}, p.nome),
            h('td', { class: 'num' }, p.quantidade),
            h('td', {}, p.cliente_nome || 'Venda avulsa'),
            h('td', {}, `${p.vendedor_nome} (${p.vendedor_tipo === 'recepcionista' ? 'Recep.' : 'Barbeiro'})`),
            h('td', {}, seletorPagamento(p.forma_pagamento, async (nova) => {
              if (!nova) return;
              try { await api('PUT', `/api/vendas-produtos/${p.id}`, { forma_pagamento: nova }); aviso('Pagamento atualizado.'); render(); }
              catch (e) { aviso(e.message, true); }
            })),
            h('td', { class: 'num' }, brl(p.total)),
            h('td', { class: 'num ouro' }, p.comissao_percent > 0 ? brl(p.comissao) : h('span', { class: 'nota' }, 'Sem comissão')),
            !fechado
              ? h('td', {}, !p.agendamento_id
                  ? h('button', { class: 'btn perigo mini', onclick: async () => {
                      if (!confirm(`Remover venda de ${p.nome}?`)) return;
                      try { await api('DELETE', `/api/vendas-produtos/${p.id}`); aviso('Venda removida.'); render(); }
                      catch (e) { aviso(e.message, true); }
                    } }, 'Remover')
                  : h('span', { class: 'nota' }, 'Atend.'))
              : null
          )))))
      : h('div', { class: 'vazio' }, 'Nenhum produto vendido neste dia.')
  );

  const extrasDia = rel.servicos_extras || [];
  const extrasCad = rel.servicos_extras_cadastrados || [];
  const tabExtrasDia = h('section', { class: 'bloco' },
    h('h2', {}, `Serviços extras do dia (${rel.total_extras_qtd || 0})`),
    extrasCad.length
      ? h('p', { class: 'nota', style: 'margin:0 0 12px' }, `Extras cadastrados considerados: ${extrasCad.map((e) => e.nome).join(', ')}.`)
      : null,
    extrasDia.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Serviço extra', 'Quantidade no dia', 'Valor avulso'].map((x, i) => h('th', { class: i >= 1 ? 'num' : '' }, x)))),
          h('tbody', {}, extrasDia.map((ex) => h('tr', {},
            h('td', {}, h('strong', {}, ex.nome)),
            h('td', { class: 'num' }, `${ex.qtd}x`),
            h('td', { class: 'num ouro' }, ex.valor > 0 ? brl(ex.valor) : 'Via combo'))))))
      : h('div', { class: 'vazio' }, 'Nenhum serviço extra realizado neste dia.')
  );

  const tabComissoesDia = h('section', { class: 'bloco' },
    h('h2', {}, 'Comissões do dia'),
    (rel.comissoes_barbeiros.length || rel.comissoes_recepcionistas.length)
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Colaborador', 'Função', 'Serviços', 'Clientes novos', 'Extras (dia / total)', 'Comissão serv.', 'Produtos', 'Comissão prod.', 'Total a pagar']
            .map((x, i) => h('th', { class: i >= 2 ? 'num' : '' }, x)))),
          h('tbody', {},
            ...rel.comissoes_barbeiros.map((b) => h('tr', {},
              h('td', {}, b.nome),
              h('td', {}, `Barbeiro (${b.comissao_percent}%)`),
              h('td', { class: 'num' }, `${b.qtd_servicos} · ${brl(b.faturado_servicos)}`),
              h('td', { class: 'num' }, String(b.clientes_novos || 0)),
              h('td', { class: 'num' }, `${b.qtd_extras || 0} / ${b.qtd_extras_historico || 0}`),
              h('td', { class: 'num' }, brl(b.comissao_servicos)),
              h('td', { class: 'num' }, `${b.qtd_produtos} · ${brl(b.faturado_produtos)}`),
              h('td', { class: 'num' }, brl(b.comissao_produtos)),
              h('td', { class: 'num ouro' },
                brl(b.comissao_total),
                b.gorjetas > 0 ? h('small', { style: 'display:block;color:var(--ok);font-size:11px;font-weight:500' }, `+ ${brl(b.gorjetas)} gorjeta`) : null)
            )),
            ...rel.comissoes_recepcionistas.map((r) => h('tr', {},
              h('td', {}, r.nome),
              h('td', {}, 'Recepcionista (20%)'),
              h('td', { class: 'num' }, '—'),
              h('td', { class: 'num' }, '—'),
              h('td', { class: 'num' }, '—'),
              h('td', { class: 'num' }, '—'),
              h('td', { class: 'num' }, `${r.qtd_produtos} · ${brl(r.faturado_produtos)}`),
              h('td', { class: 'num' }, brl(r.comissao_produtos)),
              h('td', { class: 'num ouro' }, brl(r.comissao_produtos))
            ))
          )))
      : h('div', { class: 'vazio' }, 'Nenhuma comissão gerada neste dia.')
  );

  app.replaceChildren(
    topo,
    h('div', { class: 'caixa-barra' }, barraInfo, barraAcoes),
    cardsTotais,
    cardsFormas,
    tabServicos,
    tabExtrasDia,
    tabProdutos,
    tabComissoesDia
  );
}

function modalAbrirCaixa(dataStr) {
  const valor = h('input', { inputmode: 'decimal', placeholder: '0,00', value: '0,00' });
  const obs = h('textarea', { maxlength: 300, placeholder: 'Observação de abertura (opcional)' });
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      const v = valor.value.trim() ? lerReais(valor.value) : 0;
      if (!Number.isFinite(v) || v < 0) { erro.textContent = 'Valor de abertura inválido.'; return; }
      try {
        await api('POST', '/api/caixa/abrir', { data: dataStr, valor_abertura: v, observacao: obs.value });
        fecharModal(); aviso(`Caixa de ${dataCurta(dataStr)} aberto.`); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Abrir caixa'),
    h('p', { class: 'modal-sub' }, `${dataCurta(dataStr)} · ${extenso(dataStr)}`),
    h('label', { class: 'campo' }, 'Fundo de caixa / troco inicial (R$)', valor),
    h('label', { class: 'campo' }, 'Observação (opcional)', obs),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Abrir caixa'))
  ));
}

function modalFecharCaixa(dataStr, resumo) {
  const contado = h('input', { inputmode: 'decimal', placeholder: 'Opcional — conferência física' });
  const obs = h('textarea', { maxlength: 300, placeholder: 'Observação de fechamento (opcional)' });
  const erro = h('p', { class: 'erro-form' });
  const pf = resumo.por_forma || {};
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      const v = contado.value.trim() ? lerReais(contado.value) : null;
      if (v !== null && (!Number.isFinite(v) || v < 0)) { erro.textContent = 'Valor contado inválido.'; return; }
      try {
        await api('POST', '/api/caixa/fechar', { data: dataStr, valor_contado: v, observacao: obs.value });
        fecharModal();
        aviso(`Caixa de ${dataCurta(dataStr)} fechado. Relatório em PDF gerado e salvo no extrato.`);
        baixarPdfCaixa(dataStr);
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Fechar caixa'),
    h('p', { class: 'modal-sub' }, `O relatório diário de ${dataCurta(dataStr)} será gerado em PDF e salvo permanentemente no extrato.`),
    h('div', { class: 'prod-add-box' },
      h('p', { style: 'margin:0 0 6px' }, h('strong', {}, `Total do dia: ${brl(resumo.total_dia)}`)),
      h('p', { class: 'nota', style: 'margin:0' }, `Serviços: ${brl(resumo.total_servicos)} · Produtos: ${brl(resumo.total_produtos)} · Comissões: ${brl(resumo.total_comissoes)}`),
      h('p', { class: 'nota', style: 'margin:6px 0 0' },
        `Débito ${brl(pf.debito?.total || 0)} · Crédito ${brl(pf.credito?.total || 0)} · Pix ${brl(pf.pix?.total || 0)} · Dinheiro ${brl(pf.dinheiro?.total || 0)} · Link ${brl(pf.link_pagamento?.total || 0)}`)),
    h('label', { class: 'campo' }, 'Valor conferido em caixa (R$, opcional)', contado),
    h('label', { class: 'campo' }, 'Observação (opcional)', obs),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Confirmar fechamento e gerar PDF'))
  ));
}

async function modalVendaAvulsa(dataStr) {
  const [prods, barbs, receps] = await Promise.all([
    api('GET', '/api/produtos'),
    api('GET', '/api/barbeiros'),
    api('GET', '/api/recepcionistas'),
  ]);
  state.produtos = prods;
  state.barbeiros = barbs;
  state.recepcionistas = receps;
  if (!prods.length) { aviso('Cadastre produtos primeiro na aba Serviços e combos.', true); return; }
  if (!barbs.length && !receps.length) { aviso('Cadastre ao menos um barbeiro ou recepcionista na aba Equipe.', true); return; }

  const prodsCom = prods.filter((p) => p.categoria !== 'bebida');
  const prodsBeb = prods.filter((p) => p.categoria === 'bebida');
  const selProd = h('select', {},
    prodsCom.length ? h('optgroup', { label: 'Produtos (comissão 20%)' }, prodsCom.map((p) => h('option', { value: p.id }, `${p.nome} (${brl(p.preco)})`))) : null,
    prodsBeb.length ? h('optgroup', { label: 'Bebidas (sem comissão)' }, prodsBeb.map((p) => h('option', { value: p.id }, `${p.nome} (${brl(p.preco)})`))) : null
  );
  const qtd = h('input', { type: 'number', min: 1, max: 99, value: 1, required: true });
  const selVendedor = h('select', {},
    barbs.length ? h('optgroup', { label: 'Barbeiros (20%)' }, barbs.map((b) => h('option', { value: `barbeiro:${b.id}` }, b.nome))) : null,
    receps.length ? h('optgroup', { label: 'Recepcionistas (20%)' }, receps.map((r) => h('option', { value: `recepcionista:${r.id}` }, `${r.nome} (Recepcionista)`))) : null
  );
  const cliente = h('input', { maxlength: 100, placeholder: 'Nome do cliente (opcional)' });
  let formaSel = '';
  const formasWrap = h('div', { class: 'formas-grid' });
  const pintarFormas = () => {
    formasWrap.replaceChildren(...FORMAS_PAG.map(([v, l]) =>
      h('button', { type: 'button', class: 'forma-btn' + (formaSel === v ? ' sel' : ''), onclick: () => { formaSel = v; pintarFormas(); } }, l)
    ));
  };
  pintarFormas();
  const erro = h('p', { class: 'erro-form' });

  abrirModal(h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!formaSel) { erro.textContent = 'Selecione a forma de pagamento.'; return; }
      const [vTipo, vId] = selVendedor.value.split(':');
      try {
        await api('POST', '/api/vendas-produtos', {
          data: dataStr,
          produto_id: Number(selProd.value),
          quantidade: Math.max(1, Math.round(Number(qtd.value) || 1)),
          vendedor_tipo: vTipo,
          vendedor_id: Number(vId),
          forma_pagamento: formaSel,
          cliente_nome: cliente.value,
        });
        fecharModal(); aviso('Venda registrada no caixa.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Lançar venda de produto'),
    h('p', { class: 'modal-sub' }, `Caixa de ${dataCurta(dataStr)} · Comissão de 20% para o vendedor.`),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Produto', selProd),
      h('label', { class: 'campo' }, 'Quantidade', qtd)),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Vendedor', selVendedor),
      h('label', { class: 'campo' }, 'Cliente (opcional)', cliente)),
    h('p', { style: 'font-size:13px;color:var(--suave);font-weight:600;margin:0 0 8px' }, 'Forma de pagamento'),
    formasWrap,
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Registrar venda'))
  ));
}

function editorHorarios(iniciais) {
  const conj = new Set(iniciais || []);
  const campo = h('input', { type: 'time', class: 'entrada', 'aria-label': 'Novo horário' });
  const lista = h('div', { class: 'datas-fechadas' });
  const pintar = () => {
    const ord = [...conj].sort();
    lista.replaceChildren(
      ...(ord.length
        ? ord.map((hr) => h('span', { class: 'selo' },
            hr + ' ',
            h('button', { type: 'button', class: 'x-mini', 'aria-label': `Remover ${hr}`, onclick: () => { conj.delete(hr); pintar(); } }, '×')))
        : [h('span', { class: 'nota' }, 'Nenhum horário selecionado.')])
    );
  };
  const adicionar = () => {
    const v = (campo.value || '').slice(0, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return;
    conj.add(v);
    campo.value = '';
    pintar();
  };
  pintar();
  const el = h('div', {},
    h('div', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:8px' },
      campo,
      h('button', { type: 'button', class: 'btn sec mini', onclick: adicionar }, 'Adicionar horário')),
    lista);
  return { el, get: () => [...conj].sort() };
}

function modalHorariosGeral(ag, escopoInicial = 'dia') {
  const cfg = ag.config_agenda;
  const escopo = escopoInicial; // 'dia' ou 'padrao'
  const basePadrao = (state.config && state.config.slots) || ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
  const ativosIniciais = escopo === 'dia'
    ? (cfg.horarios_por_dia && Object.prototype.hasOwnProperty.call(cfg.horarios_por_dia, ag.data)
        ? cfg.horarios_por_dia[ag.data]
        : (ag.barbeiros.length
            ? [...new Set(ag.barbeiros.flatMap((b) => (ag.slots_por_barbeiro && ag.slots_por_barbeiro[String(b.id)]) || cfg.slots))]
            : cfg.slots))
    : cfg.slots;

  const liberados = new Set(ativosIniciais || []);
  const universo = new Set([...basePadrao, ...(cfg.slots || []), ...liberados]);
  const erro = h('p', { class: 'erro-form' });
  const gradeEl = h('div', { class: 'chips-bloq' });
  const campoHora = h('input', { type: 'time', class: 'entrada', 'aria-label': 'Adicionar horário extra' });

  const pintar = () => {
    const ord = [...universo].sort();
    gradeEl.replaceChildren(...ord.map((hr) => {
      const ok = liberados.has(hr);
      return h('button', {
        type: 'button',
        class: 'chip-bloq' + (ok ? ' liberado' : ' bloqueado'),
        'aria-pressed': String(ok),
        'data-hora': hr,
        title: ok ? `Clique para bloquear ${hr}` : `Clique para liberar ${hr}`,
        onclick: () => { if (liberados.has(hr)) liberados.delete(hr); else liberados.add(hr); pintar(); },
      }, ok ? `✓ ${hr}` : `✕ ${hr}`);
    }));
  };
  pintar();

  const restaurar = async () => {
    erro.textContent = '';
    try {
      await api('PUT', '/api/agenda/horarios-geral', { data: escopo === 'dia' ? ag.data : null, slots: null });
      fecharModal();
      aviso(escopo === 'dia' ? `Horários gerais de ${dataCurta(ag.data)} restaurados.` : 'Horários padrão da barbearia restaurados.');
      render();
    } catch (err) { erro.textContent = err.message; }
  };

  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      try {
        await api('PUT', '/api/agenda/horarios-geral', {
          data: escopo === 'dia' ? ag.data : null,
          slots: [...liberados].sort(),
        });
        fecharModal();
        aviso(escopo === 'dia'
          ? `Horários de ${dataCurta(ag.data)} atualizados para todos os barbeiros.`
          : 'Horários gerais da barbearia atualizados.');
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Bloquear ou liberar horários'),
    h('p', { class: 'modal-sub' }, escopo === 'dia'
      ? `Toque em um horário para bloquear (✕) ou liberar (✓) para todos os barbeiros em ${dataCurta(ag.data)}.`
      : 'Toque em um horário para bloquear (✕) ou liberar (✓) no padrão geral de todos os dias e barbeiros.'),
    h('div', { class: 'troca-modo' },
      h('button', { type: 'button', class: escopo === 'dia' ? 'ativa' : '', onclick: () => modalHorariosGeral(ag, 'dia') }, `Só em ${dataCurta(ag.data)}`),
      h('button', { type: 'button', class: escopo === 'padrao' ? 'ativa' : '', onclick: () => modalHorariosGeral(ag, 'padrao') }, 'Padrão geral')),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px' },
      h('button', { type: 'button', class: 'btn sec mini', onclick: () => { universo.forEach((hr) => liberados.add(hr)); pintar(); } }, 'Liberar todos'),
      h('button', { type: 'button', class: 'btn perigo mini', onclick: () => { liberados.clear(); pintar(); } }, 'Bloquear todos')),
    gradeEl,
    h('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:14px' },
      campoHora,
      h('button', {
        type: 'button', class: 'btn sec mini',
        onclick: () => {
          const v = (campoHora.value || '').slice(0, 5);
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return;
          universo.add(v);
          liberados.add(v);
          campoHora.value = '';
          pintar();
        },
      }, 'Adicionar horário')),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:18px' },
      escopo === 'dia' && ag.horarios_geral_dia ? h('button', { class: 'btn sec', type: 'button', onclick: restaurar }, 'Voltar ao padrão') : null,
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

function modalHorariosBarbeiro(ag, barbeiro, escopoInicial = 'dia') {
  const bid = String(barbeiro.id);
  const cfg = ag.config_agenda;
  const pers = (ag.personalizado_por_barbeiro && ag.personalizado_por_barbeiro[bid]) || {};
  const escopo = escopoInicial; // 'dia' ou 'padrao'
  const iniciais = escopo === 'dia'
    ? ((ag.slots_por_barbeiro && ag.slots_por_barbeiro[bid]) || cfg.slots)
    : ((cfg.horarios_barbeiro && cfg.horarios_barbeiro[bid]) || cfg.slots);
  const ed = editorHorarios(iniciais);
  const erro = h('p', { class: 'erro-form' });
  const podeRestaurar = escopo === 'dia' ? !!pers.dia : !!pers.padrao;

  const restaurar = async () => {
    erro.textContent = '';
    try {
      await api('PUT', '/api/agenda/horarios', { barbeiro_id: barbeiro.id, data: escopo === 'dia' ? ag.data : null, slots: null });
      fecharModal();
      aviso(escopo === 'dia' ? `Horários de ${barbeiro.nome} em ${dataCurta(ag.data)} voltaram ao padrão.` : `Horários padrão de ${barbeiro.nome} restaurados.`);
      render();
    } catch (err) { erro.textContent = err.message; }
  };

  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      try {
        await api('PUT', '/api/agenda/horarios', {
          barbeiro_id: barbeiro.id,
          data: escopo === 'dia' ? ag.data : null,
          slots: ed.get(),
        });
        fecharModal();
        aviso(escopo === 'dia' ? `Horários de ${barbeiro.nome} em ${dataCurta(ag.data)} salvos.` : `Horários padrão de ${barbeiro.nome} salvos.`);
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, `Horários de ${barbeiro.nome}`),
    h('p', { class: 'modal-sub' }, escopo === 'dia'
      ? `Ajuste os horários de ${barbeiro.nome} só para ${dataCurta(ag.data)} (${extenso(ag.data)}).`
      : `Ajuste os horários padrão de ${barbeiro.nome} para todos os dias (não altera os outros barbeiros).`),
    h('div', { class: 'troca-modo' },
      h('button', { type: 'button', class: escopo === 'dia' ? 'ativa' : '', onclick: () => modalHorariosBarbeiro(ag, barbeiro, 'dia') }, `Só em ${dataCurta(ag.data)}`),
      h('button', { type: 'button', class: escopo === 'padrao' ? 'ativa' : '', onclick: () => modalHorariosBarbeiro(ag, barbeiro, 'padrao') }, 'Padrão deste barbeiro')),
    ed.el,
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:18px' },
      podeRestaurar ? h('button', { class: 'btn sec', type: 'button', onclick: restaurar }, 'Voltar ao padrão') : null,
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar horários'))
  ));
}

function modalConfigAgenda(cfg) {
  const nomesDias = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const aberta = h('input', { type: 'checkbox', checked: !!cfg.agenda_aberta });
  const inicio = h('input', { type: 'date', value: cfg.agenda_inicio || '' });
  const diasSel = new Set(cfg.dias || [2, 3, 4, 5, 6]);
  const fechadas = new Set(cfg.datas_fechadas || []);
  const erro = h('p', { class: 'erro-form' });

  const checksDias = h('div', { class: 'dias-semana' }, nomesDias.map((rotulo, i) => {
    const cb = h('input', { type: 'checkbox', checked: diasSel.has(i) });
    const item = h('label', { class: 'dia-item' + (diasSel.has(i) ? ' sel' : '') }, cb, h('span', {}, rotulo));
    cb.addEventListener('change', () => {
      if (cb.checked) diasSel.add(i); else diasSel.delete(i);
      item.classList.toggle('sel', cb.checked);
    });
    return item;
  }));

  const novaData = h('input', { type: 'date', class: 'entrada' });
  const listaFechadas = h('div', { class: 'datas-fechadas' });
  const pintarFechadas = () => {
    const ord = [...fechadas].sort();
    listaFechadas.replaceChildren(
      ...(ord.length
        ? ord.map((d) => h('span', { class: 'selo' },
            dataCurta(d) + ' ',
            h('button', { type: 'button', class: 'x-mini', 'aria-label': `Liberar ${dataCurta(d)}`, onclick: () => { fechadas.delete(d); pintarFechadas(); } }, '×')))
        : [h('span', { class: 'nota' }, 'Nenhuma data avulsa bloqueada.')])
    );
  };
  pintarFechadas();

  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      try {
        await api('PUT', '/api/agenda/config', {
          agenda_aberta: aberta.checked,
          agenda_inicio: inicio.value || '',
          dias: [...diasSel].sort(),
          datas_fechadas: [...fechadas].sort(),
        });
        fecharModal();
        aviso('Configuração da agenda salva.');
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Abertura e fechamento da agenda'),
    h('p', { class: 'modal-sub' }, 'Controle quando os clientes podem agendar pelo link /agendar.'),
    h('label', { class: 'opcao' }, aberta,
      h('span', { class: 'n' }, 'Agenda online aberta', h('small', {}, 'Desmarque para fechar temporariamente os agendamentos online.'))),
    h('label', { class: 'campo', style: 'margin-top:14px' }, 'Liberar agendamentos online a partir de (opcional)', inicio),
    h('div', { style: 'margin-bottom:14px' },
      h('span', { style: 'display:block;font-size:13px;color:var(--suave);font-weight:600;margin-bottom:6px' }, 'Dias da semana com atendimento'),
      checksDias),
    h('div', { style: 'margin-bottom:14px' },
      h('span', { style: 'display:block;font-size:13px;color:var(--suave);font-weight:600;margin-bottom:6px' }, 'Bloquear datas específicas (folgas/feriados)'),
      h('div', { style: 'display:flex;gap:8px;align-items:center;margin-bottom:8px' },
        novaData,
        h('button', { type: 'button', class: 'btn sec mini', onclick: () => { if (novaData.value) { fechadas.add(novaData.value); novaData.value = ''; pintarFechadas(); } } }, 'Bloquear')),
      listaFechadas),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

// ───────── serviços, combos e produtos ─────────
async function telaServicos() {
  const [servicos, produtos] = await Promise.all([
    api('GET', '/api/servicos'),
    api('GET', '/api/produtos'),
  ]);
  state.servicos = servicos;
  state.produtos = produtos;
  const por = (c) => state.servicos.filter((s) => s.categoria === c);

  const acoes = (s) => h('span', { class: 'acoes-mini' },
    h('button', { class: 'btn sec mini', onclick: () => modalServico(s) }, 'Editar'),
    h('button', { class: 'btn perigo mini', 'aria-label': `Remover ${s.nome}`, onclick: async () => {
      if (!confirm(`Remover "${s.nome}" da tabela? Atendimentos já registrados continuam salvos.`)) return;
      try { await api('DELETE', `/api/servicos/${s.id}`); aviso('Serviço removido.'); render(); } catch (e) { aviso(e.message, true); }
    } }, 'Remover'));

  const acoesProd = (p) => h('span', { class: 'acoes-mini' },
    h('button', { class: 'btn sec mini', onclick: () => modalProduto(p) }, 'Editar'),
    h('button', { class: 'btn perigo mini', 'aria-label': `Remover ${p.nome}`, onclick: async () => {
      if (!confirm(`Remover "${p.nome}" da tabela de produtos? Vendas já registradas continuam salvas.`)) return;
      try { await api('DELETE', `/api/produtos/${p.id}`); aviso('Produto removido.'); render(); } catch (e) { aviso(e.message, true); }
    } }, 'Remover'));

  const precoServicoEl = (s) => {
    if (s.preco_qui_sab != null && s.preco_qui_sab !== s.preco) {
      return h('span', { class: 'preco preco-duplo' },
        h('span', {}, h('small', {}, 'Ter–Qua'), brl(s.preco)),
        h('span', { class: 'sub-preco' }, `Qui–Sáb ${brl(s.preco_qui_sab)}`));
    }
    return h('span', { class: 'preco' }, s.a_partir ? h('small', {}, 'a partir de') : null, brl(s.preco));
  };

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Serviços e combos'), h('p', { class: 'sub' }, 'Tabela de preços da Barbearia Premium. Produtos são adicionados apenas na conclusão do atendimento ou no caixa.')),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn sec', onclick: () => modalProduto(null) }, 'Novo produto'),
        h('button', { class: 'btn', onclick: () => modalServico(null) }, 'Novo serviço'))),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Procedimentos'),
      h('div', { class: 'lista-preco' }, por('procedimento').map((s) => h('div', { class: 'item-preco' },
        h('span', { class: 'nome' }, s.nome), h('span', { class: 'pontilhado' }),
        precoServicoEl(s), acoes(s))))),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Combos premium'),
      h('div', { class: 'combos' }, por('combo').map((s) => h('article', { class: 'combo' },
        h('h3', {}, s.nome),
        h('ul', {}, s.itens.map((i) => h('li', {}, i))),
        h('div', { class: 'rodape' }, h('span', { class: 'preco' }, brl(s.preco)), acoes(s)))))),
    por('assinatura').length ? h('section', { class: 'bloco' },
      h('h2', {}, 'Assinatura'),
      h('div', { class: 'combos' }, por('assinatura').map((s) => h('article', { class: 'combo' },
        h('h3', {}, s.nome),
        h('ul', {}, s.itens.map((i) => h('li', {}, i))),
        h('div', { class: 'rodape' }, h('span', { class: 'preco' }, brl(s.preco)), acoes(s)))))) : null,
    h('section', { class: 'bloco' },
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid var(--linha)' },
        h('div', {},
          h('h2', { style: 'margin:0;padding:0;border:0' }, 'Produtos'),
          h('p', { class: 'nota', style: 'margin:2px 0 0' }, 'Comissão de 20% para barbeiro ou recepcionista na venda.')),
        h('button', { class: 'btn sec mini', onclick: () => modalProduto(null, 'produto') }, '+ Novo produto')),
      state.produtos.filter((p) => p.categoria !== 'bebida').length
        ? h('div', { class: 'lista-preco' }, state.produtos.filter((p) => p.categoria !== 'bebida').map((p) => h('div', { class: 'item-preco' },
            h('span', { class: 'nome' }, p.nome), h('span', { class: 'pontilhado' }),
            h('span', { class: 'preco' }, brl(p.preco)), acoesProd(p))))
        : h('div', { class: 'vazio' }, 'Nenhum produto comissionado cadastrado.')),
    h('section', { class: 'bloco' },
      h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid var(--linha)' },
        h('div', {},
          h('h2', { style: 'margin:0;padding:0;border:0' }, 'Bebidas'),
          h('p', { class: 'nota', style: 'margin:2px 0 0' }, 'Subtópico não comissionado — não gera comissão para nenhum membro da equipe.')),
        h('button', { class: 'btn sec mini', onclick: () => modalProduto(null, 'bebida') }, '+ Nova bebida')),
      state.produtos.filter((p) => p.categoria === 'bebida').length
        ? h('div', { class: 'lista-preco' }, state.produtos.filter((p) => p.categoria === 'bebida').map((p) => h('div', { class: 'item-preco' },
            h('span', { class: 'nome' }, p.nome), h('span', { class: 'pontilhado' }),
            h('span', { class: 'preco' }, brl(p.preco)), acoesProd(p))))
        : h('div', { class: 'vazio' }, 'Nenhuma bebida cadastrada.'))
  );
}

function modalServico(s) {
  const nome = h('input', { required: true, maxlength: 80, value: s ? s.nome : '' });
  const preco = h('input', { required: true, inputmode: 'decimal', value: s ? reais(s.preco) : '' });
  const precoQuiSab = h('input', {
    inputmode: 'decimal',
    placeholder: 'Opcional (se diferente)',
    value: s && s.preco_qui_sab != null ? reais(s.preco_qui_sab) : '',
  });
  const cat = h('select', { disabled: !!s }, [['procedimento', 'Procedimento'], ['combo', 'Combo'], ['assinatura', 'Assinatura']]
    .map(([v, t]) => h('option', { value: v, selected: s && s.categoria === v }, t)));
  const ap = h('input', { type: 'checkbox', checked: !!(s && s.a_partir) });
  const itens = h('textarea', {}, s ? s.itens.join('\n') : '');
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      const c = lerReais(preco.value);
      if (!Number.isFinite(c)) { erro.textContent = 'Informe um preço válido.'; return; }
      let cQuiSab = null;
      if (precoQuiSab.value.trim()) {
        cQuiSab = lerReais(precoQuiSab.value);
        if (!Number.isFinite(cQuiSab) || cQuiSab < 0) { erro.textContent = 'Preço de quinta a sábado inválido.'; return; }
      }
      const corpo = {
        nome: nome.value, preco: c, preco_qui_sab: cQuiSab,
        categoria: cat.value, a_partir: ap.checked, itens: itens.value.split('\n'),
      };
      try {
        if (s) await api('PUT', `/api/servicos/${s.id}`, corpo); else await api('POST', '/api/servicos', corpo);
        fecharModal(); aviso('Serviço salvo.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, s ? 'Editar serviço' : 'Novo serviço'),
    h('p', { class: 'modal-sub' }, 'Para serviços com valor diferenciado no fim de semana, informe o preço de Quinta a Sábado.'),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Preço padrão / Ter–Qua (R$)', preco),
      h('label', { class: 'campo' }, 'Preço Qui–Sáb (R$, opcional)', precoQuiSab)),
    h('label', { class: 'campo' }, 'Tipo', cat),
    h('label', { class: 'opcao' }, ap, h('span', { class: 'n' }, 'Preço "a partir de"', h('small', {}, 'O valor pode ser ajustado na hora do atendimento.'))),
    h('label', { class: 'campo' }, 'O que inclui (um item por linha, para combos e assinatura)', itens),
    erro,
    h('div', { class: 'btns', style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

function modalProduto(p, categoriaInicial = 'produto') {
  const nome = h('input', { required: true, maxlength: 80, value: p ? p.nome : '' });
  const preco = h('input', { required: true, inputmode: 'decimal', value: p ? reais(p.preco) : '' });
  const catAtual = p ? (p.categoria || 'produto') : categoriaInicial;
  const cat = h('select', {},
    h('option', { value: 'produto', selected: catAtual !== 'bebida' }, 'Produto (comissão 20%)'),
    h('option', { value: 'bebida', selected: catAtual === 'bebida' }, 'Bebida (sem comissão)')
  );
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      const c = lerReais(preco.value);
      if (!Number.isFinite(c) || c < 0) { erro.textContent = 'Informe um preço válido.'; return; }
      try {
        if (p) await api('PUT', `/api/produtos/${p.id}`, { nome: nome.value, preco: c, categoria: cat.value });
        else await api('POST', '/api/produtos', { nome: nome.value, preco: c, categoria: cat.value });
        fecharModal(); aviso(cat.value === 'bebida' ? 'Bebida salva.' : 'Produto salvo.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, p ? (catAtual === 'bebida' ? 'Editar bebida' : 'Editar produto') : (catAtual === 'bebida' ? 'Nova bebida' : 'Novo produto')),
    h('p', { class: 'modal-sub' }, 'Produtos geram 20% de comissão para o vendedor. Itens em Bebidas não geram comissão.'),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Preço (R$)', preco),
      h('label', { class: 'campo' }, 'Subtópico', cat)),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

// ───────── equipe (barbeiros e recepcionistas) ─────────
async function telaBarbeiros() {
  const [barbs, receps] = await Promise.all([
    api('GET', '/api/barbeiros'),
    api('GET', '/api/recepcionistas'),
  ]);
  state.barbeiros = barbs;
  state.recepcionistas = receps;

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Equipe'),
        h('p', { class: 'sub' }, 'Cadastre barbeiros (com agenda própria e comissão escalonada) e recepcionistas (20% sobre venda de produtos).')),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        h('button', { class: 'btn sec', onclick: () => modalRecepcionista(null) }, 'Novo recepcionista'),
        h('button', { class: 'btn', onclick: () => modalBarbeiro(null) }, 'Novo barbeiro'))),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Barbeiros'),
      state.barbeiros.length
        ? h('div', { class: 'barbeiros' }, state.barbeiros.map(cartaoBarbeiro))
        : h('div', { class: 'vazio' }, 'Nenhum barbeiro cadastrado. Cadastre o primeiro para abrir a agenda.')),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Recepcionistas'),
      state.recepcionistas.length
        ? h('div', { class: 'barbeiros' }, state.recepcionistas.map(cartaoRecepcionista))
        : h('div', { class: 'vazio' }, 'Nenhum recepcionista cadastrado ainda. ',
            h('button', { class: 'btn sec mini', onclick: () => modalRecepcionista(null) }, 'Cadastrar recepcionista')))
  );
}

function cartaoRecepcionista(r) {
  return h('article', { class: 'barbeiro' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
      h('h3', {}, r.nome),
      h('span', { class: 'selo ok' }, '20% produtos')),
    h('p', {}, r.telefone || 'Telefone não informado'),
    h('div', { class: 'acoes' },
      h('button', { class: 'btn sec mini', onclick: () => modalRecepcionista(r) }, 'Editar'),
      h('button', { class: 'btn perigo mini', onclick: async () => {
        if (!confirm(`Remover ${r.nome}? As vendas e comissões já registradas continuam salvas.`)) return;
        try { await api('DELETE', `/api/recepcionistas/${r.id}`); aviso('Recepcionista removido.'); render(); }
        catch (e) { aviso(e.message, true); }
      } }, 'Remover'))
  );
}

function modalRecepcionista(r) {
  const nome = h('input', { required: true, maxlength: 80, value: r ? r.nome : '' });
  const tel = h('input', {
    type: 'tel', maxlength: 30, value: r ? r.telefone || '' : '',
    oninput: (e) => { e.target.value = mascaraTelefone(e.target.value); },
  });
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      try {
        if (r) await api('PUT', `/api/recepcionistas/${r.id}`, { nome: nome.value, telefone: tel.value });
        else await api('POST', '/api/recepcionistas', { nome: nome.value, telefone: tel.value });
        fecharModal(); aviso('Recepcionista salvo.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, r ? 'Editar recepcionista' : 'Novo recepcionista'),
    h('p', { class: 'modal-sub' }, 'Recebe 20% de comissão sobre cada produto vendido.'),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('label', { class: 'campo' }, 'Telefone (opcional)', tel),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

function cartaoBarbeiro(b) {
  const conectar = async () => {
    try { const { url } = await api('GET', `/api/google/url?barbeiro_id=${b.id}`); location.href = url; }
    catch (e) { aviso(e.message, true); }
  };
  return h('article', { class: 'barbeiro' },
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' },
      h('h3', {}, b.nome),
      b.google_conectado ? h('span', { class: 'selo ok' }, 'Google Agenda conectado') : h('span', { class: 'selo' }, 'Sem Google Agenda')),
    h('p', {}, b.email_google || 'E-mail Google não informado'),
    h('p', {}, b.telefone || 'Telefone não informado'),
    h('div', { class: 'acoes' },
      h('button', { class: 'btn sec mini', onclick: () => { state.data = hoje(); irPara('agenda'); } }, 'Ver agenda'),
      h('button', { class: 'btn sec mini', onclick: () => modalBarbeiro(b) }, 'Editar'),
      b.google_conectado
        ? h('button', { class: 'btn sec mini', onclick: async () => { await api('POST', `/api/google/desconectar/${b.id}`); aviso('Google Agenda desconectado.'); render(); } }, 'Desconectar Google')
        : h('button', { class: 'btn mini', disabled: !state.config.google_configurado || !b.email_google, title: !state.config.google_configurado ? 'O servidor ainda não tem as chaves do Google (veja o README).' : !b.email_google ? 'Cadastre o e-mail Google primeiro.' : '', onclick: conectar }, 'Conectar Google Agenda'),
      h('button', { class: 'btn perigo mini', onclick: async () => {
        if (!confirm(`Remover ${b.nome}? Os atendimentos e comissões dele continuam salvos.`)) return;
        try { await api('DELETE', `/api/barbeiros/${b.id}`); aviso('Barbeiro removido.'); render(); } catch (e) { aviso(e.message, true); }
      } }, 'Remover')),
    !state.config.google_configurado ? h('p', { style: 'font-size:12px;margin-top:12px' }, 'Integração com Google ainda não configurada no servidor.') : null
  );
}

function modalBarbeiro(b) {
  const nome = h('input', { required: true, maxlength: 80, value: b ? b.nome : '' });
  const tel = h('input', { type: 'tel', maxlength: 30, value: b ? b.telefone || '' : '' });
  const email = h('input', { type: 'email', maxlength: 120, value: b ? b.email_google || '' : '', placeholder: 'nome@gmail.com' });
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const corpo = { nome: nome.value, telefone: tel.value, email_google: email.value };
      try {
        if (b) await api('PUT', `/api/barbeiros/${b.id}`, corpo); else await api('POST', '/api/barbeiros', corpo);
        fecharModal(); aviso('Barbeiro salvo.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, b ? 'Editar barbeiro' : 'Novo barbeiro'),
    h('p', { class: 'modal-sub' }, ' '),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('label', { class: 'campo' }, 'Telefone (opcional)', tel),
    h('label', { class: 'campo' }, 'E-mail Google (para a Google Agenda)', email),
    b ? h('p', { class: 'modal-sub', style: 'font-size:13px' }, 'Se trocar o e-mail, será preciso conectar o Google Agenda de novo.') : null,
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

// ───────── clientes ─────────
async function telaClientes() {
  const link = `${location.origin}/agendar`;
  const busca = h('input', {
    type: 'search', class: 'entrada', placeholder: 'Buscar por nome ou celular', value: state.buscaCliente || '', 'aria-label': 'Buscar cliente',
    oninput: (e) => {
      state.buscaCliente = e.target.value;
      clearTimeout(telaClientes.t);
      telaClientes.t = setTimeout(carregar, 300); // só recarrega a lista, sem perder o foco do campo
    },
  });
  const lista = h('div', {});

  async function carregar() {
    const n = (telaClientes.pedido = (telaClientes.pedido || 0) + 1);
    let rows;
    try { rows = await api('GET', `/api/clientes?busca=${encodeURIComponent(state.buscaCliente || '')}`); }
    catch (e) { if (e.message !== 'Faça login.') lista.replaceChildren(h('div', { class: 'vazio' }, e.message)); return; }
    if (n !== telaClientes.pedido) return;
    lista.replaceChildren(rows.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Cliente', 'Celular', 'Nascimento', 'Atendimentos', 'Próximos', 'Último atendimento', 'Total gasto', '']
            .map((x, i) => h('th', { class: i >= 3 && i !== 5 && i !== 7 ? 'num' : '' }, x)))),
          h('tbody', {}, rows.map((c) => h('tr', { class: 'clicavel', tabindex: 0, onclick: () => modalCliente(c.id), onkeydown: (e) => { if (e.key === 'Enter') modalCliente(c.id); } },
            h('td', {}, c.nome),
            h('td', {}, c.telefone),
            h('td', {}, c.data_nascimento ? dataCurta(c.data_nascimento) : '—'),
            h('td', { class: 'num' }, c.concluidos),
            h('td', { class: 'num' }, c.proximos),
            h('td', {}, c.ultimo ? dataCurta(c.ultimo) : '—'),
            h('td', { class: 'num ouro' }, brl(c.total_gasto)),
            h('td', {}, h('button', {
              type: 'button',
              class: 'btn perigo mini',
              onclick: async (e) => {
                e.stopPropagation();
                if (!confirm(`Excluir o cliente ${c.nome}? Os atendimentos já registrados no caixa e nas comissões continuam salvos.`)) return;
                try {
                  await api('DELETE', `/api/clientes/${c.id}`);
                  aviso(`Cliente ${c.nome} excluído.`);
                  await carregar();
                } catch (err) { aviso(err.message, true); }
              },
            }, 'Excluir')))))))
      : h('div', { class: 'vazio' }, state.buscaCliente ? 'Nenhum cliente encontrado.' : 'Nenhum cliente ainda. Cadastre pelo botão acima ou envie o link /agendar.'));
  }

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Clientes'),
        h('p', { class: 'sub' }, 'Ficha de cada cliente com histórico de atendimentos. Envie o link ao lado para agendamentos online.')),
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
        h('button', { class: 'btn', onclick: () => modalNovoCliente() }, 'Novo cliente'),
        h('div', { class: 'link-agendar' },
          h('code', {}, link),
          h('button', { class: 'btn sec mini', onclick: async () => {
            try { await navigator.clipboard.writeText(link); aviso('Link copiado.'); } catch { prompt('Copie o link:', link); }
          } }, 'Copiar link'),
          h('a', { class: 'btn sec mini', href: '/agendar', target: '_blank', rel: 'noopener', style: 'text-decoration:none' }, 'Abrir')))),
    h('div', { style: 'margin-bottom:16px;max-width:420px' }, busca),
    lista
  );
  await carregar();
}

function modalNovoCliente() {
  const nome = h('input', { required: true, maxlength: 100, placeholder: 'Nome completo' });
  const tel = h('input', {
    type: 'tel', inputmode: 'tel', required: true, maxlength: 16, placeholder: '(11) 91234-5678',
    oninput: (e) => { e.target.value = mascaraTelefone(e.target.value); },
  });
  const nasc = h('input', { type: 'date', required: true, max: hoje() });
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!nome.value.trim()) { erro.textContent = 'Informe o nome do cliente.'; return nome.focus(); }
      if (tel.value.replace(/\D/g, '').length < 10) { erro.textContent = 'Informe um telefone válido com DDD.'; return tel.focus(); }
      if (!nasc.value) { erro.textContent = 'Informe a data de nascimento.'; return nasc.focus(); }
      try {
        await api('POST', '/api/clientes', { nome: nome.value, telefone: tel.value, data_nascimento: nasc.value });
        fecharModal(); aviso('Cliente cadastrado.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Novo cliente'),
    h('p', { class: 'modal-sub' }, 'Informe nome, telefone e data de nascimento.'),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Telefone (com DDD)', tel),
      h('label', { class: 'campo' }, 'Data de nascimento', nasc)),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Cadastrar'))
  ));
}

async function modalCliente(id) {
  let d;
  try { d = await api('GET', `/api/clientes/${id}`); } catch (e) { if (e.message !== 'Faça login.') aviso(e.message, true); return; }
  const { cliente: c, agendamentos } = d;
  const hojeStr = hoje();
  const ord = [...agendamentos].sort((a, b) => (b.data + b.horario).localeCompare(a.data + a.horario));
  const concluidos = agendamentos.filter((a) => a.status === 'concluido');
  const proximos = agendamentos.filter((a) => a.status === 'agendado' && a.data >= hojeStr);
  const situacao = { agendado: 'Agendado', concluido: 'Concluído', cancelado: 'Cancelado' };

  const nome = h('input', { required: true, maxlength: 100, value: c.nome });
  const tel = h('input', {
    type: 'tel', maxlength: 20, value: c.telefone,
    oninput: (e) => { e.target.value = mascaraTelefone(e.target.value); },
  });
  const nasc = h('input', { type: 'date', value: c.data_nascimento || '', max: hoje() });
  const erro = h('p', { class: 'erro-form' });

  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      try {
        await api('PUT', `/api/clientes/${c.id}`, { nome: nome.value, telefone: tel.value, data_nascimento: nasc.value || null });
        fecharModal();
        aviso('Cliente salvo.');
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, c.nome),
    h('p', { class: 'modal-sub' }, `${c.telefone}` + (c.data_nascimento ? ` · Nasc.: ${dataCurta(c.data_nascimento)}` : '') + ` · cliente desde ${dataCurta(c.criado_em.slice(0, 10))}`),
    h('div', { class: 'mini-totais' },
      h('span', {}, h('strong', {}, concluidos.length), 'atendimentos'),
      h('span', {}, h('strong', {}, proximos.length), 'agendados'),
      h('span', {}, h('strong', {}, brl(concluidos.reduce((s, a) => s + a.total, 0))), 'gastos')),
    h('h3', { style: 'margin-bottom:8px' }, 'Atendimentos'),
    ord.length
      ? h('div', { class: 'tabela-wrap', style: 'margin-bottom:20px' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Data', 'Hora', 'Barbeiro', 'Serviços', 'Total', 'Situação'].map((x, i) => h('th', { class: i === 4 ? 'num' : '' }, x)))),
          h('tbody', {}, ord.map((a) => h('tr', { class: a.status === 'cancelado' ? 'riscado' : '' },
            h('td', {}, dataCurta(a.data)), h('td', {}, a.horario), h('td', {}, a.barbeiro_nome),
            h('td', {}, a.itens.map((i) => i.nome).join(', ')), h('td', { class: 'num' }, brl(a.total)),
            h('td', {}, (situacao[a.status] || a.status) + (a.forma_pagamento ? ` · ${nomeForma(a.forma_pagamento)}` : '')))))))
      : h('p', { class: 'nota', style: 'margin-bottom:20px' }, 'Nenhum atendimento ainda.'),
    h('h3', { style: 'margin-bottom:8px' }, 'Dados'),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Celular', tel),
      h('label', { class: 'campo' }, 'Data de nascimento', nasc)),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap;align-items:center' },
      h('button', {
        class: 'btn perigo',
        type: 'button',
        onclick: async () => {
          if (!confirm(`Excluir o cliente ${c.nome}? Os atendimentos já registrados no caixa e nas comissões continuam salvos.`)) return;
          try {
            await api('DELETE', `/api/clientes/${c.id}`);
            fecharModal();
            aviso(`Cliente ${c.nome} excluído.`);
            render();
          } catch (err) { erro.textContent = err.message; }
        },
      }, 'Excluir cliente'),
      h('div', { style: 'display:flex;gap:8px' },
        h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Fechar'),
        h('button', { class: 'btn', type: 'submit' }, 'Salvar')))
  ));
}

// ───────── estoque ─────────
function dataHoraBr(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function telaEstoque() {
  const est = await api('GET', '/api/estoque');
  const produtos = est.produtos || [];
  const bebidas = est.bebidas || [];
  const extrato = est.extrato || [];

  const totalDispProds = produtos.reduce((s, p) => s + Number(p.estoque || 0), 0);
  const totalDispBebs = bebidas.reduce((s, p) => s + Number(p.estoque || 0), 0);
  const totalVendidos = [...produtos, ...bebidas].reduce((s, p) => s + Number(p.total_vendido || 0), 0);
  const zerados = [...produtos, ...bebidas].filter((p) => Number(p.estoque || 0) <= 0).length;

  const seloEstoque = (qtd) => {
    const n = Number(qtd || 0);
    if (n <= 0) return h('span', { class: 'selo estoque-zero' }, `${n} un.`);
    if (n <= 3) return h('span', { class: 'selo estoque-baixo' }, `${n} un.`);
    return h('span', { class: 'selo ok' }, `${n} un.`);
  };

  const montarTabela = (lista, vazioMsg) => (lista.length
    ? h('div', { class: 'tabela-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Item', 'Preço', 'Vendidos (histórico)', 'Disponível em estoque', 'Ações']
          .map((x, i) => h('th', { class: i >= 1 && i <= 3 ? 'num' : '' }, x)))),
        h('tbody', {}, lista.map((p) => h('tr', {},
          h('td', {}, h('strong', {}, p.nome)),
          h('td', { class: 'num' }, brl(p.preco)),
          h('td', { class: 'num' }, `${p.total_vendido || 0} un.`),
          h('td', { class: 'num' }, seloEstoque(p.estoque)),
          h('td', {},
            h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
              h('button', { class: 'btn mini', onclick: () => modalAjusteEstoque(p, 'entrada') }, '+ Entrada'),
              h('button', { class: 'btn sec mini', onclick: () => modalAjusteEstoque(p, 'definir') }, 'Ajustar'))))))))
    : h('div', { class: 'vazio' }, vazioMsg));

  // Extrato com busca por produto/cliente e filtro de categoria
  state.estoqueFiltroCat = state.estoqueFiltroCat || 'todos';
  state.estoqueBusca = state.estoqueBusca || '';
  const extratoWrap = h('div', {});

  const pintarExtrato = () => {
    const q = (state.estoqueBusca || '').trim().toLowerCase();
    const cat = state.estoqueFiltroCat;
    const filtrados = extrato.filter((v) => {
      if (cat !== 'todos' && v.categoria !== cat) return false;
      if (!q) return true;
      return String(v.nome || '').toLowerCase().includes(q)
        || String(v.cliente_nome || '').toLowerCase().includes(q)
        || String(v.vendedor_nome || '').toLowerCase().includes(q);
    });
    extratoWrap.replaceChildren(filtrados.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Data', 'Cliente', 'Item', 'Tipo', 'Qtd', 'Vendedor', 'Pagamento', 'Total']
            .map((x, i) => h('th', { class: i === 4 || i === 7 ? 'num' : '' }, x)))),
          h('tbody', {}, filtrados.map((v) => h('tr', {},
            h('td', {}, dataCurta(v.data)),
            h('td', {}, v.cliente_nome || 'Venda avulsa'),
            h('td', {}, v.nome),
            h('td', {}, h('span', { class: 'selo' }, v.categoria === 'bebida' ? 'Bebida' : 'Produto')),
            h('td', { class: 'num' }, v.quantidade),
            h('td', {}, v.vendedor_nome || '—'),
            h('td', {}, nomeForma(v.forma_pagamento)),
            h('td', { class: 'num ouro' }, brl(v.total)))))))
      : h('div', { class: 'vazio' }, extrato.length ? 'Nenhuma venda encontrada para o filtro informado.' : 'Nenhuma venda de produto ou bebida registrada ainda.'));
  };
  pintarExtrato();

  const buscaInput = h('input', {
    type: 'search', class: 'entrada', placeholder: 'Filtrar por produto ou cliente...', value: state.estoqueBusca,
    oninput: (e) => { state.estoqueBusca = e.target.value; pintarExtrato(); },
  });

  const filtroCat = h('div', { class: 'troca-modo', style: 'margin:0' },
    [['todos', 'Todos'], ['produto', 'Produtos'], ['bebida', 'Bebidas']].map(([v, l]) =>
      h('button', {
        type: 'button',
        class: state.estoqueFiltroCat === v ? 'ativa' : '',
        onclick: (e) => {
          state.estoqueFiltroCat = v;
          e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.classList.remove('ativa'));
          e.currentTarget.classList.add('ativa');
          pintarExtrato();
        },
      }, l)));

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Estoque'),
        h('p', { class: 'sub' }, 'Controle de produtos e bebidas disponíveis para venda. Cada venda desconta automaticamente do estoque (incluindo o histórico já registrado).')),
      h('button', { class: 'btn sec', onclick: () => { irPara('servicos'); } }, 'Cadastrar itens')),
    h('div', { class: 'totais' },
      h('div', { class: 'total destaque' }, h('span', {}, 'Produtos em estoque'), h('strong', {}, `${totalDispProds} un.`)),
      h('div', { class: 'total' }, h('span', {}, 'Bebidas em estoque'), h('strong', {}, `${totalDispBebs} un.`)),
      h('div', { class: 'total' }, h('span', {}, 'Total vendido (histórico)'), h('strong', {}, `${totalVendidos} un.`)),
      h('div', { class: 'total' }, h('span', {}, 'Itens zerados / negativos'), h('strong', {}, String(zerados)))),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Produtos'),
      h('p', { class: 'nota', style: 'margin:0 0 12px' }, 'Produtos comissionados (20%). Use "+ Entrada" quando chegar reposição ou "Ajustar" para informar a contagem física atual.'),
      montarTabela(produtos, 'Nenhum produto cadastrado.')),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Bebidas'),
      h('p', { class: 'nota', style: 'margin:0 0 12px' }, 'Bebidas (sem comissão). O estoque é descontado tanto nos atendimentos quanto nas vendas avulsas.'),
      montarTabela(bebidas, 'Nenhuma bebida cadastrada.')),
    h('section', { class: 'bloco' },
      h('div', { class: 'cabeca', style: 'margin-bottom:12px' },
        h('div', {}, h('h2', { style: 'margin:0' }, `Extrato de compras (${extrato.length})`),
          h('p', { class: 'nota', style: 'margin:4px 0 0' }, 'Histórico completo com datas e clientes que compraram cada produto ou bebida.')),
        h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, buscaInput, filtroCat)),
      extratoWrap)
  );
}

function modalAjusteEstoque(item, modo) {
  const isEntrada = modo === 'entrada';
  const qtd = h('input', {
    type: 'number', required: true,
    value: isEntrada ? '1' : String(item.estoque || 0),
    min: isEntrada ? '1' : '-9999',
    max: '99999',
  });
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      const n = Math.round(Number(qtd.value));
      if (!Number.isFinite(n) || (isEntrada && n <= 0)) {
        erro.textContent = isEntrada ? 'Informe uma quantidade maior que zero.' : 'Informe uma quantidade válida.';
        return;
      }
      try {
        await api('PUT', `/api/estoque/${item.id}`, isEntrada ? { delta: n } : { estoque: n });
        fecharModal();
        aviso(isEntrada ? `Adicionadas ${n} un. ao estoque de ${item.nome}.` : `Estoque de ${item.nome} atualizado para ${n} un.`);
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, isEntrada ? `Entrada de estoque · ${item.nome}` : `Ajustar estoque · ${item.nome}`),
    h('p', { class: 'modal-sub' }, `Estoque atual: ${item.estoque || 0} un. · Total já vendido: ${item.total_vendido || 0} un.`),
    h('label', { class: 'campo' }, isEntrada ? 'Quantidade a adicionar (unidades)' : 'Quantidade disponível atual (unidades)', qtd),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

// ───────── comissões ─────────
function modalPagarComissao({ membro_tipo, membro_id, membro_nome, valor, de, ate }) {
  const obs = h('textarea', { maxlength: 250, placeholder: 'Ex.: Pago via Pix, dinheiro, fechamento semanal... (opcional)' });
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      try {
        await api('POST', '/api/comissoes/pagar', {
          de, ate, membro_tipo, membro_id, observacao: obs.value,
        });
        fecharModal();
        aviso(`Comissão de ${membro_nome} (${brl(valor)}) paga e zerada com sucesso.`);
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, 'Confirmar pagamento de comissão'),
    h('p', { class: 'modal-sub' }, 'Ao confirmar, o saldo de comissão pendente será zerado e o pagamento ficará registrado no extrato abaixo.'),
    h('div', { class: 'prod-add-box' },
      h('p', { style: 'margin:0 0 6px' }, h('strong', {}, `Beneficiário: ${membro_nome}`)),
      h('p', { class: 'nota', style: 'margin:0 0 6px' }, `Período: ${dataCurta(de)} até ${dataCurta(ate)}`),
      h('p', { style: 'margin:0;font-size:18px;font-weight:700;color:var(--ouro-claro)' }, `Valor a pagar: ${brl(valor)}`)),
    h('label', { class: 'campo' }, 'Observação (opcional)', obs),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Confirmar pagamento'))
  ));
}

async function telaComissoes() {
  const agora = hoje();
  state.de = state.de || inicioDoMes(agora);
  state.ate = state.ate || agora;
  state.comissaoMembro = state.comissaoMembro || 'todos';
  const rel = await api('GET', `/api/relatorio?de=${state.de}&ate=${state.ate}`);
  const t = rel.totais;
  const pagamentos = rel.pagamentos_comissoes || [];

  // Valida se o membro selecionado ainda existe no relatório
  let membroSel = null;
  if (state.comissaoMembro !== 'todos') {
    const [mTipo, mIdStr] = state.comissaoMembro.split(':');
    const mId = Number(mIdStr);
    if (mTipo === 'barbeiro') {
      const b = rel.barbeiros.find((x) => x.id === mId);
      if (b) membroSel = { tipo: 'barbeiro', dados: b };
    } else if (mTipo === 'recepcionista') {
      const r = rel.recepcionistas.find((x) => x.id === mId);
      if (r) membroSel = { tipo: 'recepcionista', dados: r };
    }
    if (!membroSel) state.comissaoMembro = 'todos';
  }

  const selecionarMembro = (chave) => { state.comissaoMembro = chave; render(); };

  const filtro = h('div', { class: 'nav-dia' },
    h('input', { type: 'date', class: 'entrada', value: state.de, 'aria-label': 'Data inicial', onchange: (e) => { if (e.target.value) { state.de = e.target.value; render(); } } }),
    h('span', {}, 'até'),
    h('input', { type: 'date', class: 'entrada', value: state.ate, 'aria-label': 'Data final', onchange: (e) => { if (e.target.value) { state.ate = e.target.value; render(); } } }),
    h('button', { class: 'btn sec', onclick: () => { state.de = inicioDoMes(hoje()); state.ate = hoje(); render(); } }, 'Este mês'),
    h('button', {
      class: 'btn',
      disabled: t.comissao <= 0,
      title: t.comissao <= 0 ? 'Não há comissões pendentes no período' : 'Pagar e zerar todas as comissões pendentes do período',
      onclick: () => modalPagarComissao({ membro_tipo: 'todos', membro_id: null, membro_nome: 'Toda a equipe', valor: t.comissao, de: state.de, ate: state.ate }),
    }, 'Pagar comissões'));

  const faixasBar = h('div', { class: 'faixas-bar' },
    h('span', { class: 'faixa-pill' }, 'Até R$ 3.299', h('strong', {}, '40%')),
    h('span', { class: 'faixa-pill' }, 'R$ 3.300 a R$ 4.299', h('strong', {}, '42%')),
    h('span', { class: 'faixa-pill' }, 'A partir de R$ 4.300', h('strong', {}, '45%')),
    h('span', { class: 'faixa-pill' }, 'Produtos (barbeiro / recepcionista)', h('strong', {}, `${rel.comissao_produto_percent}%`))
  );

  // Barra de seleção de membro da equipe
  const seletorEquipe = h('section', { class: 'bloco' },
    h('h2', {}, 'Selecionar membro da equipe'),
    h('p', { class: 'nota', style: 'margin:0 0 12px' }, 'Escolha um barbeiro ou recepcionista para ver o detalhamento individual em ordem cronológica, faturamento, comissão e pagar individualmente.'),
    h('div', { class: 'membros-pills' },
      h('button', {
        type: 'button',
        class: 'membro-pill' + (state.comissaoMembro === 'todos' ? ' sel' : ''),
        onclick: () => selecionarMembro('todos'),
      }, 'Toda a equipe'),
      ...rel.barbeiros.map((b) => h('button', {
        type: 'button',
        class: 'membro-pill' + (state.comissaoMembro === `barbeiro:${b.id}` ? ' sel' : ''),
        onclick: () => selecionarMembro(`barbeiro:${b.id}`),
      }, `${b.nome} `, h('small', {}, `Barbeiro · ${brl(b.comissao)}`))),
      ...rel.recepcionistas.map((r) => h('button', {
        type: 'button',
        class: 'membro-pill' + (state.comissaoMembro === `recepcionista:${r.id}` ? ' sel' : ''),
        onclick: () => selecionarMembro(`recepcionista:${r.id}`),
      }, `${r.nome} `, h('small', {}, `Recepção · ${brl(r.comissao_produtos)}`))))
  );

  // Painel individual quando um membro está selecionado
  let painelMembro = null;
  if (membroSel) {
    const isBarb = membroSel.tipo === 'barbeiro';
    const m = membroSel.dados;
    const comPendente = isBarb ? m.comissao : m.comissao_produtos;
    const fatMembro = isBarb ? m.faturado : m.faturado_produtos;

    // Serviços prestados em ordem cronológica (apenas barbeiros)
    const servsCrono = isBarb
      ? rel.atendimentos
          .filter((a) => a.barbeiro_id === m.id && a.status === 'concluido')
          .sort((a, b) => (a.data + a.horario).localeCompare(b.data + b.horario))
      : [];

    // Produtos vendidos em ordem cronológica
    const prodsCrono = rel.vendas_produtos
      .filter((v) => v.vendedor_tipo === membroSel.tipo && v.vendedor_id === m.id)
      .sort((a, b) => (a.data.localeCompare(b.data)) || (a.id - b.id));

    const totalQtdProds = prodsCrono.reduce((s, v) => s + Number(v.quantidade || 0), 0);

    painelMembro = h('section', { class: 'bloco membro-detalhe' },
      h('div', { class: 'cabeca', style: 'margin-bottom:14px' },
        h('div', {},
          h('h2', { style: 'margin:0' }, m.nome),
          h('p', { class: 'nota', style: 'margin:4px 0 0' }, isBarb
            ? `Barbeiro · Faixa atual ${m.comissao_percent}% (próximo mês: ${m.proxima_faixa_percent}%)`
            : `Recepcionista · ${rel.comissao_produto_percent}% sobre produtos comissionados`)),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
          h('button', {
            class: 'btn',
            disabled: comPendente <= 0,
            onclick: () => modalPagarComissao({
              membro_tipo: membroSel.tipo,
              membro_id: m.id,
              membro_nome: m.nome,
              valor: comPendente,
              de: state.de,
              ate: state.ate,
            }),
          }, `Pagar comissão (${brl(comPendente)})`),
          h('button', { class: 'btn sec', onclick: () => selecionarMembro('todos') }, 'Ver todos'))),
      h('div', { class: 'totais' },
        h('div', { class: 'total destaque' },
          h('span', {}, 'Comissão a pagar'),
          h('strong', {}, brl(comPendente)),
          m.comissao_paga > 0 ? h('small', { class: 'nota' }, `Já pago: ${brl(m.comissao_paga)}`) : null),
        h('div', { class: 'total' },
          h('span', {}, 'Faturamento no período'),
          h('strong', {}, brl(fatMembro))),
        isBarb
          ? h('div', { class: 'total' },
              h('span', {}, 'Ticket médio'),
              h('strong', {}, brl(m.ticket_medio || 0)),
              h('small', { class: 'nota' }, `${m.concluidos} atendimento(s)`))
          : null,
        isBarb
          ? h('div', { class: 'total' },
              h('span', {}, 'Clientes novos no período'),
              h('strong', {}, String(m.clientes_novos || 0)),
              h('small', { class: 'nota' }, '1ª vez na barbearia'))
          : null,
        isBarb
          ? h('div', { class: 'total' },
              h('span', {}, 'Serviços extras'),
              h('strong', {}, `${m.qtd_extras || 0} no período`),
              h('small', { class: 'nota' }, `Histórico total: ${m.qtd_extras_historico || 0}`))
          : null,
        h('div', { class: 'total' },
          h('span', {}, 'Produtos vendidos'),
          h('strong', {}, `${totalQtdProds} un.`),
          h('small', { class: 'nota' }, brl(m.faturado_produtos || 0)))),
      isBarb && ((m.extras_por_tipo && m.extras_por_tipo.length) || (m.extras_historico_por_tipo && m.extras_historico_por_tipo.length))
        ? h('div', { style: 'margin-bottom:20px' },
            h('h3', { style: 'margin:0 0 8px' }, `Serviços extras de ${m.nome} (período: ${m.qtd_extras || 0} · histórico no banco: ${m.qtd_extras_historico || 0})`),
            h('div', { class: 'tabela-wrap' }, h('table', {},
              h('thead', {}, h('tr', {}, ['Serviço extra', 'No período', 'Histórico total (banco)'].map((x, i) => h('th', { class: i >= 1 ? 'num' : '' }, x)))),
              h('tbody', {}, (() => {
                const perMap = new Map((m.extras_por_tipo || []).map((e) => [e.nome, e]));
                const histMap = new Map((m.extras_historico_por_tipo || []).map((e) => [e.nome, e]));
                const nomes = [...new Set([...perMap.keys(), ...histMap.keys()])].sort((a, b) => (histMap.get(b)?.qtd || 0) - (histMap.get(a)?.qtd || 0) || a.localeCompare(b));
                return nomes.map((nome) => {
                  const p = perMap.get(nome);
                  const hi = histMap.get(nome);
                  return h('tr', {},
                    h('td', {}, h('strong', {}, nome)),
                    h('td', { class: 'num' }, `${p ? p.qtd : 0}x${p && p.valor > 0 ? ` (${brl(p.valor)})` : ''}`),
                    h('td', { class: 'num ouro' }, `${hi ? hi.qtd : 0}x`));
                });
              })()))))
        : null,
      isBarb ? h('div', { style: 'margin-bottom:20px' },
        h('h3', { style: 'margin:0 0 8px' }, `Serviços prestados em ordem cronológica (${servsCrono.length})`),
        servsCrono.length
          ? h('div', { class: 'tabela-wrap' }, h('table', {},
              h('thead', {}, h('tr', {}, ['Data', 'Hora', 'Cliente', 'Serviços', 'Pagamento', 'Total', 'Comissão', 'Situação']
                .map((x, i) => h('th', { class: i === 5 || i === 6 ? 'num' : '' }, x)))),
              h('tbody', {}, servsCrono.map((a) => h('tr', {},
                h('td', {}, dataCurta(a.data)),
                h('td', {}, a.horario),
                h('td', {}, a.cliente_nome, a.cliente_novo ? h('span', { class: 'tag-pag', style: 'margin-left:6px' }, '1ª vez') : null),
                h('td', {},
                  a.itens.map((i) => i.nome).join(', '),
                  a.extras && a.extras.length ? h('small', { style: 'display:block;color:var(--ouro-claro);font-size:11px;margin-top:2px' }, `Extras: ${a.extras.map((e) => e.nome).join(', ')}`) : null),
                h('td', {}, a.forma_pagamento ? nomeForma(a.forma_pagamento) : '—'),
                h('td', { class: 'num' }, brl(a.total)),
                h('td', { class: 'num ouro' }, `${brl(a.comissao)} (${a.comissao_percent}%)`),
                h('td', {}, a.comissao_paga_em ? h('span', { class: 'selo ok' }, 'Paga') : h('span', { class: 'selo' }, 'A pagar')))))))
          : h('div', { class: 'vazio' }, 'Nenhum serviço concluído por este barbeiro neste período.')) : null,
      h('div', {},
        h('h3', { style: 'margin:0 0 8px' }, `Produtos vendidos em ordem cronológica (${totalQtdProds} un. em ${prodsCrono.length} venda(s))`),
        prodsCrono.length
          ? h('div', { class: 'tabela-wrap' }, h('table', {},
              h('thead', {}, h('tr', {}, ['Data', 'Produto', 'Qtd', 'Cliente', 'Pagamento', 'Total', 'Comissão', 'Situação']
                .map((x, i) => h('th', { class: i === 2 || i === 5 || i === 6 ? 'num' : '' }, x)))),
              h('tbody', {}, prodsCrono.map((v) => h('tr', {},
                h('td', {}, dataCurta(v.data)),
                h('td', {}, v.nome),
                h('td', { class: 'num' }, v.quantidade),
                h('td', {}, v.cliente_nome || 'Venda avulsa'),
                h('td', {}, nomeForma(v.forma_pagamento)),
                h('td', { class: 'num' }, brl(v.total)),
                h('td', { class: 'num ouro' }, v.comissao_percent > 0 ? brl(v.comissao) : 'Sem comissão'),
                h('td', {}, v.comissao_percent === 0
                  ? h('span', { class: 'selo' }, 'Bebida')
                  : (v.comissao_paga_em ? h('span', { class: 'selo ok' }, 'Paga') : h('span', { class: 'selo' }, 'A pagar'))))))))
          : h('div', { class: 'vazio' }, 'Nenhum produto vendido por este membro neste período.'))
    );
  }

  const tabelaBarbeiros = h('section', { class: 'bloco' },
    h('h2', {}, 'Barbeiros'),
    h('p', { class: 'nota', style: 'margin:0 0 12px' },
      `Faixa de comissão definida pelo faturamento de serviços em ${mesExtenso(rel.mes_anterior)}. O faturamento em ${mesExtenso(rel.mes_referencia)} define a faixa do próximo mês. Clique em um barbeiro para ver o detalhamento.`),
    h('div', { class: 'tabela-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Barbeiro', 'Faixa atual', 'Serviços', 'Clientes novos', 'Extras (per. / total)', 'Ticket médio', 'Comissão serv.', 'Produtos', 'Comissão prod.', 'A pagar', 'Próx. mês', '']
        .map((x, i) => h('th', { class: i >= 2 && i <= 10 ? 'num' : '' }, x)))),
      h('tbody', {}, rel.barbeiros.length ? rel.barbeiros.map((r) => h('tr', { class: 'clicavel', onclick: () => selecionarMembro(`barbeiro:${r.id}`) },
        h('td', {}, h('strong', {}, r.nome)),
        h('td', {}, h('span', { class: 'selo ok' }, `${r.comissao_percent}%`), h('span', { class: 'nota', style: 'display:block;margin:2px 0 0;font-size:11px' }, `Ant.: ${brl(r.faturamento_mes_anterior)}`)),
        h('td', { class: 'num' }, `${r.concluidos} · ${brl(r.faturado_servicos)}`),
        h('td', { class: 'num' }, String(r.clientes_novos || 0)),
        h('td', { class: 'num' }, `${r.qtd_extras || 0} / ${r.qtd_extras_historico || 0}`),
        h('td', { class: 'num' }, brl(r.ticket_medio || 0)),
        h('td', { class: 'num' }, brl(r.comissao_servicos)),
        h('td', { class: 'num' }, `${r.qtd_produtos} · ${brl(r.faturado_produtos)}`),
        h('td', { class: 'num' }, brl(r.comissao_produtos)),
        h('td', { class: 'num ouro' }, brl(r.comissao), r.comissao_paga > 0 ? h('span', { class: 'nota', style: 'display:block;font-size:11px' }, `Pago: ${brl(r.comissao_paga)}`) : null),
        h('td', { class: 'num' }, h('span', { class: 'selo' }, `${r.proxima_faixa_percent}%`), h('span', { class: 'nota', style: 'display:block;margin:2px 0 0;font-size:11px' }, `Mês: ${brl(r.faturamento_mes_atual)}`)),
        h('td', {}, r.comissao > 0
          ? h('button', {
              class: 'btn mini',
              onclick: (e) => { e.stopPropagation(); modalPagarComissao({ membro_tipo: 'barbeiro', membro_id: r.id, membro_nome: r.nome, valor: r.comissao, de: state.de, ate: state.ate }); },
            }, 'Pagar')
          : h('span', { class: 'nota' }, 'Zerado'))
      ))
      : h('tr', {}, h('td', { colspan: 12 }, 'Nenhum atendimento neste período.')))))
  );

  const tabelaRecep = h('section', { class: 'bloco' },
    h('h2', {}, 'Recepcionistas'),
    rel.recepcionistas.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Recepcionista', 'Produtos vendidos', 'Faturado produtos', `A pagar (${rel.comissao_produto_percent}%)`, '']
            .map((x, i) => h('th', { class: i >= 1 && i <= 3 ? 'num' : '' }, x)))),
          h('tbody', {}, rel.recepcionistas.map((r) => h('tr', { class: 'clicavel', onclick: () => selecionarMembro(`recepcionista:${r.id}`) },
            h('td', {}, h('strong', {}, r.nome)),
            h('td', { class: 'num' }, r.qtd_produtos),
            h('td', { class: 'num' }, brl(r.faturado_produtos)),
            h('td', { class: 'num ouro' }, brl(r.comissao_produtos), r.comissao_paga > 0 ? h('span', { class: 'nota', style: 'display:block;font-size:11px' }, `Pago: ${brl(r.comissao_paga)}`) : null),
            h('td', {}, r.comissao_produtos > 0
              ? h('button', {
                  class: 'btn mini',
                  onclick: (e) => { e.stopPropagation(); modalPagarComissao({ membro_tipo: 'recepcionista', membro_id: r.id, membro_nome: r.nome, valor: r.comissao_produtos, de: state.de, ate: state.ate }); },
                }, 'Pagar')
              : h('span', { class: 'nota' }, 'Zerado')))))))
      : h('div', { class: 'vazio' }, 'Nenhum recepcionista cadastrado. Cadastre na aba Equipe para acompanhar as comissões de 20% sobre produtos.')
  );

  const extratoPagamentos = h('section', { class: 'bloco' },
    h('h2', {}, `Extrato de pagamentos de comissões (${pagamentos.length})`),
    pagamentos.length
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Pago em', 'Membro', 'Período referente', 'Observação', 'Valor pago']
            .map((x, i) => h('th', { class: i === 4 ? 'num' : '' }, x)))),
          h('tbody', {}, pagamentos.map((p) => h('tr', {},
            h('td', {}, dataHoraBr(p.pago_em)),
            h('td', {}, h('strong', {}, p.membro_nome)),
            h('td', {}, `${dataCurta(p.periodo_de)} a ${dataCurta(p.periodo_ate)}`),
            h('td', {}, p.observacao || '—'),
            h('td', { class: 'num ouro' }, brl(p.valor)))))))
      : h('div', { class: 'vazio' }, 'Nenhum pagamento de comissão registrado ainda.')
  );

  const listaAtend = h('div', { class: 'tabela-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Data', 'Hora', 'Cliente', 'Barbeiro', 'Serviços', 'Pagamento', 'Total', 'Comissão', 'Situação'].map((x, i) => h('th', { class: i === 6 || i === 7 ? 'num' : '' }, x)))),
    h('tbody', {}, rel.atendimentos.map((a) => h('tr', {},
      h('td', {}, dataCurta(a.data)), h('td', {}, a.horario), h('td', {}, a.cliente_nome), h('td', {}, a.barbeiro_nome),
      h('td', {}, a.itens.map((i) => i.nome).join(', ')),
      h('td', {}, a.forma_pagamento ? nomeForma(a.forma_pagamento) : '—'),
      h('td', { class: 'num' }, brl(a.total)),
      h('td', { class: 'num ouro' }, `${brl(a.comissao)} (${a.comissao_percent}%)`),
      h('td', {}, a.status === 'concluido' ? (a.comissao_paga_em ? 'Concluído · Paga' : 'Concluído') : 'Agendado'))))));

  const listaProds = h('div', { class: 'tabela-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Data', 'Produto', 'Qtd', 'Cliente', 'Vendedor', 'Pagamento', 'Total', 'Comissão (20%)'].map((x, i) => h('th', { class: i === 2 || i === 6 || i === 7 ? 'num' : '' }, x)))),
    h('tbody', {}, rel.vendas_produtos.map((v) => h('tr', {},
      h('td', {}, dataCurta(v.data)), h('td', {}, v.nome), h('td', { class: 'num' }, v.quantidade),
      h('td', {}, v.cliente_nome || 'Venda avulsa'),
      h('td', {}, `${v.vendedor_nome || '—'} (${v.vendedor_tipo === 'recepcionista' ? 'Recep.' : 'Barbeiro'})`),
      h('td', {}, nomeForma(v.forma_pagamento)),
      h('td', { class: 'num' }, brl(v.total)),
      h('td', { class: 'num ouro' }, v.comissao_percent > 0 ? brl(v.comissao) : 'Sem comissão'))))));

  const extrasPerList = rel.servicos_extras_periodo || [];
  const extrasHistList = (rel.servicos_extras_historico && rel.servicos_extras_historico.por_tipo) || [];
  const extrasCadCom = rel.servicos_extras_cadastrados || [];
  const tabelaExtrasCom = h('section', { class: 'bloco' },
    h('h2', {}, `Serviços extras (período: ${t.qtd_extras || 0} · histórico total: ${t.qtd_extras_historico || 0})`),
    extrasCadCom.length
      ? h('p', { class: 'nota', style: 'margin:0 0 12px' }, `Extras cadastrados considerados: ${extrasCadCom.map((e) => e.nome).join(', ')}.`)
      : null,
    (extrasPerList.length || extrasHistList.length)
      ? h('div', { class: 'tabela-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Serviço extra', 'No período', 'Histórico total (banco)'].map((x, i) => h('th', { class: i >= 1 ? 'num' : '' }, x)))),
          h('tbody', {}, (() => {
            const perMap = new Map(extrasPerList.map((e) => [e.nome, e]));
            const histMap = new Map(extrasHistList.map((e) => [e.nome, e]));
            const nomes = [...new Set([...perMap.keys(), ...histMap.keys()])].sort((a, b) => (histMap.get(b)?.qtd || 0) - (histMap.get(a)?.qtd || 0) || a.localeCompare(b));
            return nomes.map((nome) => {
              const p = perMap.get(nome);
              const hi = histMap.get(nome);
              return h('tr', {},
                h('td', {}, h('strong', {}, nome)),
                h('td', { class: 'num' }, `${p ? p.qtd : 0}x${p && p.valor > 0 ? ` (${brl(p.valor)})` : ''}`),
                h('td', { class: 'num ouro' }, `${hi ? hi.qtd : 0}x`));
            });
          })())))
      : h('div', { class: 'vazio' }, 'Nenhum serviço extra registrado no banco de dados ainda.')
  );

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Comissões'),
        h('p', { class: 'sub' }, 'Comissão escalonada mensal para serviços + 20% sobre produtos vendidos por barbeiros e recepcionistas.')),
      filtro),
    faixasBar,
    h('div', { class: 'totais' },
      h('div', { class: 'total destaque' },
        h('span', {}, 'Comissões a pagar (total)'),
        h('strong', {}, brl(t.comissao)),
        t.comissao_paga > 0 ? h('small', { class: 'nota' }, `Pago no período: ${brl(t.comissao_paga)}`) : null),
      h('div', { class: 'total' },
        h('span', {}, 'Faturado (serv. + prod.)'),
        h('strong', {}, brl(t.faturado)),
        h('small', { class: 'nota' }, `Previsto agend.: ${brl(t.previsto)}`)),
      h('div', { class: 'total' },
        h('span', {}, 'Barbeiros / Recepção'),
        h('strong', {}, `${brl(t.comissao_barbeiros)} / ${brl(t.comissao_recepcionistas)}`)),
      h('div', { class: 'total' },
        h('span', {}, 'Comissão prevista (agend.)'),
        h('strong', {}, brl(t.comissao_prevista))),
      h('div', { class: 'total' },
        h('span', {}, 'Clientes novos no período'),
        h('strong', {}, String(t.clientes_novos || 0)),
        h('small', { class: 'nota' }, 'Atendidos pela 1ª vez')),
      h('div', { class: 'total' },
        h('span', {}, 'Serviços extras'),
        h('strong', {}, `${t.qtd_extras || 0} no período`),
        h('small', { class: 'nota' }, `Histórico total: ${t.qtd_extras_historico || 0}`))),
    seletorEquipe,
    painelMembro,
    tabelaBarbeiros,
    tabelaRecep,
    tabelaExtrasCom,
    extratoPagamentos,
    rel.atendimentos.length ? h('details', { class: 'ate' }, h('summary', {}, `Todos os atendimentos do período (${rel.atendimentos.length})`), listaAtend) : null,
    rel.vendas_produtos.length ? h('details', { class: 'ate' }, h('summary', {}, `Todas as vendas de produtos do período (${rel.vendas_produtos.length})`), listaProds) : null
  );
}

// ───────── virada do dia ─────────
// Se o site ficar aberto de um dia para o outro (ou o celular voltar do bloqueio), a agenda,
// o caixa e o período das comissões passam sozinhos para o novo dia.
function conferirVirada() {
  const d = hoje();
  if (d === state.diaVisto) return;
  state.diaVisto = d;
  state.data = d;
  state.caixaData = d;
  state.de = inicioDoMes(d);
  state.ate = d;
  // não redesenha no meio de um formulário aberto nem na tela de login
  const naLogin = !!app.querySelector('form.login');
  if (state.config && modal.hidden && !naLogin) render();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) conferirVirada(); });
window.addEventListener('focus', conferirVirada);
setInterval(conferirVirada, 60 * 1000);

// ───────── início ─────────
(async function iniciar() {
  try {
    state.config = await api('GET', '/api/config');
    const p = new URLSearchParams(location.search);
    if (p.get('google')) {
      const motivo = p.get('motivo');
      const dicas = {
        invalid_client: 'GOOGLE_CLIENT_SECRET (ou GOOGLE_CLIENT_ID) incorreto na Vercel.',
        redirect_uri_mismatch: 'URI de redirecionamento não confere no Google Cloud.',
        access_denied: 'Acesso cancelado ou conta não autorizada nos Usuários de teste do Google.',
        sem_refresh_token: 'O Google não retornou o token de renovação. Remova o acesso do app em myaccount.google.com/permissions e tente de novo.',
      };
      const msgErro = motivo ? `Não foi possível conectar o Google Agenda: ${dicas[motivo] || motivo}` : 'Não foi possível conectar o Google Agenda. Tente de novo.';
      aviso(p.get('google') === 'ok' ? 'Google Agenda conectado.' : msgErro, p.get('google') !== 'ok');
      history.replaceState({}, '', '/');
      state.aba = 'barbeiros';
      document.querySelectorAll('#abas button').forEach((b) => b.classList.toggle('ativa', b.dataset.aba === 'barbeiros'));
    }
    if (state.config.exige_senha && !localStorage.getItem('token')) return telaLogin();
    render();
  } catch (e) {
    // TypeError = nem chegou ao servidor; qualquer outro erro é uma mensagem do próprio sistema
    app.replaceChildren(h('div', { class: 'vazio' }, e instanceof TypeError ? 'Não foi possível conectar ao servidor. Verifique sua conexão e se o servidor está no ar.' : e.message));
  }
})();
