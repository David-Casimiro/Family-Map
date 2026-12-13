# Family-Map (Family Tracker)

Mapa familiar em tempo real, com consentimento: cada pessoa decide compartilhar a própria localização e pode pausar quando quiser.

**Site:** https://david-casimiro.github.io/Family-Map/

## O problema

Saber se quem a gente ama chegou bem — em casa, no trabalho, na casa dos pais — sem transformar isso em vigilância e sem pagar mensalidade de app de rastreamento.

## A solução

Um PWA mobile-first, sem backend próprio: login por e-mail/senha, código da família para agrupar os membros e um mapa ao vivo (Leaflet + OpenStreetMap) com um marcador por pessoa.

- **Consentimento explícito** antes de compartilhar, e botão bem visível para **pausar/retomar** — pausado, fica visível só a última localização registrada.
- **Lugares frequentes** (casa, trabalho…) com cadastro, edição, exclusão e aviso de chegada/saída, com histórico.
- **Perfil** com nome e foto.
- **Redefinir senha na própria página:** o link do e-mail abre o Family Tracker (não a página padrão do Firebase), em português. Abrir a página só verifica o link; a senha só muda quando a pessoa digita a nova senha e aperta "Salvar nova senha" — assim, scanner de e-mail/antivírus que abra o link antes não o queima. Se o link ainda abrir a página padrão do Firebase, dá para copiar o endereço do link no e-mail **sem clicar** e colar em "Já recebi o link por e-mail", na tela de login, e redefinir aqui do mesmo jeito.
- **Um código = um mapa:** cada código fica registado uma única vez. "Novo mapa" com código já usado avisa em vez de criar outra sala ou entrar na dos outros sem dizer; "Entrar num mapa" com código errado avisa que o mapa não existe, em vez de criar silenciosamente uma sala vazia separada. Maiúsculas e acentos não criam salas duplicadas (`Casimiros`, `casímiros` e `casimiros` são o mesmo mapa).
- **Computador é só visualização:** ao abrir no notebook/PC (Windows, Mac, Linux) ou tablet, o app vira painel — vê o mapa, os membros, lugares, histórico e convites, mas não pede GPS nem grava a posição desse aparelho. A localização de cada pessoa consta **somente pelo celular**, para o PC e o celular não disputarem a mesma posição. Pausar/retomar também só no celular; no computador o botão fica desabilitado com o aviso.
- **Diagnóstico visível** (menu → Diagnóstico): estado da conexão no cabeçalho, pré-checagem de GPS/permissão/service worker e registro de eventos copiável. Erro sempre mostra o próximo passo — nunca falha silenciosa.
- Mensagens claras em português quando a localização é negada ou algo não está configurado.

## Como usar

1. Abra o site no celular (dá para instalar como app — PWA).
2. Crie a conta com e-mail e senha e aceite o consentimento.
3. Entre com o código da família (ou crie um mapa novo com um código ainda não usado) e permita a localização no navegador.
4. Veja todo mundo no mapa; pause o compartilhamento quando quiser.
5. No computador, abra a mesma conta para acompanhar como painel de visualização — sua posição continua vindo só do celular.

Para rodar a sua própria cópia: é um site estático (`index.html`, `app.js`, `styles.css`, `sw.js`) publicado no GitHub Pages. Você precisa de um projeto Firebase seu (Authentication e-mail/senha + Cloud Firestore) e das regras de `firestore.rules` — só quem é da mesma família vê os dados. A configuração do Firebase fica no código do app; use a do seu projeto, nunca a de outra pessoa.

## Autenticação e redefinição de senha

Login é e-mail/senha do Firebase Authentication, no plano gratuito (Spark), sem backend próprio. Por isso **não há código curto digitável** (tipo "digite 483920"): gerar e conferir um código desses com segurança exigiria um servidor/Admin SDK (Cloud Functions exige o plano pago Blaze). Conferir código só no navegador seria inseguro — qualquer pessoa poderia redefinir a senha de qualquer outra. No Spark, o Firebase só envia link com um código longo e secreto (`oobCode`); a página própria de redefinição é a forma gratuita e segura de usar esse link sem ele ser queimado por scanner de e-mail.

Para o link abrir nesta página, três passos únicos no **Firebase Console** (projeto `family-map-483f4`):

1. **Authentication → Configurações → Domínios autorizados:** adicionar `david-casimiro.github.io`.
2. **Authentication → Modelos → Redefinição de senha:** personalizar o URL de ação para `https://david-casimiro.github.io/Family-Map/` — é isso que faz o link do e-mail abrir a página própria de redefinir senha em vez da página padrão do Firebase.
3. **Authentication → Modelos → Redefinição de senha:** traduzir o modelo do e-mail para português (remetente "Family Tracker", assunto e texto), para a pessoa reconhecer o e-mail e ele cair menos no spam.

**Enquanto a personalização do modelo estiver bloqueada pelo Firebase** ("atualizações de modelos de e-mail não estão disponíveis para este projeto"), o link do e-mail pode continuar abrindo a página padrão do Firebase, onde ele pode chegar já expirado/usado. A alternativa que não depende do Console: na tela de login, apertar **"Já recebi o link por e-mail"**, copiar o endereço do link no e-mail **sem clicar nele**, colar na página e continuar — a nova senha é digitada e salva aqui, e o código só é consumido no botão "Salvar nova senha". Se o código já tiver sido consumido antes, o erro de link expirado/usado continua aparecendo; nesse caso, peça um link novo em "Esqueci a senha" e cole o mais recente, sem clicar nele.

## Stack

HTML · CSS · JavaScript (sem framework) · Leaflet + OpenStreetMap · Firebase Authentication · Cloud Firestore · GitHub Pages

## O que aprendi

- **Projetar dentro do plano gratuito:** o Firebase Storage exigiria o plano pago, então a foto de perfil é redimensionada no navegador para no máximo 256px e salva como imagem pequena (base64) no próprio Firestore.
- **Privacidade como recurso, não como rodapé:** consentimento, pausa visível e regras do Firestore limitando a leitura à mesma família.
- **Erro visível vale mais que erro "tratado":** o diagnóstico na tela (estado, pré-checagem, log copiável) nasceu de depurar GPS/permissão no celular de outra pessoa, sem acesso ao aparelho.

## Limitações honestas

- Roda no **plano gratuito (Spark) do Firebase**: tem cotas de leitura/escrita e não é pensado para escala grande.
- Foto de perfil é pequena de propósito (256px no Firestore) — não é um álbum.
- A localização depende do navegador aberto/permitido no aparelho; não é rastreamento em segundo plano como um app nativo.
- A deteção celular × computador usa o navegador (user agent, toque, tela). Se o celular estiver em **modo desktop**, ele cai em somente-visualização e deixa de compartilhar até voltar ao modo normal.
- Use só com consentimento claro de todos os participantes.
