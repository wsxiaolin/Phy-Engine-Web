#!/usr/bin/env python3
"""Lightweight pin endpoint and catalog fixup regression tests (no Unity needed)."""
import copy
import json
import math
from pathlib import Path
import unittest
from unittest.mock import patch

from fix_pins import pin_position, transform_point, update_catalog

ROOT = Path(__file__).resolve().parents[1]


def transform(go, parent=0, position=(0, 0, 0), scale=(1, 1, 1), rotation=(0, 0, 0, 1)):
    return {
        'm_GameObject': {'fileID': go}, 'm_Father': {'fileID': parent},
        'm_LocalPosition': dict(zip('xyz', position)),
        'm_LocalScale': dict(zip('xyz', scale)),
        'm_LocalRotation': dict(zip('xyzw', rotation)),
    }


class PinTests(unittest.TestCase):
    def setUp(self):
        # Center (1,0,0) -> pin (1,4,0) -> parent (6,17,0) -> root (-3,-13,0).
        self.transforms = {
            1: transform(10, position=(3, 4, 0), rotation=(0, 0, 1, 0)),
            2: transform(20, 1, position=(4, 5, 0), scale=(2, 3, 1)),
            3: transform(30, 2, position=(1, 2, 0), scale=(2, 4, 1),
                         rotation=(0, 0, math.sqrt(0.5), math.sqrt(0.5))),
        }
        self.pin = {'m_GameObject': {'fileID': 30}, 'WirePosition': {'fileID': 0}}
        self.pf = {
            'transforms': self.transforms,
            'go_comps': {30: [(65, 65, {'m_Center': {'x': 1, 'y': 0, 'z': 0}})]},
            'gameobjects': {30: {'m_Name': 'Pin 1'}},
            'monobehaviours': {100: {'ModelID': 'Test', 'Pins': [{'fileID': 101}]}, 101: self.pin},
        }

    def test_collider_center_uses_own_and_ancestor_trs(self):
        self.assertEqual(pin_position(self.pf, self.pin), [3, -13, 0])
        self.assertEqual(pin_position(self.pf, self.pin, mirror=False), [-3, -13, 0])
        self.assertEqual(transform_point(self.transforms, self.transforms[3], (0, 0, 0)), [-3, -7, 0])

    def test_component_root_initial_trs_is_excluded_when_cc_identifies_it(self):
        pf = copy.deepcopy(self.pf)
        pf['monobehaviours'][100]['m_GameObject'] = {'fileID': 10}
        self.assertEqual(pin_position(pf, pf['monobehaviours'][101]), [-6, 17, 0])
        self.assertEqual(pin_position(pf, pf['monobehaviours'][101], mirror=False), [6, 17, 0])

    def test_explicit_wire_position_wins_over_collider(self):
        self.transforms[4] = transform(40, 3, position=(0, 1, 0), scale=(100, 100, 100))
        self.pin['WirePosition']['fileID'] = 4
        self.assertEqual(pin_position(self.pf, self.pin), [-5, -7, 0])

    def test_fixup_preserves_other_fields_and_entries(self):
        cat = [{'ModelID': 'Other', 'pins': []}, {
            'ModelID': 'Test', 'FriendlyName': 'Keep me',
            'pins': [{'name': 'Pin 1', 'position': [0, 0, 0], 'isPositive': True}],
        }]
        before = copy.deepcopy(cat)
        with patch('fix_pins.find_prefab', return_value='fixture.prefab'), patch('fix_pins.parse_prefab', return_value=self.pf):
            self.assertEqual(update_catalog(cat, 'unused', ['Test']), 1)
            self.assertEqual(update_catalog(cat, 'unused', ['Test']), 0)
        before[1]['pins'][0]['position'] = [3, -13, 0]
        self.assertEqual(cat, before)

    def test_missing_or_duplicate_model_ids_fail(self):
        with self.assertRaises(ValueError):
            update_catalog([], 'unused', ['Test'])
        with self.assertRaises(ValueError):
            update_catalog([{'ModelID': 'Test'}] * 2, 'unused', ['Test'])

    def test_pin_order_mismatch_fails(self):
        cat = [{'ModelID': 'Test', 'pins': [{'name': 'Pin 2', 'position': [0, 0, 0]}]}]
        with patch('fix_pins.find_prefab', return_value='fixture.prefab'), patch('fix_pins.parse_prefab', return_value=self.pf):
            with self.assertRaisesRegex(ValueError, 'Pin order differs'):
                update_catalog(cat, 'unused', ['Test'])

    def test_checked_in_anchors_match_four_component_static_reference(self):
        expected = {
            'Relay Component': [
                [-0.06, 0.033241, -0.025], [-0.0, 0.063372, 0.0],
                [-0.06, 0.033241, 0.025], [0.06, 0.033372, -0.025],
                [0.06, 0.033372, 0.025],
            ],
            'Resistance Law': [
                [-0.14, 0.043986, 0.0472], [-0.14, 0.043986, 0.0151],
                [-0.14, 0.043986, -0.0199], [-0.14, 0.043986, -0.0522],
                [0.14, 0.044156, 0.0472], [0.14, 0.044156, 0.0151],
                [0.14, 0.044156, -0.0199], [0.14, 0.044156, -0.0522],
            ],
            'Solenoid': [
                [-0.028563, 0.208726, 0.011968], [0.034633, 0.208726, 0.012702],
                [-0.062013, 0.208726, 0.012418], [0.063283, 0.208726, 0.013302],
            ],
            'Multimeter': [
                [0.08394, 0.037421, 0.091], [0.08394, 0.037421, 0.117],
            ],
        }
        cat = json.loads((ROOT / 'build/assets/catalog.json').read_text())
        for model, positions in expected.items():
            entries = [entry for entry in cat if entry['ModelID'] == model]
            self.assertEqual(len(entries), 1)
            self.assertEqual([pin['position'] for pin in entries[0]['pins']], positions)

    def test_checked_in_anchors_match_prefab_reference(self):
        # Physics-Lab 3458f89dce9e, CircuitComponent.OnPoolCreating/TransformPoint.
        expected = {
            'Slide Rheostat': [[-0.085608, 0.035132, 0.020632], [0.082509, 0.035132, 0.020632],
                               [-0.112748, 0.066256, -0.006361], [0.112748, 0.066256, -0.006360]],
            'Student Source': [[-0.112166, 0.021632, 0.079352], [-0.070670, 0.022132, 0.079352],
                               [0.015234, 0.021632, 0.079352], [0.065634, 0.021632, 0.079352]],
        }
        cat = json.loads((ROOT / 'build/assets/catalog.json').read_text())
        for model, positions in expected.items():
            entries = [entry for entry in cat if entry['ModelID'] == model]
            self.assertEqual(len(entries), 1)
            pins = entries[0]['pins']
            self.assertEqual([p['name'] for p in pins], ['Pin 1', 'Pin 2', 'Pin 3', 'Pin 4'])
            self.assertEqual([p['position'] for p in pins], positions)
            self.assertEqual(len({tuple(p['position']) for p in pins}), 4)


if __name__ == '__main__':
    unittest.main()
