import { defineConfig, loadEnv } from 'vite';

// Alleen de eigen bestanden en de eigen database mogen geladen worden.
// Zo kan ingeslopen code geen gegevens naar een andere server sturen.
function csp(supabaseUrl) {
  const api = supabaseUrl ? new URL(supabaseUrl).origin : '';
  const live = api.replace(/^http/, 'ws');
  const policy = [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
    "img-src 'self' data:", "manifest-src 'self'", "worker-src 'self'",
    `connect-src 'self' ${api} ${live}`.trim(), "base-uri 'none'", "form-action 'self'",
  ].join('; ');
  return {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig(({ mode }) => ({
  base: './', // werkt onder elke repositorynaam en op een eigen domein
  build: { assetsInlineLimit: 0 },
  plugins: [csp(loadEnv(mode, process.cwd()).VITE_SUPABASE_URL)],
}));
