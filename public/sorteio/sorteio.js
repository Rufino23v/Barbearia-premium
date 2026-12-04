'use strict';
/* Barbearia Premium â€” App de Sorteio (PWA para iOS e Android). */

const PROCEDIMENTOS = [
  { id: 'hidratacao', nome: 'HidrataÃ§Ã£o', linhas: ['HidrataÃ§Ã£o'], cor1: '#1d150e', cor2: '#120d09' },
  { id: 'depilacao', nome: 'DepilaÃ§Ã£o Nasal', linhas: ['DepilaÃ§Ã£o', 'Nasal'], cor1: '#281d11', cor2: '#16100a' },
  { id: 'limpeza', nome: 'Limpeza de Pele', linhas: ['Limpeza', 'de Pele'], cor1: '#19120c', cor2: '#0f0b08' },
];

const eliminados = new Set();
let angulo = 0; // radianos
let girando = false;
let ultimoSorteado = null;
let somAtivo = true;
let audioCtx = null;
let promptInstalar = null;

const canvas = document.getElementById('roleta');
const ctx = canvas.getContext('2d');
const btnGirar = document.getElementById('btn-girar');
const btnCentro = document.getElementById('btn-centro');
const btnRestaurar = document.getElementById('btn-restaurar');
const btnSom = document.getElementById('btn-som');
const btnInstalar = document.getElementById('btn-instalar');
const statusEl = document.getElementById('status-roleta');
const listaEl = document.getElementById('lista-proc');
const modalRes = document.getElementById('modal-resultado');
const modalInst = document.getElementById('modal-instalar');
const resTitulo = document.getElementById('res-titulo');
const btnMarcarFeito = document.getElementById('btn-marcar-feito');
const btnNovoCliente = document.getElementById('btn-novo-cliente');

function ativos() {
  return PROCEDIMENTOS.filter((p) => !eliminados.has(p.id));
}

function aleatorioSeguro(max) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ Ãudio suave (Web Audio API, sem arquivos externos) â”€â”€â”€â”€â”€â”€â”€â”€â”€
function garantirAudio() {
  if (!somAtivo) return null;
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
function tocarTick() {
  const ac = garantirAudio();
  if (!ac) return;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(720, ac.currentTime);
  osc.frequency.exponentialRampToValueAtTime(280, ac.currentTime + 0.035);
  gain.gain.setValueAtTime(0.08, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.04);
  osc.connect(gain);
  gain.connect(ac.destination);
  osc.start();
  osc.stop(ac.currentTime + 0.045);
}
function tocarVitoria() {
  const ac = garantirAudio();
  if (!ac) return;
  [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
    const t = ac.currentTime + i * 0.09;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.11, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(t);
    osc.stop(t + 0.48);
  });
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ Desenho da roleta (alta definiÃ§Ã£o) â”€â”€â”€â”€â”€â”€â”€â”€â”€
function desenharRoleta() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const tamanho = 340;
  if (canvas.width !== tamanho * dpr) {
    canvas.width = tamanho * dpr;
    canvas.height = tamanho * dpr;
  }
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, tamanho, tamanho);

  const cx = tamanho / 2;
  const cy = tamanho / 2;
  const raioExterno = tamanho / 2 - 4;
  const raio = raioExterno - 14;
  const itens = ativos();

  // Aro dourado metÃ¡lico externo
  const aroGrad = ctx.createLinearGradient(0, 0, tamanho, tamanho);
  aroGrad.addColorStop(0, '#f6dd90');
  aroGrad.addColorStop(0.45, '#c99738');
  aroGrad.addColorStop(0.75, '#7a5718');
  aroGrad.addColorStop(1, '#f0d27d');
  ctx.beginPath();
  ctx.arc(cx, cy, raioExterno, 0, Math.PI * 2);
  ctx.fillStyle = aroGrad;
  ctx.fill();

  // Fundo interno escuro
  ctx.beginPath();
  ctx.arc(cx, cy, raio, 0, Math.PI * 2);
  ctx.fillStyle = '#0c0907';
  ctx.fill();

  if (itens.length === 0) {
    ctx.fillStyle = '#a89b84';
    ctx.font = '600 15px Manrope, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Nenhum procedimento', cx, cy - 10);
    ctx.fillText('no sorteio', cx, cy + 12);
  } else {
    const passo = (Math.PI * 2) / itens.length;
    itens.forEach((item, i) => {
      const ini = angulo + i * passo - Math.PI / 2;
      const fim = ini + passo;
      const meio = ini + passo / 2;

      // Fatia
      const g = ctx.createRadialGradient(cx, cy, 24, cx, cy, raio);
      g.addColorStop(0, item.cor2);
      g.addColorStop(1, item.cor1);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, raio, ini, fim);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();

      // DivisÃ³ria dourada
      if (itens.length > 1) {
        ctx.strokeStyle = 'rgba(212, 166, 74, .65)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Texto da fatia
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(meio);
      ctx.fillStyle = '#f6dd90';
      ctx.font = '700 19px "Cormorant Garamond", Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const dist = itens.length === 1 ? raio * 0.56 : raio * 0.61;
      const linhas = item.linhas;
      const alt = 22;
      const offsetY = -((linhas.length - 1) * alt) / 2;
      ctx.translate(dist, 0);
      ctx.rotate(Math.PI / 2);
      linhas.forEach((linha, li) => {
        ctx.fillText(linha, 0, offsetY + li * alt);
      });
      ctx.restore();
    });
  }

  // Pinos dourados na borda
  const totalPinos = 24;
  for (let i = 0; i < totalPinos; i++) {
    const a = angulo + (i * Math.PI * 2) / totalPinos;
    const px = cx + Math.cos(a) * (raio + 7);
    const py = cy + Math.sin(a) * (raio + 7);
    ctx.beginPath();
    ctx.arc(px, py, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = i % 2 === 0 ? '#fff2c2' : '#4a330c';
    ctx.fill();
  }

  ctx.restore();
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ Lista de procedimentos (eliminar / restaurar) â”€â”€â”€â”€â”€â”€â”€â”€â”€
function desenharLista() {
  listaEl.replaceChildren(
    ...PROCEDIMENTOS.map((p) => {
      const fora = eliminados.has(p.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'card-proc' + (fora ? ' eliminado' : '');
      btn.setAttribute('aria-pressed', String(!fora));
      btn.dataset.id = p.id;
      const nome = document.createElement('span');
      nome.className = 'nome';
      nome.textContent = p.nome;
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = fora ? 'âœ• JÃ¡ realizado' : 'âœ“ No sorteio';
      btn.append(nome, tag);
      btn.addEventListener('click', () => {
        if (girando) return;
        if (eliminados.has(p.id)) eliminados.delete(p.id);
        else eliminados.add(p.id);
        atualizarTela();
      });
      return btn;
    })
  );
}

function atualizarTela() {
  const lista = ativos();
  desenharLista();
  desenharRoleta();
  btnRestaurar.hidden = eliminados.size === 0;
  const travado = girando || lista.length === 0;
  btnGirar.disabled = travado;
  btnCentro.disabled = travado;

  if (lista.length === 0) {
    statusEl.textContent = 'Todos os procedimentos foram eliminados. Reative ao menos um para sortear.';
  } else if (lista.length === 1) {
    statusEl.textContent = `Apenas 1 procedimento disponÃ­vel: ${lista[0].nome}.`;
  } else {
    statusEl.textContent = `${lista.length} procedimentos no sorteio.`;
  }
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ AnimaÃ§Ã£o do sorteio â”€â”€â”€â”€â”€â”€â”€â”€â”€
function sortear() {
  const lista = ativos();
  if (girando || lista.length === 0) return;
  girando = true;
  btnGirar.disabled = true;
  btnCentro.disabled = true;
  statusEl.textContent = 'Sorteandoâ€¦';

  const escolhidoIdx = aleatorioSeguro(lista.length);
  const escolhido = lista[escolhidoIdx];
  const passo = (Math.PI * 2) / lista.length;

  // O ponteiro fica no topo (-PI/2). A fatia i ocupa [angulo + i*passo - PI/2, angulo + (i+1)*passo - PI/2].
  // Para o centro da fatia `escolhidoIdx` parar exatamente no topo, precisamos que:
  // (anguloFinal + (escolhidoIdx + 0.5) * passo) â‰¡ 0 (mod 2*PI).
  const margem = (Math.random() - 0.5) * passo * 0.55; // pequena variaÃ§Ã£o natural dentro da fatia
  const alvoMod = (Math.PI * 2 - ((escolhidoIdx + 0.5) * passo + margem) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  const atualMod = ((angulo % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const deltaMod = (alvoMod - atualMod + Math.PI * 2) % (Math.PI * 2);
  const voltas = (5 + aleatorioSeguro(2)) * Math.PI * 2;

  const inicioAng = angulo;
  const destinoAng = inicioAng + voltas + deltaMod;
  const duracao = 4200;
  const t0 = performance.now();
  let ultimoIndiceTick = -1;

  function quadro(agora) {
    const p = Math.min((agora - t0) / duracao, 1);
    const ease = 1 - Math.pow(1 - p, 4); // desaceleraÃ§Ã£o suave
    angulo = inicioAng + (destinoAng - inicioAng) * ease;
    desenharRoleta();

    const idxAtual = Math.floor((((Math.PI * 2 - (angulo % (Math.PI * 2))) % (Math.PI * 2)) / passo));
    if (idxAtual !== ultimoIndiceTick) {
      ultimoIndiceTick = idxAtual;
      tocarTick();
    }

    if (p < 1) {
      requestAnimationFrame(quadro);
    } else {
      angulo = destinoAng % (Math.PI * 2);
      girando = false;
      ultimoSorteado = escolhido;
      atualizarTela();
      statusEl.textContent = `Sorteado: ${escolhido.nome}`;
      tocarVitoria();
      abrirResultado(escolhido);
    }
  }
  requestAnimationFrame(quadro);
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ Modal de resultado + confete dourado â”€â”€â”€â”€â”€â”€â”€â”€â”€
function abrirResultado(proc) {
  resTitulo.textContent = proc.nome;
  modalRes.hidden = false;
  animarConfete();
}

function animarConfete() {
  const c = document.getElementById('confete');
  const cx = c.getContext('2d');
  const rect = c.getBoundingClientRect();
  c.width = rect.width || 380;
  c.height = rect.height || 340;
  const cores = ['#f6dd90', '#d4a64a', '#b5842c', '#fff3c4'];
  const pecas = Array.from({ length: 42 }, () => ({
    x: c.width / 2 + (Math.random() - 0.5) * 60,
    y: c.height * 0.35,
    vx: (Math.random() - 0.5) * 7,
    vy: -Math.random() * 6 - 2,
    tam: 3 + Math.random() * 4,
    cor: cores[Math.floor(Math.random() * cores.length)],
    vida: 1,
  }));
  function step() {
    cx.clearRect(0, 0, c.width, c.height);
    let vivos = 0;
    for (const p of pecas) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.2;
      p.vida -= 0.015;
      if (p.vida > 0) {
        vivos++;
        cx.globalAlpha = p.vida;
        cx.fillStyle = p.cor;
        cx.fillRect(p.x, p.y, p.tam, p.tam * 0.6);
      }
    }
    cx.globalAlpha = 1;
    if (vivos > 0 && !modalRes.hidden) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ Eventos â”€â”€â”€â”€â”€â”€â”€â”€â”€
btnGirar.addEventListener('click', sortear);
btnCentro.addEventListener('click', sortear);
btnRestaurar.addEventListener('click', () => {
  if (girando) return;
  eliminados.clear();
  atualizarTela();
});
btnSom.addEventListener('click', () => {
  somAtivo = !somAtivo;
  btnSom.textContent = somAtivo ? 'Som: ligado' : 'Som: mudo';
  btnSom.setAttribute('aria-pressed', String(somAtivo));
});

btnMarcarFeito.addEventListener('click', () => {
  if (ultimoSorteado) eliminados.add(ultimoSorteado.id);
  modalRes.hidden = true;
  atualizarTela();
});
btnNovoCliente.addEventListener('click', () => {
  eliminados.clear();
  modalRes.hidden = true;
  atualizarTela();
});

[modalRes, modalInst].forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target.hasAttribute('data-fechar')) m.hidden = true;
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    modalRes.hidden = true;
    modalInst.hidden = true;
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€ PWA (instalaÃ§Ã£o Android / iOS e cache offline) â”€â”€â”€â”€â”€â”€â”€â”€â”€
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  promptInstalar = e;
});
btnInstalar.addEventListener('click', async () => {
  if (promptInstalar) {
    try {
      await promptInstalar.prompt();
      await promptInstalar.userChoice.catch(() => {});
      promptInstalar = null;
      return;
    } catch { /* cai no modal com o passo a passo */ }
  }
  modalInst.hidden = false;
});
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sorteio/sw.js').catch(() => {});
}

// InÃ­cio
atualizarTela();


