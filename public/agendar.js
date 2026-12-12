'use strict';
/* Barbearia Premium — área do cliente: cadastro, agendamento online, histórico e cancelamento. */

const app = document.getElementById('app');
const menu = document.getElementById('menu-cliente');
const CHAVE_TOKEN = 'cliente_token';
const CHAVE_LEMBRAR = 'cliente_lembrar';

function lerToken() {
  return localStorage.getItem(CHAVE_TOKEN) || sessionStorage.getItem(CHAVE_TOKEN) || '';
}
function salvarToken(token, lembrar) {
  localStorage.removeItem(CHAVE_TOKEN);
  sessionStorage.removeItem(CHAVE_TOKEN);
  (lembrar ? localStorage : sessionStorage).setItem(CHAVE_TOKEN, token);
}
function limparToken() {
  localStorage.removeItem(CHAVE_TOKEN);
  sessionStorage.removeItem(CHAVE_TOKEN);
}
function lerLembrar() {
  try {
    const raw = localStorage.getItem(CHAVE_LEMBRAR);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj.telefone === 'string' && typeof obj.data_nascimento === 'string' ? obj : null;
  } catch { return null; }
}
function salvarLembrar(telefone, data_nascimento) {
  localStorage.setItem(CHAVE_LEMBRAR, JSON.stringify({ telefone, data_nascimento }));
}
function limparLembrar() {
  localStorage.removeItem(CHAVE_LEMBRAR);
}

// ───────── utilidades (todas como "function" para poderem ser usadas em qualquer ponto) ─────────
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
function brl(c) { return (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }); }
function somaDias(d, n) { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
function diaSemana(d) { return new Date(d + 'T12:00:00Z').getUTCDay(); }
function dataCurta(d) { return d.split('-').reverse().join('/'); }
function extenso(d) {
  const s = new Date(d + 'T12:00:00Z').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
/** Formata o celular enquanto a pessoa digita: (11) 91234-5678 */
function mascaraTelefone(v) {
  const d = v.replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}
function campoTelefone(valor = '') {
  return h('input', {
    type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: 16, required: true, placeholder: '(11) 91234-5678', value: valor,
    oninput: (e) => { e.target.value = mascaraTelefone(e.target.value); },
  });
}

function aviso(msg, erro = false) {
  const el = document.getElementById('aviso');
  el.textContent = msg;
  el.className = 'aviso' + (erro ? ' erro' : '');
  el.hidden = false;
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => (el.hidden = true), erro ? 6000 : 3500);
}

async function api(metodo, url, corpo) {
  let r;
  try {
    r = await fetch(url, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', 'x-cliente-token': lerToken() },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
  } catch {
    throw new Error('Sem conexão com o servidor. Verifique sua internet e tente de novo.');
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !/\/(login|cadastro)$/.test(url)) {
    limparToken();
    telaEntrada('entrar', j.erro);
    throw new Error('sessao');
  }
  if (!r.ok) throw new Error(j.erro || 'Algo deu errado. Tente de novo.');
  return j;
}

function desenharMenu(logado) {
  menu.replaceChildren(
    ...(logado
      ? [
          h('button', { type: 'button', onclick: () => telaArea() }, 'Meus agendamentos'),
          h('button', { type: 'button', onclick: () => telaNovo() }, 'Agendar'),
          h('button', { type: 'button', onclick: sair }, 'Sair'),
        ]
      : [])
  );
}

async function sair() {
  try { await api('POST', '/api/cliente/sair'); } catch { /* ok */ }
  limparToken();
  telaEntrada('entrar');
}

function mostrarErro(e) {
  if (e.message === 'sessao') return; // já voltou para a tela de entrada
  app.replaceChildren(h('div', { class: 'vazio' }, e.message, h('br'), h('br'), h('button', { class: 'btn sec', onclick: () => telaArea() }, 'Tentar de novo')));
}

// ───────── entrar / criar cadastro (sem senha: nome, celular e data de nascimento) ─────────
function hojeLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function telaEntrada(modo = 'entrar', mensagem = '') {
  desenharMenu(false);
  const cadastro = modo === 'cadastro';
  const salvo = !cadastro ? lerLembrar() : null;
  const nome = h('input', { required: true, maxlength: 100, autocomplete: 'name', placeholder: 'Seu nome completo' });
  const tel = campoTelefone(salvo ? mascaraTelefone(salvo.telefone) : '');
  const nasc = h('input', {
    type: 'date', required: true, max: hojeLocal(), autocomplete: 'bday',
    value: salvo ? salvo.data_nascimento : '',
  });
  const lembrar = h('input', { type: 'checkbox', checked: cadastro ? true : !!salvo });
  const msg = h('p', { class: 'erro-form' }, mensagem || '');
  const botao = h('button', { class: 'btn largo', type: 'submit' }, cadastro ? 'Criar cadastro' : 'Entrar');

  const form = h('form', {
    class: 'cartao-entrada', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      msg.textContent = '';
      if (cadastro && !nome.value.trim()) { msg.textContent = 'Informe seu nome completo.'; return nome.focus(); }
      if (tel.value.replace(/\D/g, '').length < 10) { msg.textContent = 'Informe seu celular com DDD.'; return tel.focus(); }
      if (!nasc.value) { msg.textContent = 'Informe sua data de nascimento.'; return nasc.focus(); }
      botao.disabled = true;
      try {
        const r = cadastro
          ? await api('POST', '/api/cliente/cadastro', { nome: nome.value, telefone: tel.value, data_nascimento: nasc.value })
          : await api('POST', '/api/cliente/login', { telefone: tel.value, data_nascimento: nasc.value });
        salvarToken(r.token, lembrar.checked);
        if (lembrar.checked) salvarLembrar(tel.value, nasc.value);
        else limparLembrar();
        aviso(cadastro ? `Cadastro criado. Bem-vindo, ${r.cliente.nome.split(' ')[0]}!` : `Olá, ${r.cliente.nome.split(' ')[0]}!`);
        if (cadastro) telaNovo(); else telaArea();
      } catch (err) {
        msg.textContent = err.message;
        botao.disabled = false;
      }
    },
  },
    h('h1', {}, 'Agende seu horário'),
    h('p', { class: 'sub' }, cadastro
      ? 'Cadastre-se rapidamente com seu nome completo, celular e data de nascimento — sem senha.'
      : 'Entre com seu celular e data de nascimento para agendar, ver ou cancelar seus horários.'),
    h('div', { class: 'troca-modo' },
      h('button', { type: 'button', class: !cadastro ? 'ativa' : '', onclick: () => telaEntrada('entrar') }, 'Entrar'),
      h('button', { type: 'button', class: cadastro ? 'ativa' : '', onclick: () => telaEntrada('cadastro') }, 'Criar cadastro')),
    cadastro ? h('label', { class: 'campo' }, 'Nome completo', nome) : null,
    h('label', { class: 'campo' }, 'Número de celular (com DDD)', tel),
    h('label', { class: 'campo' }, 'Data de nascimento', nasc),
    h('label', { class: 'lembrar-linha' }, lembrar, h('span', {}, 'Lembrar meus dados neste dispositivo')),
    msg,
    botao
  );
  app.replaceChildren(form);
  if (!salvo) (cadastro ? nome : tel).focus();
}

// ───────── minha área ─────────
async function telaArea() {
  desenharMenu(true);
  let dados;
  try { dados = await api('GET', '/api/cliente/eu'); } catch (e) { return mostrarErro(e); }
  const { cliente, agendamentos } = dados;
  const proximos = agendamentos.filter((a) => a.pode_cancelar).sort((a, b) => (a.data + a.horario).localeCompare(b.data + b.horario));
  const historico = agendamentos.filter((a) => !a.pode_cancelar).sort((a, b) => (b.data + b.horario).localeCompare(a.data + a.horario));
  const situacao = { agendado: 'Agendado', concluido: 'Concluído', cancelado: 'Cancelado' };

  const cartao = (a) => h('article', { class: 'ag-cliente' },
    h('div', { class: 'ag-topo' },
      h('div', {}, h('strong', { class: 'ag-data' }, extenso(a.data)), h('span', { class: 'ag-hora' }, a.horario)),
      h('span', { class: 'selo' }, a.barbeiro_nome)),
    h('ul', {}, a.itens.map((i) => h('li', {}, h('span', {}, i.nome), h('span', {}, brl(i.preco))))),
    a.observacao ? h('p', { class: 'nota' }, `Obs.: ${a.observacao}`) : null,
    h('div', { class: 'ag-rodape' },
      h('span', { class: 'preco' }, brl(a.total)),
      h('button', {
        class: 'btn perigo mini', type: 'button',
        onclick: async (e) => {
          if (!confirm(`Cancelar o atendimento de ${dataCurta(a.data)} às ${a.horario}?`)) return;
          e.target.disabled = true;
          try { await api('POST', `/api/cliente/agendamentos/${a.id}/cancelar`); aviso('Agendamento cancelado.'); telaArea(); }
          catch (err) { if (err.message !== 'sessao') { aviso(err.message, true); e.target.disabled = false; } }
        },
      }, 'Cancelar agendamento')));

  app.replaceChildren(
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, `Olá, ${cliente.nome.split(' ')[0]}`), h('p', { class: 'sub' }, `${cliente.nome} · ${cliente.telefone}`)),
      h('button', { class: 'btn', onclick: () => telaNovo() }, 'Novo agendamento')),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Próximos atendimentos'),
      proximos.length ? h('div', { class: 'lista-ag' }, proximos.map(cartao)) : h('div', { class: 'vazio' }, 'Você não tem horários marcados.')),
    h('section', { class: 'bloco' },
      h('h2', {}, 'Histórico'),
      historico.length
        ? h('div', { class: 'tabela-wrap' }, h('table', {},
            h('thead', {}, h('tr', {}, ['Data', 'Hora', 'Barbeiro', 'Serviços', 'Total', 'Situação'].map((x, i) => h('th', { class: i === 4 ? 'num' : '' }, x)))),
            h('tbody', {}, historico.map((a) => h('tr', { class: a.status === 'cancelado' ? 'riscado' : '' },
              h('td', {}, dataCurta(a.data)), h('td', {}, a.horario), h('td', {}, a.barbeiro_nome),
              h('td', {}, a.itens.map((i) => i.nome).join(', ')), h('td', { class: 'num' }, brl(a.total)),
              h('td', {}, situacao[a.status] || a.status))))))
        : h('div', { class: 'vazio' }, 'Seus atendimentos aparecerão aqui.'))
  );
}

// ───────── novo agendamento ─────────
async function telaNovo() {
  desenharMenu(true);
  let info;
  try { info = await api('GET', '/api/publico/info'); } catch (e) { return mostrarErro(e); }
  if (!lerToken()) return telaEntrada('entrar');
  if (!info.agenda_aberta) {
    app.replaceChildren(
      h('div', { class: 'cabeca' },
        h('div', {}, h('h1', {}, 'Agendamento fechado')),
        h('button', { class: 'btn sec', type: 'button', onclick: () => telaArea() }, 'Voltar')),
      h('div', { class: 'vazio' }, 'A agenda online está temporariamente fechada pela barbearia. Tente novamente mais tarde ou fale conosco.')
    );
    return;
  }
  if (!info.barbeiros.length) {
    app.replaceChildren(h('div', { class: 'vazio' }, 'O agendamento online ainda não está disponível. Fale com a barbearia.'));
    return;
  }

  const sel = new Set(); // ids dos serviços escolhidos — sem limite de quantidade
  const selBebidas = new Map(); // produto_id -> quantidade
  let horario = null;
  let pedidoHorarios = 0;
  const fechadas = new Set(info.datas_fechadas || []);
  const liberadas = new Set(info.datas_liberadas || []);
  const dataMin = info.data_minima || info.hoje;
  const atende = (d) => liberadas.has(d) || (info.dias.includes(diaSemana(d)) && !fechadas.has(d));
  const ultimoDia = somaDias(dataMin, info.dias_antecedencia);
  const minInput = [...liberadas].some((d) => d >= info.hoje && d < dataMin) ? info.hoje : dataMin;
  let primeiro = minInput;
  for (let i = 0; i < 60 && !atende(primeiro) && primeiro < ultimoDia; i++) primeiro = somaDias(primeiro, 1);

  const diasAlto = info.dias_preco_alto || [4, 5, 6];
  const precoDoDia = (s, dStr) => (s.preco_qui_sab != null && dStr && diasAlto.includes(diaSemana(dStr)) ? s.preco_qui_sab : s.preco);

  const totalEl = h('div', { class: 't' });
  const qtdEl = h('small', {});
  const erro = h('p', { class: 'erro-form' });
  const temAPartir = () => info.servicos.some((s) => sel.has(s.id) && s.a_partir);
  const data = h('input', { type: 'date', min: minInput, max: ultimoDia, value: primeiro, required: true });

  const precoEls = [];
  const atualizarSoma = () => {
    const dStr = data.value || primeiro;
    precoEls.forEach(({ s, el }) => {
      el.textContent = (s.a_partir ? 'a partir de ' : '') + brl(precoDoDia(s, dStr));
    });
    const tServ = info.servicos.filter((s) => sel.has(s.id)).reduce((s, x) => s + precoDoDia(x, dStr), 0);
    const tBeb = (info.bebidas || []).reduce((s, b) => s + (selBebidas.get(b.id) || 0) * b.preco, 0);
    const qtdBeb = [...selBebidas.values()].reduce((s, q) => s + q, 0);
    totalEl.textContent = (temAPartir() ? 'a partir de ' : '') + brl(tServ + tBeb);
    const txtServ = sel.size === 0 ? 'Nenhum serviço escolhido' : sel.size === 1 ? '1 serviço escolhido' : `${sel.size} serviços escolhidos`;
    qtdEl.textContent = qtdBeb > 0 ? `${txtServ} · ${qtdBeb} ${qtdBeb === 1 ? 'bebida' : 'bebidas'}` : txtServ;
  };

  const grupos = [['procedimento', 'Procedimentos'], ['combo', 'Combos premium'], ['assinatura', 'Assinatura']];
  const listas = grupos.map(([cat, titulo]) => {
    const itens = info.servicos.filter((s) => s.categoria === cat);
    if (!itens.length) return null;
    return h('div', { class: 'grupo-servicos' }, h('h3', {}, titulo), itens.map((s) => {
      const cb = h('input', { type: 'checkbox', value: s.id });
      const pEl = h('span', { class: 'p' }, (s.a_partir ? 'a partir de ' : '') + brl(precoDoDia(s, primeiro)));
      precoEls.push({ s, el: pEl });
      const detalhe = s.itens.length && cat !== 'procedimento'
        ? h('small', {}, s.itens.join(' · '))
        : (s.preco_qui_sab != null && s.preco_qui_sab !== s.preco
            ? h('small', {}, `Ter–Qua ${brl(s.preco)} · Qui–Sáb ${brl(s.preco_qui_sab)}`)
            : null);
      const linha = h('label', { class: 'opcao' }, cb,
        h('span', { class: 'n' }, s.nome, detalhe),
        pEl);
      cb.addEventListener('change', () => {
        if (cb.checked) sel.add(s.id); else sel.delete(s.id);
        linha.classList.toggle('sel', cb.checked);
        atualizarSoma();
      });
      return linha;
    }));
  });

  const listaBebidas = (info.bebidas && info.bebidas.length)
    ? h('div', { class: 'grupo-servicos' },
        h('h3', {}, 'Bebidas (opcional)'),
        info.bebidas.map((b) => {
          const cb = h('input', { type: 'checkbox', value: b.id });
          const qtd = h('input', {
            type: 'number', min: 1, max: 20, value: 1, class: 'ajuste', style: 'width:58px', 'aria-label': `Quantidade de ${b.nome}`,
            onclick: (e) => e.stopPropagation(),
            oninput: (e) => {
              const q = Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 1)));
              if (cb.checked) { selBebidas.set(b.id, q); atualizarSoma(); }
            },
          });
          const qtdWrap = h('span', { style: 'display:none;align-items:center;gap:4px' }, '×', qtd);
          const linha = h('label', { class: 'opcao' }, cb,
            h('span', { class: 'n' }, b.nome),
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
    : null;

  const selB = h('select', { onchange: carregarHorarios },
    h('option', { value: '' }, 'Sem preferência (qualquer barbeiro livre)'),
    info.barbeiros.map((b) => h('option', { value: b.id }, b.nome)));
  data.addEventListener('change', () => { atualizarSoma(); carregarHorarios(); });
  const diaTexto = h('p', { class: 'dia-extenso' });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Horários' });
  const obs = h('textarea', { maxlength: 300, placeholder: 'Algum detalhe para o barbeiro? (opcional)' });
  const confirmar = h('button', { class: 'btn', type: 'submit' }, 'Confirmar agendamento');

  async function carregarHorarios() {
    horario = null;
    const d = data.value;
    const n = ++pedidoHorarios; // ignora respostas atrasadas se a pessoa trocar rápido de dia
    if (!d) { diaTexto.textContent = ''; chips.replaceChildren(); return; }
    diaTexto.textContent = extenso(d);
    const diaLib = liberadas.has(d);
    if ((diaLib ? d < info.hoje : d < dataMin) || d > ultimoDia) {
      chips.replaceChildren(h('p', { class: 'nota' }, `Escolha uma data entre ${dataCurta(diaLib ? info.hoje : dataMin)} e ${dataCurta(ultimoDia)}.`));
      return;
    }
    if (!diaLib && fechadas.has(d)) { chips.replaceChildren(h('p', { class: 'nota' }, 'A barbearia não abrirá nesta data. Escolha outro dia.')); return; }
    if (!diaLib && !info.dias.includes(diaSemana(d))) { chips.replaceChildren(h('p', { class: 'nota' }, 'A barbearia não atende neste dia da semana (domingos e segundas fechados). Escolha outra data.')); return; }
    chips.replaceChildren(h('p', { class: 'nota' }, 'Carregando horários…'));
    try {
      const r = await api('GET', `/api/publico/horarios?data=${d}${selB.value ? `&barbeiro_id=${selB.value}` : ''}`);
      if (n !== pedidoHorarios) return;
      if (r.agenda_fechada) { chips.replaceChildren(h('p', { class: 'nota' }, 'A agenda online foi fechada pela barbearia.')); return; }
      const livres = r.horarios.filter((x) => x.livre);
      if (!livres.length) { chips.replaceChildren(h('p', { class: 'nota' }, 'Não há horários livres neste dia. Tente outra data ou outro barbeiro.')); return; }
      chips.replaceChildren(...r.horarios.map((x) => h('button', {
        type: 'button', class: 'chip', disabled: !x.livre, 'aria-pressed': 'false', 'data-horario': x.horario,
        title: x.livre ? '' : 'Indisponível',
        onclick: (e) => {
          horario = x.horario;
          chips.querySelectorAll('.chip').forEach((c) => { c.classList.toggle('sel', c === e.currentTarget); c.setAttribute('aria-pressed', String(c === e.currentTarget)); });
        },
      }, x.horario)));
    } catch (e) {
      if (n === pedidoHorarios && e.message !== 'sessao') chips.replaceChildren(h('p', { class: 'erro-form' }, e.message));
    }
  }

  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      erro.textContent = '';
      if (!sel.size) { erro.textContent = 'Escolha pelo menos um serviço.'; return; }
      if (!data.value) { erro.textContent = 'Escolha a data.'; return; }
      if (!horario) { erro.textContent = 'Escolha um horário.'; return; }
      confirmar.disabled = true;
      try {
        const a = await api('POST', '/api/cliente/agendamentos', {
          servicos: [...sel],
          bebidas: [...selBebidas.entries()].map(([produto_id, quantidade]) => ({ produto_id, quantidade })),
          barbeiro_id: selB.value ? Number(selB.value) : null, data: data.value, horario, observacao: obs.value,
        });
        aviso(`Agendado! ${dataCurta(a.data)} às ${a.horario} com ${a.barbeiro_nome}.`);
        telaArea();
      } catch (err) {
        if (err.message === 'sessao') return;
        erro.textContent = err.message;
        confirmar.disabled = false;
        carregarHorarios(); // o horário pode ter sido ocupado: atualiza a lista
      }
    },
  },
    h('div', { class: 'cabeca' },
      h('div', {}, h('h1', {}, 'Novo agendamento'), h('p', { class: 'sub' }, 'Escolha quantos serviços quiser, o barbeiro, o dia e o horário.')),
      h('button', { class: 'btn sec', type: 'button', onclick: () => telaArea() }, 'Voltar')),
    h('section', { class: 'passo' }, h('h2', {}, '1. Serviços e bebidas'), listas, listaBebidas),
    h('section', { class: 'passo' }, h('h2', {}, '2. Barbeiro'), h('label', { class: 'campo' }, 'Com quem você quer ser atendido?', selB)),
    h('section', { class: 'passo' },
      h('h2', {}, '3. Dia e horário'),
      info.agenda_inicio && info.agenda_inicio > info.hoje
        ? h('p', { class: 'nota' }, `Agendamentos online liberados a partir de ${dataCurta(info.agenda_inicio)}.`)
        : null,
      h('label', { class: 'campo' }, 'Dia', data), diaTexto, chips),
    h('section', { class: 'passo' }, h('h2', {}, '4. Observação'), h('label', { class: 'campo' }, 'Opcional', obs)),
    erro,
    h('div', { class: 'soma soma-pagina' },
      h('div', {}, totalEl, qtdEl, h('small', {}, 'Pagamento na barbearia.')),
      confirmar)
  );
  atualizarSoma();
  app.replaceChildren(form);
  carregarHorarios();
}

// ───────── início ─────────
if (lerToken()) telaArea();
else telaEntrada(new URLSearchParams(location.search).get('cadastro') !== null ? 'cadastro' : 'entrar');
