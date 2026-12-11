# Barbearia Premium — Sistema de Agenda, Clientes e Comissões

Sistema completo para gestão de barbearia com **painel administrativo (`/`)** e **área de agendamento online para clientes (`/agendar`)**.

Os dados ficam salvos no **Turso** (SQLite na nuvem) e a aplicação roda na **Vercel** (função serverless + arquivos estáticos), sem depender de frameworks pesados. Também funciona 100% localmente no computador com SQLite nativo do Node.js.

---

## Funcionalidades

### Painel da Barbearia (`/`)
Protegido por senha (`ADMIN_PASSWORD`). Possui seis abas:

1. **Agenda**
   - Grade diária de horários por barbeiro (`09:00` às `11:00` e `13:00` às `19:00`), com horários personalizáveis por barbeiro e por dia.
   - Sempre abre na **data local do dispositivo** que está acessando e atualiza automaticamente na virada do dia se a aba ficar aberta.
   - Criação, edição, remarcação, conclusão e cancelamento de atendimentos (com soma automática de serviços, ajuste na hora para serviços *"a partir de"* e preço automático por dia da semana para Corte e Barba).
   - **Conclusão de atendimento:** exige a **forma de pagamento** (`débito`, `crédito`, `pix` ou `dinheiro`) e permite adicionar **produtos adquiridos** (nunca exibidos no agendamento), escolhendo quem vendeu (barbeiro ou recepcionista).
   - Identificação visual de agendamentos feitos online (*"Agendado pelo cliente"*).
   - **Configurar agenda (abertura e fechamento):**
     - Abrir ou fechar a agenda online com um clique (sem bloquear o uso interno da agenda pelo administrador);
     - Definir data inicial de liberação para clientes (padrão: `04/12/2026`);
     - Escolher quais dias da semana atendem (padrão: terça a sábado, com domingos e segundas restritos);
     - Bloquear datas específicas (folgas e feriados).
2. **Caixa**
   - Abertura e fechamento diário do caixa (com opção de reabertura para ajustes).
   - Exibe todos os serviços prestados e produtos adquiridos no dia, com lançamento de venda avulsa e seleção/edição da forma de pagamento (`débito`, `crédito`, `pix` e `dinheiro`).
   - Ao fechar o caixa, gera e salva permanentemente o **relatório diário** (total do dia, serviços prestados, produtos adquiridos, comissões de cada barbeiro e recepcionista e totais por forma de pagamento).
   - **Extrato do caixa** com histórico de todos os dias para consulta rápida de qualquer relatório.
3. **Serviços e combos**
   - Cadastro e edição de procedimentos, combos premium, assinatura e **produtos** (12 produtos iniciais cadastrados).
   - Suporte a preço fixo, *"a partir de"* e **dois valores por dia da semana** (Terça e Quarta: Corte R$ 45 / Barba R$ 40; Quinta a Sábado: Corte R$ 50 / Barba R$ 45).
4. **Equipe (Barbeiros e Recepcionistas)**
   - Cadastro, edição e remoção lógica de **barbeiros** (com conexão individual ao **Google Agenda**) e **recepcionistas** (20% sobre venda de produtos).
5. **Clientes**
   - Botão **Novo cliente** (nome, telefone e data de nascimento) e link pronto `/agendar` com botão **Copiar link**.
   - Busca por nome ou número de celular e ficha completa com histórico de atendimentos e edição de dados.
6. **Comissões**
   - **Escalonamento mensal por barbeiro** baseado no faturamento de serviços do mês anterior:
     - Até R$ 3.299 → **40%**
     - R$ 3.300 a R$ 4.299 → **42%**
     - A partir de R$ 4.300 → **45%**
   - **Produtos:** **20%** de comissão sobre o valor vendido para o barbeiro ou recepcionista.
   - Exibe tanto a faixa vigente quanto a projeção da faixa do próximo mês.

### Área do Cliente (`/agendar`)
Acessível pelo celular ou computador sem precisar da senha do painel:

- **Cadastro e login sem senha:** cadastro com **nome completo, número de celular e data de nascimento**; login apenas com celular + data de nascimento e opção de lembrar os dados no dispositivo.
- **Agendamento online:**
  - Escolha de **quantos procedimentos, combos ou assinaturas quiser, sem limite**, com atualização automática dos preços conforme o dia da semana (Ter–Qua vs Qui–Sáb) — produtos não aparecem no agendamento;
  - Escolha do barbeiro ou *"Sem preferência (qualquer barbeiro livre)"*;
  - Exibe apenas horários realmente livres (sem expor dados de outros clientes), respeitando a data de abertura, dias da semana permitidos, datas bloqueadas e horários que já passaram;
  - Salva o agendamento direto na agenda do sistema (e no Google Agenda do barbeiro, se conectado).
- **Meus agendamentos e cancelamento:**
  - Lista próximos atendimentos com botão **Cancelar agendamento** (libera o horário na hora e remove o evento do Google Agenda);
  - Exibe o histórico completo de atendimentos.

---

## Pré-requisitos e Necessidades

| Recurso | Obrigatório? | Para quê |
|---|---|---|
| **Node.js 20+** (ou **22.5+** para rodar localmente sem Turso) | Sim | Executar o servidor localmente e na Vercel |
| **Conta no Turso** (https://turso.tech) | Sim (produção) | Banco de dados SQLite na nuvem |
| **Conta na Vercel** (https://vercel.com) + GitHub | Sim (produção) | Hospedagem do site e da API serverless |
| **Google Cloud Console** (Calendar API) | Opcional | Sincronizar atendimentos na Google Agenda dos barbeiros |
| **Twilio** (ou Webhook de SMS) | Opcional | Enviar SMS real de 5 dígitos na recuperação de senha |

---

## Publicar na Vercel (passo a passo)

### 1. Criar o banco de dados no Turso

1. Crie uma conta em https://app.turso.tech e crie um banco (ex.: `barbearia`), escolhendo a região mais próxima do Brasil.
2. No painel do banco, copie a **URL** (começa com `libsql://...`).
3. Clique em **Create Token** (escolha **Expiration: Never** e acesso **Read & Write**) e copie o token (`eyJ...`).

Pelo terminal (se usar a CLI do Turso):
```bash
turso db create barbearia
turso db show barbearia --url
turso db tokens create barbearia
```

> Não é necessário criar tabelas manualmente: no primeiro acesso o sistema cria todas as tabelas (`servicos`, `barbeiros`, `agendamentos`, `agendamento_itens`, `clientes`, `sessoes`, `sessoes_clientes`, `configuracoes`, `codigos_recuperacao`, `meta`), aplica migrações automáticas em bancos antigos e cadastra os serviços iniciais.

### 2. Subir o código para o GitHub

```bash
git add .
git commit -m "Barbearia Premium"
git push
```

### 3. Configurar o projeto na Vercel

1. Em https://vercel.com, clique em **Add New → Project** e importe o repositório.
2. Em **Framework Preset**, deixe **Other** (não precisa de Build Command; o `vercel.json` já define `outputDirectory: "public"`, rewrites de `/api/*`, `/oauth2callback` e `/agendar`).
3. Em **Settings → Environment Variables**, cadastre as variáveis necessárias (marque **Production**, **Preview** e **Development**):

| Variável | Obrigatória | Descrição |
|---|---|---|
| `TURSO_DATABASE_URL` | **Sim** | URL do banco Turso (`libsql://...`) |
| `TURSO_AUTH_TOKEN` | **Sim** | Token de acesso Read & Write do Turso |
| `ADMIN_PASSWORD` | **Sim** | Senha forte para entrar no painel da barbearia (`/`) |
| `BASE_URL` | Opcional | URL pública sem `/` no final (ex.: `https://barbearia-premium.vercel.app`), útil se o Google OAuth reclamar do endereço de retorno |
| `GOOGLE_CLIENT_ID` | Opcional | Client ID OAuth para Google Agenda |
| `GOOGLE_CLIENT_SECRET` | Opcional | Client Secret OAuth para Google Agenda |
| `TWILIO_ACCOUNT_SID` | Opcional | Account SID do Twilio (`AC...`) para envio de SMS |
| `TWILIO_AUTH_TOKEN` | Opcional | Auth Token do Twilio para envio de SMS |
| `TWILIO_FROM` | Opcional | Número Twilio remetente com `+` (ex.: `+15017122661`) |
| `SMS_WEBHOOK_URL` | Opcional | Alternativa ao Twilio: endpoint HTTP que recebe `POST` JSON `{ telefone, mensagem }` |
| `SMS_WEBHOOK_TOKEN` | Opcional | Token Bearer enviado no header `Authorization` do webhook de SMS |

4. Clique em **Deploy**.

> Sempre que adicionar ou alterar variáveis de ambiente depois, faça **Deployments → ⋯ → Redeploy** para a mudança passar a valer.

### 4. Verificar se está tudo certo (`/api/status`)

Após o deploy, abra no navegador:
```
https://SEU-SITE.vercel.app/api/status
```
O endpoint mostra (sem exibir senhas nem tokens) se cada variável está configurada e se a conexão com o Turso funcionou:
```json
{
  "na_vercel": true,
  "variaveis": {
    "TURSO_DATABASE_URL": true,
    "TURSO_AUTH_TOKEN": true,
    "ADMIN_PASSWORD": true,
    "GOOGLE_CLIENT_ID": true,
    "GOOGLE_CLIENT_SECRET": true,
    "SMS_CONFIGURADO": true
  },
  "banco": { "ok": true, "modo": "Turso (nuvem)" }
}
```
Se `"banco.ok"` for `false`, o campo `"erro"` indica exatamente o motivo (ex.: token expirado ou URL inválida).

---

## Integração com Google Agenda (opcional)

Cada barbeiro conecta sua conta Google uma única vez. Depois disso, todo atendimento (criado pelo painel ou pelo cliente em `/agendar`) vira um evento de 1 hora na agenda dele e é atualizado ou removido automaticamente ao remarcar/cancelar.

1. Acesse https://console.cloud.google.com e crie um projeto.
2. Em **APIs e serviços → Biblioteca**, ative a **Google Calendar API**.
3. Em **APIs e serviços → Tela de consentimento OAuth** (ou **Google Auth Platform → Público-alvo**):
   - Configure o app;
   - **Importante:** em modo *Teste*, o Google expira a autorização após **7 dias**. Para não precisar reconectar toda semana, clique em **Publicar app**. (No aviso *"O Google não verificou este app"*, o barbeiro clica em **Avançado → Acessar [app] → Continuar**; funciona para até 100 contas.)
4. Em **Credenciais → Criar credenciais → ID do cliente OAuth** (*Aplicativo da Web*), adicione o URI de redirecionamento:
   `https://SEU-SITE.vercel.app/oauth2callback`
5. Cadastre `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` na Vercel e faça **Redeploy**.
6. No painel, aba **Barbeiros**, informe o e-mail Google do barbeiro e clique em **Conectar Google Agenda**.

---

## Integração com SMS via Twilio (opcional)

Necessária para que o botão **"Esqueceu a senha?"** envie o código aleatório de 5 dígitos por SMS em produção.

1. Crie uma conta em https://www.twilio.com/try-twilio e obtenha um número em **Get a Twilio phone number** (ex.: `+15017122661`).
   - *Atenção:* na conta gratuita (*Trial*), o Twilio só envia SMS para números cadastrados em **Phone Numbers → Manage → Verified Caller IDs**. Para enviar para qualquer cliente, faça o **Upgrade** da conta no Twilio.
2. **Libere envios para o Brasil:** vá em **Messaging → Settings → Geo Permissions**, marque **Brazil (+55)** e salve.
3. No **Console Dashboard**, copie **Account SID**, **Auth Token** e **My Twilio phone number**.
4. Cadastre `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` e `TWILIO_FROM` na Vercel e faça **Redeploy**.
5. Confira em `/api/status` se `"SMS_CONFIGURADO": true`.

> **Alternativa sem Twilio:** você pode usar qualquer outro provedor (Zenvia, Comtele, Evolution/WhatsApp etc.) configurando `SMS_WEBHOOK_URL` (e opcionalmente `SMS_WEBHOOK_TOKEN`). O servidor enviará um `POST` JSON com `{ "telefone": "+5511999999999", "mensagem": "..." }`.

---

## Rodar e testar localmente

Com **Node.js 22.5 ou mais novo**, funciona sem configurar nenhum serviço externo (os dados ficam em `data/barbearia.db`):

```bash
npm install
npm start
```

- Painel administrativo: http://localhost:3000 (sem senha no modo local, a menos que defina `ADMIN_PASSWORD`)
- Área do cliente: http://localhost:3000/agendar
- Diagnóstico: http://localhost:3000/api/status

No modo local, sem Twilio configurado, o **"Esqueceu a senha?"** entra em **modo de teste local**: imprime o código de 5 dígitos no terminal e o exibe na tela para você testar todo o fluxo sem pagar SMS.

Para testar localmente conectado ao banco Turso da nuvem (PowerShell):
```powershell
$env:TURSO_DATABASE_URL="libsql://seu-banco.turso.io"
$env:TURSO_AUTH_TOKEN="seu-token"
$env:ADMIN_PASSWORD="sua-senha"
npm start
```

---

## Estrutura do projeto

```text
├── api/
│   └── index.js          # Ponto de entrada serverless da Vercel
├── lib/
│   ├── db.js             # Camada de banco (Turso via @libsql/client/web ou SQLite local)
│   └── servidor.js       # Rotas da API, autenticação, agenda, clientes, Google Agenda e SMS
├── public/
│   ├── index.html        # Painel administrativo (/)
│   ├── app.js            # Front-end do painel administrativo
│   ├── agendar.html      # Área do cliente (/agendar)
│   ├── agendar.js        # Front-end da área do cliente
│   ├── styles.css        # Estilos compartilhados (tema escuro/dourado)
│   └── logo.png          # Logotipo
├── package.json          # Dependências (@libsql/client) e script npm start
└── vercel.json           # Rewrites (/api/*, /oauth2callback, /agendar) e config da função
```

---

## Regras de negócio e segurança

- **Horários padrão:** `09:00`, `10:00`, `11:00`, `13:00`, `14:00`, `15:00`, `16:00`, `17:00`, `18:00`, `19:00`.
- **Dias de atendimento padrão:** terça a sábado (domingos e segundas fechados), configuráveis pelo admin no botão **Configurar agenda**.
- **Trava contra conflito:** índice único no banco impede dois clientes no mesmo barbeiro/dia/horário, mesmo em acessos simultâneos.
- **Integridade de preços e histórico:** o servidor sempre calcula os preços pela tabela oficial (o cliente não pode alterar valores); cancelamentos e remoções são lógicos, preservando histórico e comissões.
- **Isolamento de acesso:** o token do cliente (`x-cliente-token`) não acessa o painel admin e um cliente não consegue ver ou cancelar agendamentos de outro.
- **Segredos:** nunca coloque tokens, chaves do Twilio/Google ou `ADMIN_PASSWORD` no código — use sempre as variáveis de ambiente da Vercel.
