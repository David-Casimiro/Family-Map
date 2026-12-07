// Family Tracker — configuração do Firebase
// ---------------------------------------------------------------
// COMO CONFIGURAR (sem expor credenciais reais aqui):
// 1. Crie um projeto em https://console.firebase.google.com
// 2. Adicione um app Web e copie as credenciais dele.
// 3. Substitua CADA valor "COLE_..." abaixo pelo valor real.
// 4. No Firebase Console, ative:
//    - Authentication > Sign-in method > E-mail/senha
//    - Firestore Database (modo de produção) + regras de firestore.rules
//    - Storage + regras de storage.rules
//
// ATENÇÃO: estes valores são apenas identificadores do projeto web
// (não são senhas). Mesmo assim, restrinja a chave no Google Cloud
// Console > APIs e serviços > Credenciais (referenciadores HTTP do
// seu domínio/GitHub Pages) e nunca commite credenciais de servidor.

export const firebaseConfig = {
  apiKey: "COLE_SUA_API_KEY_AQUI",
  authDomain: "SEU_PROJETO.firebaseapp.com",
  projectId: "SEU_PROJETO",
  storageBucket: "SEU_PROJETO.appspot.com",
  messagingSenderId: "COLE_SEU_SENDER_ID_AQUI",
  appId: "COLE_SEU_APP_ID_AQUI",
};

// Retorna true quando todos os placeholders foram substituídos.
export function isFirebaseConfigured() {
  return Object.values(firebaseConfig).every(
    (v) => typeof v === "string" && v.length > 0 && !v.startsWith("COLE_") && !v.startsWith("SEU_PROJETO")
  );
}
