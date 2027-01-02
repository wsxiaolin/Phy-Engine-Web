import { defineConfig, loadEnv } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { optimizeComponentTextures } from "../tools/optimize-component-textures.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const build = path.resolve(root, "../build");

const MIME = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".bin": "application/octet-stream",
};

// Serve the shared artefacts under /assets (GLB + catalog) and /wasm (engine)
// straight out of ../build during dev, and copy them for a production build.
function buildArtefacts() {
  const mounts = {
    "/assets": path.join(build, "assets"),
    "/wasm": path.join(build, "wasm"),
  };
  return {
    name: "phy-build-artefacts",
    buildStart() {
      const binaries = [
        [path.join(build, 'wasm/phy_engine.wasm'), Buffer.from([0, 97, 115, 109])],
        [path.join(build, 'assets/room.glb'), Buffer.from('glTF')],
        ...fs.readdirSync(path.join(build, 'assets/components'))
          .filter(name => name.endsWith('.glb'))
          .map(name => [path.join(build, 'assets/components', name), Buffer.from('glTF')]),
      ];
      for (const [file, magic] of binaries) {
        const fd = fs.openSync(file, 'r');
        const header = Buffer.alloc(4);
        try { fs.readSync(fd, header, 0, 4, 0); } finally { fs.closeSync(fd); }
        if (!header.equals(magic)) throw new Error(`Missing binary asset: ${file}. Initialize Git LFS and run git lfs pull.`);
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || "").split("?")[0];
        for (const [prefix, dir] of Object.entries(mounts)) {
          if (url === prefix || url.startsWith(prefix + "/")) {
            const rel = decodeURIComponent(url.slice(prefix.length).replace(/^\/+/, ""));
            const file = path.join(dir, rel);
            if (file.startsWith(dir) && fs.existsSync(file) && fs.statSync(file).isFile()) {
              res.setHeader("Content-Type", MIME[path.extname(file).toLowerCase()] || "application/octet-stream");
              res.setHeader("Cache-Control", "no-cache");
              fs.createReadStream(file).pipe(res);
              return;
            }
          }
        }
        next();
      });
    },
    // Only write production output, never when a dev/generator server closes.
    writeBundle({ dir: outDir }) {
      for (const [prefix, dir] of Object.entries(mounts)) {
        fs.cpSync(dir, path.join(outDir, prefix.slice(1)), { recursive: true });
      }
      if (process.env.PHY_KEEP_EMBEDDED_TEXTURES !== "1") {
        optimizeComponentTextures(path.join(outDir, "assets"));
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: "./",
  define: {
    "import.meta.env.MODEL_BASE_URL": JSON.stringify(loadEnv(mode, root, "MODEL_BASE_URL").MODEL_BASE_URL || ""),
  },
  plugins: [buildArtefacts()],
  server: {
    host: true,
    port: 5173,
    allowedHosts: [".monkeycode-ai.online", ".prod-runtime.all-hands.dev"],
    proxy: {
      // 社区 API 不允许浏览器跨域，开发/预览时经 Vite 代理转发。
      "/community-api": {
        target: "https://physics-api-cn.turtlesim.com",
        changeOrigin: true,
        secure: false,
        rewrite: (p) => p.replace(/^\/community-api/, ""),
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
    proxy: {
      "/community-api": {
        target: "https://physics-api-cn.turtlesim.com",
        changeOrigin: true,
        secure: false,
        rewrite: (p) => p.replace(/^\/community-api/, ""),
      },
    },
  },
  build: {
    target: "esnext",
    chunkSizeWarningLimit: 4096,
    rollupOptions: {
      input: {
        main: path.join(root, "index.html"),
        embed: path.join(root, "embed.html"),
        electromagnetism: path.join(root, "electromagnet.html"),
      },
    },
  },
}));
