# Family Tracker

Site estático para monitoramento familiar de localização em tempo real.

## Recursos

- Cadastro e login por e-mail e senha.
- Perfil com nome e foto.
- Código da família para agrupar usuários.
- Mapa em tempo real (Leaflet + OpenStreetMap), com um marcador por membro da família.
- Compartilhamento de localização com permissão do navegador.
- Botão bem visível para pausar/retomar o compartilhamento.
- Cadastro, edição e exclusão de lugares frequentes, com aviso de chegada e saída.
- Consentimento explícito antes de compartilhar a localização.
- Mensagens claras em português quando a localização é negada ou o Firebase não está configurado.
- Diagnóstico visível (menu → Diagnóstico): estado da conexão no cabeçalho, pré-checagem de GPS/permissão/service worker e registro de eventos copiável — erro sempre com o próximo passo, nunca falha silenciosa.
- Layout responsivo mobile-first.
- Preparado para GitHub Pages.

## Tecnologias

- HTML
- CSS
- JavaScript
- Firebase Authentication
- Cloud Firestore
- Firebase Storage
- Leaflet
- OpenStreetMap

## Arquivos

| Arquivo | O que faz |
| --- | --- |
| `index.html` | Telas de login, perfil e mapa |
| `app.js` | Lógica: auth, mapa, localização, lugares e avisos de chegada/saída |
| `styles.css` | Visual responsivo mobile-first |
| `firebase-config.js` | Credenciais do Firebase (placeholders — preencha com as suas) |
| `firestore.rules` | Regras do Firestore (só a mesma família vê os dados) |
| `storage.rules` | Regras do Storage (foto só na própria pasta, máx. 5 MB) |
| `assets/default-avatar.svg` | Avatar padrão (o código aponta para `./assets/default-avatar.svg`) |

## Como configurar o Firebase

1. Acesse o Firebase Console.
2. Crie um projeto.
3. Adicione um app Web.
4. Copie as credenciais do Firebase.
5. Abra o arquivo `firebase-config.js`.
6. Substitua os valores de exemplo (`COLE_...`) pelos valores reais do seu projeto.

> O app detecta quando o Firebase ainda não foi configurado e mostra um aviso na tela, em vez de falhar em silêncio.

## Ativar login por e-mail e senha

No Firebase Console:

1. Vá em Authentication.
2. Clique em Sign-in method.
3. Ative Email/Password.

## Criar banco Firestore

1. Vá em Firestore Database.
2. Crie o banco.
3. Comece em modo de produção.
4. Cole as regras do arquivo `firestore.rules`.

## Ativar Storage

1. Vá em Storage.
2. Crie o bucket.
3. Cole as regras do arquivo `storage.rules`.

## Publicar no GitHub Pages

1. Faça merge deste pull request na branch principal.
2. Vá em Settings > Pages.
3. Em Source, selecione a branch principal.
4. Salve.
5. Acesse o link gerado pelo GitHub Pages.

## Observação de privacidade

Este projeto deve ser usado apenas com consentimento claro dos participantes.
Cada pessoa precisa criar conta, aceitar o consentimento no app, aceitar a permissão de localização no navegador e pode pausar o compartilhamento quando quiser.
