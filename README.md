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
