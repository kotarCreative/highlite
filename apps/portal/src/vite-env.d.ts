/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Convex API deployment URL used by the browser client. Public metadata. */
  readonly VITE_CONVEX_URL: string;
  /** Convex HTTP site URL used by the auth proxy and SSR token lookup. Public metadata. */
  readonly VITE_CONVEX_SITE_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
