import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Adresse du serveur Sonora utilisée par l'application mobile.
 *
 * Par défaut : le serveur local. Pour un vrai téléphone, indique l'adresse de
 * ton serveur au moment du build :
 *
 *   SONORA_URL=https://sonora.ton-tailnet.ts.net/ npm run sync
 *
 * ou crée un fichier `apps/mobile/.env.local` (ignoré par git) contenant
 * `SONORA_URL=...`. Sur un émulateur Android, utilise `http://10.0.2.2:8080/`.
 */
const serverUrl = (process.env.SONORA_URL || "http://127.0.0.1:8080/").trim();
const cleartext = serverUrl.startsWith("http://");

let host = "127.0.0.1";
try {
  host = new URL(serverUrl).hostname;
} catch {
  /* adresse invalide : Capacitor affichera l'erreur au lancement */
}

const config: CapacitorConfig = {
  appId: "net.sonora.app",
  appName: "Sonora",
  webDir: "www",
  server: {
    url: serverUrl,
    cleartext,
    androidScheme: "https",
    allowNavigation: [host],
  },
  android: {
    backgroundColor: "#07060d",
    allowMixedContent: false,
  },
  ios: {
    backgroundColor: "#07060d",
    contentInset: "automatic",
    limitsNavigationsToAppBoundDomains: false,
  },
};

export default config;
