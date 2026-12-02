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
    return obj && typeof obj.telefone === 'string' && typeof obj.senha === 'string' ? obj : null;
  } catch { return null; }
}
function salvarLembrar(telefone, senha) {
  localStorage.setItem(CHAVE_LEMBRAR, JSON.stringify({ telefone, senha }));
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
  if (r.status === 401 && !/\/(login|cadastro|esqueci-senha|redefinir-senha)$/.test(url)) {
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

// ───────── entrar / criar cadastro ─────────
function telaEntrada(modo = 'entrar', mensagem = '') {
  desenharMenu(false);
  const cadastro = modo === 'cadastro';
  const salvo = !cadastro ? lerLembrar() : null;
  const nome = h('input', { required: true, maxlength: 100, autocomplete: 'name' });
  const tel = campoTelefone(salvo ? mascaraTelefone(salvo.telefone) : '');
  const senha = h('input', {
    type: 'password', required: true, minlength: 6, maxlength: 100,
    autocomplete: cadastro ? 'new-password' : 'current-password',
    value: salvo ? salvo.senha : '',
  });
  const senha2 = h('input', { type: 'password', required: true, maxlength: 100, autocomplete: 'new-password' });
  const lembrar = h('input', { type: 'checkbox', checked: cadastro ? true : !!salvo });
  const msg = h('p', { class: 'erro-form' }, mensagem || '');
  const botao = h('button', { class: 'btn largo', type: 'submit' }, cadastro ? 'Criar cadastro' : 'Entrar');

  const form = h('form', {
    class: 'cartao-entrada', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      msg.textContent = '';
      if (cadastro && !nome.value.trim()) { msg.textContent = 'Informe seu nome.'; return nome.focus(); }
      if (tel.value.replace(/\D/g, '').length < 10) { msg.textContent = 'Informe seu celular com DDD.'; return tel.focus(); }
      if (cadastro && senha.value.length < 6) { msg.textContent = 'A senha precisa ter pelo menos 6 caracteres.'; return senha.focus(); }
      if (cadastro && senha.value !== senha2.value) { msg.textContent = 'As senhas não são iguais.'; return senha2.focus(); }
      if (!senha.value) { msg.textContent = 'Informe sua senha.'; return senha.focus(); }
      botao.disabled = true;
      try {
        const r = cadastro
          ? await api('POST', '/api/cliente/cadastro', { nome: nome.value, telefone: tel.value, senha: senha.value })
          : await api('POST', '/api/cliente/login', { telefone: tel.value, senha: senha.value });
        salvarToken(r.token, lembrar.checked);
        if (lembrar.checked) salvarLembrar(tel.value, senha.value);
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
      ? 'Crie seu cadastro uma vez e agende quando quiser. Seus atendimentos ficam salvos aqui.'
      : 'Entre com seu celular e senha para agendar, ver ou cancelar seus horários.'),
    h('div', { class: 'troca-modo' },
      h('button', { type: 'button', class: !cadastro ? 'ativa' : '', onclick: () => telaEntrada('entrar') }, 'Entrar'),
      h('button', { type: 'button', class: cadastro ? 'ativa' : '', onclick: () => telaEntrada('cadastro') }, 'Criar cadastro')),
    cadastro ? h('label', { class: 'campo' }, 'Seu nome', nome) : null,
    h('label', { class: 'campo' }, 'Celular (com DDD)', tel),
    h('label', { class: 'campo' }, cadastro ? 'Crie uma senha (mínimo 6 caracteres)' : 'Senha', senha),
    cadastro ? h('label', { class: 'campo' }, 'Repita a senha', senha2) : null,
    h('label', { class: 'lembrar-linha' }, lembrar, h('span', {}, 'Lembrar celular e senha neste dispositivo')),
    msg,
    botao,
    !cadastro
      ? h('div', { class: 'acoes-entrada' },
          h('button', { type: 'button', class: 'link-btn', onclick: () => telaRecuperarSenha(tel.value) }, 'Esqueceu a senha?'))
      : null
  );
  app.replaceChildren(form);
  if (!salvo) (cadastro ? nome : tel).focus();
}

// ───────── recuperação de senha por SMS (código de 5 dígitos) ─────────
function telaRecuperarSenha(telInicial = '') {
  desenharMenu(false);
  const tel = campoTelefone(telInicial ? mascaraTelefone(telInicial) : '');
  const msg = h('p', { class: 'erro-form' });
  const botao = h('button', { class: 'btn largo', type: 'submit' }, 'Enviar código por SMS');

  const form = h('form', {
    class: 'cartao-entrada', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      msg.textContent = '';
      if (tel.value.replace(/\D/g, '').length < 10) { msg.textContent = 'Informe seu celular com DDD.'; return tel.focus(); }
      botao.disabled = true;
      try {
        const r = await api('POST', '/api/cliente/esqueci-senha', { telefone: tel.value });
        aviso('Código de 5 dígitos enviado por SMS.');
        telaConfirmarCodigo(r.telefone || tel.value, r.modo_local ? r.codigo_local : null);
      } catch (err) {
        msg.textContent = err.message;
        botao.disabled = false;
      }
    },
  },
    h('h1', {}, 'Recuperar senha'),
    h('p', { class: 'sub' }, 'Confirme o número do seu celular cadastrado. Vamos enviar um código de verificação de 5 dígitos por SMS.'),
    h('label', { class: 'campo' }, 'Celular cadastrado (com DDD)', tel),
    msg,
    botao,
    h('div', { class: 'acoes-entrada' },
      h('button', { type: 'button', class: 'link-btn', onclick: () => telaEntrada('entrar') }, 'Voltar para entrar'))
  );
  app.replaceChildren(form);
  tel.focus();
}

function telaConfirmarCodigo(telefone, codigoLocal = null) {
  desenharMenu(false);
  const codigo = h('input', {
    type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 5, required: true, placeholder: '00000',
    oninput: (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5); },
  });
  const senha = h('input', { type: 'password', required: true, minlength: 6, maxlength: 100, autocomplete: 'new-password' });
  const senha2 = h('input', { type: 'password', required: true, maxlength: 100, autocomplete: 'new-password' });
  const msg = h('p', { class: 'erro-form' });
  const avisoLocal = codigoLocal ? h('p', { class: 'nota aviso-local' }, `Modo de teste local — código SMS gerado: ${codigoLocal}`) : null;
  const botao = h('button', { class: 'btn largo', type: 'submit' }, 'Confirmar e salvar nova senha');
  const reenviar = h('button', {
    type: 'button', class: 'link-btn',
    onclick: async () => {
      msg.textContent = '';
      reenviar.disabled = true;
      try {
        const r = await api('POST', '/api/cliente/esqueci-senha', { telefone });
        aviso('Novo código enviado por SMS.');
        if (r.modo_local && avisoLocal) avisoLocal.textContent = `Modo de teste local — código SMS gerado: ${r.codigo_local}`;
      } catch (err) { msg.textContent = err.message; }
      reenviar.disabled = false;
    },
  }, 'Reenviar código');

  const form = h('form', {
    class: 'cartao-entrada', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      msg.textContent = '';
      if (codigo.value.length !== 5) { msg.textContent = 'Digite os 5 dígitos do código recebido no SMS.'; return codigo.focus(); }
      if (senha.value.length < 6) { msg.textContent = 'A nova senha precisa ter pelo menos 6 caracteres.'; return senha.focus(); }
      if (senha.value !== senha2.value) { msg.textContent = 'As senhas não são iguais.'; return senha2.focus(); }
      botao.disabled = true;
      try {
        const r = await api('POST', '/api/cliente/redefinir-senha', { telefone, codigo: codigo.value, nova_senha: senha.value });
        const tinhaLembrar = !!lerLembrar();
        salvarToken(r.token, tinhaLembrar);
        if (tinhaLembrar) salvarLembrar(telefone, senha.value);
        aviso('Senha atualizada com sucesso!');
        telaArea();
      } catch (err) {
        msg.textContent = err.message;
        botao.disabled = false;
      }
    },
  },
    h('h1', {}, 'Digite o código'),
    h('p', { class: 'sub' }, `Enviamos um código de 5 dígitos por SMS para ${telefone}. Ele vale por 15 minutos.`),
    avisoLocal,
    h('label', { class: 'campo' }, 'Código de 5 dígitos', codigo),
    h('label', { class: 'campo' }, 'Nova senha (mínimo 6 caracteres)', senha),
    h('label', { class: 'campo' }, 'Repita a nova senha', senha2),
    msg,
    botao,
    h('div', { class: 'acoes-entrada' },
      reenviar,
      h('button', { type: 'button', class: 'link-btn', onclick: () => telaRecuperarSenha(telefone) }, 'Trocar celular'))
  );
  app.replaceChildren(form);
  codigo.focus();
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
  let horario = null;
  let pedidoHorarios = 0;
  const fechadas = new Set(info.datas_fechadas || []);
  const dataMin = info.data_minima || info.hoje;
  const atende = (d) => info.dias.includes(diaSemana(d)) && !fechadas.has(d);
  const ultimoDia = somaDias(dataMin, info.dias_antecedencia);
  let primeiro = dataMin;
  for (let i = 0; i < 60 && !atende(primeiro) && primeiro < ultimoDia; i++) primeiro = somaDias(primeiro, 1);

  const totalEl = h('div', { class: 't' });
  const qtdEl = h('small', {});
  const erro = h('p', { class: 'erro-form' });
  const temAPartir = () => info.servicos.some((s) => sel.has(s.id) && s.a_partir);
  const atualizarSoma = () => {
    const t = info.servicos.filter((s) => sel.has(s.id)).reduce((s, x) => s + x.preco, 0);
    totalEl.textContent = (temAPartir() ? 'a partir de ' : '') + brl(t);
    qtdEl.textContent = sel.size === 0 ? 'Nenhum serviço escolhido' : sel.size === 1 ? '1 serviço escolhido' : `${sel.size} serviços escolhidos`;
  };

  const grupos = [['procedimento', 'Procedimentos'], ['combo', 'Combos premium'], ['assinatura', 'Assinatura']];
  const listas = grupos.map(([cat, titulo]) => {
    const itens = info.servicos.filter((s) => s.categoria === cat);
    if (!itens.length) return null;
    return h('div', { class: 'grupo-servicos' }, h('h3', {}, titulo), itens.map((s) => {
      const cb = h('input', { type: 'checkbox', value: s.id });
      const linha = h('label', { class: 'opcao' }, cb,
        h('span', { class: 'n' }, s.nome, s.itens.length && cat !== 'procedimento' ? h('small', {}, s.itens.join(' · ')) : null),
        h('span', { class: 'p' }, (s.a_partir ? 'a partir de ' : '') + brl(s.preco)));
      cb.addEventListener('change', () => {
        if (cb.checked) sel.add(s.id); else sel.delete(s.id);
        linha.classList.toggle('sel', cb.checked);
        atualizarSoma();
      });
      return linha;
    }));
  });

  const selB = h('select', { onchange: carregarHorarios },
    h('option', { value: '' }, 'Sem preferência (qualquer barbeiro livre)'),
    info.barbeiros.map((b) => h('option', { value: b.id }, b.nome)));
  const data = h('input', { type: 'date', min: dataMin, max: ultimoDia, value: primeiro, required: true, onchange: carregarHorarios });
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
    if (d < dataMin || d > ultimoDia) {
      chips.replaceChildren(h('p', { class: 'nota' }, `Escolha uma data entre ${dataCurta(dataMin)} e ${dataCurta(ultimoDia)}.`));
      return;
    }
    if (fechadas.has(d)) { chips.replaceChildren(h('p', { class: 'nota' }, 'A barbearia não abrirá nesta data. Escolha outro dia.')); return; }
    if (!info.dias.includes(diaSemana(d))) { chips.replaceChildren(h('p', { class: 'nota' }, 'A barbearia não atende neste dia da semana (domingos e segundas fechados). Escolha outra data.')); return; }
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
          servicos: [...sel], barbeiro_id: selB.value ? Number(selB.value) : null, data: data.value, horario, observacao: obs.value,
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
    h('section', { class: 'passo' }, h('h2', {}, '1. Serviços'), listas),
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
