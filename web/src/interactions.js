// Unity switches, logical input and the student power supply have direct controls.
const BINARY_MODELS = new Set(["Simple Switch", "Air Switch", "Logic Input", "Student Source"]);
export const isDoubleThrow = (modelId) => modelId === "SPDT Switch" || modelId === "DPDT Switch";
export const isMomentary = (modelId) => modelId === "Push Switch";

const binaryState = (value) => Number(value) === 1 ? 1 : 0;
const doubleThrowState = (value) => Math.max(0, Math.min(2, Math.floor(Number(value) || 0)));
const pushDefault = (element) => binaryState(element.properties["默认开关"] ?? element.properties["开关"] ?? 0);

export function switchState(element) {
  if (isMomentary(element.modelId)) {
    const resting = pushDefault(element);
    return element.switchPushed ? 1 - resting : resting;
  }
  const props = element.properties;
  if (isDoubleThrow(element.modelId)) return doubleThrowState(props.开关);
  if (element.modelId === "Student Source" && props.开关 == null) {
    // Older Web saves used an always-on DC source. Reading them must not add a switch.
    return props.电压 != null && props.直流电压 == null && props.交流电压 == null ? 1 : 0;
  }
  return binaryState(props.开关 ?? 0);
}

export function interactionActions(element) {
  if (BINARY_MODELS.has(element.modelId)) {
    return [{ action: "toggle", label: element.modelId === "Logic Input" ? "切换高低电平" : "切换开关", active: switchState(element) === 1 }];
  }
  if (isDoubleThrow(element.modelId)) {
    return [
      { action: "left", label: "左侧开关", active: switchState(element) === 1 },
      { action: "right", label: "右侧开关", active: switchState(element) === 2 },
    ];
  }
  if (isMomentary(element.modelId)) {
    return [{ action: "hold", label: "按住按钮", active: !!element.switchPushed }];
  }
  return [];
}

export function applyInteraction(element, action) {
  if (!element || (element.locked && action !== "release")) return false;
  if (BINARY_MODELS.has(element.modelId) && ["toggle", "tap"].includes(action)) {
    element.properties["开关"] = switchState(element) === 0 ? 1 : 0;
    return true;
  }
  if (isDoubleThrow(element.modelId) && (action === "left" || action === "right")) {
    const contact = action === "left" ? 1 : 2;
    element.properties["开关"] = switchState(element) === contact ? 0 : contact;
    return true;
  }
  if (isMomentary(element.modelId) && (action === "press" || action === "release")) {
    const pushed = action === "press";
    if (!!element.switchPushed === pushed) return false;
    // Unity keeps SwitchPushed outside the saved property dictionary.
    element.switchPushed = pushed;
    return true;
  }
  return false;
}

export function poleAngle(element) {
  const state = switchState(element);
  if (element.modelId === "Simple Switch") return state === 0 ? Math.PI / 4 : 0;
  if (element.modelId === "SPDT Switch") return [Math.PI / 4, 0, -Math.PI][state];
  if (element.modelId === "DPDT Switch") return [Math.PI / 4, -Math.PI, 0][state];
  return null;
}

// A held button is runtime state. Saves always restore its default position;
// only the simulation payload includes the current press.
export function interactionProperties(element, includeTransient = false) {
  if (!isMomentary(element.modelId)) return element.properties;
  const resting = pushDefault(element);
  return {
    ...element.properties,
    "默认开关": resting,
    "开关": includeTransient ? switchState(element) : resting,
  };
}

export function setPosePairVisibility(group, activeName, inactiveName, active) {
  if (!group) return false;
  const nodes = [activeName, inactiveName].map((name) => group.getObjectByName(name));
  const hasMesh = (node) => {
    if (!node) return false;
    let found = !!node.isMesh;
    node.traverse?.((child) => { if (child.isMesh) found = true; });
    return found;
  };
  if (!nodes.every(hasMesh)) return false;
  nodes[0].visible = !!active;
  nodes[1].visible = !active;
  return true;
}

export function pointerReleaseAction(gesture) {
  if (!gesture) return null;
  return gesture.moved ? "drag" : "tap";
}

export const movedPastTap = (start, event) => Math.hypot(event.clientX - start.px, event.clientY - start.py) > 3;

export function isPushButtonHit(object, group) {
  for (let node = object; node && node !== group; node = node.parent) {
    if (/^(Trigger|按钮-开|按钮-闭)$/.test(node.name || "")) return true;
  }
  return false;
}
