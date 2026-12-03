'use strict';
/* Barbearia Premium — front-end (JavaScript puro). Todos os dados vivem no servidor. */

const app = document.getElementById('app');
const state = { config: null, aba: 'agenda', data: hoje(), diaVisto: hoje(), servicos: [], barbeiros: [] };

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
async function render() {
  try {
    if (state.aba === 'agenda') await telaAgenda();
    else if (state.aba === 'servicos') await telaServicos();
    else if (state.aba === 'barbeiros') await telaBarbeiros();
    else if (state.aba === 'clientes') await telaClientes();
    else await telaComissoes();
  } catch (e) {
    if (e.message !== 'Faça login.') app.replaceChildren(h('div', { class: 'vazio' }, e.message));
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
  const ag = await api('GET', `/api/agenda?data=${state.data}`);
  state.barbeiros = ag.barbeiros;
  if (ag.config_agenda) state.config.dias = ag.config_agenda.dias;
  if (!state.servicos.length) state.servicos = await api('GET', '/api/servicos');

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
      h('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap' }, h('h1', {}, 'Agenda'), seloAgenda),
      h('p', { class: 'dia-extenso' }, extenso(state.data))
    ),
    h('div', { class: 'nav-dia' },
      h('button', { class: 'btn sec', 'aria-label': 'Dia anterior', onclick: () => { state.data = proximoDiaUtil(state.data, -1); render(); } }, '‹'),
      inputData,
      h('button', { class: 'btn sec', 'aria-label': 'Próximo dia', onclick: () => { state.data = proximoDiaUtil(state.data, 1); render(); } }, '›'),
      h('button', { class: 'btn sec', onclick: () => { state.data = hoje(); render(); } }, 'Hoje'),
      cfg ? h('button', { class: 'btn sec', onclick: () => modalConfigAgenda(cfg) }, 'Configurar agenda') : null
    )
  );

  if (!ag.atende) {
    app.replaceChildren(topo, h('div', { class: 'vazio' }, 'A barbearia não atende neste dia. Escolha outra data ou ajuste em "Configurar agenda".'));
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
      'Nenhum horário ativo para este dia. ',
      h('div', { style: 'margin-top:12px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap' },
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
              h('small', {}, a.itens.map((i) => i.nome).join(', ')),
              a.origem === 'cliente' ? h('small', { class: 'tag-online' }, 'Agendado pelo cliente') : null,
              h('div', { class: 'val' }, brl(a.total), a.status === 'concluido' ? ' · concluído' : ''))
          : ativo
            ? h('button', { class: 'livre', onclick: () => modalAgendamento(ag, null, { barbeiro_id: b.id, horario: slot }) }, 'Livre · agendar')
            : h('div', { class: 'nota', style: 'text-align:center;padding-top:16px' }, '—')
      ));
    }
  }

  const total = ag.agendamentos.reduce((s, a) => s + a.total, 0);
  const resumo = h('div', { class: 'resumo-dia' },
    h('span', {}, h('strong', {}, ag.agendamentos.length), ag.agendamentos.length === 1 ? 'cliente no dia' : 'clientes no dia'),
    h('span', {}, h('strong', {}, brl(total)), 'em atendimentos'),
    h('span', {}, h('strong', {}, brl(ag.agendamentos.reduce((s, a) => s + a.comissao, 0))), `de comissão (${state.config.comissao_percent}%)`)
  );
  app.replaceChildren(topo, h('div', { class: 'grade-wrap' }, grade), resumo);
}

function modalAgendamento(ag, existente, novo) {
  const edicao = !!existente;
  const sel = new Map(); // servico_id -> preço em centavos
  if (edicao) existente.itens.forEach((i) => i.servico_id && sel.set(i.servico_id, i.preco));

  const nome = h('input', { required: true, maxlength: 100, value: edicao ? existente.cliente_nome : '', autocomplete: 'off' });
  const tel = h('input', { type: 'tel', maxlength: 30, value: edicao ? existente.cliente_telefone || '' : '', autocomplete: 'off' });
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
  selB.addEventListener('change', () => {
    const escolhido = selH.value;
    const ops = opcoesHorario(selB.value);
    selH.replaceChildren(...ops.map((s) => h('option', { value: s, selected: s === escolhido }, s)));
  });
  const erro = h('p', { class: 'erro-form' });
  const totalEl = h('div', { class: 't' });
  const comEl = h('small', {});

  const atualizarSoma = () => {
    const t = [...sel.values()].reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);
    totalEl.textContent = brl(t);
    comEl.textContent = `Barbeiro recebe ${brl(Math.round((t * state.config.comissao_percent) / 100))} (${state.config.comissao_percent}%)`;
  };

  const grupos = [['procedimento', 'Procedimentos'], ['combo', 'Combos premium'], ['assinatura', 'Assinatura']];
  const listas = grupos.map(([cat, titulo]) => {
    const itens = state.servicos.filter((s) => s.categoria === cat);
    if (!itens.length) return null;
    return h('div', { class: 'grupo-servicos' }, h('h3', {}, titulo), itens.map((s) => {
      const cb = h('input', { type: 'checkbox', checked: sel.has(s.id) });
      const preco = h('span', { class: 'p' });
      const linha = h('label', { class: 'opcao' + (sel.has(s.id) ? ' sel' : '') });
      const pintarPreco = () => {
        preco.replaceChildren();
        if (s.a_partir && sel.has(s.id)) {
          const campo = h('input', {
            class: 'ajuste', inputmode: 'decimal', value: reais(sel.get(s.id)), 'aria-label': `Valor de ${s.nome}`,
            onclick: (e) => e.stopPropagation(),
            oninput: (e) => { sel.set(s.id, lerReais(e.target.value)); atualizarSoma(); },
          });
          preco.append('R$ ', campo);
        } else preco.append((s.a_partir ? 'a partir de ' : '') + brl(s.preco));
      };
      cb.addEventListener('change', () => {
        if (cb.checked) sel.set(s.id, s.preco); else sel.delete(s.id);
        linha.classList.toggle('sel', cb.checked);
        pintarPreco();
        atualizarSoma();
      });
      pintarPreco();
      linha.append(cb, h('span', { class: 'n' }, s.nome, s.itens.length && cat === 'combo' ? h('small', {}, s.itens.join(' · ')) : null), preco);
      return linha;
    }));
  });

  const salvar = async (extra = {}) => {
    erro.textContent = '';
    if (!sel.size) { erro.textContent = 'Selecione ao menos um serviço.'; return; }
    if ([...sel.values()].some((v) => !Number.isFinite(v) || v < 0)) { erro.textContent = 'Confira o valor dos serviços "a partir de".'; return; }
    if (!nome.value.trim()) { erro.textContent = 'Informe o nome do cliente.'; nome.focus(); return; }
    const corpo = {
      barbeiro_id: Number(selB.value), data: data.value, horario: selH.value,
      cliente_nome: nome.value, cliente_telefone: tel.value, observacao: obs.value,
      itens: [...sel].map(([servico_id, preco]) => ({ servico_id, preco })),
      ...extra,
    };
    try {
      if (edicao) await api('PUT', `/api/agendamentos/${existente.id}`, corpo);
      else await api('POST', '/api/agendamentos', corpo);
      fecharModal();
      if (corpo.data !== state.data) state.data = corpo.data;
      aviso(edicao ? 'Atendimento atualizado.' : 'Atendimento agendado.');
      render();
    } catch (e) { erro.textContent = e.message; }
  };

  const botoes = h('div', { class: 'btns' },
    edicao && h('button', { class: 'btn perigo', type: 'button', onclick: async () => {
      if (!confirm(`Cancelar o atendimento de ${existente.cliente_nome}?`)) return;
      try { await api('DELETE', `/api/agendamentos/${existente.id}`); fecharModal(); aviso('Atendimento cancelado.'); render(); }
      catch (e) { erro.textContent = e.message; }
    } }, 'Cancelar atendimento'),
    edicao && existente.status !== 'concluido' && h('button', { class: 'btn sec', type: 'button', onclick: () => salvar({ status: 'concluido' }) }, 'Marcar como concluído'),
    edicao && existente.status === 'concluido' && h('button', { class: 'btn sec', type: 'button', onclick: () => salvar({ status: 'agendado' }) }, 'Reabrir'),
    h('button', { class: 'btn', type: 'submit' }, edicao ? 'Salvar alterações' : 'Agendar')
  );

  const form = h('form', { onsubmit: (e) => { e.preventDefault(); salvar(); }, novalidate: true },
    h('h2', { id: 'modal-titulo' }, edicao ? 'Atendimento' : 'Novo atendimento'),
    h('p', { class: 'modal-sub' }, edicao ? `Agendado para ${dataCurta(existente.data)} às ${existente.horario}` : `${extenso(ag.data)}`),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Nome do cliente', nome),
      h('label', { class: 'campo' }, 'Telefone (opcional)', tel)),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Barbeiro', selB),
      h('label', { class: 'campo' }, 'Horário', selH)),
    edicao && h('label', { class: 'campo' }, 'Data', data),
    h('p', { class: 'modal-sub', style: 'margin-bottom:8px' }, 'Serviços realizados'),
    listas,
    h('label', { class: 'campo' }, 'Observação (opcional)', obs),
    erro,
    h('div', { class: 'soma' }, h('div', {}, totalEl, comEl), botoes)
  );
  if (!edicao) data.type = 'hidden';
  atualizarSoma();
  abrirModal(form);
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

// ───────── serviços e combos ─────────
async function telaServicos() {
  state.servicos = await api('GET', '/api/servicos');
  const por = (c) => state.servicos.filter((s) => s.categoria === c);

  const acoes = (s) => h('span', { class: 'acoes-mini' },
    h('button', { class: 'btn sec mini', onclick: () => modalServico(s) }, 'Editar'),
    h('button', { class: 'btn perigo mini', 'aria-label': `Remover ${s.nome}`, onclick: async () => {
      if (!confirm(`Remover "${s.nome}" da tabela? Atendimentos já registrados continuam salvos.`)) return;
      try { await api('DELETE', `/api/servicos/${s.id}`); aviso('Serviço removido.'); render(); } catch (e) { aviso(e.message, true); }
    } }, 'Remover'));

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Serviços e combos'), h('p', { class: 'sub' }, 'Tabela de preços da Barbearia Premium. Todos os valores em reais.')),
      h('button', { class: 'btn', onclick: () => modalServico(null) }, 'Novo serviço')),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Procedimentos'),
      h('div', { class: 'lista-preco' }, por('procedimento').map((s) => h('div', { class: 'item-preco' },
        h('span', { class: 'nome' }, s.nome), h('span', { class: 'pontilhado' }),
        h('span', { class: 'preco' }, s.a_partir ? h('small', {}, 'a partir de') : null, brl(s.preco)), acoes(s))))),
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
        h('div', { class: 'rodape' }, h('span', { class: 'preco' }, brl(s.preco)), acoes(s)))))) : null
  );
}

function modalServico(s) {
  const nome = h('input', { required: true, maxlength: 80, value: s ? s.nome : '' });
  const preco = h('input', { required: true, inputmode: 'decimal', value: s ? reais(s.preco) : '' });
  const cat = h('select', { disabled: !!s }, [['procedimento', 'Procedimento'], ['combo', 'Combo'], ['assinatura', 'Assinatura']]
    .map(([v, t]) => h('option', { value: v, selected: s && s.categoria === v }, t)));
  const ap = h('input', { type: 'checkbox', checked: !!(s && s.a_partir) });
  const itens = h('textarea', {}, s ? s.itens.join('\n') : '');
  const erro = h('p', { class: 'erro-form' });
  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const c = lerReais(preco.value);
      if (!Number.isFinite(c)) { erro.textContent = 'Informe um preço válido.'; return; }
      const corpo = { nome: nome.value, preco: c, categoria: cat.value, a_partir: ap.checked, itens: itens.value.split('\n') };
      try {
        if (s) await api('PUT', `/api/servicos/${s.id}`, corpo); else await api('POST', '/api/servicos', corpo);
        fecharModal(); aviso('Serviço salvo.'); render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, s ? 'Editar serviço' : 'Novo serviço'),
    h('p', { class: 'modal-sub' }, ' '),
    h('label', { class: 'campo' }, 'Nome', nome),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Preço (R$)', preco),
      h('label', { class: 'campo' }, 'Tipo', cat)),
    h('label', { class: 'opcao' }, ap, h('span', { class: 'n' }, 'Preço "a partir de"', h('small', {}, 'O valor pode ser ajustado na hora do atendimento.'))),
    h('label', { class: 'campo' }, 'O que inclui (um item por linha, para combos e assinatura)', itens),
    erro,
    h('div', { class: 'btns', style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Cancelar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

// ───────── barbeiros ─────────
async function telaBarbeiros() {
  state.barbeiros = await api('GET', '/api/barbeiros');
  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Barbeiros'),
        h('p', { class: 'sub' }, 'Cada barbeiro tem a própria agenda. Conectando o e-mail Google dele, os atendimentos aparecem também no Google Agenda.')),
      h('button', { class: 'btn', onclick: () => modalBarbeiro(null) }, 'Novo barbeiro')),
    state.barbeiros.length
      ? h('div', { class: 'barbeiros' }, state.barbeiros.map(cartaoBarbeiro))
      : h('div', { class: 'vazio' }, 'Nenhum barbeiro cadastrado. Cadastre o primeiro para abrir a agenda.')
  );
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
          h('thead', {}, h('tr', {}, ['Cliente', 'Celular', 'Cadastro online', 'Atendimentos', 'Próximos', 'Último atendimento', 'Total gasto']
            .map((x, i) => h('th', { class: i >= 3 && i !== 5 ? 'num' : '' }, x)))),
          h('tbody', {}, rows.map((c) => h('tr', { class: 'clicavel', tabindex: 0, onclick: () => modalCliente(c.id), onkeydown: (e) => { if (e.key === 'Enter') modalCliente(c.id); } },
            h('td', {}, c.nome), h('td', {}, c.telefone),
            h('td', {}, c.tem_conta ? h('span', { class: 'selo ok' }, 'Sim') : h('span', { class: 'selo' }, 'Não')),
            h('td', { class: 'num' }, c.concluidos), h('td', { class: 'num' }, c.proximos),
            h('td', {}, c.ultimo ? dataCurta(c.ultimo) : '—'), h('td', { class: 'num ouro' }, brl(c.total_gasto)))))))
      : h('div', { class: 'vazio' }, state.buscaCliente ? 'Nenhum cliente encontrado.' : 'Nenhum cliente ainda. Eles aparecem aqui quando se cadastram pelo link ou quando você agenda informando o celular.'));
  }

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Clientes'),
        h('p', { class: 'sub' }, 'Ficha de cada cliente com os atendimentos que já teve. Envie o link abaixo para seus clientes agendarem sozinhos.')),
      h('div', { class: 'link-agendar' },
        h('code', {}, link),
        h('button', { class: 'btn sec mini', onclick: async () => {
          try { await navigator.clipboard.writeText(link); aviso('Link copiado.'); } catch { prompt('Copie o link:', link); }
        } }, 'Copiar link'),
        h('a', { class: 'btn sec mini', href: '/agendar', target: '_blank', rel: 'noopener', style: 'text-decoration:none' }, 'Abrir'))),
    h('div', { style: 'margin-bottom:16px;max-width:420px' }, busca),
    lista
  );
  await carregar();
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
  const tel = h('input', { type: 'tel', maxlength: 20, value: c.telefone });
  const senha = h('input', { type: 'text', maxlength: 100, autocomplete: 'off', placeholder: 'Deixe vazio para não mudar' });
  const erro = h('p', { class: 'erro-form' });

  abrirModal(h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (senha.value && senha.value.length < 6) { erro.textContent = 'A nova senha precisa ter pelo menos 6 caracteres.'; return; }
      try {
        await api('PUT', `/api/clientes/${c.id}`, { nome: nome.value, telefone: tel.value, nova_senha: senha.value || undefined });
        fecharModal();
        aviso(senha.value ? 'Cliente salvo. Passe a nova senha para ele.' : 'Cliente salvo.');
        render();
      } catch (err) { erro.textContent = err.message; }
    },
  },
    h('h2', { id: 'modal-titulo' }, c.nome),
    h('p', { class: 'modal-sub' }, `${c.telefone} · ${c.tem_conta ? 'tem cadastro online' : 'sem cadastro online'} · cliente desde ${dataCurta(c.criado_em.slice(0, 10))}`),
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
            h('td', {}, (situacao[a.status] || a.status) + (a.origem === 'cliente' ? ' · online' : '')))))))
      : h('p', { class: 'nota', style: 'margin-bottom:20px' }, 'Nenhum atendimento ainda.'),
    h('h3', { style: 'margin-bottom:8px' }, 'Dados'),
    h('div', { class: 'linha-campos' },
      h('label', { class: 'campo' }, 'Nome', nome),
      h('label', { class: 'campo' }, 'Celular', tel)),
    h('label', { class: 'campo' }, 'Nova senha da área do cliente (se ele esqueceu)', senha),
    erro,
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' },
      h('button', { class: 'btn sec', type: 'button', onclick: fecharModal }, 'Fechar'),
      h('button', { class: 'btn', type: 'submit' }, 'Salvar'))
  ));
}

// ───────── comissões ─────────
async function telaComissoes() {
  const agora = hoje();
  state.de = state.de || inicioDoMes(agora);
  state.ate = state.ate || agora;
  const rel = await api('GET', `/api/relatorio?de=${state.de}&ate=${state.ate}`);
  const t = rel.totais;

  const filtro = h('div', { class: 'nav-dia' },
    h('input', { type: 'date', class: 'entrada', value: state.de, 'aria-label': 'Data inicial', onchange: (e) => { if (e.target.value) { state.de = e.target.value; render(); } } }),
    h('span', {}, 'até'),
    h('input', { type: 'date', class: 'entrada', value: state.ate, 'aria-label': 'Data final', onchange: (e) => { if (e.target.value) { state.ate = e.target.value; render(); } } }),
    h('button', { class: 'btn sec', onclick: () => { state.de = inicioDoMes(hoje()); state.ate = hoje(); render(); } }, 'Este mês'));

  const tabela = h('div', { class: 'tabela-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Barbeiro', 'Atendimentos concluídos', 'Faturado', `Comissão (${rel.comissao_percent}%)`, 'Agendados', 'Comissão prevista']
      .map((x, i) => h('th', { class: i ? 'num' : '' }, x)))),
    h('tbody', {}, rel.barbeiros.length ? rel.barbeiros.map((r) => h('tr', {},
      h('td', {}, r.nome), h('td', { class: 'num' }, r.concluidos), h('td', { class: 'num' }, brl(r.faturado)),
      h('td', { class: 'num ouro' }, brl(r.comissao)), h('td', { class: 'num' }, r.agendados), h('td', { class: 'num' }, brl(r.comissao_prevista))))
      : h('tr', {}, h('td', { colspan: 6 }, 'Nenhum atendimento neste período.')))));

  const lista = h('div', { class: 'tabela-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Data', 'Hora', 'Cliente', 'Barbeiro', 'Serviços', 'Total', 'Comissão', 'Situação'].map((x, i) => h('th', { class: i === 5 || i === 6 ? 'num' : '' }, x)))),
    h('tbody', {}, rel.atendimentos.map((a) => h('tr', {},
      h('td', {}, dataCurta(a.data)), h('td', {}, a.horario), h('td', {}, a.cliente_nome), h('td', {}, a.barbeiro_nome),
      h('td', {}, a.itens.map((i) => i.nome).join(', ')), h('td', { class: 'num' }, brl(a.total)), h('td', { class: 'num ouro' }, brl(a.comissao)),
      h('td', {}, a.status === 'concluido' ? 'Concluído' : 'Agendado'))))));

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Comissões'),
        h('p', { class: 'sub' }, `Cada barbeiro recebe ${rel.comissao_percent}% do valor dos serviços que realiza. A comissão só entra no total quando o atendimento é marcado como concluído.`)),
      filtro),
    h('div', { class: 'totais' },
      h('div', { class: 'total destaque' }, h('span', {}, 'Comissões a pagar'), h('strong', {}, brl(t.comissao))),
      h('div', { class: 'total' }, h('span', {}, 'Faturado (concluídos)'), h('strong', {}, brl(t.faturado))),
      h('div', { class: 'total' }, h('span', {}, 'Ainda agendado'), h('strong', {}, brl(t.previsto))),
      h('div', { class: 'total' }, h('span', {}, 'Comissão prevista'), h('strong', {}, brl(t.comissao_prevista)))),
    tabela,
    rel.atendimentos.length ? h('details', { class: 'ate' }, h('summary', {}, `Todos os atendimentos do período (${rel.atendimentos.length})`), lista) : null
  );
}

// ───────── virada do dia ─────────
// Se o site ficar aberto de um dia para o outro (ou o celular voltar do bloqueio), a agenda
// e o período das comissões passam sozinhos para o novo dia.
function conferirVirada() {
  const d = hoje();
  if (d === state.diaVisto) return;
  state.diaVisto = d;
  state.data = d;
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
      aviso(p.get('google') === 'ok' ? 'Google Agenda conectado.' : 'Não foi possível conectar o Google Agenda. Tente de novo.', p.get('google') !== 'ok');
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
