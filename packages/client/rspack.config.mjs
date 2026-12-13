import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { HtmlRspackPlugin, rspack } from "@rspack/core";

const dir = dirname(fileURLToPath(import.meta.url));
const extensionsDir = join(dir, "../extensions/src");
const edgeDevPort = process.env.EDGE_DEV_PORT || "8787";
const isDev = process.env.NODE_ENV !== "production";

export default {
  entry: { main: "./src/main.tsx" },
  output: {
    filename: isDev ? "[name].js" : "[name].[contenthash:8].js",
    chunkFilename: isDev ? "[name].js" : "[name].[contenthash:8].js",
    publicPath: isDev ? "/" : "/_assets/",
    clean: !isDev,
  },
  target: "web",
  mode: isDev ? "development" : "production",
  // Full source maps cost 30-50% of a dev compile for debugger fidelity that a local loop rarely needs.
  // Dev wants cheap maps; production must not publish them — "source-map" shipped the full source tree
  // to every visitor. If error reporting needs maps, use "hidden-source-map" and upload them.
  devtool: isDev ? "eval-cheap-module-source-map" : false,
  devServer: {
    port: 5173,
    hot: true,
    historyApiFallback: true,
    static: { directory: join(dir, "public") },
    // Edge worker (wrangler dev, default :8787) — must match workers/wrangler.toml [dev].port
    // Preserve browser Host (yogastore.localhost) so edge can resolve org on slug-less /api routes.
    proxy: [
      {
        context: ["/api"],
        // 127.0.0.1, not "localhost": workerd binds IPv4 only on Windows, while Node resolves
        // "localhost" to ::1 first — the proxy then answers 502 for every /api call while curl works.
        //
        // Known limitation (measured 2026-11-27): if the edge worker (:8787) is NOT running, the first
        // /api request from the page (the storefront opens /api/flags/stream on load) makes the dev
        // server exit — the proxy's connection error is fatal here, not a 502. `--only client` is
        // therefore a compile check, not a usable UI; run `pnpm dev:stack` (api + edge + client) or
        // `--only api,edge` for a working page. An `on: { error }` handler was tried and did NOT stop
        // the exit, so this is left at the default until the dev-server's proxy hook is identified.
        target: `http://127.0.0.1:${edgeDevPort}`,
        changeOrigin: false,
        ws: true,
      },
    ],
  },
  module: {
    rules: [
      {
        test: /\.css$/,
        type: "css",
        use: [
          {
            loader: "postcss-loader",
            options: {
              postcssOptions: {
                config: join(dir, "postcss.config.mjs"),
              },
            },
          },
        ],
        parser: {
          css: {
            // Inject Tailwind at runtime — default `link` export was not added to HTML.
            exportType: "style",
          },
        },
      },
      {
        test: /\.tsx?$/,
        include: [
          join(dir, "src"),
          extensionsDir,
          join(dir, "../auth/src"),
          join(dir, "../contracts/src"),
          join(dir, "../shared/src"),
          join(dir, "../documents/src"),
          join(dir, "../catalog/src"),
          join(dir, "../collab/src"),
          join(dir, "../http/src"),
          join(dir, "../layout-defaults/src"),
          // `@noname/auth` re-exports the edge assertion, which imports `@noname/signing`.
          // Without this the signing sources are parsed as plain JavaScript and the build fails.
          join(dir, "../signing/src"),
        ],
        use: {
          loader: "builtin:swc-loader",
          options: {
            jsc: {
              parser: { syntax: "typescript", tsx: true },
              transform: {
                react: {
                  runtime: "automatic",
                  development: isDev,
                  refresh: false,
                },
              },
            },
          },
        },
        type: "javascript/auto",
      },
    ],
  },
  resolve: {
    extensions: [".tsx", ".ts", ".jsx", ".js"],
    alias: {
      "@": join(dir, "src"),
      "@/": join(dir, "src/"),
      "@noname/browser-sdk": join(dir, "../browser-sdk/dist/index.js"),
      "@noname/contracts": join(dir, "../contracts/src/index.ts"),
      "@noname/extensions": join(dir, "../extensions/src/index.ts"),
      "@noname/extensions/commerce/catalog-schemas": join(
        dir,
        "../extensions/src/commerce/catalog-schemas.ts",
      ),
      "@noname/extensions/shared": join(dir, "../extensions/src/shared/index.ts"),
    },
  },
  plugins: [
    new HtmlRspackPlugin({
      template: "./index.html",
    }),
    // Deployment configuration, not a runtime guess: the Jaeger UI base URL is baked in when the bundle is built
    // (deploy/client build arg), and an empty value is valid — the trace links simply do not render. Never a
    // localhost default: that is how an admin got "open in Jaeger" pointing at the developer's machine.
    new rspack.DefinePlugin({
      __JAEGER_UI_URL__: JSON.stringify(process.env.JAEGER_UI_URL ?? ""),
    }),
  ],
  experiments: {
    outputModule: true,
  },
  optimization: {
    splitChunks: {
      chunks: "all",
      cacheGroups: {
        // The admin surface changes independently of the storefront; its own chunk keeps storefront
        // visitors from re-downloading admin code on every release.
        admin: {
          test: /[\\/]src[\\/]admin[\\/]/,
          name: "admin",
          chunks: "all",
        },
        editor: {
          test: /[\\/]src[\\/]editor[\\/]/,
          name: "editor",
          chunks: "async",
        },
        // Rich-text + realtime libs are editor-only: keep them out of the
        // initial vendor chunk even if a static import leaks in later.
        editorVendor: {
          test: /[\\/]node_modules[\\/](@tiptap|@automerge|yjs|y-|prosemirror|lib0|rrweb)/,
          name: "editor-vendor",
          chunks: "async",
          priority: 20,
        },
        vendor: {
          test: /[\\/]node_modules[\\/]/,
          name: "vendor",
          // "initial" only: async editor deps must not bloat the storefront.
          chunks: "initial",
        },
      },
    },
  },
};
