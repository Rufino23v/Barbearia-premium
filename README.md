# Barbearia Premium — sistema de agenda e comissões

Os dados ficam no **Turso** (banco SQLite na nuvem) e o sistema roda na **Vercel**. Assim a agenda é a mesma em qualquer computador ou celular e não se perde nada quando o site reinicia ou é atualizado.

## Publicar na Vercel (passo a passo)

### 1. Criar o banco no Turso

1. Crie uma conta em https://turso.tech e crie um banco (por exemplo `barbearia`). Escolha a região mais próxima do Brasil que estiver disponível.
2. Anote duas coisas do banco:
   - a **URL**, que começa com `libsql://`
   - um **token de acesso** (gere no painel do banco)

   Pelo terminal, o equivalente é:
   ```bash
   turso db create barbearia
   turso db show barbearia --url
   turso db tokens create barbearia
   ```

Não precisa criar tabelas: o sistema cria tudo sozinho no primeiro acesso, já com os procedimentos, combos e a assinatura.

### 2. Subir o código para o GitHub

```bash
git add .
git commit -m "Barbearia Premium"
git push
```

### 3. Criar o projeto na Vercel

1. Em https://vercel.com, clique em **Add New → Project** e escolha o repositório.
2. Em **Framework Preset**, deixe **Other**. Não precisa de comando de build (o `vercel.json` já configura tudo).
3. Em **Environment Variables**, cadastre:

| Variável | Valor |
|---|---|
| `TURSO_DATABASE_URL` | a URL `libsql://...` do passo 1 |
| `TURSO_AUTH_TOKEN` | o token do passo 1 |
| `ADMIN_PASSWORD` | a senha de acesso ao sistema (use uma forte e longa) |

4. Clique em **Deploy**. Ao terminar, abra o endereço, digite a senha e cadastre os barbeiros.

Sem `ADMIN_PASSWORD` o sistema **se recusa a funcionar** na Vercel, de propósito: sem senha, qualquer pessoa com o link veria a agenda e o financeiro.

Se mudar alguma variável depois, é preciso publicar de novo (**Deployments → Redeploy**) para valer.

## Google Agenda de cada barbeiro (opcional)

Cada barbeiro autoriza uma vez com a conta Google dele. Depois disso, cada atendimento vira um evento de 1 hora na agenda dele; ao remarcar ou cancelar, o evento acompanha.

Configuração única, feita por quem administra o sistema:

1. Acesse https://console.cloud.google.com e crie um projeto.
2. Em **APIs e serviços → Biblioteca**, ative a **Google Calendar API**.
3. Em **Tela de consentimento OAuth**, configure o app. Enquanto estiver em modo "teste", adicione o e-mail Google de cada barbeiro como **usuário de teste**.
4. Em **Credenciais → Criar credenciais → ID do cliente OAuth** (tipo *Aplicativo da Web*), adicione este URI de redirecionamento: `https://SEU-ENDERECO.vercel.app/oauth2callback`.
5. Na Vercel, cadastre `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`, e publique de novo. Se o Google reclamar do endereço de retorno, cadastre também `BASE_URL` com o endereço do site (sem `/` no final), por exemplo `https://barbearia-premium.vercel.app`.
6. No sistema, na aba **Barbeiros**, cadastre o e-mail do barbeiro e clique em **Conectar Google Agenda**.

## Testar no seu computador

Funciona sem instalar nada (Node.js 22.5 ou mais novo): os dados ficam no arquivo `data/barbearia.db`.

```bash
npm start
```

Abra http://localhost:3000. Esse arquivo local é separado do banco da Vercel: os dados de um não aparecem no outro.

Para testar o Turso no computador, rode `npm install` e inicie com as variáveis:

```bash
TURSO_DATABASE_URL="libsql://..." TURSO_AUTH_TOKEN="..." ADMIN_PASSWORD="senha" npm start
```

## Regras do sistema

- Atendimento de **terça a sábado**, nos horários 09h, 10h, 11h, 13h, 14h, 15h, 16h, 17h, 18h e 19h. Um barbeiro não pode ter dois clientes no mesmo horário (mesmo se duas pessoas tentarem ao mesmo tempo).
- O valor de cada atendimento é a soma dos serviços escolhidos. Serviços "a partir de" (Luzes, Coloração, Selagem, Nevou) permitem ajustar o valor na hora.
- Cada barbeiro recebe **40%** do valor do atendimento. Na aba **Comissões**, o valor "a pagar" soma só os atendimentos marcados como **concluídos**; os ainda agendados aparecem como "previsto".
- Nada é apagado de verdade: cancelar um atendimento ou remover um barbeiro/serviço só o esconde, e o histórico e as comissões continuam corretos.

## Cuidados

- Guarde bem o token do Turso e a senha do sistema; nunca coloque nos arquivos do código, só nas variáveis da Vercel.
- Confira no site do Turso os limites do plano gratuito e como fazer cópias de segurança do banco.
