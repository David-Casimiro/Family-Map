// Family Tracker — app principal (ES Modules + Firebase 10 + Leaflet)
// Fluxo: login -> perfil (nome, código da família, consentimento)
//        -> mapa em tempo real com os membros da mesma família.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
  verifyPasswordResetCode, confirmPasswordReset,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  getFirestore, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  collection, query, where, orderBy, limit, startAfter, onSnapshot, addDoc, serverTimestamp, arrayUnion, runTransaction,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
// Foto de perfil: salva como imagem pequena (base64) no Firestore,
// no campo photoURL do usuário — sem usar o Storage (que exige Blaze pago).
// O GitHub não pode receber upload direto do navegador: precisaria expor
// um token no código público, e qualquer visitante poderia escrever no repo.
import { firebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const banner = $("banner-erro");
const toastEl = $("toast");

// --- Diagnóstico (padrão dos scripts .bat: log + pré-checagem + próximo passo) ---
const MAX_REGISTROS_DIAGNOSTICO = 50;
const registroDiagnostico = [];
let ultimaPosicaoEnviadaEm = null;
let firestoreDoCache = null; // null = ainda sem snapshot; true = sem contato com o servidor
function registrarDiagnostico(nivel, msg) {
  const hora = new Date().toLocaleTimeString("pt-BR");
  registroDiagnostico.push(`[${hora}] ${nivel}: ${msg}`);
  if (registroDiagnostico.length > MAX_REGISTROS_DIAGNOSTICO) registroDiagnostico.shift();
}
function mostrarErro(msg) {
  banner.textContent = msg;
  banner.classList.add("ativo");
  registrarDiagnostico("ERRO", msg);
}
function limparErro() {
  banner.textContent = "";
  banner.classList.remove("ativo");
}
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.style.display = "none"; }, 4000);
}

// --- Aparelho: celular compartilha, computador/tablet só visualiza ---
// Regra do David (2026-12-13): notebook/PC Windows é painel de
// visualização; a localização consta somente pelo celular, para os
// dois aparelhos não disputarem a mesma posição no mapa.
const LARGURA_MAXIMA_CELULAR_DESCONHECIDO_PX = 820;
const TOQUES_MINIMOS_TABLET_IPADOS = 2; // iPadOS disfarçado de Mac tem toque
function detectarAparelho(sinais = {}) {
  const userAgent = String(sinais.userAgent || "");
  const platform = String(sinais.platform || "");
  const maxTouchPoints = Number(sinais.maxTouchPoints) || 0;
  const pointerCoarse = Boolean(sinais.pointerCoarse);
  const larguraTela = Number(sinais.larguraTela) || 0;
  const resultado = (tipo, sistema, motivo) => ({
    tipo, sistema, motivo, somenteVisualizacao: tipo !== "celular",
  });
  // Windows é computador mesmo com ecrã tátil.
  if (/Windows NT/i.test(userAgent) || /^Windows/i.test(platform)) {
    return resultado("computador", "Windows", "Windows detetado");
  }
  if (/iPhone|iPod/i.test(userAgent) || /^(iPhone|iPod)$/i.test(platform)) {
    return resultado("celular", "iOS", "iPhone/iPod detetado");
  }
  if (/iPad/i.test(userAgent) || /^iPad$/i.test(platform)) {
    return resultado("tablet", "iOS", "iPad detetado");
  }
  if (/Android/i.test(userAgent) || /^Android$/i.test(platform)) {
    return /Mobile/i.test(userAgent)
      ? resultado("celular", "Android", "Android com Mobile detetado")
      : resultado("tablet", "Android", "Android sem Mobile (tablet)");
  }
  if (/Macintosh|Mac OS X/i.test(userAgent) || /^macOS$/i.test(platform)) {
    // iPadOS moderno apresenta-se como Mac, mas tem ecrã tátil.
    return maxTouchPoints >= TOQUES_MINIMOS_TABLET_IPADOS
      ? resultado("tablet", "iOS", "iPadOS com UA de Mac e toque")
      : resultado("computador", "macOS", "Mac detetado");
  }
  if (/CrOS|X11|Linux/i.test(userAgent) || /^(Linux|Chrome OS)$/i.test(platform)) {
    return resultado("computador", "Linux", "Linux/ChromeOS detetado");
  }
  // Desconhecido: só é celular com toque grosseiro e ecrã pequeno;
  // nos restantes casos, visualização (fail-safe contra conflito).
  if (pointerCoarse && larguraTela > 0 && larguraTela <= LARGURA_MAXIMA_CELULAR_DESCONHECIDO_PX) {
    return resultado("celular", "desconhecido", "toque e ecrã pequeno");
  }
  return resultado("computador", "desconhecido", "aparelho não reconhecido");
}
function sinaisAparelhoAtual() {
  return {
    userAgent: navigator.userAgent || "",
    platform: navigator.userAgentData?.platform || "",
    maxTouchPoints: navigator.maxTouchPoints || 0,
    pointerCoarse: Boolean(window.matchMedia?.("(pointer: coarse)").matches),
    larguraTela: window.innerWidth || window.screen?.width || 0,
  };
}
const sinaisAparelho = sinaisAparelhoAtual();
const aparelhoAtual = detectarAparelho(sinaisAparelho);
const somenteVisualizacao = aparelhoAtual.somenteVisualizacao;
function rotuloAparelho() {
  const tipo = aparelhoAtual.tipo[0].toUpperCase() + aparelhoAtual.tipo.slice(1);
  return `${tipo} ${aparelhoAtual.sistema}`;
}
function descricaoModoAparelho() {
  return somenteVisualizacao
    ? `${rotuloAparelho()} — somente visualização`
    : `${rotuloAparelho()} — compartilha localização`;
}
function linhasAparelhoDiagnostico() {
  return [
    "Aparelho: " + descricaoModoAparelho() + " (" + aparelhoAtual.motivo + ")",
    "Sinais do aparelho: platform=" + (sinaisAparelho.platform || "—") +
      " | toque=" + sinaisAparelho.maxTouchPoints +
      " | pointerCoarse=" + (sinaisAparelho.pointerCoarse ? "sim" : "não") +
      " | largura=" + sinaisAparelho.larguraTela + "px",
    "GPS deste aparelho: " + (somenteVisualizacao ? "não usado (somente visualização)" : "usado para compartilhar"),
  ];
}
// Único aviso em somente-visualização: a barra fixa na parte
// inferior da tela. A classe no body desloca FAB/toast/conteúdo
// para cima dela; no celular nada muda. Aparelho/modo detalhado
// fica só no Diagnóstico.
function aplicarModoAparelho() {
  const faixa = $("faixa-somente-visualizacao");
  if (faixa) faixa.classList.toggle("oculto", !somenteVisualizacao);
  document.body.classList.toggle("somente-visualizacao", somenteVisualizacao);
}
registrarDiagnostico("APARELHO", "Aparelho: " + descricaoModoAparelho() + ".");

// Estado de conexão sempre visível no cabeçalho: separa "sem rede"
// de "app quebrado" antes de qualquer outra suspeita.
function atualizarStatusConexao() {
  const el = $("status-conexao");
  if (!el) return;
  el.classList.remove("ok", "alerta", "erro");
  if (!navigator.onLine) {
    el.textContent = "Sem internet — mostrando a última posição conhecida";
    el.classList.add("erro");
  } else if (firestoreDoCache === true) {
    el.textContent = "Reconectando ao servidor…";
    el.classList.add("alerta");
  } else {
    el.textContent = "Online";
    el.classList.add("ok");
  }
}
window.addEventListener("offline", () => {
  registrarDiagnostico("REDE", "Conexão perdida (offline).");
  atualizarStatusConexao();
  mostrarErro("Você está sem internet. O mapa mostra a última posição conhecida; ao reconectar, tudo volta sozinho.");
});
window.addEventListener("online", () => {
  registrarDiagnostico("REDE", "Conexão restabelecida (online).");
  atualizarStatusConexao();
  limparErro();
  toast("Conexão restabelecida.");
});
atualizarStatusConexao();

// --- Firebase: se não estiver configurado, avisa e não tenta conectar ---
let auth = null, db = null;
if (!isFirebaseConfigured()) {
  mostrarErro(
    "Firebase não configurado: abra firebase-config.js e substitua os valores " +
    "COLE_... pelas credenciais do seu projeto no Firebase Console. " +
    "Login e mapa só funcionam depois disso."
  );
  $("btn-entrar").disabled = true;
  $("btn-cadastrar").disabled = true;
} else {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
}

// --- Estado ---
let usuario = null;
let perfil = null;
let compartilhando = true;
let posicaoAtual = null;
let watchId = null;
let mapa = null;
let marcadores = new Map(); // uid -> marker
let pausadoPorUid = new Map(); // uid -> pausado (item 13: sem hack em propriedade privada do Leaflet)
let membrosCache = new Map(); // uid -> dados do membro (item 8: re-render dos "há X min" a cada 60 s)
let circulosLugares = new Map(); // placeId -> circle
let abaLugares = "publicados"; // "publicados" | "meus"
let lugaresAtuais = []; // lugares visíveis na sala atual (publicados + meus privados)
let pararHistorico = null; // unsubscribe do listener de placeEvents
let historicoIniciado = false; // ignora o snapshot inicial do histórico (sem toasts)
let historicoEventos = []; // últimos eventos de chegada/saída do mapa atual
let modoEscolherLugar = false; // a aguardar um toque no mapa para escolher o local
let pontoEscolhido = null; // { lat, lng } escolhido no mapa para o novo lugar
let marcadorPontoEscolhido = null; // marcador temporário do ponto escolhido
let lugarEmEdicao = null; // lugar aberto no cartão de edição (ou null)
let enderecoPorUid = new Map(); // uid -> { lat, lng, texto } (cache do endereço)
let enderecoAbertoUid = null; // uid com o endereço aberto na lista de membros
let filaEnderecos = []; // pedidos Nominatim à espera (máx. 1/segundo)
let processandoEndereco = false;
let ultimoPedidoEndereco = 0;
const INTERVALO_NOMINATIM_MS = 1100; // limite do Nominatim: 1 pedido/segundo
const DISTANCIA_ENDERECO_M = 50; // nova morada só volta a pedir se mudou > 50 m
const RAIO_LUGAR_MINIMO = 50;
const RAIO_LUGAR_MAXIMO = 2000;
const RAIO_LUGAR_PADRAO = 150;
// --- Ação de autenticação vinda do e-mail (redefinir senha) ---
// O link do Firebase abre esta página (URL de ação personalizado no
// Console). Abrir a página só VERIFICA o código; ele só é consumido
// quando a pessoa aperta "Salvar nova senha". Assim, um scanner de
// e-mail/antivírus que abra o link antes não queima o código — era
// isso que fazia o link padrão chegar "expired or already used".
// O código fica só em memória: sai da barra de endereço na hora e
// nunca vai para log, diagnóstico ou localStorage. Se o Console não
// deixar personalizar o URL de ação do e-mail, a pessoa copia o
// endereço do link sem clicar e cola aqui ("Já recebi o link por
// e-mail") — o fluxo a partir daí é exatamente o mesmo.
const TAMANHO_MINIMO_SENHA = 6;
function lerAcaoAuthDaUrl() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode");
  if (!mode) return null;
  const oobCode = params.get("oobCode") || "";
  for (const chave of ["mode", "oobCode", "apiKey", "lang", "continueUrl"]) {
    params.delete(chave);
  }
  const resto = params.toString();
  history.replaceState(null, "", window.location.pathname + (resto ? "?" + resto : "") + window.location.hash);
  return { mode, oobCode };
}
const acaoAuthInicial = lerAcaoAuthDaUrl();
let emAcaoAuth = Boolean(acaoAuthInicial);
let codigoRedefinicao = acaoAuthInicial?.mode === "resetPassword" ? acaoAuthInicial.oobCode : null;
let emailRedefinicao = "";
let pararConvites = null; // unsubscribe do listener de invites
let convitesIniciado = false; // ignora o snapshot inicial (sem toasts)
let convitesPendentes = []; // convites pending recebidos por mim
let convitesUid = null; // uid do listener atual (evita duplicar)
let pararChat = null; // unsubscribe do listener de chats/{codigo}/messages
let chatCodigo = null; // mapa do listener de chat atual (troca com o mapa)
let chatUid = null;
let chatAberto = false;
let chatMensagens = new Map(); // id -> mensagem (recentes + meses carregados)
let chatDocMaisAntigo = null; // cursor para "Carregar mês anterior"
let chatHistoricoEsgotado = false;
let chatCarregandoAnterior = false;
let audioAtual = null; // { id, el, botao, barra } — só um áudio toca de cada vez
let gravacao = null; // { recorder, stream, pedacos, inicio, timer, intencao, blob, duracaoSegundos, mime }
let estadoLugares = {}; // "uid|placeId" -> dentro (true/false)
try { estadoLugares = JSON.parse(localStorage.getItem("ft-estado-lugares") || "{}"); } catch { estadoLugares = {}; }

const CORES = ["#a05e2c", "#3f7a34", "#b91c1c", "#d97706", "#7c3aed", "#0f766e", "#db2777"]; // identidade por pessoa (tons terrosos, sem azul da marca antiga)
function corDe(nome) {
  let h = 0;
  for (const c of String(nome || "?")) h = (h * 31 + c.charCodeAt(0)) % 997;
  return CORES[h % CORES.length];
}
function distanciaM(a, b, c, d) {
  const R = 6371000, rad = Math.PI / 180;
  const x = (c - a) * rad, y = (d - b) * rad;
  const h = Math.sin(x / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(y / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function tempoAtras(ts) {
  if (!ts) return "sem atualização";
  const s = Math.floor((Date.now() - ts.toMillis()) / 1000);
  if (s < 60) return "agora mesmo";
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  return `há ${Math.floor(s / 3600)} h`;
}

// Texto de status de um membro: pausado mostra a última atualização.
function statusMembro(m) {
  if (m.sharing === false) {
    return m.updatedAt ? `Pausado — última atualização ${tempoAtras(m.updatedAt)}` : "Compartilhamento pausado";
  }
  return tempoAtras(m.updatedAt);
}

// --- Telas ---
function mostrarTela(nome) {
  // Com um link de ação do e-mail aberto, login/mapa esperam: a
  // pessoa termina (ou cancela) a redefinição primeiro, mesmo que
  // já haja uma sessão iniciada neste aparelho.
  if (emAcaoAuth && nome !== "redefinir") return;
  $("tela-auth").classList.toggle("oculto", nome !== "auth");
  $("tela-redefinir-senha").classList.toggle("oculto", nome !== "redefinir");
  $("tela-perfil").classList.toggle("oculto", nome !== "perfil");
  $("tela-app").classList.toggle("oculto", nome !== "app");
  $("perfil-cabecalho").classList.toggle("oculto", nome !== "app");
  $("btn-menu").classList.toggle("oculto", nome !== "app");
  $("btn-notificacoes").classList.toggle("oculto", nome !== "app");
  $("btn-chat").classList.toggle("oculto", nome !== "app");
  if (nome !== "app") { fecharMenu(); fecharChat(); }
}

// Foto e nome do usuário no cabeçalho e no topo do menu lateral.
function atualizarPerfilCabecalho() {
  const foto = perfil?.photoURL || "./assets/default-avatar.svg";
  const nome = perfil?.name || "";
  $("foto-cabecalho").src = foto;
  $("nome-cabecalho").textContent = nome;
  $("foto-menu").src = foto;
  $("nome-menu").textContent = nome;
}

// Menu lateral (drawer) pela direita.
function abrirMenu() {
  $("menu-lateral").classList.add("aberto");
  $("overlay-menu").classList.remove("oculto");
  $("btn-menu").setAttribute("aria-expanded", "true");
  $("menu-lateral").focus(); // item 10: foco vai para o menu ao abrir
}
function fecharMenu() {
  const estavaAberto = $("menu-lateral").classList.contains("aberto");
  $("menu-lateral").classList.remove("aberto");
  $("overlay-menu").classList.add("oculto");
  $("btn-menu").setAttribute("aria-expanded", "false");
  // Item 10: foco volta ao hambúrguer ao fechar (só se a tela do app estiver visível).
  if (estavaAberto && !$("tela-app").classList.contains("oculto")) $("btn-menu").focus();
}
function alternarMenu() {
  if ($("menu-lateral").classList.contains("aberto")) fecharMenu();
  else abrirMenu();
}
// Sino do cabeçalho: abre o menu já na secção de notificações.
function abrirNotificacoes() {
  abrirMenu();
  const secao = $("secao-notificacoes");
  if (secao) {
    setTimeout(() => {
      secao.scrollIntoView({ behavior: "smooth", block: "start" });
      secao.focus();
    }, 260);
  }
}

// Item 2: painel inferior (bottom sheet) genérico — substitui prompt()/confirm().
// Uso: abrirSheet({ titulo, texto, rotulo, valor, placeholder, textoConfirmar, aoConfirmar })
let sheetAoConfirmar = null;
function abrirSheet({ titulo, texto = "", rotulo = "", valor = "", placeholder = "", textoConfirmar = "Confirmar", tipoEntrada = "text", maxLength = 40, aoConfirmar }) {
  $("sheet-titulo").textContent = titulo;
  $("sheet-texto").textContent = texto;
  $("sheet-texto").classList.toggle("oculto", !texto);
  const rot = $("sheet-rotulo");
  const entrada = $("sheet-entrada");
  rot.textContent = rotulo;
  rot.classList.toggle("oculto", !rotulo);
  entrada.classList.toggle("oculto", !rotulo);
  entrada.value = valor;
  entrada.type = tipoEntrada;
  entrada.maxLength = maxLength;
  entrada.placeholder = placeholder || "";
  $("sheet-confirmar").textContent = textoConfirmar;
  $("sheet-confirmar").disabled = false;
  sheetAoConfirmar = aoConfirmar || null;
  $("overlay-sheet").classList.remove("oculto");
  $("sheet").classList.remove("oculto");
  requestAnimationFrame(() => $("sheet").classList.add("aberta"));
  setTimeout(() => { if (rotulo) entrada.focus(); else $("sheet-confirmar").focus(); }, 250);
}
function fecharSheet() {
  $("sheet").classList.remove("aberta");
  setTimeout(() => {
    $("overlay-sheet").classList.add("oculto");
    $("sheet").classList.add("oculto");
  }, 250);
  sheetAoConfirmar = null;
}

// --- Mapa ---
function iniciarMapa() {
  if (mapa) return;
  // Item 12: se o CDN do Leaflet falhou, não quebrar o app — avisar e seguir sem mapa.
  if (typeof L === "undefined") {
    mostrarErro("Não foi possível carregar o mapa: verifique sua conexão e recarregue a página.");
    return;
  }
  // Item 4: centro neutro (mundo); o mapa só centraliza de verdade após a
  // primeira leitura de posição (ou na última posição salva do perfil).
  mapa = L.map("map").setView([0, 0], 2);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(mapa);
  // Adicionar lugar tocando no mapa: registado uma só vez (iniciarMapa só
  // corre uma vez). Só age em modo de escolha; cliques em marcadores e
  // popups não chegam aqui (não propagam para o mapa no Leaflet).
  mapa.on("click", (e) => {
    if (!modoEscolherLugar) return;
    pontoEscolhido = { lat: e.latlng.lat, lng: e.latlng.lng };
    sairModoEscolherLugar();
    mostrarPontoEscolhido();
    $("nome-lugar").focus();
  });
}
function marcadorDe(membro, pausado) {
  // Pausado/offline: marcador cinza e translúcido, na última posição salva.
  const cor = pausado ? "#8a877f" : corDe(membro.name);
  const icone = L.divIcon({
    className: "",
    html: `<div style="background:${cor};color:#fff;width:36px;height:36px;border-radius:50%;border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;font-weight:700;${pausado ? "opacity:0.6;" : ""}">${(membro.name || "?")[0].toUpperCase()}</div>`,
    iconSize: [36, 36], iconAnchor: [18, 18],
  });
  return L.marker([membro.lat, membro.lng], { icon: icone, opacity: pausado ? 0.6 : 1 })
    .bindPopup(`<strong>${membro.name}</strong><br>${tempoAtras(membro.updatedAt)}`);
}

// Item 4: véu "Buscando sua localização…" sobre o mapa até a primeira leitura.
function mostrarCarregandoMapa(texto) {
  const el = $("mapa-carregando");
  if (el) { el.textContent = texto || "Buscando sua localização…"; el.classList.remove("oculto"); }
}
function esconderCarregandoMapa() {
  const el = $("mapa-carregando");
  if (el) el.classList.add("oculto");
}

// --- Localização ---
function iniciarCompartilhamento() {
  // Computador/tablet é só painel: não pede GPS nem grava posição,
  // para não disputar com a localização vinda do celular.
  if (somenteVisualizacao) {
    registrarDiagnostico("APARELHO", "GPS não iniciado: somente visualização neste aparelho.");
    esconderCarregandoMapa();
    return;
  }
  if (!("geolocation" in navigator)) {
    mostrarErro("Seu navegador não suporta geolocalização. Tente outro navegador ou aparelho.");
    return;
  }
  if (watchId !== null) return;
  // Leitura única para centralizar o mapa logo na primeira abertura,
  // sem esperar o watch disparar.
  navigator.geolocation.getCurrentPosition((pos) => {
    posicaoAtual = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    if (mapa && !$("tela-app").classList.contains("oculto")) {
      mapa.setView([posicaoAtual.lat, posicaoAtual.lng], 15);
      iniciarCompartilhamento.jaCentralizou = true;
      esconderCarregandoMapa();
    }
  }, (err) => {
    // O watchPosition abaixo mostra o erro na tela; aqui só registra,
    // para o diagnóstico contar a história completa sem banner duplicado.
    registrarDiagnostico("GPS", "Leitura inicial falhou (código " + err.code + ").");
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  watchId = navigator.geolocation.watchPosition(
    async (pos) => {
      posicaoAtual = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      limparErro();
      if (compartilhando && usuario) {
        try {
          await updateDoc(doc(db, "users", usuario.uid), {
            lat: posicaoAtual.lat, lng: posicaoAtual.lng, updatedAt: serverTimestamp(),
          });
          ultimaPosicaoEnviadaEm = new Date();
        } catch (e) {
          console.error(e);
          registrarDiagnostico("ERRO", "Posição não enviada: " + (e?.message || e));
          $("status-localizacao").textContent =
            "Sua posição não foi enviada (sem conexão?). Ela volta a ser enviada sozinha ao reconectar.";
        }
      }
      if (mapa && !$("tela-app").classList.contains("oculto")) {
        // Centraliza só na primeira leitura.
        if (!iniciarCompartilhamento.jaCentralizou) {
          mapa.setView([posicaoAtual.lat, posicaoAtual.lng], 15);
          iniciarCompartilhamento.jaCentralizou = true;
        }
        esconderCarregandoMapa();
      }
    },
    (err) => {
      esconderCarregandoMapa();
      if (err.code === err.PERMISSION_DENIED) {
        mostrarErro("Localização negada: permita o acesso à localização no navegador para aparecer no mapa. Você continua vendo os outros membros.");
      } else if (err.code === err.POSITION_UNAVAILABLE) {
        mostrarErro("Não foi possível obter sua localização agora. Verifique o GPS e tente novamente.");
      } else {
        mostrarErro("Tempo esgotado ao buscar sua localização. Tente novamente.");
      }
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
  );
}
function pararCompartilhamento() {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
}

// --- Salas (rooms) ---
function normalizarSala(nome) {
  return String(nome || "")
    .trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // sem acentos
    .replace(/\s+/g, "-");
}
// Código do mapa é SEMPRE normalizado (minúsculas, sem acentos, espaços
// viram hífen): o Firestore é case-sensitive, então "Casimiros",
// "casímiros" e "casimiros" seriam mapas diferentes e os membros
// nunca se veriam. Um código = uma única sala.
function salaAtual() {
  return normalizarSala(perfil?.currentRoom || perfil?.familyCode || "");
}
function codigosNormalizados(lista) {
  return [...new Set((lista || []).map(normalizarSala).filter(Boolean))];
}
// Migra lugares gravados com o código antigo (ex.: "Casimiros") para o
// normalizado ("casimiros"). Limitação conhecida: depois que o usuário
// já foi normalizado, as regras do Firestore podem negar a atualização
// de lugares de outra pessoa (sameFamily compara com o código antigo);
// lugares do próprio usuário migram pela exceção do dono. Se negar,
// registra no diagnóstico e segue — nunca bloqueia o login nem apaga
// lugares. Quando o dono de cada lugar fizer login, o dele migra.
async function migrarLugaresMapaAntigo(codigoAntigo, codigoNovo) {
  if (!codigoAntigo || !codigoNovo || codigoAntigo === codigoNovo) return;
  let snap;
  try {
    snap = await getDocs(query(collection(db, "places"), where("familyCode", "==", codigoAntigo)));
  } catch (err) {
    console.error(err);
    registrarDiagnostico("ERRO", `Não foi possível buscar lugares do mapa antigo "${codigoAntigo}": ` + (err?.message || err));
    return;
  }
  let migrados = 0;
  for (const d of snap.docs) {
    try {
      await updateDoc(doc(db, "places", d.id), { familyCode: codigoNovo });
      migrados++;
    } catch (err) {
      console.error(err);
      registrarDiagnostico("ERRO", `Lugar ${d.id} do mapa "${codigoAntigo}" não migrado para "${codigoNovo}": ` + (err?.message || err));
    }
  }
  if (snap.size) {
    registrarDiagnostico("MAPA", `Lugares do mapa "${codigoAntigo}": ${migrados}/${snap.size} migrados para "${codigoNovo}".`);
  }
}
function preencherSalas() {
  const lista = $("lista-mapas");
  const salas = codigosNormalizados(perfil?.familyCodes && perfil.familyCodes.length ? perfil.familyCodes : [perfil?.familyCode]);
  lista.innerHTML = "";
  salas.forEach((s) => {
    const linha = document.createElement("div");
    linha.className = "mapa-linha";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "secundario mapa-item" + (s === salaAtual() ? " mapa-atual" : "");
    btn.textContent = s;
    btn.addEventListener("click", async () => {
      await trocarSala(s);
      fecharMenu();
    });
    const btnSair = document.createElement("button");
    btnSair.type = "button";
    btnSair.className = "secundario mapa-sair";
    btnSair.textContent = "Sair";
    btnSair.setAttribute("aria-label", `Sair do mapa ${s}`);
    btnSair.addEventListener("click", () => sairDoMapa(s));
    linha.appendChild(btn);
    linha.appendChild(btnSair);
    lista.appendChild(linha);
  });
  atualizarPerfilCabecalho();
}
async function trocarSala(nova) {
  nova = normalizarSala(nova);
  if (!nova || nova === salaAtual()) return;
  try {
    await updateDoc(doc(db, "users", usuario.uid), { currentRoom: nova, familyCode: nova, updatedAt: serverTimestamp() });
    perfil = { ...perfil, currentRoom: nova, familyCode: nova };
    preencherSalas();
    ouvirFamilia();
    toast(`Mapa "${nova}" aberto.`);
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível trocar de mapa: " + (err?.message || err));
  }
}
// --- Registo de mapas: um código = uma única sala ---
// maps/{codigo} tem o código normalizado como ID do documento, o que
// garante unicidade: não nascem duas salas com o mesmo código, e
// "Entrar num mapa" com código errado já não cria uma sala vazia nova.
function ehSemPermissaoMapas(err) {
  return err?.code === "permission-denied" || err?.code === "firestore/permission-denied";
}
function registarSemPermissaoMapas() {
  // Janela entre publicar o site e publicar as regras no Firebase:
  // sem permissão em maps, segue o comportamento anterior sem bloquear.
  registrarDiagnostico("MAPA", "Registo de mapas ainda sem permissão, a usar comportamento anterior.");
}
async function mapaExiste(codigo) {
  const snap = await getDoc(doc(db, "maps", normalizarSala(codigo)));
  return snap.exists();
}
async function existeUsuarioLegadoNoMapa(codigo) {
  // Mapas antigos (antes do registo) só existem como familyCodes nos users.
  const snap = await getDocs(query(
    collection(db, "users"),
    where("familyCodes", "array-contains", normalizarSala(codigo)),
    limit(1)
  ));
  return !snap.empty;
}
// Cria maps/{codigo} em transação (get + set só se não existir), para
// dois aparelhos a criar ao mesmo tempo não gerarem salas duplicadas.
// Devolve true se criou agora, false se já existia.
async function criarMapaComCodigo(codigo) {
  codigo = normalizarSala(codigo);
  return runTransaction(db, async (tx) => {
    const ref = doc(db, "maps", codigo);
    const snap = await tx.get(ref);
    if (snap.exists()) return false;
    tx.set(ref, { code: codigo, createdBy: usuario.uid, createdAt: serverTimestamp() });
    return true;
  });
}
// Garante o registo sem bloquear o fluxo (login, convite, perfil):
// falha fica no diagnóstico e a pessoa entra na mesma.
async function garantirRegistoMapa(codigo) {
  codigo = normalizarSala(codigo);
  if (!codigo || !usuario) return false;
  try {
    const criado = await criarMapaComCodigo(codigo);
    if (criado) registrarDiagnostico("MAPA", `Mapa "${codigo}" registado.`);
    return criado;
  } catch (err) {
    console.error(err);
    if (ehSemPermissaoMapas(err)) registarSemPermissaoMapas();
    else registrarDiagnostico("ERRO", `Registar mapa "${codigo}" falhou: ` + (err?.message || err));
    return false;
  }
}
// Escreve a entrada do utilizador no mapa e troca para ele.
async function registarEntradaNoMapa(codigo, mensagem) {
  try {
    await updateDoc(doc(db, "users", usuario.uid), {
      familyCodes: arrayUnion(codigo), currentRoom: codigo, familyCode: codigo, updatedAt: serverTimestamp(),
    });
    perfil = {
      ...perfil,
      familyCodes: codigosNormalizados([...(perfil.familyCodes || []), codigo]),
      currentRoom: codigo, familyCode: codigo,
    };
    preencherSalas();
    ouvirFamilia();
    toast(mensagem);
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível entrar no mapa: " + (err?.message || err));
    registrarDiagnostico("ERRO", `Entrar no mapa "${codigo}" falhou: ` + (err?.message || err));
  }
}
// Bloqueia Novo/Entrar durante a escrita (duplo toque não duplica).
async function comBloqueioMapa(operacao) {
  const botoes = [$("btn-novo-mapa"), $("btn-entrar-mapa")].filter(Boolean);
  botoes.forEach((b) => { b.disabled = true; });
  try { await operacao(); }
  finally { botoes.forEach((b) => { b.disabled = false; }); }
}
// "Novo mapa": código já usado NÃO cria outra sala nem entra em silêncio.
async function criarNovoMapa(valor) {
  const codigo = normalizarSala(valor);
  if (!codigo) return;
  await comBloqueioMapa(async () => {
    try {
      if (await mapaExiste(codigo) || await existeUsuarioLegadoNoMapa(codigo)) {
        mostrarErro("Já existe um mapa com esse código. Use Entrar num mapa para entrar nele, ou escolha outro código.");
        registrarDiagnostico("MAPA", `Novo mapa recusado: código "${codigo}" já existe.`);
        return;
      }
      if (!await criarMapaComCodigo(codigo)) {
        // Outro aparelho criou no mesmo instante (corrida da transação).
        mostrarErro("Já existe um mapa com esse código. Use Entrar num mapa para entrar nele, ou escolha outro código.");
        registrarDiagnostico("MAPA", `Novo mapa recusado: código "${codigo}" criado ao mesmo tempo noutro aparelho.`);
        return;
      }
    } catch (err) {
      console.error(err);
      if (!ehSemPermissaoMapas(err)) {
        mostrarErro("Não foi possível criar o mapa: " + (err?.message || err));
        registrarDiagnostico("ERRO", `Criar mapa "${codigo}" falhou: ` + (err?.message || err));
        return;
      }
      registarSemPermissaoMapas(); // regras ainda por publicar: fluxo antigo
    }
    await registarEntradaNoMapa(codigo, `Mapa "${codigo}" criado.`);
  });
}
// "Entrar num mapa": só entra se o mapa existir; nunca cria sala nova.
async function entrarNumMapaExistente(valor) {
  const codigo = normalizarSala(valor);
  if (!codigo) return;
  await comBloqueioMapa(async () => {
    try {
      if (!await mapaExiste(codigo)) {
        if (!await existeUsuarioLegadoNoMapa(codigo)) {
          mostrarErro("Mapa não encontrado. Confira o código — entrar não cria mapa novo.");
          registrarDiagnostico("MAPA", `Entrar recusado: mapa "${codigo}" não existe.`);
          return;
        }
        await garantirRegistoMapa(codigo); // migra o mapa legado para o registo
      }
    } catch (err) {
      console.error(err);
      if (!ehSemPermissaoMapas(err)) {
        mostrarErro("Não foi possível verificar o mapa: " + (err?.message || err));
        registrarDiagnostico("ERRO", `Verificar mapa "${codigo}" falhou: ` + (err?.message || err));
        return;
      }
      registarSemPermissaoMapas(); // regras ainda por publicar: fluxo antigo
    }
    await registarEntradaNoMapa(codigo, `Mapa "${codigo}" aberto.`);
  });
}

// Sair de um mapa: remove o mapa só da lista do usuário atual.
// O mapa continua existindo para os outros membros; lugares e outros
// usuários não são apagados, e o registo maps/{codigo} também fica —
// o código continua reservado e ninguém recria a sala por cima.
// Não confundir com excluir o mapa para todos.
async function sairDoMapa(nome) {
  nome = normalizarSala(nome);
  if (!nome) return;
  const salas = codigosNormalizados(perfil?.familyCodes && perfil.familyCodes.length ? perfil.familyCodes : [perfil?.familyCode]);
  if (salas.length <= 1) {
    toast("Você precisa de pelo menos um mapa.");
    return;
  }
  fecharMenu();
  abrirSheet({
    titulo: "Sair do mapa?",
    texto: `Você vai sair do mapa "${nome}" só para você. O mapa continua existindo para os outros membros e nada é apagado. Se for o mapa atual, você passa para outro mapa seu.`,
    textoConfirmar: "Sair do mapa",
    aoConfirmar: async () => {
      try {
        const novasSalas = salas.filter((s) => s !== nome);
        const novoAtual = salaAtual() === nome ? novasSalas[0] : salaAtual();
        await updateDoc(doc(db, "users", usuario.uid), {
          familyCodes: novasSalas, currentRoom: novoAtual, familyCode: novoAtual, updatedAt: serverTimestamp(),
        });
        perfil = { ...perfil, familyCodes: novasSalas, currentRoom: novoAtual, familyCode: novoAtual };
        preencherSalas();
        ouvirFamilia();
        toast(`Você saiu do mapa "${nome}".`);
      } catch (err) {
        console.error(err);
        mostrarErro("Não foi possível sair do mapa: " + (err?.message || err));
      }
    },
  });
}

// --- Convites para o mapa + notificações ---
// O convite é um documento em invites/: quem convida cria, quem recebe
// vê no sino/menu e aceita (entra no mapa) ou recusa. O convidado é
// encontrado pelo email gravado no perfil (users.email), por isso ele
// precisa já ter conta e ter feito login depois desta atualização.
function normalizarEmail(email) {
  return String(email || "").trim().toLowerCase();
}
function emailValido(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function enviarConvite(emailBruto) {
  const email = normalizarEmail(emailBruto);
  if (!emailValido(email)) {
    mostrarErro("Digite um e-mail válido para convidar.");
    registrarDiagnostico("CONVITE", "Convite não enviado: e-mail inválido.");
    return;
  }
  const mapaCodigo = salaAtual();
  if (!mapaCodigo || !usuario) {
    mostrarErro("Abra um mapa antes de convidar alguém.");
    return;
  }
  if (email === normalizarEmail(usuario.email || perfil?.email)) {
    toast("Você já está neste mapa.");
    return;
  }
  try {
    const snap = await getDocs(query(collection(db, "users"), where("email", "==", email), limit(1)));
    if (snap.empty) {
      mostrarErro("Não encontrei conta com esse e-mail. A pessoa precisa criar conta primeiro no Family Tracker.");
      registrarDiagnostico("CONVITE", `Convite para o mapa "${mapaCodigo}" não enviado: conta não encontrada pelo e-mail.`);
      return;
    }
    const convidadoDoc = snap.docs[0];
    const convidado = convidadoDoc.data();
    if (convidadoDoc.id === usuario.uid) {
      toast("Você já está neste mapa.");
      return;
    }
    const mapasDoConvidado = codigosNormalizados(
      convidado.familyCodes?.length ? convidado.familyCodes : [convidado.familyCode]
    );
    if (mapasDoConvidado.includes(mapaCodigo)) {
      toast("Essa pessoa já está neste mapa.");
      return;
    }
    // Campo único (toUid) e filtro no cliente: sem índice composto.
    const snapConvites = await getDocs(query(collection(db, "invites"), where("toUid", "==", convidadoDoc.id)));
    const jaPendente = snapConvites.docs.some((d) => {
      const c = d.data();
      return c.fromUid === usuario.uid
        && normalizarSala(c.mapCode) === mapaCodigo
        && c.status === "pending";
    });
    if (jaPendente) {
      toast("Já há um convite pendente para essa pessoa.");
      return;
    }
    await addDoc(collection(db, "invites"), {
      fromUid: usuario.uid,
      fromName: perfil?.name || "Alguém",
      toUid: convidadoDoc.id,
      toEmail: email,
      mapCode: mapaCodigo,
      status: "pending",
      createdAt: serverTimestamp(),
    });
    registrarDiagnostico("CONVITE", `Convite para o mapa "${mapaCodigo}" enviado.`);
    toast(`Convite enviado para ${email}.`);
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível enviar o convite: " + (err?.message || err));
    registrarDiagnostico("ERRO", "Enviar convite falhou: " + (err?.message || err));
  }
}

function atualizarBadgeConvites() {
  const badge = $("badge-notificacoes");
  const total = convitesPendentes.length;
  if (badge) {
    badge.textContent = String(total);
    badge.classList.toggle("oculto", total === 0);
  }
  const btn = $("btn-notificacoes");
  if (btn) {
    btn.setAttribute("aria-label", total ? `Notificações (${total} convite${total === 1 ? "" : "s"} pendente${total === 1 ? "" : "s"})` : "Notificações");
  }
}

async function responderConvite(convite, aceitar, botoes) {
  botoes.forEach((b) => { b.disabled = true; });
  const mapaCodigo = normalizarSala(convite.mapCode);
  try {
    if (aceitar) {
      if (!mapaCodigo) throw new Error("convite sem código de mapa válido");
      await garantirRegistoMapa(mapaCodigo); // convite de mapa legado também regista
      await updateDoc(doc(db, "users", usuario.uid), {
        familyCodes: arrayUnion(mapaCodigo),
        currentRoom: mapaCodigo,
        familyCode: mapaCodigo,
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, "invites", convite.id), { status: "accepted" });
      perfil = {
        ...perfil,
        familyCodes: codigosNormalizados([...(perfil.familyCodes || []), mapaCodigo]),
        currentRoom: mapaCodigo,
        familyCode: mapaCodigo,
      };
      registrarDiagnostico("CONVITE", `Convite aceito: entrou no mapa "${mapaCodigo}".`);
      preencherSalas();
      ouvirFamilia();
      fecharMenu();
      toast(`Você entrou no mapa ${mapaCodigo}.`);
    } else {
      await updateDoc(doc(db, "invites", convite.id), { status: "declined" });
      registrarDiagnostico("CONVITE", `Convite para o mapa "${mapaCodigo}" recusado.`);
      toast("Convite recusado.");
    }
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível responder ao convite: " + (err?.message || err));
    registrarDiagnostico("ERRO", "Responder convite falhou: " + (err?.message || err));
    botoes.forEach((b) => { b.disabled = false; });
  }
}

function renderizarConvites() {
  atualizarBadgeConvites();
  const lista = $("lista-convites");
  if (!lista) return;
  lista.innerHTML = "";
  if (!convitesPendentes.length) {
    lista.innerHTML = '<p class="pequeno">Nenhum convite pendente.</p>';
    return;
  }
  convitesPendentes.forEach((convite) => {
    const div = document.createElement("div");
    div.className = "convite-item";
    const nome = document.createElement("div");
    nome.className = "nome";
    nome.textContent = `${convite.fromName || "Alguém"} convidou você para o mapa ${normalizarSala(convite.mapCode)}`;
    const status = document.createElement("div");
    status.className = "status";
    status.textContent = convite.createdAt && typeof convite.createdAt.toMillis === "function"
      ? tempoAtras(convite.createdAt) : "agora mesmo";
    const acoes = document.createElement("div");
    acoes.className = "convite-acoes";
    const btnAceitar = document.createElement("button");
    btnAceitar.type = "button";
    btnAceitar.textContent = "Aceitar";
    const btnRecusar = document.createElement("button");
    btnRecusar.type = "button";
    btnRecusar.className = "secundario";
    btnRecusar.textContent = "Recusar";
    const botoes = [btnAceitar, btnRecusar];
    btnAceitar.addEventListener("click", () => responderConvite(convite, true, botoes));
    btnRecusar.addEventListener("click", () => responderConvite(convite, false, botoes));
    acoes.appendChild(btnAceitar);
    acoes.appendChild(btnRecusar);
    div.appendChild(nome);
    div.appendChild(status);
    div.appendChild(acoes);
    lista.appendChild(div);
  });
}

function pararOuvirConvites() {
  if (pararConvites) pararConvites();
  pararConvites = null;
  convitesUid = null;
  convitesIniciado = false;
  convitesPendentes = [];
  renderizarConvites();
}

function ouvirConvites() {
  if (!usuario || !db) return;
  if (pararConvites && convitesUid === usuario.uid) return; // já a ouvir este usuário
  if (pararConvites) pararConvites();
  convitesUid = usuario.uid;
  convitesIniciado = false;
  // Campo único (toUid), sem orderBy: não exige índice composto.
  // Pendentes e ordenação são tratados no cliente.
  const qConvites = query(collection(db, "invites"), where("toUid", "==", usuario.uid));
  pararConvites = onSnapshot(qConvites, (snap) => {
    const adicionados = [];
    snap.docChanges().forEach((ch) => {
      if (ch.type === "added") adicionados.push({ id: ch.doc.id, ...ch.doc.data() });
    });
    const millis = (c) => (c.createdAt && typeof c.createdAt.toMillis === "function" ? c.createdAt.toMillis() : Date.now());
    convitesPendentes = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((c) => c.status === "pending")
      .sort((a, b) => millis(b) - millis(a));
    renderizarConvites();
    if (!convitesIniciado) { convitesIniciado = true; return; }
    adicionados
      .filter((c) => c.status === "pending" && c.fromUid !== usuario?.uid)
      .forEach((c) => toast(`Novo convite para o mapa ${normalizarSala(c.mapCode)}.`));
  }, (err) => {
    console.error(err);
    mostrarErro("Não foi possível carregar as notificações: " + err.message);
    registrarDiagnostico("ERRO", "Carregar convites falhou: " + (err?.message || err));
  });
}

// --- Chat por sala (mapa): texto e áudio, histórico por mês ---
// Mensagens em chats/{codigo}/messages: uma sala de chat por mapa,
// separada das outras. O histórico fica guardado por mês no Firestore
// (separadores na lista + "Carregar mês anterior"); nada é apagado
// automaticamente. Áudio vai comprimido em base64 no próprio
// documento, porque o plano gratuito (Spark) não tem Storage — por
// isso duração e tamanho têm limite. No PC em somente-visualização o
// chat funciona igual: a restrição do computador é só a localização.
const CHAT_LIMITE_LOTE = 100; // mensagens por lote (recentes e cada mês anterior)
const CHAT_TEXTO_MAX_CARACTERES = 2000;
const AUDIO_DURACAO_MAXIMA_SEGUNDOS = 60;
const AUDIO_BITRATE_VOZ_BPS = 24000; // voz legível ocupando pouco
// 650 KiB de áudio viram ~867 mil caracteres em base64: cabe com folga
// no limite de 1 MiB do documento do Firestore, já com os outros campos.
const AUDIO_TAMANHO_MAXIMO_BYTES = 650 * 1024;
const CHAT_FUSO_HORARIO = "America/Sao_Paulo";
const MIMES_AUDIO_PREFERIDOS = [
  "audio/webm;codecs=opus", "audio/webm", "audio/mp4",
  "audio/ogg;codecs=opus", "audio/aac",
];

function referenciaMensagensChat(codigo) {
  return collection(db, "chats", codigo, "messages");
}
function millisMensagem(msg) {
  if (msg.createdAt && typeof msg.createdAt.toMillis === "function") return msg.createdAt.toMillis();
  return msg._estimadoEm || Date.now(); // serverTimestamp ainda pendente
}
function mostrarErroChat(msg) {
  const el = $("chat-erro");
  if (el) { el.textContent = msg; el.classList.remove("oculto"); }
  registrarDiagnostico("ERRO", msg);
}
function limparErroChat() {
  const el = $("chat-erro");
  if (el) { el.textContent = ""; el.classList.add("oculto"); }
}
function erroChatLegivel(err, contexto) {
  if (err?.code === "permission-denied" || err?.code === "firestore/permission-denied") {
    return "Chat ainda sem permissão no servidor. As regras do chat precisam ser publicadas no Firebase; o resto do app continua funcionando.";
  }
  return contexto + ": " + (err?.message || err);
}

// Não lidas: último instante lido guardado por utilizador + mapa.
function chaveChatLido(codigo) {
  return `ft-chat-lido-${usuario?.uid || ""}-${codigo}`;
}
function ultimoInstanteLidoChat(codigo) {
  try { return Number(localStorage.getItem(chaveChatLido(codigo))) || 0; }
  catch { return 0; }
}
function marcarChatComoLido() {
  if (!chatCodigo || !usuario) return;
  let maior = ultimoInstanteLidoChat(chatCodigo);
  for (const msg of chatMensagens.values()) maior = Math.max(maior, millisMensagem(msg));
  try { localStorage.setItem(chaveChatLido(chatCodigo), String(maior)); } catch { /* sem localStorage: badge volta no próximo login */ }
  atualizarBadgeChat();
}
function atualizarBadgeChat() {
  const badge = $("badge-chat");
  if (!badge) return;
  let naoLidas = 0;
  if (chatCodigo && usuario && !chatAberto) {
    const lidoAte = ultimoInstanteLidoChat(chatCodigo);
    for (const msg of chatMensagens.values()) {
      if (msg.uid !== usuario.uid && millisMensagem(msg) > lidoAte) naoLidas++;
    }
  }
  badge.textContent = naoLidas > 99 ? "99+" : String(naoLidas);
  badge.classList.toggle("oculto", naoLidas === 0);
  const btn = $("btn-chat");
  if (btn) {
    btn.setAttribute("aria-label", naoLidas
      ? `Chat do mapa (${naoLidas} mensagem${naoLidas === 1 ? "" : "ns"} não lida${naoLidas === 1 ? "" : "s"})`
      : "Chat do mapa");
  }
}

function pararOuvirChat() {
  if (pararChat) pararChat();
  pararChat = null;
  chatCodigo = null;
  chatUid = null;
  chatMensagens = new Map();
  chatDocMaisAntigo = null;
  chatHistoricoEsgotado = false;
  atualizarBadgeChat();
}
function ouvirChat() {
  if (!usuario || !db) return;
  const codigo = salaAtual();
  if (!codigo) return;
  if (pararChat && chatCodigo === codigo && chatUid === usuario.uid) return; // já a ouvir esta sala
  pararOuvirChat();
  chatCodigo = codigo;
  chatUid = usuario.uid;
  $("chat-titulo").textContent = `Chat — ${codigo}`;
  limparErroChat();
  // orderBy + limit numa subcoleção: índice de campo único, sem índice composto.
  const qChat = query(
    referenciaMensagensChat(codigo),
    orderBy("createdAt", "desc"),
    limit(CHAT_LIMITE_LOTE)
  );
  pararChat = onSnapshot(qChat, (snap) => {
    if (chatCodigo !== codigo) return; // snapshot de uma sala já trocada
    snap.docs.forEach((d) => {
      const anterior = chatMensagens.get(d.id);
      chatMensagens.set(d.id, {
        id: d.id, ...d.data(), _doc: d,
        _estimadoEm: anterior?._estimadoEm || Date.now(),
      });
    });
    atualizarCursorChat();
    if (snap.size < CHAT_LIMITE_LOTE && chatMensagens.size <= snap.size) {
      chatHistoricoEsgotado = true; // nem o primeiro lote encheu: não há mês anterior
    }
    if (chatAberto) {
      renderizarChat({ irParaFundoSeEstavaNoFundo: true });
      marcarChatComoLido();
    } else {
      atualizarBadgeChat();
      atualizarBotaoMesAnteriorChat();
    }
  }, (err) => {
    console.error(err);
    if (chatCodigo !== codigo) return;
    mostrarErroChat(erroChatLegivel(err, "Não foi possível carregar o chat"));
  });
}
function atualizarCursorChat() {
  let maisAntiga = null;
  for (const msg of chatMensagens.values()) {
    if (!maisAntiga || millisMensagem(msg) < millisMensagem(maisAntiga)) maisAntiga = msg;
  }
  chatDocMaisAntigo = maisAntiga?._doc || null;
}
function atualizarBotaoMesAnteriorChat() {
  const btn = $("btn-chat-anterior");
  if (btn) btn.classList.toggle("oculto", chatHistoricoEsgotado || !chatDocMaisAntigo);
}
async function carregarMesAnteriorChat() {
  if (!chatCodigo || !chatDocMaisAntigo || chatCarregandoAnterior || chatHistoricoEsgotado) return;
  const codigo = chatCodigo;
  chatCarregandoAnterior = true;
  const btn = $("btn-chat-anterior");
  btn.disabled = true;
  btn.textContent = "Carregando…";
  try {
    const snap = await getDocs(query(
      referenciaMensagensChat(codigo),
      orderBy("createdAt", "desc"),
      startAfter(chatDocMaisAntigo),
      limit(CHAT_LIMITE_LOTE)
    ));
    if (chatCodigo !== codigo) return; // trocou de mapa a meio
    snap.docs.forEach((d) => {
      if (!chatMensagens.has(d.id)) {
        chatMensagens.set(d.id, { id: d.id, ...d.data(), _doc: d, _estimadoEm: Date.now() });
      }
    });
    if (snap.size < CHAT_LIMITE_LOTE) chatHistoricoEsgotado = true;
    atualizarCursorChat();
    renderizarChat({ manterPosicaoLeitura: true });
    registrarDiagnostico("CHAT", `Histórico do chat "${codigo}": +${snap.size} mensagens antigas carregadas.`);
  } catch (err) {
    console.error(err);
    mostrarErroChat(erroChatLegivel(err, "Não foi possível carregar o mês anterior"));
  } finally {
    chatCarregandoAnterior = false;
    btn.disabled = false;
    btn.textContent = "Carregar mês anterior";
    atualizarBotaoMesAnteriorChat();
  }
}

// Datas no fuso da família, mesmo se o aparelho estiver noutro fuso.
function partesDataChat(millis) {
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: CHAT_FUSO_HORARIO, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(millis));
  const valor = (tipo) => partes.find((p) => p.type === tipo)?.value || "";
  return { ano: valor("year"), mes: valor("month"), dia: valor("day") };
}
function rotuloMesChat(millis) {
  const texto = new Intl.DateTimeFormat("pt-BR", {
    timeZone: CHAT_FUSO_HORARIO, month: "long", year: "numeric",
  }).format(new Date(millis));
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}
function rotuloDiaChat(millis) {
  const hoje = partesDataChat(Date.now());
  const ontem = partesDataChat(Date.now() - 24 * 60 * 60 * 1000);
  const dia = partesDataChat(millis);
  const mesmaData = (a, b) => a.ano === b.ano && a.mes === b.mes && a.dia === b.dia;
  if (mesmaData(dia, hoje)) return "Hoje";
  if (mesmaData(dia, ontem)) return "Ontem";
  return `${dia.dia}/${dia.mes}/${dia.ano}`;
}
function horaChat(millis) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: CHAT_FUSO_HORARIO, hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(millis));
}
function formatarDuracaoAudio(segundos) {
  const total = Math.max(0, Math.round(Number(segundos) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function renderizarChat({ irParaFundo = false, irParaFundoSeEstavaNoFundo = false, manterPosicaoLeitura = false } = {}) {
  const lista = $("lista-chat");
  if (!lista) return;
  const estavaNoFundo = lista.scrollHeight - lista.scrollTop - lista.clientHeight < 80;
  const alturaAntes = lista.scrollHeight;
  const topoAntes = lista.scrollTop;
  lista.innerHTML = "";
  const ordenadas = [...chatMensagens.values()]
    .sort((a, b) => millisMensagem(a) - millisMensagem(b) || a.id.localeCompare(b.id));
  if (!ordenadas.length) {
    const vazio = document.createElement("p");
    vazio.className = "chat-vazio";
    vazio.textContent = "Nenhuma mensagem ainda. Diga oi para a família.";
    lista.appendChild(vazio);
  }
  let mesAtual = "";
  let diaAtual = "";
  for (const msg of ordenadas) {
    const millis = millisMensagem(msg);
    const partes = partesDataChat(millis);
    const chaveMes = `${partes.ano}-${partes.mes}`;
    const chaveDia = `${chaveMes}-${partes.dia}`;
    if (chaveMes !== mesAtual) {
      mesAtual = chaveMes;
      diaAtual = "";
      const separador = document.createElement("div");
      separador.className = "chat-separador-mes";
      separador.textContent = rotuloMesChat(millis);
      lista.appendChild(separador);
    }
    if (chaveDia !== diaAtual) {
      diaAtual = chaveDia;
      const separador = document.createElement("div");
      separador.className = "chat-separador-dia";
      separador.textContent = rotuloDiaChat(millis);
      lista.appendChild(separador);
    }
    lista.appendChild(bolhaChat(msg, millis));
  }
  atualizarBotaoMesAnteriorChat();
  if (manterPosicaoLeitura) {
    lista.scrollTop = topoAntes + (lista.scrollHeight - alturaAntes);
  } else if (irParaFundo || (irParaFundoSeEstavaNoFundo && estavaNoFundo)) {
    lista.scrollTop = lista.scrollHeight;
  }
}
function bolhaChat(msg, millis) {
  const minha = msg.uid === usuario?.uid;
  const linha = document.createElement("div");
  linha.className = "chat-linha" + (minha ? " minha" : " deles");
  const bolha = document.createElement("div");
  bolha.className = "chat-bolha";
  if (!minha) {
    const nome = document.createElement("div");
    nome.className = "chat-autor";
    nome.textContent = msg.userName || "Alguém da família";
    bolha.appendChild(nome);
  }
  if (msg.tipo === "audio" && msg.audioDados) {
    bolha.appendChild(controleAudioChat(msg));
  } else {
    const texto = document.createElement("div");
    texto.className = "chat-texto";
    texto.textContent = msg.texto || ""; // textContent: nunca HTML do utilizador
    bolha.appendChild(texto);
  }
  const meta = document.createElement("div");
  meta.className = "chat-meta";
  const hoje = partesDataChat(Date.now());
  const dia = partesDataChat(millis);
  const ehHoje = dia.ano === hoje.ano && dia.mes === hoje.mes && dia.dia === hoje.dia;
  meta.textContent = (ehHoje ? "" : `${dia.dia}/${dia.mes} `) + horaChat(millis)
    + (msg.createdAt ? "" : " · enviando…");
  bolha.appendChild(meta);
  linha.appendChild(bolha);
  return linha;
}
function controleAudioChat(msg) {
  const wrap = document.createElement("div");
  wrap.className = "chat-audio";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "chat-audio-play";
  btn.setAttribute("aria-label", "Ouvir áudio");
  const trilho = document.createElement("div");
  trilho.className = "chat-audio-trilho";
  const barra = document.createElement("div");
  barra.className = "chat-audio-barra";
  trilho.appendChild(barra);
  const duracao = document.createElement("span");
  duracao.className = "chat-audio-duracao";
  duracao.textContent = formatarDuracaoAudio(msg.audioDuracaoSegundos);
  const ehAtual = audioAtual && audioAtual.id === msg.id;
  btn.textContent = ehAtual && !audioAtual.el.paused ? "⏸" : "▶";
  if (ehAtual) {
    // A lista é reconstruída a cada mensagem nova; o elemento de áudio
    // vive fora do DOM, por isso a reprodução não para na reconstrução.
    audioAtual.botao = btn;
    audioAtual.barra = barra;
    atualizarProgressoAudioChat();
  }
  btn.addEventListener("click", () => alternarAudioChat(msg, btn, barra));
  wrap.appendChild(btn);
  wrap.appendChild(trilho);
  wrap.appendChild(duracao);
  return wrap;
}
function atualizarProgressoAudioChat() {
  if (!audioAtual?.barra) return;
  const { el, barra } = audioAtual;
  const fracao = el.duration && isFinite(el.duration) ? el.currentTime / el.duration : 0;
  barra.style.width = `${Math.min(100, Math.max(0, fracao * 100))}%`;
}
function pararAudioChat() {
  if (!audioAtual) return;
  audioAtual.el.pause();
  if (audioAtual.botao) audioAtual.botao.textContent = "▶";
}
function alternarAudioChat(msg, btn, barra) {
  if (audioAtual && audioAtual.id === msg.id) {
    if (audioAtual.el.paused) {
      audioAtual.el.play().catch((err) => {
        console.error(err);
        mostrarErroChat("Não foi possível tocar este áudio neste aparelho.");
      });
      btn.textContent = "⏸";
    } else {
      pararAudioChat();
    }
    return;
  }
  pararAudioChat(); // só um áudio de cada vez
  const el = new Audio(msg.audioDados);
  audioAtual = { id: msg.id, el, botao: btn, barra };
  el.addEventListener("timeupdate", atualizarProgressoAudioChat);
  el.addEventListener("ended", () => {
    if (audioAtual?.id === msg.id) {
      if (audioAtual.botao) audioAtual.botao.textContent = "▶";
      if (audioAtual.barra) audioAtual.barra.style.width = "0%";
      audioAtual = null;
    }
  });
  el.addEventListener("error", () => {
    mostrarErroChat("Não foi possível tocar este áudio neste aparelho.");
    registrarDiagnostico("ERRO", "Reprodução de áudio do chat falhou.");
  });
  btn.textContent = "⏸";
  el.play().catch((err) => {
    console.error(err);
    btn.textContent = "▶";
    mostrarErroChat("Não foi possível tocar este áudio neste aparelho.");
  });
}

function abrirChat() {
  if (!usuario || !salaAtual()) return;
  ouvirChat();
  chatAberto = true;
  $("chat-titulo").textContent = `Chat — ${salaAtual()}`;
  $("painel-chat").classList.remove("oculto");
  renderizarChat({ irParaFundo: true });
  marcarChatComoLido();
  $("chat-entrada").focus();
}
function fecharChat() {
  if (!chatAberto) return;
  chatAberto = false;
  $("painel-chat")?.classList.add("oculto");
  pararAudioChat();
  cancelarGravacaoAudio(); // microfone nunca fica aberto ao fechar
  marcarChatComoLido();
  if (!$("tela-app").classList.contains("oculto")) $("btn-chat")?.focus();
}

async function enviarMensagemChat(e) {
  e.preventDefault();
  const entrada = $("chat-entrada");
  const texto = entrada.value.trim();
  if (!texto || !usuario || !chatCodigo) return;
  if (texto.length > CHAT_TEXTO_MAX_CARACTERES) {
    mostrarErroChat(`Mensagem muito longa: o máximo é ${CHAT_TEXTO_MAX_CARACTERES} caracteres.`);
    return;
  }
  const btn = $("btn-enviar-chat");
  btn.disabled = true;
  limparErroChat();
  try {
    await addDoc(referenciaMensagensChat(chatCodigo), {
      uid: usuario.uid,
      userName: perfil?.name || "Alguém da família",
      tipo: "texto",
      texto,
      createdAt: serverTimestamp(),
    });
    entrada.value = "";
    entrada.focus();
    renderizarChat({ irParaFundo: true });
  } catch (err) {
    console.error(err);
    mostrarErroChat(erroChatLegivel(err, "Não foi possível enviar a mensagem"));
  } finally {
    btn.disabled = false;
  }
}

// --- Gravação de áudio (MediaRecorder, bitrate baixo de voz) ---
function mimeAudioSuportado() {
  if (typeof MediaRecorder === "undefined") return null;
  return MIMES_AUDIO_PREFERIDOS.find((m) => MediaRecorder.isTypeSupported(m)) || "";
}
function atualizarInterfaceGravacao() {
  const caixa = $("chat-gravando");
  if (!gravacao) {
    caixa.classList.add("oculto");
    $("btn-microfone").disabled = false;
    return;
  }
  caixa.classList.remove("oculto");
  $("btn-microfone").disabled = true;
  const segundos = gravacao.fase === "pronto"
    ? gravacao.duracaoSegundos
    : Math.floor((Date.now() - gravacao.inicio) / 1000);
  $("chat-cronometro").textContent = formatarDuracaoAudio(segundos);
  $("chat-gravando-rotulo").firstChild.textContent =
    gravacao.fase === "pronto" ? "Áudio pronto " : "● Gravando ";
}
async function iniciarGravacaoAudio() {
  if (gravacao) return;
  limparErroChat();
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    mostrarErroChat("Este navegador não grava áudio. Você ainda pode enviar mensagens de texto.");
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    console.error(err);
    mostrarErroChat(err?.name === "NotAllowedError"
      ? "Permissão do microfone negada. Libere o microfone nas configurações do navegador para gravar áudio."
      : "Não foi possível abrir o microfone neste aparelho.");
    registrarDiagnostico("ERRO", "Microfone indisponível: " + (err?.name || err));
    return;
  }
  const mime = mimeAudioSuportado();
  let recorder;
  try {
    recorder = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      audioBitsPerSecond: AUDIO_BITRATE_VOZ_BPS,
    });
  } catch (err) {
    console.error(err);
    stream.getTracks().forEach((t) => t.stop());
    mostrarErroChat("Este navegador não grava áudio. Você ainda pode enviar mensagens de texto.");
    return;
  }
  gravacao = {
    recorder, stream, pedacos: [], inicio: Date.now(),
    intencao: "aguardando", fase: "gravando", blob: null,
    duracaoSegundos: 0, mime: recorder.mimeType || mime || "audio/webm", timer: null,
  };
  recorder.addEventListener("dataavailable", (ev) => {
    if (ev.data && ev.data.size) gravacao.pedacos.push(ev.data);
  });
  recorder.addEventListener("stop", aoPararGravacaoAudio);
  recorder.start();
  gravacao.timer = setInterval(() => {
    if (!gravacao || gravacao.fase !== "gravando") return;
    atualizarInterfaceGravacao();
    if ((Date.now() - gravacao.inicio) / 1000 >= AUDIO_DURACAO_MAXIMA_SEGUNDOS) {
      gravacao.intencao = "pronto"; // para sozinho no limite, sem enviar sem a pessoa ver
      toast(`Limite de ${AUDIO_DURACAO_MAXIMA_SEGUNDOS} segundos atingido. Confira e envie o áudio.`);
      gravacao.recorder.stop();
    }
  }, 250);
  atualizarInterfaceGravacao();
}
function encerrarGravacaoAudio() {
  if (!gravacao) return;
  clearInterval(gravacao.timer);
  gravacao.stream.getTracks().forEach((t) => t.stop());
  gravacao = null;
  atualizarInterfaceGravacao();
}
function aoPararGravacaoAudio() {
  if (!gravacao) return;
  clearInterval(gravacao.timer);
  gravacao.duracaoSegundos = Math.min(
    AUDIO_DURACAO_MAXIMA_SEGUNDOS,
    Math.max(1, Math.round((Date.now() - gravacao.inicio) / 1000))
  );
  gravacao.blob = new Blob(gravacao.pedacos, { type: gravacao.mime });
  gravacao.stream.getTracks().forEach((t) => t.stop());
  if (gravacao.intencao === "cancelar") {
    encerrarGravacaoAudio();
    return;
  }
  if (gravacao.intencao === "enviar") {
    enviarAudioGravado();
    return;
  }
  gravacao.fase = "pronto";
  atualizarInterfaceGravacao();
}
function cancelarGravacaoAudio() {
  if (!gravacao) return;
  if (gravacao.fase === "gravando" && gravacao.recorder.state !== "inactive") {
    gravacao.intencao = "cancelar";
    gravacao.recorder.stop(); // aoPararGravacaoAudio encerra e descarta
  } else {
    encerrarGravacaoAudio();
  }
}
function confirmarEnvioAudio() {
  if (!gravacao) return;
  if (gravacao.fase === "gravando" && gravacao.recorder.state !== "inactive") {
    gravacao.intencao = "enviar";
    gravacao.recorder.stop(); // aoPararGravacaoAudio envia
  } else if (gravacao.fase === "pronto") {
    enviarAudioGravado();
  }
}
function blobParaDataURL(blob) {
  return new Promise((resolve, reject) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve(leitor.result);
    leitor.onerror = () => reject(leitor.error || new Error("leitura do áudio falhou"));
    leitor.readAsDataURL(blob);
  });
}
async function enviarAudioGravado() {
  if (!gravacao?.blob || !usuario || !chatCodigo) { encerrarGravacaoAudio(); return; }
  const { blob, duracaoSegundos, mime } = gravacao;
  const codigo = chatCodigo;
  if (blob.size > AUDIO_TAMANHO_MAXIMO_BYTES) {
    mostrarErroChat("Áudio grande demais para guardar. Grave uma mensagem mais curta.");
    registrarDiagnostico("ERRO", `Áudio recusado por tamanho (${blob.size} bytes).`);
    encerrarGravacaoAudio();
    return;
  }
  const btn = $("btn-enviar-audio");
  btn.disabled = true;
  limparErroChat();
  try {
    const audioDados = await blobParaDataURL(blob);
    await addDoc(referenciaMensagensChat(codigo), {
      uid: usuario.uid,
      userName: perfil?.name || "Alguém da família",
      tipo: "audio",
      audioDados,
      audioDuracaoSegundos: duracaoSegundos,
      audioMime: mime,
      createdAt: serverTimestamp(),
    });
    encerrarGravacaoAudio();
    renderizarChat({ irParaFundo: true });
  } catch (err) {
    console.error(err);
    mostrarErroChat(erroChatLegivel(err, "Não foi possível enviar o áudio"));
  } finally {
    btn.disabled = false;
  }
}

// --- Listeners da família ---
let pararMembros = null, pararLugares = null;
function ouvirFamilia() {
  ouvirChat(); // chat é por sala: trocar de mapa troca o listener
  if (pararMembros) pararMembros();
  if (pararLugares) pararLugares();
  if (pararHistorico) pararHistorico();
  // Limpa marcadores e círculos da sala anterior.
  if (mapa) {
    for (const [, mk] of marcadores) mapa.removeLayer(mk);
    for (const [, c] of circulosLugares) mapa.removeLayer(c);
  }
  marcadores.clear();
  circulosLugares.clear();
  pausadoPorUid.clear();
  membrosCache.clear();
  const qMembros = query(collection(db, "users"), where("familyCodes", "array-contains", salaAtual()));
  pararMembros = onSnapshot(qMembros, { includeMetadataChanges: true }, (snap) => {
    firestoreDoCache = snap.metadata.fromCache;
    atualizarStatusConexao();
    const lista = $("lista-membros");
    lista.innerHTML = "";
    const vistos = new Set();
    snap.forEach((d) => {
      const m = { uid: d.id, ...d.data() };
      vistos.add(m.uid);
      const pausado = m.sharing === false;
      membrosCache.set(m.uid, m); // item 8: guarda os dados para re-render dos tempos
      // Marcador sempre que há posição salva, mesmo pausado ou offline:
      // pausado fica cinza e translúcido, na última localização conhecida.
      // Só a posição de quem está compartilhando é atualizada (e checada
      // nos lugares); a de quem pausou fica congelada na última posição.
      const temPosicao = typeof m.lat === "number" && typeof m.lng === "number";
      if (temPosicao && mapa) {
        if (marcadores.has(m.uid)) {
          const mk = marcadores.get(m.uid);
          mk.setLatLng([m.lat, m.lng]);
          if (pausadoPorUid.get(m.uid) !== pausado) {
            mk.setIcon(marcadorDe(m, pausado).options.icon);
            mk.setOpacity(pausado ? 0.6 : 1);
            pausadoPorUid.set(m.uid, pausado);
          }
        } else {
          const mk = marcadorDe(m, pausado).addTo(mapa);
          pausadoPorUid.set(m.uid, pausado);
          marcadores.set(m.uid, mk);
        }
        if (!pausado) checarLugares(m);
      } else if (mapa && marcadores.has(m.uid)) {
        mapa.removeLayer(marcadores.get(m.uid));
        marcadores.delete(m.uid);
        pausadoPorUid.delete(m.uid);
      }
      // Linha na lista de membros.
      const div = document.createElement("div");
      div.className = "membro";
      div.dataset.uid = m.uid;
      // Item 5: a linha é um botão para o teclado (Enter/Espaço centraliza no membro).
      div.setAttribute("role", "button");
      div.tabIndex = 0;
      const foto = m.photoURL || "./assets/default-avatar.svg";
      div.innerHTML = `
        <span class="bolinha ${pausado ? "pausado" : ""}"></span>
        <img src="${foto}" alt="Foto de ${m.name}" onerror="this.src='./assets/default-avatar.svg'" />
        <div class="info">
          <div class="nome">${m.name || "Sem nome"}${m.uid === usuario.uid ? " (você)" : ""}</div>
          <div class="status">${statusMembro(m)}</div>
          <div class="endereco oculto"></div>
        </div>`;
      // Clicar (ou Enter/Espaço) no membro leva o mapa até a localização dele
      // e mostra o endereço dessa localização (item 5). Sem posição, não há
      // endereço. O segundo clique no mesmo membro fecha o endereço.
      if (typeof m.lat === "number" && typeof m.lng === "number") {
        div.style.cursor = "pointer";
        div.title = "Ver no mapa";
        const centralizarEmMembro = () => {
          if (mapa) {
            mapa.setView([m.lat, m.lng], 16);
            const mk = marcadores.get(m.uid);
            if (mk) mk.openPopup();
          }
          alternarEnderecoMembro(m);
        };
        div.addEventListener("click", centralizarEmMembro);
        div.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); centralizarEmMembro(); }
        });
      }
      // Botão Pausar/Retomar ao lado do próprio nome.
      if (m.uid === usuario.uid) {
        const btnPausar = document.createElement("button");
        btnPausar.type = "button";
        btnPausar.className = "secundario btn-pausar-membro";
        btnPausar.textContent = compartilhando ? "Pausar" : "Retomar";
        btnPausar.classList.toggle("pausado", !compartilhando);
        btnPausar.classList.toggle("perigo", compartilhando);
        if (somenteVisualizacao) {
          btnPausar.disabled = true;
          btnPausar.title = "Pausar/retomar só no celular";
          btnPausar.setAttribute("aria-label", "Pausar ou retomar compartilhamento (só no celular)");
        }
        btnPausar.addEventListener("click", async (e) => {
          e.stopPropagation();
          await alternarCompartilhamento();
        });
        div.appendChild(btnPausar);
        if (somenteVisualizacao) {
          const nota = document.createElement("span");
          nota.className = "nota-pausa";
          nota.textContent = "só no celular";
          div.appendChild(nota);
        }
      }
      lista.appendChild(div);
    });
    // Remove marcadores de quem saiu da família.
    for (const [uid, mk] of marcadores) {
      if (!vistos.has(uid)) {
        if (mapa) mapa.removeLayer(mk);
        marcadores.delete(uid);
        pausadoPorUid.delete(uid);
        membrosCache.delete(uid);
      }
    }
    podarEstadoLugares(null, vistos); // item 14: sem chaves de quem saiu
    restaurarEnderecoAberto(); // o snapshot reconstrói as linhas; repõe o endereço aberto
    renderizarLugares(); // "Quem está lá" muda quando os membros se movem
    if (!snap.size) lista.innerHTML = '<p class="pequeno">Nenhum membro ainda.</p>';
  }, (err) => {
    console.error(err);
    mostrarErro("Não foi possível carregar os membros: " + err.message);
  });

  const qLugares = query(collection(db, "places"), where("familyCode", "==", salaAtual()));
  pararLugares = onSnapshot(qLugares, (snap) => {
    lugaresAtuais = [];
    snap.forEach((d) => {
      const p = { id: d.id, ...d.data() };
      // Lugar antigo (sem o campo shared) conta como publicado.
      const ehPublicado = p.shared !== false;
      const ehMeuPrivado = p.shared === false && p.ownerUid === usuario.uid;
      if (!ehPublicado && !ehMeuPrivado) return; // lugar privado de outra pessoa
      lugaresAtuais.push(p);
      if (mapa) {
        const popup = `<strong>${p.name}</strong>${ehPublicado ? "" : "<br>Só para mim"}`;
        if (circulosLugares.has(p.id)) {
          // Lugar editado: atualiza o círculo em vez de criar outro.
          const c = circulosLugares.get(p.id);
          c.setLatLng([p.lat, p.lng]);
          c.setRadius(p.radius || RAIO_LUGAR_PADRAO);
          c.setStyle({ color: ehPublicado ? "#a05e2c" : "#5f7355", fillColor: ehPublicado ? "#a05e2c" : "#5f7355" });
          c.setPopupContent(popup);
        } else {
          circulosLugares.set(p.id, L.circle([p.lat, p.lng], {
            radius: p.radius || RAIO_LUGAR_PADRAO,
            color: ehPublicado ? "#a05e2c" : "#5f7355", fillColor: ehPublicado ? "#a05e2c" : "#5f7355", fillOpacity: 0.12,
          }).bindPopup(popup).addTo(mapa));
        }
      }
    });
    // Remove círculos de lugares que saíram da sala.
    const ids = new Set(lugaresAtuais.map((p) => p.id));
    for (const [id, c] of circulosLugares) {
      if (!ids.has(id)) { if (mapa) mapa.removeLayer(c); circulosLugares.delete(id); }
    }
    podarEstadoLugares(ids, null); // item 14: sem chaves de lugares excluídos
    renderizarLugares();
  }, (err) => {
    console.error(err);
    mostrarErro("Não foi possível carregar os lugares: " + err.message);
  });

  ouvirHistorico();
}

// Quem está dentro de um lugar agora, pela última posição salva.
// Inclui quem está pausado (a posição congelada conta) e marca-o como tal.
function quemEstaEmLugar(p) {
  const dentro = [];
  for (const m of membrosCache.values()) {
    if (typeof m.lat !== "number" || typeof m.lng !== "number") continue;
    if (distanciaM(m.lat, m.lng, p.lat, p.lng) <= (p.radius || RAIO_LUGAR_PADRAO)) {
      dentro.push((m.name || "Sem nome") + (m.sharing === false ? " (pausado)" : ""));
    }
  }
  return dentro;
}

// Renderiza as duas abas de lugares frequentes: Publicados e Meus lugares.
function renderizarLugares() {
  const pub = $("lista-lugares-publicados");
  const meus = $("lista-lugares-meus");
  if (!pub || !meus) return;
  pub.innerHTML = "";
  meus.innerHTML = "";
  const publicados = lugaresAtuais.filter((p) => p.shared !== false);
  const privados = lugaresAtuais.filter((p) => p.shared === false && p.ownerUid === usuario.uid);
  const montar = (lista, itens, vazio) => {
    if (!itens.length) { lista.innerHTML = `<p class="pequeno">${vazio}</p>`; return; }
    itens.forEach((p) => {
      const div = document.createElement("div");
      div.className = "lugar";
      div.setAttribute("role", "button");
      div.tabIndex = 0;
      div.style.cursor = "pointer";
      div.title = "Ver no mapa";
      const quem = quemEstaEmLugar(p);
      div.innerHTML = `<div class="info"><div class="nome">${p.name}</div><div class="status">Raio de ${p.radius || RAIO_LUGAR_PADRAO} m${p.shared === false ? " · Só para mim" : ""}</div><div class="status">Quem está lá: ${quem.length ? quem.join(", ") : "Ninguém agora"}</div></div>`;
      // Tocar no lugar centraliza o mapa nele e abre o círculo.
      const centralizarEmLugar = () => {
        if (!mapa) return;
        mapa.setView([p.lat, p.lng], 16);
        const c = circulosLugares.get(p.id);
        if (c) c.openPopup();
      };
      div.addEventListener("click", centralizarEmLugar);
      div.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); centralizarEmLugar(); }
      });
      const acoes = document.createElement("div");
      acoes.className = "lugar-acoes";
      const btnEditar = document.createElement("button");
      btnEditar.type = "button"; btnEditar.className = "secundario"; btnEditar.textContent = "Editar";
      btnEditar.addEventListener("click", (e) => { e.stopPropagation(); abrirEditarLugar(p); });
      const btnExcluir = document.createElement("button");
      btnExcluir.type = "button"; btnExcluir.className = "secundario"; btnExcluir.textContent = "Excluir";
      btnExcluir.addEventListener("click", (e) => {
        e.stopPropagation();
        abrirSheet({
          titulo: "Excluir lugar?",
          texto: `Excluir o lugar "${p.name}"?`,
          textoConfirmar: "Excluir",
          aoConfirmar: async () => {
            try {
              await deleteDoc(doc(db, "places", p.id));
              toast(`Lugar "${p.name}" excluído.`);
            } catch (err) {
              console.error(err);
              mostrarErro("Não foi possível excluir o lugar: " + (err?.message || err));
            }
          },
        });
      });
      acoes.appendChild(btnEditar);
      acoes.appendChild(btnExcluir);
      div.appendChild(acoes);
      lista.appendChild(div);
    });
  };
  montar(pub, publicados, "Nenhum lugar publicado nesta sala.");
  montar(meus, privados, "Você ainda não tem lugares só seus nesta sala.");
  $("aba-publicados").classList.toggle("aba-ativa", abaLugares === "publicados");
  $("aba-meus").classList.toggle("aba-ativa", abaLugares === "meus");
  pub.classList.toggle("oculto", abaLugares !== "publicados");
  meus.classList.toggle("oculto", abaLugares !== "meus");
}

// --- Histórico de chegadas/saídas (placeEvents, partilhado) ---
function renderizarHistorico() {
  const lista = $("lista-historico");
  if (!lista) return;
  lista.innerHTML = "";
  if (!historicoEventos.length) {
    lista.innerHTML = '<p class="pequeno">Nenhum movimento ainda.</p>';
    return;
  }
  historicoEventos.forEach((ev) => {
    const div = document.createElement("div");
    div.className = "historico-item";
    const acao = ev.tipo === "entrada" ? "chegou em" : "saiu de";
    const quando = ev.createdAt && typeof ev.createdAt.toMillis === "function"
      ? tempoAtras(ev.createdAt) : "agora mesmo";
    const info = document.createElement("div");
    info.className = "info";
    const nome = document.createElement("div");
    nome.className = "nome";
    nome.textContent = `${ev.userName || "Alguém"} ${acao} ${ev.placeName || "um lugar"}`;
    const status = document.createElement("div");
    status.className = "status";
    status.textContent = quando;
    info.appendChild(nome);
    info.appendChild(status);
    div.appendChild(info);
    lista.appendChild(div);
  });
}

function ouvirHistorico() {
  if (pararHistorico) pararHistorico();
  historicoIniciado = false;
  historicoEventos = [];
  renderizarHistorico();
  const qHistorico = query(
    collection(db, "placeEvents"),
    where("familyCode", "==", salaAtual()),
    orderBy("createdAt", "desc"),
    limit(20),
  );
  pararHistorico = onSnapshot(qHistorico, (snap) => {
    const adicionados = [];
    snap.docChanges().forEach((ch) => {
      if (ch.type === "added") adicionados.push({ id: ch.doc.id, ...ch.doc.data() });
    });
    historicoEventos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderizarHistorico();
    // O snapshot inicial traz o histórico existente: sem toasts por ele.
    if (!historicoIniciado) { historicoIniciado = true; return; }
    // Toasts só para os outros: os meus já vêm de checarLugares().
    adicionados.forEach((ev) => {
      if (ev.uid !== usuario?.uid) {
        toast(`${ev.userName || "Alguém"} ${ev.tipo === "entrada" ? "chegou em" : "saiu de"} ${ev.placeName || "um lugar"}.`);
      }
    });
  }, (err) => {
    console.error(err);
    mostrarErro("Não foi possível carregar o histórico: " + err.message);
  });
}

// --- Editar lugar (cartão #card-editar-lugar) ---
function abrirEditarLugar(p) {
  lugarEmEdicao = p;
  $("editar-nome-lugar").value = p.name || "";
  $("editar-raio-lugar").value = p.radius || RAIO_LUGAR_PADRAO;
  $("editar-publicar-lugar").checked = p.shared !== false;
  $("card-editar-lugar").classList.remove("oculto");
  $("card-editar-lugar").scrollIntoView({ behavior: "smooth", block: "nearest" });
  $("editar-nome-lugar").focus();
}
function fecharEditarLugar() {
  lugarEmEdicao = null;
  $("card-editar-lugar").classList.add("oculto");
}

// --- Adicionar lugar tocando no mapa ---
function entrarModoEscolherLugar() {
  modoEscolherLugar = true;
  $("map").classList.add("escolhendo-lugar");
  $("btn-escolher-lugar-no-mapa").textContent = "Cancelar escolha no mapa";
  toast("Toque no mapa onde fica o lugar.");
}
function sairModoEscolherLugar() {
  modoEscolherLugar = false;
  $("map").classList.remove("escolhendo-lugar");
  $("btn-escolher-lugar-no-mapa").textContent = "Adicionar lugar no mapa";
}
function mostrarPontoEscolhido() {
  if (!pontoEscolhido) return;
  if (marcadorPontoEscolhido && mapa) mapa.removeLayer(marcadorPontoEscolhido);
  marcadorPontoEscolhido = L.circleMarker([pontoEscolhido.lat, pontoEscolhido.lng], {
    radius: 8, color: "#ffffff", weight: 2, fillColor: "#c07f3e", fillOpacity: 0.95,
  }).addTo(mapa);
  $("ponto-escolhido").classList.remove("oculto");
  atualizarTextoBotaoAdicionar();
}
function limparPontoEscolhido() {
  pontoEscolhido = null;
  if (marcadorPontoEscolhido && mapa) mapa.removeLayer(marcadorPontoEscolhido);
  marcadorPontoEscolhido = null;
  $("ponto-escolhido").classList.add("oculto");
  atualizarTextoBotaoAdicionar();
}
function atualizarTextoBotaoAdicionar() {
  const btn = document.querySelector("#form-lugar button[type=\"submit\"]");
  if (!btn) return;
  btn.textContent = pontoEscolhido
    ? "Adicionar neste local"
    : somenteVisualizacao
      ? "Adicionar lugar (escolher no mapa)"
      : "Adicionar na minha posição atual";
}

// --- Endereço do membro (item 5: Nominatim, só ao clicar) ---
function formatarEnderecoNominatim(dados) {
  const a = dados?.address || {};
  const rua = [a.road, a.house_number].filter(Boolean).join(", ");
  const bairro = a.suburb || a.neighbourhood || a.district || "";
  const cidade = a.city || a.town || a.village || a.municipality || "";
  const uf = (a["ISO3166-2-lvl4"] || "").replace("BR-", "") || a.state_code || "";
  const partes = [];
  if (rua) partes.push(rua);
  const local = [bairro, cidade].filter(Boolean).join(", ");
  if (local) partes.push(local);
  let texto = partes.join(" – ");
  if (uf) texto += ` – ${uf}`;
  if (!texto && dados?.display_name) {
    texto = dados.display_name.split(",").slice(0, 4).join(",").trim();
  }
  return texto || "";
}
function elementoEndereco(uid) {
  return document.querySelector(`#lista-membros .membro[data-uid="${uid}"] .endereco`);
}
function alternarEnderecoMembro(m) {
  // Segundo clique no mesmo membro fecha o endereço.
  if (enderecoAbertoUid === m.uid) {
    enderecoAbertoUid = null;
    const el = elementoEndereco(m.uid);
    if (el) { el.textContent = ""; el.classList.add("oculto"); }
    return;
  }
  // Clicar noutro membro fecha o anterior e abre o novo.
  if (enderecoAbertoUid) {
    const anterior = elementoEndereco(enderecoAbertoUid);
    if (anterior) { anterior.textContent = ""; anterior.classList.add("oculto"); }
  }
  enderecoAbertoUid = m.uid;
  const el = elementoEndereco(m.uid);
  const cache = enderecoPorUid.get(m.uid);
  if (cache && distanciaM(cache.lat, cache.lng, m.lat, m.lng) <= DISTANCIA_ENDERECO_M) {
    if (el) { el.textContent = cache.texto; el.classList.remove("oculto"); }
    return;
  }
  if (el) { el.textContent = "Buscando endereço…"; el.classList.remove("oculto"); }
  buscarEndereco(m);
}
function restaurarEnderecoAberto() {
  // O snapshot de membros reconstrói as linhas e apaga o endereço visível;
  // repõe-no a partir da cache (sem novo pedido se a posição não mudou).
  if (!enderecoAbertoUid) return;
  const m = membrosCache.get(enderecoAbertoUid);
  if (!m || typeof m.lat !== "number" || typeof m.lng !== "number") {
    enderecoAbertoUid = null;
    return;
  }
  const el = elementoEndereco(m.uid);
  if (!el) return;
  const cache = enderecoPorUid.get(m.uid);
  if (cache && distanciaM(cache.lat, cache.lng, m.lat, m.lng) <= DISTANCIA_ENDERECO_M) {
    el.textContent = cache.texto;
  } else {
    el.textContent = "Buscando endereço…";
    buscarEndereco(m);
  }
  el.classList.remove("oculto");
}
function buscarEndereco(membro) {
  // Sem duplicados na fila: o snapshot de membros pode pedir o mesmo
  // endereço várias vezes enquanto a posição se move.
  if (filaEnderecos.some((f) => f.uid === membro.uid)) return;
  filaEnderecos.push(membro);
  processarFilaEnderecos();
}
async function processarFilaEnderecos() {
  if (processandoEndereco) return;
  processandoEndereco = true;
  while (filaEnderecos.length) {
    const espera = INTERVALO_NOMINATIM_MS - (Date.now() - ultimoPedidoEndereco);
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    const membro = filaEnderecos.shift();
    if (!membro) break;
    ultimoPedidoEndereco = Date.now();
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${membro.lat}&lon=${membro.lng}&zoom=18&addressdetails=1&accept-language=pt-BR`;
      const resp = await fetch(url, { headers: { "Accept-Language": "pt-BR" } });
      if (!resp.ok) throw new Error("Nominatim " + resp.status);
      const dados = await resp.json();
      const texto = formatarEnderecoNominatim(dados) || "Endereço não disponível";
      enderecoPorUid.set(membro.uid, { lat: membro.lat, lng: membro.lng, texto });
      if (enderecoAbertoUid === membro.uid) {
        const el = elementoEndereco(membro.uid);
        if (el) el.textContent = texto;
      }
    } catch (err) {
      console.error(err);
      if (enderecoAbertoUid === membro.uid) {
        const el = elementoEndereco(membro.uid);
        if (el) el.textContent = "Endereço não disponível";
      }
    }
  }
  processandoEndereco = false;
}

// Item 14: remove do estadoLugares (localStorage) as chaves de lugares ou
// membros que não existem mais, para o registro não crescer sem limite.
function salvarEstadoLugares() {
  try { localStorage.setItem("ft-estado-lugares", JSON.stringify(estadoLugares)); } catch { /* sem storage */ }
}
function podarEstadoLugares(idsLugares, uidsMembros) {
  let mudou = false;
  for (const chave of Object.keys(estadoLugares)) {
    const [uid, placeId] = chave.split("|");
    if ((idsLugares && !idsLugares.has(placeId)) || (uidsMembros && !uidsMembros.has(uid))) {
      delete estadoLugares[chave];
      mudou = true;
    }
  }
  if (mudou) salvarEstadoLugares();
}

// Chegada/saída de lugares frequentes (detecção no cliente).
// Anti-duplicado: só o próprio aparelho deteta e regista os SEUS
// movimentos. Os movimentos dos outros chegam pelo histórico (placeEvents)
// e dão toast lá — aqui não se escreve nem se avisa por eles.
function checarLugares(membro) {
  // Em visualização, a posição no snapshot vem do celular: quem
  // regista entrada/saída é o celular, nunca o painel do computador.
  if (somenteVisualizacao) return;
  if (typeof membro.lat !== "number") return;
  if (!usuario || membro.uid !== usuario.uid) return;
  for (const [id, circulo] of circulosLugares) {
    const centro = circulo.getLatLng();
    const dentro = distanciaM(membro.lat, membro.lng, centro.lat, centro.lng) <= circulo.getRadius();
    const chave = `${membro.uid}|${id}`;
    const antes = estadoLugares[chave];
    if (antes !== undefined && antes !== dentro) {
      const lugar = lugaresAtuais.find((p) => p.id === id);
      const nomeLugar = lugar?.name || circulo.getPopup()?.getContent()?.replace(/<[^>]+>/g, "") || "um lugar";
      const tipo = dentro ? "entrada" : "saida";
      toast(`${membro.name} ${dentro ? "chegou em" : "saiu de"} ${nomeLugar}.`);
      // Regista no histórico partilhado (placeName guardado para o
      // histórico sobreviver mesmo que o lugar seja excluído depois).
      addDoc(collection(db, "placeEvents"), {
        familyCode: salaAtual(), placeId: id, placeName: nomeLugar,
        uid: membro.uid, userName: membro.name || "Sem nome", tipo,
        createdAt: serverTimestamp(),
      }).catch((err) => {
        console.error(err);
        mostrarErro("Não foi possível registrar o movimento: " + (err?.message || err));
      });
    }
    estadoLugares[chave] = dentro;
  }
  try { localStorage.setItem("ft-estado-lugares", JSON.stringify(estadoLugares)); } catch { /* sem storage */ }
}


// Redimensiona a foto para no máximo 256px e devolve como data URL JPEG,
// pequena o suficiente para caber no documento do usuário no Firestore.
function fotoParaDataURL(arquivo) {
  return new Promise((resolve, reject) => {
    const leitor = new FileReader();
    leitor.onerror = () => reject(new Error("Falha ao ler a foto."));
    leitor.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Arquivo de imagem inválido."));
      img.onload = () => {
        const max = 256;
        const escala = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * escala));
        canvas.height = Math.max(1, Math.round(img.height * escala));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      };
      img.src = leitor.result;
    };
    leitor.readAsDataURL(arquivo);
  });
}

// Erro de login em linguagem simples, com o próximo passo — nunca só
// "algo deu errado" (mesma regra do log dos scripts de provisionamento).
function traduzirErroAuth(err, padrao) {
  const mensagens = {
    "auth/network-request-failed": "Sem conexão com a internet. Verifique a rede e tente de novo.",
    "auth/invalid-credential": "E-mail ou senha incorretos. Confira e tente de novo.",
    "auth/user-not-found": "Não há conta com esse e-mail. Crie uma conta ou confira o e-mail.",
    "auth/wrong-password": "Senha incorreta. Tente de novo ou use \u201cEsqueci a senha\u201d.",
    "auth/email-already-in-use": "Já existe uma conta com esse e-mail. Tente entrar.",
    "auth/weak-password": "Senha fraca: use pelo menos 6 caracteres.",
    "auth/too-many-requests": "Muitas tentativas. Aguarde um pouco e tente de novo.",
    "auth/expired-action-code": "Este link já expirou ou já foi usado. Peça um novo em \u201cEsqueci a senha\u201d.",
    "auth/invalid-action-code": "Este link já expirou ou já foi usado. Peça um novo em \u201cEsqueci a senha\u201d.",
    "auth/invalid-email": "E-mail inválido. Confira o endereço digitado.",
    "auth/user-disabled": "Esta conta foi desativada. Fale com quem administra o mapa.",
    "auth/operation-not-allowed": "Login por e-mail/senha não está ativado neste projeto.",
  };
  registrarDiagnostico("AUTH", "Falha de login (" + (err?.code || "sem código") + ").");
  return mensagens[err?.code] || padrao;
}

// --- Página própria de redefinir senha ---
function mostrarEstadoRedefinir({ descricao = "", erro = "", colarLink = false, formulario = false, sucesso = false, voltar = false }) {
  $("redefinir-descricao").textContent = descricao;
  $("erro-redefinir").textContent = erro;
  $("form-colar-link").classList.toggle("oculto", !colarLink);
  $("form-redefinir-senha").classList.toggle("oculto", !formulario);
  $("redefinir-sucesso").classList.toggle("oculto", !sucesso);
  $("btn-voltar-login-redefinir").classList.toggle("oculto", !voltar);
}
function sairDoModoAcaoAuth(emailParaPreencher = "") {
  emAcaoAuth = false;
  codigoRedefinicao = null;
  emailRedefinicao = "";
  $("link-redefinicao").value = "";
  $("nova-senha").value = "";
  $("confirmar-nova-senha").value = "";
  if (emailParaPreencher) $("email").value = emailParaPreencher;
  mostrarTela("auth");
  $(emailParaPreencher ? "senha" : "email").focus();
}
// Extrai o oobCode do que a pessoa colou: URL completa de qualquer
// domínio (página padrão do Firebase ou esta página) ou só o código.
// Função pura, sem registar o código em lado nenhum.
const FORMATO_CODIGO_REDEFINICAO = /^[A-Za-z0-9._~+\/-]+={0,2}$/;
const TAMANHO_MINIMO_CODIGO_REDEFINICAO = 20;
function extrairCodigoRedefinicao(textoColado) {
  const texto = String(textoColado || "").trim().replace(/^["'<]+|["'>]+$/g, "");
  if (!texto) return { erro: "Cole o link recebido por e-mail para continuar." };
  const parametro = (nome) => {
    const m = texto.match(new RegExp("[?&]" + nome + "=([^&\\s]+)"));
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch { return m[1]; }
  };
  const mode = parametro("mode");
  if (mode && mode !== "resetPassword") {
    return { erro: "Este link não é de redefinir senha. Cole o link do e-mail de redefinição de senha." };
  }
  const codigo = parametro("oobCode") || (/\s/.test(texto) ? "" : texto);
  if (!codigo || codigo.length < TAMANHO_MINIMO_CODIGO_REDEFINICAO || !FORMATO_CODIGO_REDEFINICAO.test(codigo)) {
    return { erro: "Não reconheci esse link. Copie o endereço completo do link no e-mail, sem clicar nele, e cole aqui." };
  }
  return { codigo };
}

// Verifica o código em memória e mostra o formulário da nova senha.
// Só valida e descobre o e-mail — NÃO consome o código. Quem consome
// é confirmPasswordReset, no clique de salvar. Se o código já tiver
// sido consumido/expirado, o erro continua claro e dá para colar um
// link mais recente ou voltar ao login e pedir outro.
async function verificarCodigoRedefinicao() {
  if (!codigoRedefinicao) {
    mostrarEstadoRedefinir({
      erro: "Este link já expirou ou já foi usado. Peça um novo em “Esqueci a senha”.",
      colarLink: true,
      voltar: true,
    });
    return;
  }
  if (!auth) {
    mostrarEstadoRedefinir({
      erro: "Não foi possível verificar o link agora. Recarregue a página ou peça um novo link em “Esqueci a senha”.",
      voltar: true,
    });
    return;
  }
  mostrarEstadoRedefinir({ descricao: "Verificando o link…" });
  try {
    emailRedefinicao = await verifyPasswordResetCode(auth, codigoRedefinicao);
    mostrarEstadoRedefinir({
      descricao: `Nova senha para ${emailRedefinicao}`,
      formulario: true,
      voltar: true,
    });
    $("nova-senha").focus();
  } catch (err) {
    console.error(err);
    codigoRedefinicao = null;
    mostrarEstadoRedefinir({
      erro: traduzirErroAuth(err, "Não foi possível verificar este link. Peça um novo em “Esqueci a senha”."),
      colarLink: true,
      voltar: true,
    });
  }
}

async function iniciarAcaoAuth() {
  if (!acaoAuthInicial) return;
  mostrarTela("redefinir");
  if (acaoAuthInicial.mode !== "resetPassword") {
    // verifyEmail/recoverEmail e outros: não consumir código nenhum aqui.
    registrarDiagnostico("AUTH", "Link de ação do e-mail não suportado nesta página.");
    mostrarEstadoRedefinir({
      descricao: "Esta ação do e-mail não é suportada nesta página. Se você queria trocar a senha, use “Esqueci a senha” na tela de login.",
      colarLink: true,
      voltar: true,
    });
    return;
  }
  await verificarCodigoRedefinicao();
}

// Alternativa sem depender do URL de ação do Console: a pessoa copia
// o endereço do link no e-mail SEM clicar (clicar abre a página padrão
// do Firebase, onde o scanner já pode ter queimado o código) e cola
// aqui. A partir da extração, o fluxo é o mesmo do link aberto.
function abrirColarLinkRedefinicao() {
  emAcaoAuth = true;
  codigoRedefinicao = null;
  emailRedefinicao = "";
  $("link-redefinicao").value = "";
  $("nova-senha").value = "";
  $("confirmar-nova-senha").value = "";
  mostrarTela("redefinir");
  mostrarEstadoRedefinir({
    descricao: "Cole o link do e-mail para continuar.",
    colarLink: true,
    voltar: true,
  });
  $("link-redefinicao").focus();
}

$("btn-ja-recebi-link").addEventListener("click", () => abrirColarLinkRedefinicao());
$("form-colar-link").addEventListener("submit", async (e) => {
  e.preventDefault();
  const campo = $("link-redefinicao");
  const resultado = extrairCodigoRedefinicao(campo.value);
  campo.value = ""; // o código não fica visível no campo (foto/partilha)
  if (resultado.erro) {
    mostrarEstadoRedefinir({ descricao: "Cole o link do e-mail para continuar.", erro: resultado.erro, colarLink: true, voltar: true });
    campo.focus();
    return;
  }
  codigoRedefinicao = resultado.codigo;
  const btn = $("btn-continuar-link");
  btn.disabled = true; btn.textContent = "Verificando…";
  try {
    await verificarCodigoRedefinicao();
  } finally {
    btn.disabled = false; btn.textContent = "Continuar";
  }
});
$("btn-voltar-login-redefinir").addEventListener("click", () => sairDoModoAcaoAuth());
$("btn-entrar-apos-redefinir").addEventListener("click", () => sairDoModoAcaoAuth(emailRedefinicao));

// --- Autenticação / perfil ---
if (auth) {
  $("form-auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("erro-auth").textContent = "";
    try {
      await signInWithEmailAndPassword(auth, $("email").value.trim(), $("senha").value);
    } catch (err) {
      $("erro-auth").textContent = traduzirErroAuth(err, "Não foi possível entrar. Verifique e-mail e senha.");
      console.error(err);
    }
  });
  $("btn-cadastrar").addEventListener("click", async () => {
    $("erro-auth").textContent = "";
    try {
      await createUserWithEmailAndPassword(auth, $("email").value.trim(), $("senha").value);
      toast("Conta criada! Complete seu perfil.");
    } catch (err) {
      $("erro-auth").textContent = traduzirErroAuth(err, "Não foi possível criar a conta (e-mail já usado ou senha fraca).");
      console.error(err);
    }
  });
  $("btn-esqueci-senha").addEventListener("click", async () => {
    const email = $("email").value.trim();
    if (!email) {
      $("erro-auth").textContent = "Digite seu e-mail acima para receber o link de redefinição de senha.";
      return;
    }
    $("erro-auth").textContent = "";
    try {
      // Sem actionCodeSettings: quem decide para onde o link abre é o
      // URL de ação personalizado do Firebase Console (esta página).
      await sendPasswordResetEmail(auth, email);
      toast("E-mail de redefinição enviado! Verifique sua caixa de entrada.");
    } catch (err) {
      $("erro-auth").textContent = traduzirErroAuth(err, "Não foi possível enviar o e-mail de redefinição. Verifique o e-mail digitado.");
      console.error(err);
    }
  });
  $("form-redefinir-senha").addEventListener("submit", async (e) => {
    e.preventDefault();
    const novaSenha = $("nova-senha").value;
    const confirmacao = $("confirmar-nova-senha").value;
    if (novaSenha.length < TAMANHO_MINIMO_SENHA) {
      $("erro-redefinir").textContent = `Senha fraca: use pelo menos ${TAMANHO_MINIMO_SENHA} caracteres.`;
      return;
    }
    if (novaSenha !== confirmacao) {
      $("erro-redefinir").textContent = "As senhas não são iguais. Confira e tente de novo.";
      return;
    }
    if (!codigoRedefinicao) {
      mostrarEstadoRedefinir({
        erro: "Este link já expirou ou já foi usado. Peça um novo em \u201cEsqueci a senha\u201d.",
        colarLink: true,
        voltar: true,
      });
      return;
    }
    const btn = $("btn-salvar-nova-senha");
    btn.disabled = true; btn.textContent = "Salvando…";
    $("erro-redefinir").textContent = "";
    try {
      // Único lugar que consome o código: o clique em salvar.
      await confirmPasswordReset(auth, codigoRedefinicao, novaSenha);
      codigoRedefinicao = null;
      registrarDiagnostico("AUTH", "Senha redefinida com sucesso.");
      mostrarEstadoRedefinir({ sucesso: true });
      $("btn-entrar-apos-redefinir").focus();
    } catch (err) {
      console.error(err);
      const linkMorto = err?.code === "auth/expired-action-code" || err?.code === "auth/invalid-action-code";
      if (linkMorto) codigoRedefinicao = null;
      mostrarEstadoRedefinir({
        descricao: linkMorto ? "" : `Nova senha para ${emailRedefinicao}`,
        erro: traduzirErroAuth(err, "Não foi possível salvar a nova senha. Tente de novo."),
        colarLink: linkMorto,
        formulario: !linkMorto,
        voltar: true,
      });
    } finally {
      btn.disabled = false; btn.textContent = "Salvar nova senha";
    }
  });
  $("btn-sair").addEventListener("click", async () => {
    fecharMenu();
    fecharChat();
    pararCompartilhamento();
    pararOuvirConvites();
    pararOuvirChat();
    await signOut(auth);
  });

  // Menu lateral (drawer): hambúrguer, overlay, mapas e editar perfil.
  $("btn-menu").addEventListener("click", alternarMenu);
  $("overlay-menu").addEventListener("click", fecharMenu);
  $("btn-novo-mapa").addEventListener("click", () => {
    fecharMenu();
    abrirSheet({
      titulo: "Novo mapa",
      texto: "Escolha um código novo para o mapa. Se já existir um mapa com esse código, não é criada outra sala.",
      rotulo: "Nome do mapa",
      placeholder: "Ex.: familia-silva",
      textoConfirmar: "Criar mapa",
      aoConfirmar: async (valor) => {
        if (!normalizarSala(valor)) { toast("Digite um nome para o mapa."); return; }
        await criarNovoMapa(valor);
      },
    });
  });
  $("btn-entrar-mapa").addEventListener("click", () => {
    fecharMenu();
    abrirSheet({
      titulo: "Entrar num mapa",
      texto: "Digite o código exato do mapa para entrar nele. Entrar não cria mapa novo.",
      rotulo: "Código do mapa",
      placeholder: "Ex.: familia-silva",
      textoConfirmar: "Entrar no mapa",
      aoConfirmar: async (valor) => {
        if (!normalizarSala(valor)) { toast("Digite o código do mapa."); return; }
        await entrarNumMapaExistente(valor);
      },
    });
  });
  $("btn-notificacoes").addEventListener("click", abrirNotificacoes);
  $("btn-chat").addEventListener("click", abrirChat);
  $("btn-fechar-chat").addEventListener("click", fecharChat);
  $("btn-chat-anterior").addEventListener("click", carregarMesAnteriorChat);
  $("form-chat").addEventListener("submit", enviarMensagemChat);
  $("chat-entrada").addEventListener("keydown", (e) => {
    // Enter envia no PC (ponteiro fino); no celular, Enter quebra linha
    // e quem envia é o botão — Shift+Enter quebra linha em todo lugar.
    const ponteiroFino = window.matchMedia?.("(pointer: fine)").matches;
    if (e.key === "Enter" && !e.shiftKey && ponteiroFino) {
      e.preventDefault();
      $("form-chat").requestSubmit();
    }
  });
  $("btn-microfone").addEventListener("click", iniciarGravacaoAudio);
  $("btn-cancelar-audio").addEventListener("click", cancelarGravacaoAudio);
  $("btn-enviar-audio").addEventListener("click", confirmarEnvioAudio);
  $("btn-convidar-mapa").addEventListener("click", () => {
    fecharMenu();
    abrirSheet({
      titulo: "Convidar para o mapa",
      texto: `A pessoa recebe um convite nas notificações para entrar no mapa "${salaAtual()}". Ela precisa já ter conta no Family Tracker.`,
      rotulo: "E-mail da pessoa",
      placeholder: "Ex.: pessoa@email.com",
      textoConfirmar: "Enviar convite",
      tipoEntrada: "email",
      maxLength: 120,
      aoConfirmar: async (valor) => { await enviarConvite(valor); },
    });
  });
  // Bottom sheet: overlay e botões.
  $("overlay-sheet").addEventListener("click", fecharSheet);
  $("sheet-cancelar").addEventListener("click", fecharSheet);
  $("sheet-confirmar").addEventListener("click", () => {
    const valor = $("sheet-entrada").value.trim();
    const cb = sheetAoConfirmar;
    $("sheet-confirmar").disabled = true; // duplo toque não repete a escrita
    fecharSheet();
    if (cb) cb(valor);
  });
  $("sheet-entrada").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("sheet-confirmar").click(); }
  });
  // Item 10: Esc fecha o sheet primeiro, depois o cartão de editar lugar;
  // senão, fecha o menu lateral.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (chatAberto) { fecharChat(); return; }
    if (!$("sheet").classList.contains("oculto")) { fecharSheet(); return; }
    if (!$("card-editar-lugar").classList.contains("oculto")) { fecharEditarLugar(); return; }
    if ($("menu-lateral").classList.contains("aberto")) fecharMenu();
  });
  // Editar perfil: abre o cartão de configurações existente.
  $("btn-editar-perfil").addEventListener("click", () => {
    fecharMenu();
    const card = $("card-configuracoes");
    const abrindo = card.classList.contains("oculto");
    if (abrindo && perfil) {
      $("config-nome").value = perfil.name || "";
      $("config-foto-atual").src = perfil.photoURL || "./assets/default-avatar.svg";
    }
    card.classList.toggle("oculto");
  });
  $("btn-salvar-config").addEventListener("click", async () => {
    const nome = $("config-nome").value.trim();
    if (!nome) { mostrarErro("Digite um nome."); return; }
    let photoURL = perfil?.photoURL || "";
    const arquivo = $("config-foto").files[0];
    if (arquivo) {
      try {
        photoURL = await fotoParaDataURL(arquivo);
      } catch (err) {
        mostrarErro("Não foi possível processar a foto. Tente outra imagem.");
        return;
      }
    }
    const btn = $("btn-salvar-config");
    btn.disabled = true; btn.textContent = "Salvando...";
    try {
      const emailAtual = normalizarEmail(usuario.email);
      await updateDoc(doc(db, "users", usuario.uid), {
        name: nome, photoURL, updatedAt: serverTimestamp(),
        ...(emailAtual ? { email: emailAtual } : {}),
      });
      perfil = { ...perfil, name: nome, photoURL, ...(emailAtual ? { email: emailAtual } : {}) };
      atualizarPerfilCabecalho();
      $("card-configuracoes").classList.add("oculto");
      toast("Configurações salvas.");
    } catch (err) {
      console.error(err);
      mostrarErro("Não foi possível salvar as configurações: " + (err?.message || err));
    } finally {
      btn.disabled = false; btn.textContent = "Salvar configurações";
    }
  });
  // Abas de lugares frequentes.
  $("aba-publicados").addEventListener("click", () => { abaLugares = "publicados"; renderizarLugares(); });
  $("aba-meus").addEventListener("click", () => { abaLugares = "meus"; renderizarLugares(); });

  $("form-perfil").addEventListener("submit", async (e) => {
    e.preventDefault();
    const nome = $("nome").value.trim();
    const codigo = normalizarSala($("codigo-familia").value);
    const consentiu = $("consentimento").checked;
    if (!nome) { mostrarErro("Digite seu nome."); return; }
    if (!codigo) { mostrarErro("Digite o código do mapa."); return; }
    if (!consentiu) { mostrarErro("É preciso concordar em compartilhar a localização para continuar."); return; }
    let photoURL = perfil?.photoURL || "";
    const arquivo = $("foto").files[0];
    if (arquivo) {
      try {
        photoURL = await fotoParaDataURL(arquivo);
      } catch (err) {
        mostrarErro("Não foi possível processar a foto. Tente outra imagem.");
        return;
      }
    }
    const btnSalvar = document.querySelector("#form-perfil button[type=\"submit\"]");
    if (btnSalvar) { btnSalvar.disabled = true; btnSalvar.textContent = "Salvando..."; }
    // Preserva salas que o usuário já tenha, se estiver recriando o perfil.
    // Todas normalizadas: "Casimiros" guardado antes vira "casimiros".
    const salas = codigosNormalizados([...(perfil?.familyCodes || []), perfil?.familyCode, perfil?.currentRoom, codigo]);
    try {
      const emailAtual = normalizarEmail(usuario.email);
      // Em somente-visualização não se mexe em sharing: quem manda
      // no pausar/retomar é o celular (nem true nem false daqui).
      // Primeiro mapa da conta: entrar-ou-criar. Se o código já
      // existir, entra nele (família a juntar-se); se não, regista.
      await garantirRegistoMapa(codigo);
      const sharingPerfil = somenteVisualizacao
        ? (perfil?.sharing !== undefined ? { sharing: perfil.sharing } : {})
        : { sharing: true };
      await setDoc(doc(db, "users", usuario.uid), {
        name: nome, familyCode: codigo, familyCodes: salas, currentRoom: codigo, photoURL,
        ...(emailAtual ? { email: emailAtual } : {}),
        ...sharingPerfil, consentAt: serverTimestamp(), updatedAt: serverTimestamp(),
      }, { merge: true });
      compartilhando = somenteVisualizacao ? perfil?.sharing !== false : true;
      perfil = { ...(perfil || {}), name: nome, familyCode: codigo, familyCodes: salas, currentRoom: codigo, photoURL, ...sharingPerfil, ...(emailAtual ? { email: emailAtual } : {}) };
      await entrarNoApp();
    } catch (err) {
      console.error(err);
      mostrarErro("Não foi possível salvar o perfil: " + (err?.message || err));
    } finally {
      if (btnSalvar) { btnSalvar.disabled = false; btnSalvar.textContent = "Salvar perfil e continuar"; }
    }
  });

  onAuthStateChanged(auth, async (user) => {
    usuario = user;
    if (emAcaoAuth) { mostrarTela("redefinir"); return; }
    if (!user) {
      pararCompartilhamento();
      pararOuvirConvites();
      pararOuvirChat();
      fecharChat();
      perfil = null;
      // Painel de diagnóstico: pré-checagem do ambiente, como o script fazia
// antes de provisionar — suporte, permissão, conexão e último envio.
async function montarDiagnostico() {
  const simNao = (v) => (v ? "sim" : "não");
  let permissaoGps = "desconhecida";
  try {
    if (navigator.permissions?.query) {
      permissaoGps = (await navigator.permissions.query({ name: "geolocation" })).state;
    }
  } catch { /* navegador sem Permissions API: fica "desconhecida" */ }
  const linhas = [
    "Family Tracker — diagnóstico",
    "Internet (navegador): " + (navigator.onLine ? "online" : "OFFLINE"),
    "Servidor (Firestore): " + (firestoreDoCache === null ? "ainda sem contato" : firestoreDoCache ? "sem contato (cache local)" : "conectado"),
    "GPS suportado: " + simNao("geolocation" in navigator) + " | permissão: " + permissaoGps,
    "Mapa (Leaflet) carregado: " + simNao(typeof L !== "undefined"),
    "Service worker suportado: " + simNao("serviceWorker" in navigator),
    "App instalado (standalone): " + simNao(window.matchMedia("(display-mode: standalone)").matches),
    ...linhasAparelhoDiagnostico(),
    "Compartilhando localização: " + simNao(compartilhando),
    "Última posição enviada: " + (ultimaPosicaoEnviadaEm ? ultimaPosicaoEnviadaEm.toLocaleTimeString("pt-BR") : "nenhuma nesta sessão"),
    "",
    "Registro recente:",
    ...(registroDiagnostico.length ? registroDiagnostico : ["(sem eventos)"]),
  ];
  return linhas.join("\n");
}
$("btn-diagnostico").addEventListener("click", async () => {
  fecharMenu();
  const card = $("card-diagnostico");
  card.classList.remove("oculto");
  $("diagnostico-texto").textContent = await montarDiagnostico();
  card.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("btn-fechar-diagnostico").addEventListener("click", () => {
  $("card-diagnostico").classList.add("oculto");
});
$("btn-copiar-diagnostico").addEventListener("click", async () => {
  const texto = await montarDiagnostico();
  $("diagnostico-texto").textContent = texto;
  try {
    await navigator.clipboard.writeText(texto);
    toast("Diagnóstico copiado.");
  } catch {
    toast("Não foi possível copiar. Selecione o texto manualmente.");
  }
});

mostrarTela("auth");
      return;
    }
    let snap;
    try {
      snap = await getDoc(doc(db, "users", user.uid));
    } catch (err) {
      console.error(err);
      mostrarErro("Não foi possível carregar seu perfil. Verifique a internet e recarregue a página.");
      return;
    }
    if (snap.exists() && snap.data().name && snap.data().familyCode) {
      perfil = snap.data();
      // Migração no login (maiúsculas + perfis antigos):
      // normaliza familyCode/familyCodes/currentRoom e deduplica.
      // Ex.: David estava como "Casimiros" e quem entrava pelo menu
      // caía em "casimiros" — mapas diferentes no Firestore
      // (case-sensitive), sem nunca se verem. Na próxima abertura,
      // todos convergem para o código normalizado.
      const salasBrutas = perfil.familyCodes?.length ? perfil.familyCodes : [perfil.familyCode];
      const salasNormalizadas = codigosNormalizados([...salasBrutas, perfil.familyCode, perfil.currentRoom]);
      const atualNormalizado = normalizarSala(perfil.currentRoom || perfil.familyCode) || salasNormalizadas[0] || "";
      if (!atualNormalizado) {
        mostrarErro("Seu perfil está sem código de mapa válido. Complete o perfil de novo.");
        perfil = snap.data();
        mostrarTela("perfil");
        return;
      }
      const codigosAntigos = [...new Set(
        [...salasBrutas, perfil.familyCode, perfil.currentRoom]
          .filter(Boolean)
          .filter((c) => normalizarSala(c) && normalizarSala(c) !== c)
      )];
      const mudouCodigo =
        JSON.stringify(salasBrutas) !== JSON.stringify(salasNormalizadas) ||
        perfil.familyCode !== atualNormalizado ||
        perfil.currentRoom !== atualNormalizado;
      // Email no perfil: é como um convite encontra a pessoa.
      // Gravado a partir da conta (Auth), nunca digitado por outra pessoa.
      const emailAtual = normalizarEmail(user.email);
      const mudouEmail = !!emailAtual && perfil.email !== emailAtual;
      if (mudouCodigo || mudouEmail) {
        try {
          await updateDoc(doc(db, "users", user.uid), {
            familyCode: atualNormalizado, familyCodes: salasNormalizadas,
            currentRoom: atualNormalizado, updatedAt: serverTimestamp(),
            ...(emailAtual ? { email: emailAtual } : {}),
          });
          if (mudouCodigo) registrarDiagnostico("MAPA", `Código do mapa normalizado para "${atualNormalizado}".`);
          if (mudouEmail) registrarDiagnostico("CONVITE", "E-mail do perfil gravado para receber convites.");
        } catch (err) {
          console.error(err);
          mostrarErro("Não foi possível atualizar seu perfil: " + (err?.message || err));
          registrarDiagnostico("ERRO", "Migração do perfil (código/e-mail) falhou: " + (err?.message || err));
        }
        perfil = { ...perfil, familyCode: atualNormalizado, familyCodes: salasNormalizadas, currentRoom: atualNormalizado, ...(emailAtual ? { email: emailAtual } : {}) };
        // Lugares antigos (ex.: familyCode "Casimiros") tentam migrar
        // depois do usuário; se as regras negarem, fica no diagnóstico.
        for (const antigo of codigosAntigos) {
          await migrarLugaresMapaAntigo(antigo, normalizarSala(antigo));
        }
      } else {
        perfil = { ...perfil, familyCode: atualNormalizado, familyCodes: salasNormalizadas, currentRoom: atualNormalizado, ...(emailAtual ? { email: emailAtual } : {}) };
      }
      // Regista os mapas legados do utilizador (casimiros, teste…):
      // a partir daí o código fica único e "Entrar" encontra a sala.
      // Falha aqui fica no diagnóstico e não bloqueia a entrada.
      for (const codigo of salasNormalizadas) {
        await garantirRegistoMapa(codigo);
      }
      compartilhando = perfil.sharing !== false;
      await entrarNoApp();
    } else {
      perfil = snap.exists() ? snap.data() : null;
      mostrarTela("perfil");
    }
  });
}

async function entrarNoApp() {
  mostrarTela("app");
  aplicarModoAparelho();
  atualizarTextoBotaoAdicionar();
  iniciarMapa();
  if (mapa) setTimeout(() => mapa.invalidateSize(), 100);
  // Item 4: se já há última posição salva, centraliza nela e tira o véu;
  // senão, mostra "Buscando sua localização…" até a primeira leitura.
  if (mapa && typeof perfil?.lat === "number" && typeof perfil?.lng === "number") {
    mapa.setView([perfil.lat, perfil.lng], 15);
    iniciarCompartilhamento.jaCentralizou = true;
    esconderCarregandoMapa();
  } else if (mapa && !somenteVisualizacao) {
    mostrarCarregandoMapa();
  } else if (mapa) {
    // Sem posição do celular ainda: mapa livre para navegar, sem véu
    // à espera de um GPS que este aparelho nunca vai pedir.
    esconderCarregandoMapa();
  }
  atualizarBotaoCompartilhar();
  preencherSalas();
  ouvirFamilia();
  ouvirConvites();
  iniciarCompartilhamento();
}

function atualizarBotaoCompartilhar() {
  const btn = document.querySelector(".btn-pausar-membro");
  if (btn) {
    btn.textContent = compartilhando ? "Pausar" : "Retomar";
    btn.classList.toggle("pausado", !compartilhando);
    btn.classList.toggle("perigo", compartilhando);
    btn.disabled = somenteVisualizacao;
    if (somenteVisualizacao) btn.title = "Pausar/retomar só no celular";
  }
  $("status-localizacao").textContent = somenteVisualizacao
    ? "Pausar/retomar só no celular."
    : compartilhando
      ? "Compartilhamento ativo."
      : "Compartilhamento pausado — sua última localização continua visível no mapa.";
}

async function alternarCompartilhamento() {
  // Painel de visualização nunca altera sharing: senão o PC marcaria
  // o celular como pausado (ou retomado) sem a pessoa perceber.
  if (somenteVisualizacao) {
    toast("Pausar/retomar só no celular — aqui é somente visualização.");
    return;
  }
  compartilhando = !compartilhando;
  atualizarBotaoCompartilhar();
  try {
    if (usuario) {
      await updateDoc(doc(db, "users", usuario.uid), { sharing: compartilhando, updatedAt: serverTimestamp() });
    }
  } catch (err) {
    console.error(err);
    compartilhando = !compartilhando; // volta ao estado anterior
    atualizarBotaoCompartilhar();
    mostrarErro("Não foi possível " + (compartilhando ? "pausar" : "retomar") + " o compartilhamento: " + (err?.message || err));
    return;
  }
  toast(compartilhando ? "Compartilhamento retomado." : "Compartilhamento pausado.");
}

$("form-lugar").addEventListener("submit", async (e) => {
  e.preventDefault();
  // Ponto escolhido no mapa tem prioridade; senão, a posição atual
  // — mas nunca a do computador: em visualização, só tocando no mapa.
  const ponto = pontoEscolhido || (somenteVisualizacao ? null : posicaoAtual);
  if (!ponto) {
    if (somenteVisualizacao) {
      entrarModoEscolherLugar();
      toast("Toque no mapa onde fica o lugar — neste aparelho não usamos a posição do computador.");
    } else {
      toast("Aguarde sua posição ser obtida para adicionar o lugar.");
    }
    return;
  }
  const nome = $("nome-lugar").value.trim();
  const raio = Math.min(RAIO_LUGAR_MAXIMO, Math.max(RAIO_LUGAR_MINIMO, Number($("raio-lugar").value) || RAIO_LUGAR_PADRAO));
  if (!nome) return;
  // Item 7: desabilita durante o envio para não criar o lugar duas vezes.
  const btnAdicionar = document.querySelector("#form-lugar button[type=\"submit\"]");
  if (btnAdicionar) { btnAdicionar.disabled = true; btnAdicionar.textContent = "Adicionando…"; }
  try {
    await addDoc(collection(db, "places"), {
      familyCode: salaAtual(), name: nome,
      lat: ponto.lat, lng: ponto.lng, radius: raio,
      ownerUid: usuario.uid, shared: $("publicar-lugar").checked,
      createdAt: serverTimestamp(),
    });
    $("nome-lugar").value = "";
    limparPontoEscolhido();
    toast(`Lugar "${nome}" adicionado.`);
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível adicionar o lugar: " + (err?.message || err));
  } finally {
    if (btnAdicionar) { btnAdicionar.disabled = false; atualizarTextoBotaoAdicionar(); }
  }
});

// Adicionar lugar tocando no mapa: entra/sai do modo de escolha.
$("btn-escolher-lugar-no-mapa").addEventListener("click", () => {
  if (modoEscolherLugar) { sairModoEscolherLugar(); return; }
  if (pontoEscolhido) { limparPontoEscolhido(); return; } // segundo toque cancela o ponto
  entrarModoEscolherLugar();
});
$("btn-limpar-ponto-escolhido").addEventListener("click", () => {
  limparPontoEscolhido();
  if (modoEscolherLugar) sairModoEscolherLugar();
});

// Editar lugar: salvar/cancelar do cartão #card-editar-lugar.
$("btn-cancelar-editar-lugar").addEventListener("click", fecharEditarLugar);
$("btn-salvar-editar-lugar").addEventListener("click", async () => {
  if (!lugarEmEdicao) return;
  const nome = $("editar-nome-lugar").value.trim();
  if (!nome) { mostrarErro("Digite um nome para o lugar."); return; }
  const raio = Math.min(RAIO_LUGAR_MAXIMO, Math.max(RAIO_LUGAR_MINIMO, Number($("editar-raio-lugar").value) || RAIO_LUGAR_PADRAO));
  const btn = $("btn-salvar-editar-lugar");
  btn.disabled = true; btn.textContent = "Salvando…";
  try {
    await updateDoc(doc(db, "places", lugarEmEdicao.id), {
      name: nome, radius: raio, shared: $("editar-publicar-lugar").checked,
    });
    toast(`Lugar "${nome}" atualizado.`);
    fecharEditarLugar();
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível salvar o lugar: " + (err?.message || err));
  } finally {
    btn.disabled = false; btn.textContent = "Salvar";
  }
});

// Item 3: botão flutuante — centralizar o mapa na minha posição.
// Item 8: re-renderiza os "há X min" a cada 60 s, sem esperar um snapshot novo.
// Registrados uma só vez no top-level: dentro do if (!user) do
// onAuthStateChanged seriam recriados a cada logout e duplicariam.
$("btn-fab-minha-posicao").addEventListener("click", () => {
  if (somenteVisualizacao) {
    // Última posição conhecida vinda do celular (snapshot ou perfil).
    const eu = usuario ? membrosCache.get(usuario.uid) : null;
    const lat = typeof eu?.lat === "number" ? eu.lat : perfil?.lat;
    const lng = typeof eu?.lng === "number" ? eu.lng : perfil?.lng;
    if (mapa && typeof lat === "number" && typeof lng === "number") {
      mapa.setView([lat, lng], 16);
    } else {
      toast("Sem posição do celular ainda. Abra o Family Tracker no celular para compartilhar.");
    }
    return;
  }
  if (posicaoAtual && mapa) {
    mapa.setView([posicaoAtual.lat, posicaoAtual.lng], 16);
  } else {
    toast("Sua posição ainda não foi obtida.");
  }
});
setInterval(() => {
  document.querySelectorAll("#lista-membros .membro").forEach((div) => {
    const m = membrosCache.get(div.dataset.uid);
    if (!m) return;
    const statusEl = div.querySelector(".status");
    if (statusEl) statusEl.textContent = statusMembro(m);
  });
  // "Quem está lá" também é recalculado aqui, sem esperar um snapshot novo.
  renderizarLugares();
}, 60000);

// Painel de diagnóstico: pré-checagem do ambiente, como o script fazia
// antes de provisionar — suporte, permissão, conexão e último envio.
async function montarDiagnostico() {
  const simNao = (v) => (v ? "sim" : "não");
  let permissaoGps = "desconhecida";
  try {
    if (navigator.permissions?.query) {
      permissaoGps = (await navigator.permissions.query({ name: "geolocation" })).state;
    }
  } catch { /* navegador sem Permissions API: fica "desconhecida" */ }
  const linhas = [
    "Family Tracker — diagnóstico",
    "Internet (navegador): " + (navigator.onLine ? "online" : "OFFLINE"),
    "Servidor (Firestore): " + (firestoreDoCache === null ? "ainda sem contato" : firestoreDoCache ? "sem contato (cache local)" : "conectado"),
    "GPS suportado: " + simNao("geolocation" in navigator) + " | permissão: " + permissaoGps,
    "Mapa (Leaflet) carregado: " + simNao(typeof L !== "undefined"),
    "Service worker suportado: " + simNao("serviceWorker" in navigator),
    "App instalado (standalone): " + simNao(window.matchMedia("(display-mode: standalone)").matches),
    ...linhasAparelhoDiagnostico(),
    "Compartilhando localização: " + simNao(compartilhando),
    "Última posição enviada: " + (ultimaPosicaoEnviadaEm ? ultimaPosicaoEnviadaEm.toLocaleTimeString("pt-BR") : "nenhuma nesta sessão"),
    "",
    "Registro recente:",
    ...(registroDiagnostico.length ? registroDiagnostico : ["(sem eventos)"]),
  ];
  return linhas.join("\n");
}
$("btn-diagnostico").addEventListener("click", async () => {
  fecharMenu();
  const card = $("card-diagnostico");
  card.classList.remove("oculto");
  $("diagnostico-texto").textContent = await montarDiagnostico();
  card.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("btn-fechar-diagnostico").addEventListener("click", () => {
  $("card-diagnostico").classList.add("oculto");
});
$("btn-copiar-diagnostico").addEventListener("click", async () => {
  const texto = await montarDiagnostico();
  $("diagnostico-texto").textContent = texto;
  try {
    await navigator.clipboard.writeText(texto);
    toast("Diagnóstico copiado.");
  } catch {
    toast("Não foi possível copiar. Selecione o texto manualmente.");
  }
});

if (acaoAuthInicial) {
  iniciarAcaoAuth();
} else {
  mostrarTela("auth");
}

// Registra o service worker para instalar o site como app (PWA).
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js")
      .then(() => registrarDiagnostico("PWA", "Service worker registrado."))
      .catch((err) => {
        console.error("SW:", err);
        registrarDiagnostico("ERRO", "Service worker não registrado: " + (err?.message || err));
      });
  });
  let avisouNovaVersao = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (avisouNovaVersao) return;
    avisouNovaVersao = true;
    registrarDiagnostico("PWA", "Nova versão do app ativa.");
    toast("Nova versão do app disponível. Feche e reabra para atualizar.");
  });
}
