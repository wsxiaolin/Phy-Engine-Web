// Resolve a saved terminal name to the authored Three.js mesh.
// Exported GLB names may use underscores where Unity names contain spaces.
export function terminalSocket(root, pin) {
  const name = pin?.name;
  if (!root || typeof name !== "string" || !name.trim() || typeof root.getObjectByName !== "function") return null;
  const underscored = name.replaceAll(" ", "_");
  const candidates = underscored === name ? [name] : [underscored, name];
  for (const candidate of candidates) {
    const object = root.getObjectByName(candidate);
    if (object?.isMesh) return object;
  }
  return null;
}
