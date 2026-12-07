// Family Tracker — app principal (ES Modules + Firebase 10 + Leaflet)
// Fluxo: login -> perfil (nome, código da família, consentimento)
//        -> mapa em tempo real com os membros da mesma família.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc,
  collection, query, where, onSnapshot, addDoc, serverTimestamp, arrayUnion,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
// Foto de perfil: salva como imagem pequena (base64) no Firestore,
// no campo photoURL do usuário — sem usar o Storage (que exige Blaze pago).
// O GitHub não pode receber upload direto do navegador: precisaria expor
// um token no código público, e qualquer visitante poderia escrever no repo.
import { firebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const banner = $("banner-erro");
const toastEl = $("toast");

function mostrarErro(msg) {
  banner.textContent = msg;
  banner.classList.add("ativo");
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
let estadoLugares = {}; // "uid|placeId" -> dentro (true/false)
try { estadoLugares = JSON.parse(localStorage.getItem("ft-estado-lugares") || "{}"); } catch { estadoLugares = {}; }

const CORES = ["#2563eb", "#16a34a", "#dc2626", "#d97706", "#7c3aed", "#0891b2", "#db2777"];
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
  $("tela-auth").classList.toggle("oculto", nome !== "auth");
  $("tela-perfil").classList.toggle("oculto", nome !== "perfil");
  $("tela-app").classList.toggle("oculto", nome !== "app");
  $("perfil-cabecalho").classList.toggle("oculto", nome !== "app");
  $("btn-menu").classList.toggle("oculto", nome !== "app");
  if (nome !== "app") fecharMenu();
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

// Item 2: painel inferior (bottom sheet) genérico — substitui prompt()/confirm().
// Uso: abrirSheet({ titulo, texto, rotulo, valor, placeholder, textoConfirmar, aoConfirmar })
let sheetAoConfirmar = null;
function abrirSheet({ titulo, texto = "", rotulo = "", valor = "", placeholder = "", textoConfirmar = "Confirmar", aoConfirmar }) {
  $("sheet-titulo").textContent = titulo;
  $("sheet-texto").textContent = texto;
  $("sheet-texto").classList.toggle("oculto", !texto);
  const rot = $("sheet-rotulo");
  const entrada = $("sheet-entrada");
  rot.textContent = rotulo;
  rot.classList.toggle("oculto", !rotulo);
  entrada.classList.toggle("oculto", !rotulo);
  entrada.value = valor;
  entrada.placeholder = placeholder || "";
  $("sheet-confirmar").textContent = textoConfirmar;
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
}
function marcadorDe(membro, pausado) {
  // Pausado/offline: marcador cinza e translúcido, na última posição salva.
  const cor = pausado ? "#94a3b8" : corDe(membro.name);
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
  }, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  watchId = navigator.geolocation.watchPosition(
    async (pos) => {
      posicaoAtual = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      limparErro();
      if (compartilhando && usuario) {
        try {
          await updateDoc(doc(db, "users", usuario.uid), {
            lat: posicaoAtual.lat, lng: posicaoAtual.lng, updatedAt: serverTimestamp(),
          });
        } catch (e) { console.error(e); }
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
function salaAtual() {
  return perfil?.currentRoom || perfil?.familyCode || "";
}
function normalizarSala(nome) {
  return String(nome || "").trim().toLowerCase().replace(/\s+/g, "-");
}
function preencherSalas() {
  const lista = $("lista-mapas");
  const salas = (perfil?.familyCodes && perfil.familyCodes.length ? perfil.familyCodes : [perfil?.familyCode]).filter(Boolean);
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
async function adicionarSala(nova) {
  nova = normalizarSala(nova);
  if (!nova) return;
  try {
    await updateDoc(doc(db, "users", usuario.uid), {
      familyCodes: arrayUnion(nova), currentRoom: nova, familyCode: nova, updatedAt: serverTimestamp(),
    });
    perfil = {
      ...perfil,
      familyCodes: [...new Set([...(perfil.familyCodes || []), nova])],
      currentRoom: nova, familyCode: nova,
    };
    preencherSalas();
    ouvirFamilia();
    toast(`Mapa "${nova}" aberto.`);
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível entrar no mapa: " + (err?.message || err));
  }
}

// Sair de um mapa: remove o mapa só da lista do usuário atual.
// O mapa continua existindo para os outros membros; lugares e outros
// usuários não são apagados. Não confundir com excluir o mapa para todos.
async function sairDoMapa(nome) {
  nome = normalizarSala(nome);
  if (!nome) return;
  const salas = (perfil?.familyCodes && perfil.familyCodes.length ? perfil.familyCodes : [perfil?.familyCode]).filter(Boolean);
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

// --- Listeners da família ---
let pararMembros = null, pararLugares = null;
function ouvirFamilia() {
  if (pararMembros) pararMembros();
  if (pararLugares) pararLugares();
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
  pararMembros = onSnapshot(qMembros, (snap) => {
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
        </div>`;
      // Clicar (ou Enter/Espaço) no membro leva o mapa até a localização dele.
      if (typeof m.lat === "number" && typeof m.lng === "number") {
        div.style.cursor = "pointer";
        div.title = "Ver no mapa";
        const centralizarEmMembro = () => {
          if (mapa) {
            mapa.setView([m.lat, m.lng], 16);
            const mk = marcadores.get(m.uid);
            if (mk) mk.openPopup();
          }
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
        btnPausar.addEventListener("click", async (e) => {
          e.stopPropagation();
          await alternarCompartilhamento();
        });
        div.appendChild(btnPausar);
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
      if (!circulosLugares.has(p.id) && mapa) {
        circulosLugares.set(p.id, L.circle([p.lat, p.lng], {
          radius: p.radius || 150,
          color: ehPublicado ? "#2563eb" : "#7c3aed", fillOpacity: 0.12,
        }).bindPopup(`<strong>${p.name}</strong>${ehPublicado ? "" : "<br>Só para mim"}`).addTo(mapa));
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
}

// Renderiza as duas abas de lugares frequentes: Publicados e Meus lugares.
function renderizarLugares() {
  const pub = $("lista-lugares-publicados");
  const meus = $("lista-lugares-meus");
  pub.innerHTML = "";
  meus.innerHTML = "";
  const publicados = lugaresAtuais.filter((p) => p.shared !== false);
  const privados = lugaresAtuais.filter((p) => p.shared === false && p.ownerUid === usuario.uid);
  const montar = (lista, itens, vazio) => {
    if (!itens.length) { lista.innerHTML = `<p class="pequeno">${vazio}</p>`; return; }
    itens.forEach((p) => {
      const div = document.createElement("div");
      div.className = "lugar";
      div.innerHTML = `<div class="info"><div class="nome">${p.name}</div><div class="status">Raio de ${p.radius || 150} m${p.shared === false ? " · Só para mim" : ""}</div></div>`;
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "secundario"; btn.textContent = "Excluir";
      btn.onclick = () => {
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
      };
      div.appendChild(btn);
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
function checarLugares(membro) {
  if (typeof membro.lat !== "number") return;
  for (const [id, circulo] of circulosLugares) {
    const centro = circulo.getLatLng();
    const dentro = distanciaM(membro.lat, membro.lng, centro.lat, centro.lng) <= circulo.getRadius();
    const chave = `${membro.uid}|${id}`;
    const antes = estadoLugares[chave];
    if (antes !== undefined && antes !== dentro) {
      const nomeLugar = circulo.getPopup()?.getContent()?.replace(/<[^>]+>/g, "") || "um lugar";
      toast(`${membro.name} ${dentro ? "chegou em" : "saiu de"} ${nomeLugar}.`);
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

// --- Autenticação / perfil ---
if (auth) {
  $("form-auth").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("erro-auth").textContent = "";
    try {
      await signInWithEmailAndPassword(auth, $("email").value.trim(), $("senha").value);
    } catch (err) {
      $("erro-auth").textContent = "Não foi possível entrar. Verifique e-mail e senha.";
      console.error(err);
    }
  });
  $("btn-cadastrar").addEventListener("click", async () => {
    $("erro-auth").textContent = "";
    try {
      await createUserWithEmailAndPassword(auth, $("email").value.trim(), $("senha").value);
      toast("Conta criada! Complete seu perfil.");
    } catch (err) {
      $("erro-auth").textContent = "Não foi possível criar a conta (e-mail já usado ou senha fraca).";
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
      await sendPasswordResetEmail(auth, email);
      toast("E-mail de redefinição enviado! Verifique sua caixa de entrada.");
    } catch (err) {
      $("erro-auth").textContent = "Não foi possível enviar o e-mail de redefinição. Verifique o e-mail digitado.";
      console.error(err);
    }
  });
  $("btn-sair").addEventListener("click", async () => {
    fecharMenu();
    pararCompartilhamento();
    await signOut(auth);
  });

  // Menu lateral (drawer): hambúrguer, overlay, mapas e editar perfil.
  $("btn-menu").addEventListener("click", alternarMenu);
  $("overlay-menu").addEventListener("click", fecharMenu);
  $("btn-novo-mapa").addEventListener("click", () => {
    fecharMenu();
    abrirSheet({
      titulo: "Novo mapa",
      texto: "Escolha um nome para o novo mapa. Quem tiver o código entra nele.",
      rotulo: "Nome do mapa",
      placeholder: "Ex.: familia-silva",
      textoConfirmar: "Criar mapa",
      aoConfirmar: async (valor) => {
        if (!normalizarSala(valor)) { toast("Digite um nome para o mapa."); return; }
        await adicionarSala(valor);
      },
    });
  });
  $("btn-entrar-mapa").addEventListener("click", () => {
    fecharMenu();
    abrirSheet({
      titulo: "Entrar num mapa",
      texto: "Digite o código do mapa para entrar nele.",
      rotulo: "Código do mapa",
      placeholder: "Ex.: familia-silva",
      textoConfirmar: "Entrar no mapa",
      aoConfirmar: async (valor) => {
        if (!normalizarSala(valor)) { toast("Digite o código do mapa."); return; }
        await adicionarSala(valor);
      },
    });
  });
  // Bottom sheet: overlay e botões.
  $("overlay-sheet").addEventListener("click", fecharSheet);
  $("sheet-cancelar").addEventListener("click", fecharSheet);
  $("sheet-confirmar").addEventListener("click", () => {
    const valor = $("sheet-entrada").value.trim();
    const cb = sheetAoConfirmar;
    fecharSheet();
    if (cb) cb(valor);
  });
  $("sheet-entrada").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("sheet-confirmar").click(); }
  });
  // Item 10: Esc fecha o sheet primeiro; senão, fecha o menu lateral.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("sheet").classList.contains("oculto")) { fecharSheet(); return; }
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
      await updateDoc(doc(db, "users", usuario.uid), { name: nome, photoURL, updatedAt: serverTimestamp() });
      perfil = { ...perfil, name: nome, photoURL };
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
    const codigo = $("codigo-familia").value.trim();
    const consentiu = $("consentimento").checked;
    if (!nome || !codigo || !consentiu) return;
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
    const salasExistentes = perfil?.familyCodes?.length ? perfil.familyCodes : [codigo];
    const salas = salasExistentes.includes(codigo) ? salasExistentes : [...salasExistentes, codigo];
    try {
      await setDoc(doc(db, "users", usuario.uid), {
        name: nome, familyCode: codigo, familyCodes: salas, currentRoom: codigo, photoURL,
        sharing: true, consentAt: serverTimestamp(), updatedAt: serverTimestamp(),
      }, { merge: true });
      compartilhando = true;
      perfil = { ...(perfil || {}), name: nome, familyCode: codigo, familyCodes: salas, currentRoom: codigo, photoURL, sharing: true };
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
    if (!user) {
      pararCompartilhamento();
      perfil = null;
      mostrarTela("auth");
      return;
    }
    const snap = await getDoc(doc(db, "users", user.uid));
    if (snap.exists() && snap.data().name && snap.data().familyCode) {
      perfil = snap.data();
      // Migração: perfis antigos só têm familyCode; cria familyCodes/currentRoom.
      if (!perfil.familyCodes || !perfil.familyCodes.length) {
        const salas = [perfil.familyCode];
        try {
          await updateDoc(doc(db, "users", user.uid), { familyCodes: salas, currentRoom: perfil.familyCode });
        } catch (e) { console.error(e); }
        perfil = { ...perfil, familyCodes: salas, currentRoom: perfil.familyCode };
      }
      if (!perfil.currentRoom) perfil = { ...perfil, currentRoom: perfil.familyCode };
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
  iniciarMapa();
  if (mapa) setTimeout(() => mapa.invalidateSize(), 100);
  // Item 4: se já há última posição salva, centraliza nela e tira o véu;
  // senão, mostra "Buscando sua localização…" até a primeira leitura.
  if (mapa && typeof perfil?.lat === "number" && typeof perfil?.lng === "number") {
    mapa.setView([perfil.lat, perfil.lng], 15);
    iniciarCompartilhamento.jaCentralizou = true;
    esconderCarregandoMapa();
  } else if (mapa) {
    mostrarCarregandoMapa();
  }
  atualizarBotaoCompartilhar();
  preencherSalas();
  ouvirFamilia();
  iniciarCompartilhamento();
}

function atualizarBotaoCompartilhar() {
  const btn = document.querySelector(".btn-pausar-membro");
  if (btn) {
    btn.textContent = compartilhando ? "Pausar" : "Retomar";
    btn.classList.toggle("pausado", !compartilhando);
    btn.classList.toggle("perigo", compartilhando);
  }
  $("status-localizacao").textContent = compartilhando
    ? "Compartilhamento ativo."
    : "Compartilhamento pausado — sua última localização continua visível no mapa.";
}

async function alternarCompartilhamento() {
  compartilhando = !compartilhando;
  atualizarBotaoCompartilhar();
  if (usuario) {
    await updateDoc(doc(db, "users", usuario.uid), { sharing: compartilhando, updatedAt: serverTimestamp() });
  }
  toast(compartilhando ? "Compartilhamento retomado." : "Compartilhamento pausado.");
}

$("form-lugar").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!posicaoAtual) { toast("Aguarde sua posição ser obtida para adicionar o lugar."); return; }
  const nome = $("nome-lugar").value.trim();
  const raio = Math.min(2000, Math.max(50, Number($("raio-lugar").value) || 150));
  if (!nome) return;
  // Item 7: desabilita durante o envio para não criar o lugar duas vezes.
  const btnAdicionar = document.querySelector("#form-lugar button[type=\"submit\"]");
  if (btnAdicionar) { btnAdicionar.disabled = true; btnAdicionar.textContent = "Adicionando…"; }
  try {
    await addDoc(collection(db, "places"), {
      familyCode: salaAtual(), name: nome,
      lat: posicaoAtual.lat, lng: posicaoAtual.lng, radius: raio,
      ownerUid: usuario.uid, shared: $("publicar-lugar").checked,
      createdAt: serverTimestamp(),
    });
    $("nome-lugar").value = "";
    toast(`Lugar "${nome}" adicionado.`);
  } catch (err) {
    console.error(err);
    mostrarErro("Não foi possível adicionar o lugar: " + (err?.message || err));
  } finally {
    if (btnAdicionar) { btnAdicionar.disabled = false; btnAdicionar.textContent = "Adicionar na minha posição atual"; }
  }
});

// Item 3: botão flutuante — centralizar o mapa na minha posição.
// Item 8: re-renderiza os "há X min" a cada 60 s, sem esperar um snapshot novo.
// Registrados uma só vez no top-level: dentro do if (!user) do
// onAuthStateChanged seriam recriados a cada logout e duplicariam.
$("btn-fab-minha-posicao").addEventListener("click", () => {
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
}, 60000);

mostrarTela("auth");

// Registra o service worker para instalar o site como app (PWA).
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((err) => console.error("SW:", err));
  });
}
