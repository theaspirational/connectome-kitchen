"""Run the real assembler with synthetic Cook/Host pins and a stand-in Bun."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'qualification'))
import stage_inputs  # noqa: E402

stage_inputs.COOK = sys.argv.pop(1)
stage_inputs.HOST = sys.argv.pop(1)
# The fixture runtime is a shell wrapper for stand-in Cook, not an ELF Bun.
stage_inputs.check_bun = lambda *_: '1.4.4'
stage_inputs.main()
