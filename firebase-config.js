// Family Tracker — configuração do Firebase
// ---------------------------------------------------------------
// Projeto: family-map-483f4 (FamilyMap Web)
// ATENÇÃO: estes valores são apenas identificadores do projeto web
// (não são senhas). Mesmo assim, restrinja a chave no Google Cloud
// Console > APIs e serviços > Credenciais (referenciadores HTTP do
// seu domínio/GitHub Pages) e nunca commite credenciais de servidor.

export const firebaseConfig = {
  apiKey: "AIzaSyBVTDHCLTktzEu2lg9RiJD3tqAcy36hn5o",
  authDomain: "family-map-483f4.firebaseapp.com",
  projectId: "family-map-483f4",
  storageBucket: "family-map-483f4.firebasestorage.app",
  messagingSenderId: "40801117052",
  appId: "1:40801117052:web:6ed07a129ddea2dc9f7af9",
};

// Retorna true quando todos os placeholders foram substituídos.
export function isFirebaseConfigured() {
  return Object.values(firebaseConfig).every(
    (v) => typeof v === "string" && v.length > 0 && !v.startsWith("COLE_") && !v.startsWith("SEU_PROJETO")
  );
}
