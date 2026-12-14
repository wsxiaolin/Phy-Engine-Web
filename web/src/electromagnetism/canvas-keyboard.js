const ARROWS = Object.freeze({
  ArrowLeft: [-0.025, 0],
  ArrowRight: [0.025, 0],
  ArrowUp: [0, 0.025],
  ArrowDown: [0, -0.025],
});

/** Translate focused-canvas keyboard events to testable scene actions. */
export function canvasKeyAction({ key, shiftKey = false, activeTool = "select", hasSelection = false }) {
  if (key === "Escape" && activeTool !== "select") return { type: "cancel-placement" };
  if ((key === "Delete" || key === "Backspace") && hasSelection) return { type: "delete-object" };
  if ((key === "Enter" || key === " " || key === "Spacebar") && activeTool !== "select") {
    return { type: "place-object", objectType: activeTool };
  }
  // Keep Space handled after placement resets the tool, including held-key repeats.
  if (key === " " || key === "Spacebar") return { type: "prevent-scroll" };
  const delta = ARROWS[key];
  if (!delta) return null;
  if (shiftKey || !hasSelection) return { type: "move-probe", delta };
  return { type: "move-object", delta };
}
