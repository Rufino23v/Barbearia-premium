'use strict';
/**
 * Gerador leve de PDF 1.4 puro (sem dependências externas) para o relatório de fechamento de caixa.
 * Funciona tanto localmente quanto em funções serverless da Vercel.
 */

const FORMAS_ROTULO = {
  debito: 'Debito',
  credito: 'Credito',
  pix: 'Pix',
  dinheiro: 'Dinheiro',
  link_pagamento: 'Link de pagamento',
  dividido: 'Dividido',
};

const brl = (c) => `R$ ${(Number(c || 0) / 100).toFixed(2).replace('.', ',')}`;
const dataBR = (d) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : String(d || ''));

/** Converte texto UTF-8 para WinAnsi (Latin-1) escapado para string literal PDF. */
function pdfStr(txt) {
  const s = String(txt ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x28 || code === 0x29 || code === 0x5c) {
      out += '\\' + s[i];
    } else if (code >= 0x20 && code <= 0x7e) {
      out += s[i];
    } else if (code >= 0xa0 && code <= 0xff) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else if (code === 0x2013 || code === 0x2014) {
      out += '-';
    } else if (code === 0x00b7 || code === 0x2022) {
      out += '-';
    } else {
      out += ' ';
    }
  }
  return `(${out})`;
}

/** Quebra uma linha longa em múltiplas linhas para caber na largura A4. */
function quebrarLinha(texto, maxChars = 92) {
  const s = String(texto || '').trim();
  if (s.length <= maxChars) return [s];
  const palavras = s.split(/\s+/);
  const linhas = [];
  let atual = '';
  for (const p of palavras) {
    if (!atual) { atual = p; continue; }
    if ((atual + ' ' + p).length <= maxChars) atual += ' ' + p;
    else { linhas.push(atual); atual = p; }
  }
  if (atual) linhas.push(atual);
  return linhas;
}

/** Monta um Buffer PDF válido com múltiplas páginas A4 (595x842 pt). */
function montarPdfPaginas(linhas) {
  const W = 595, H = 842, M = 42;
  const paginas = [];
  let cmds = [];
  let y = H - M;

  const novaPagina = () => {
    if (cmds.length) paginas.push(cmds.join('\n'));
    cmds = [];
    y = H - M;
  };

  for (const item of linhas) {
    const tipo = item.tipo || 'texto';
    const esp = tipo === 'titulo' ? 24 : tipo === 'subtitulo' ? 18 : tipo === 'secao' ? 22 : tipo === 'linha' ? 10 : 14;
    if (y - esp < M) novaPagina();

    if (tipo === 'linha') {
      cmds.push(`0.75 0.60 0.30 RG 0.8 w ${M} ${y} m ${W - M} ${y} l S 0 0 0 RG`);
      y -= esp;
      continue;
    }
    const font = tipo === 'titulo' || tipo === 'secao' || item.negrito ? 'F2' : 'F1';
    const size = tipo === 'titulo' ? 16 : tipo === 'secao' ? 11.5 : tipo === 'subtitulo' ? 10 : 9.2;
    const cor = tipo === 'titulo' || tipo === 'secao' ? '0.52 0.37 0.10 rg' : tipo === 'suave' ? '0.35 0.35 0.35 rg' : '0.10 0.10 0.10 rg';
    const maxC = tipo === 'titulo' ? 60 : tipo === 'secao' ? 78 : 95;
    const pedacos = quebrarLinha(item.texto, maxC);
    for (const ped of pedacos) {
      if (y - esp < M) novaPagina();
      cmds.push(`BT /${font} ${size} Tf ${cor} ${M} ${y} Td ${pdfStr(ped)} Tj ET`);
      y -= (tipo === 'titulo' ? 20 : tipo === 'secao' ? 16 : 13.5);
    }
    if (tipo === 'secao') y -= 2;
  }
  if (cmds.length) paginas.push(cmds.join('\n'));
  if (!paginas.length) paginas.push(`BT /F1 11 Tf ${M} ${H - M} Td (Relatorio vazio) Tj ET`);

  // Objetos PDF: 1=Catalog, 2=Pages, 3=Font F1 (Helvetica), 4=Font F2 (Helvetica-Bold), depois pares Page/Content
  const objs = [];
  const pageIds = [];
  const baseObj = 5;
  for (let i = 0; i < paginas.length; i++) {
    pageIds.push(baseObj + i * 2);
  }
  objs.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj');
  objs.push(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>\nendobj`);
  objs.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj');
  objs.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj');

  for (let i = 0; i < paginas.length; i++) {
    const pId = baseObj + i * 2;
    const cId = pId + 1;
    const stream = paginas[i];
    const len = Buffer.byteLength(stream, 'latin1');
    objs.push(`${pId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cId} 0 R >>\nendobj`);
    objs.push(`${cId} 0 obj\n<< /Length ${len} >>\nstream\n${stream}\nendstream\nendobj`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += o + '\n';
  }
  const xrefPos = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** Gera o PDF completo do fechamento de caixa de um dia. */
function gerarPdfCaixa(rel) {
  const linhas = [];
  linhas.push({ tipo: 'titulo', texto: 'BARBEARIA PREMIUM - FECHAMENTO DE CAIXA' });
  linhas.push({
    tipo: 'subtitulo',
    texto: `Data do caixa: ${dataBR(rel.data)}` + (rel.fechado_em ? `   |   Fechado em: ${new Date(rel.fechado_em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : ''),
  });
  linhas.push({ tipo: 'linha' });

  linhas.push({ tipo: 'secao', texto: 'RESUMO FINANCEIRO DO DIA' });
  linhas.push({ texto: `Total do dia: ${brl(rel.total_dia)}   |   Servicos: ${brl(rel.total_servicos)}   |   Produtos/Bebidas: ${brl(rel.total_produtos)}`, negrito: true });
  linhas.push({ texto: `Descontos concedidos: ${brl(rel.total_descontos || 0)}   |   Gorjetas: ${brl(rel.total_gorjetas || 0)}   |   Comissoes: ${brl(rel.total_comissoes)}` });
  linhas.push({ texto: `Clientes atendidos pela 1a vez no dia: ${rel.clientes_novos || 0}   |   Servicos extras realizados: ${rel.total_extras_qtd || 0} (${brl(rel.total_extras_valor || 0)})` });
  if (rel.valor_abertura || rel.valor_contado != null) {
    linhas.push({
      texto: `Fundo de caixa (abertura): ${brl(rel.valor_abertura || 0)}` + (rel.valor_contado != null ? `   |   Valor contado no fechamento: ${brl(rel.valor_contado)}` : ''),
    });
  }
  if (rel.observacao) linhas.push({ tipo: 'suave', texto: `Observacao: ${rel.observacao}` });
  linhas.push({ tipo: 'linha' });

  linhas.push({ tipo: 'secao', texto: 'TOTAIS POR FORMA DE PAGAMENTO' });
  const pf = rel.por_forma || {};
  for (const [k, rot] of Object.entries(FORMAS_ROTULO)) {
    if (k === 'dividido') continue;
    const f = pf[k] || { servicos: 0, produtos: 0, total: 0 };
    linhas.push({ texto: `${rot}: ${brl(f.total)} (Servicos: ${brl(f.servicos)} | Produtos/Bebidas: ${brl(f.produtos)})` });
  }
  linhas.push({ tipo: 'linha' });

  linhas.push({ tipo: 'secao', texto: `SERVICOS PRESTADOS (${(rel.servicos_prestados || []).length})` });
  if (!(rel.servicos_prestados || []).length) {
    linhas.push({ tipo: 'suave', texto: 'Nenhum servico concluido neste dia.' });
  } else {
    for (const s of rel.servicos_prestados) {
      const pag = s.pagamentos && s.pagamentos.length > 1
        ? s.pagamentos.map((p) => `${FORMAS_ROTULO[p.forma] || p.forma} ${brl(p.valor)}`).join(' + ')
        : (FORMAS_ROTULO[s.forma_pagamento] || 'Nao informado');
      const servs = s.itens && s.itens.length ? s.itens.map((i) => i.nome).join(', ') : 'Apenas produtos/bebidas';
      const extras = [s.desconto > 0 ? `Desc -${brl(s.desconto)}` : '', s.gorjeta > 0 ? `Gorjeta +${brl(s.gorjeta)}` : ''].filter(Boolean).join(' | ');
      linhas.push({
        texto: `${s.horario} | ${s.cliente_nome} (${s.barbeiro_nome}) - ${servs} | ${brl(s.total)}${extras ? ` [${extras}]` : ''} | Pag: ${pag}`,
      });
    }
  }
  linhas.push({ tipo: 'linha' });

  linhas.push({ tipo: 'secao', texto: `SERVICOS EXTRAS DO DIA (${rel.total_extras_qtd || 0})` });
  if (!(rel.servicos_extras || []).length) {
    linhas.push({ tipo: 'suave', texto: 'Nenhum servico extra realizado neste dia.' });
  } else {
    for (const ex of rel.servicos_extras) {
      linhas.push({ texto: `${ex.qtd}x ${ex.nome}${ex.valor > 0 ? ` - ${brl(ex.valor)}` : ' (incluso em combo)'}` });
    }
  }
  linhas.push({ tipo: 'linha' });

  linhas.push({ tipo: 'secao', texto: `PRODUTOS E BEBIDAS (${(rel.produtos_adquiridos || []).length})` });
  if (!(rel.produtos_adquiridos || []).length) {
    linhas.push({ tipo: 'suave', texto: 'Nenhum produto ou bebida vendido neste dia.' });
  } else {
    for (const p of rel.produtos_adquiridos) {
      const comTxt = p.comissao_percent > 0 ? `Com: ${brl(p.comissao)}` : 'Sem comissao';
      linhas.push({
        texto: `${p.quantidade}x ${p.nome} | Cliente: ${p.cliente_nome || 'Venda avulsa'} | Vendedor: ${p.vendedor_nome} | ${brl(p.total)} | ${comTxt}`,
      });
    }
  }
  linhas.push({ tipo: 'linha' });

  linhas.push({ tipo: 'secao', texto: 'COMISSOES DO DIA' });
  const barbs = rel.comissoes_barbeiros || [];
  const receps = rel.comissoes_recepcionistas || [];
  if (!barbs.length && !receps.length) {
    linhas.push({ tipo: 'suave', texto: 'Nenhuma comissao registrada neste dia.' });
  } else {
    for (const b of barbs) {
      const gorjTxt = b.gorjetas > 0 ? ` + Gorjeta ${brl(b.gorjetas)}` : '';
      linhas.push({
        texto: `${b.nome} (Barbeiro ${b.comissao_percent}%): Serv ${brl(b.comissao_servicos)} + Prod ${brl(b.comissao_produtos)} = ${brl(b.comissao_total)}${gorjTxt}`,
      });
    }
    for (const r of receps) {
      linhas.push({
        texto: `${r.nome} (Recepcao 20%): Prod ${brl(r.comissao_produtos)}`,
      });
    }
  }

  return montarPdfPaginas(linhas);
}

module.exports = { gerarPdfCaixa };
