"""Read the historical oracle source without moving its anchors to the cook overlay."""
from hashlib import sha256

COOK_MODULE = 'module_utils/connectome_cook.py'
HISTORICAL_COOK = '1b874d9dd55b529486b8029dd9814a6c0e2147e0'
OVERLAY_COOK = '33ca46392867c7ca0841786cadb522b561f87ab6'
COOK_FREEZE_SHA256 = '9fe0b847b07e46d7ea8e1591d50a54e845f9574e5bb2aa37e392c9f1e4c8c2c3'


def frozen_bytes(path, *, require_overlay=False):
    data = path.read_bytes()
    if path.parts[-2:] == ('module_utils', 'connectome_cook.py'):
        overlay = f"\nCOOK_COMMIT = '{OVERLAY_COOK}'\n".encode()
        original = f"\nCOOK_COMMIT = '{HISTORICAL_COOK}'\n".encode()
        # Only this exact, reviewed one-line replacement is reversible.
        if data.count(overlay) == 1:
            data = data.replace(overlay, original)
        elif require_overlay:
            raise ValueError('authorized cook pin missing from working overlay')
        if sha256(data).hexdigest() != COOK_FREEZE_SHA256:
            raise ValueError('source freeze mismatch: cook.py')
    return data


def frozen_text(path):
    return frozen_bytes(path).decode()


def restore_cook(oracle):
    """Restore the historical adapter in a caller-owned scratch oracle."""
    path = oracle / COOK_MODULE
    path.write_bytes(frozen_bytes(path))
