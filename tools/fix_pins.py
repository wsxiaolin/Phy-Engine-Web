#!/usr/bin/env python3
"""Regenerate catalog pin positions without rebuilding meshes.

Use the same endpoint calculation as extract_components.py: the serialized
WirePosition transform, or BoxCollider.center transformed through the pin's
full S/R/T chain when WirePosition is null. Coordinates are mirrored on X.
For a real CircuitComponent, the serialized prefab root Transform is excluded
from the local pin coordinate; synthetic fixtures without a root MonoBehaviour
keep the legacy full chain.

Example (Unity checkout is read-only; only the selected catalog entries change):
  python3 tools/fix_pins.py --unity-root /path/to/Physics-Lab-main \
    --model 'Slide Rheostat' --model 'Student Source'
"""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
CAT = os.path.join(ROOT, 'build', 'assets', 'catalog.json')

sys.path.insert(0, HERE)
from unity_yaml import UNITY_ROOT, parse_prefab, safe_name  # noqa: E402


def qrot(q, v):
    x, y, z = v
    qx, qy, qz, qw = q
    t = [qw*x + qy*z - qz*y, qw*y + qz*x - qx*z, qw*z + qx*y - qy*x]
    return [x + 2*(qy*t[2]-qz*t[1]), y + 2*(qz*t[0]-qx*t[2]), z + 2*(qx*t[1]-qy*t[0])]


def transform_point(transforms, tr, point=(0, 0, 0), root_transform=None):
    """Apply a local point through its complete ancestor S/R/T chain.

    Stop before the actual component root so its prefab pose is not part of
    the component-local pin coordinate. With no root supplied, retain the
    full legacy chain used by synthetic fixtures.
    """
    v = list(point)
    while tr is not root_transform:
        s = tr.get('m_LocalScale', {})
        v = [v[i] * s.get('xyz'[i], 1) for i in range(3)]
        q = tr.get('m_LocalRotation', {})
        v = qrot([q.get('x', 0), q.get('y', 0), q.get('z', 0), q.get('w', 1)], v)
        p = tr.get('m_LocalPosition', {})
        v = [v[i] + p.get('xyz'[i], 0) for i in range(3)]
        father = tr.get('m_Father', {}).get('fileID')
        if not father:
            return v
        tr = transforms[father]
    return v


def component_root_transform(pf, pin):
    """Return the real CircuitComponent root transform, if the prefab identifies it."""
    monobehaviours = pf.get('monobehaviours', {})
    pin_id = next((fid for fid, candidate in monobehaviours.items() if candidate is pin), None)
    if pin_id is None:
        pin_go = pin.get('m_GameObject')
        pin_id = next((fid for fid, candidate in monobehaviours.items()
                       if candidate.get('m_GameObject') == pin_go), None)
    if pin_id is None:
        return None
    for component in monobehaviours.values():
        root_ref = component.get('m_GameObject')
        refs = component.get('Pins') or []
        if not isinstance(root_ref, dict) or not component.get('ModelID'):
            continue
        if not any(isinstance(ref, dict) and ref.get('fileID') == pin_id for ref in refs):
            continue
        root_go = root_ref.get('fileID')
        return next((tr for tr in pf['transforms'].values()
                     if tr.get('m_GameObject', {}).get('fileID') == root_go), None)
    return None


def pin_position(pf, pin, mirror=True):
    """Match CircuitComponent.OnPoolCreating, not the pin mesh's origin."""
    transforms = pf['transforms']
    root_transform = component_root_transform(pf, pin)
    wire_id = (pin.get('WirePosition') or {}).get('fileID')
    if wire_id:
        position = transform_point(transforms, transforms[wire_id], root_transform=root_transform)
    else:
        go_id = pin['m_GameObject']['fileID']
        tr = next(t for t in transforms.values()
                  if t.get('m_GameObject', {}).get('fileID') == go_id)
        collider = next(data for cid, _, data in pf['go_comps'].get(go_id, [])
                        if cid == 65)
        center = collider.get('m_Center', {})
        position = transform_point(transforms, tr, [center.get(a, 0) for a in 'xyz'],
                                   root_transform=root_transform)
    if mirror:
        position[0] = -position[0]
    return [round(v, 6) for v in position]


def find_prefab(model_id, unity_root=UNITY_ROOT):
    # ModelID 与文件名的已知差异（Unity 资产命名不统一）
    alias = {
        'And Gate': 'And-Gate', 'Or Gate': 'Or-Gate', 'No Gate': 'No-Gate',
        'Yes Gate': 'Yes-Gate', 'Xor Gate': 'Xor-Gate', 'Xnor Gate': 'Xnor-Gate',
        'Nand Gate': 'Nand-Gate', 'Nor Gate': 'Nor-Gate', 'Imp Gate': 'Imp-Gate',
        'Nimp Gate': 'Nimp-Gate', 'Relay Component': 'Relay Element',
        'Simple Ammeter': 'Ammeter', 'Simple Voltmeter': 'Voltmeter',
        'Photodiode': 'Photo Diode', 'Photoresistor': 'Photo Resistor',
        'Rectifier': 'Recticifier',  # Unity 资产拼写错误，照抄
    }
    target = alias.get(model_id, model_id) + '.prefab'
    for root, dirs, files in os.walk(os.path.join(unity_root, 'Assets/Resources/Experiments')):
        if target in files:
            return os.path.join(root, target)
    # 兜底：空间↔横杠互换再试
    alt = alias.get(model_id, model_id).replace('-', ' ') + '.prefab'
    for root, dirs, files in os.walk(os.path.join(unity_root, 'Assets/Resources/Experiments')):
        if alt in files:
            return os.path.join(root, alt)
    return None


def update_catalog(cat, unity_root, models=None):
    """Update positions only, matching unique ModelIDs and the prefab Pins order."""
    selected = [entry for entry in cat if models is None or entry['ModelID'] in models]
    ids = [entry['ModelID'] for entry in selected]
    if len(ids) != len(set(ids)) or (models is not None and set(ids) != set(models)):
        raise ValueError('Requested ModelIDs must each match exactly one catalog entry')
    changed = 0
    for entry in selected:
        pins = entry.get('pins') or []
        if not pins:
            continue
        pf_path = find_prefab(entry['ModelID'], unity_root)
        if not pf_path:
            raise ValueError(f"Prefab not found: {entry['ModelID']}")
        pf = parse_prefab(pf_path)
        cc = next(mb for mb in pf['monobehaviours'].values()
                  if mb.get('ModelID') == entry['ModelID'])
        refs = cc.get('Pins') or []
        if len(refs) != len(pins):
            raise ValueError(f"Pin count differs: {entry['ModelID']}")
        for pin, ref in zip(pins, refs):
            mb = pf['monobehaviours'][ref['fileID']]
            go = pf['gameobjects'][mb['m_GameObject']['fileID']]
            if pin['name'] != safe_name(go['m_Name']):
                raise ValueError(f"Pin order differs: {entry['ModelID']} {pin['name']}")
            position = pin_position(pf, mb)
            if pin['position'] != position:
                changed += 1
            pin['position'] = position
    return changed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--unity-root', default=UNITY_ROOT)
    parser.add_argument('--catalog', default=CAT)
    parser.add_argument('--model', action='append', required=True,
                        help='ModelID to update (repeatable; only selected entries change)')
    parser.add_argument('--check', action='store_true', help='Check without writing')
    args = parser.parse_args()
    if not os.path.isdir(os.path.join(args.unity_root, 'Assets/Resources/Experiments')):
        parser.error('Unity prefabs not found; provide --unity-root')
    with open(args.catalog, encoding='utf-8') as f:
        cat = json.load(f)
    changed = update_catalog(cat, args.unity_root, args.model)
    if not args.check and changed:
        with open(args.catalog, 'w', encoding='utf-8') as f:
            json.dump(cat, f, ensure_ascii=False, indent=1)
    print(f'Changed pin positions: {changed}')
    if args.check and changed:
        sys.exit(1)


if __name__ == '__main__':
    main()
