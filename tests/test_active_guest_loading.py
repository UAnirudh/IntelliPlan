"""The timer loads even when permission-gated media controls are absent."""

import shutil
import subprocess

import pytest


def test_guest_can_load_without_recording_controls():
    node = shutil.which('node')
    if not node:
        pytest.skip('Node is not installed')
    subprocess.run([node, 'tests/active_guest_loading.js'], check=True, timeout=15)
