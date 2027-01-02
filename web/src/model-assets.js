// This root only applies to public circuit assets, never scripts, WASM or APIs.
export function modelAssetURL(path, base = import.meta.env?.MODEL_BASE_URL, site = import.meta.env?.BASE_URL ?? "./") {
  const root = base?.trim() || `${site}assets`;
  return `${root.replace(/\/+$/, "")}/${path}`;
}

// Keep preview names independent of translated labels and catalogue order.
export function thumbnailName(glb) {
  if (typeof glb !== "string" || !/^[\w-]+\.glb$/.test(glb)) return null;
  return glb.slice(0, -4) + ".webp";
}

export function thumbnailURL(glb) {
  const name = thumbnailName(glb);
  return name ? modelAssetURL(`thumbnails/${name}`) : null;
}
