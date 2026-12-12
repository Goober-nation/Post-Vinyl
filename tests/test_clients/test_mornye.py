"""Exercise the installed Mornye runtime with a local Python download provider."""

import json
import wave
from pathlib import Path

import pytest

from app.clients.mornye import MornyeClient, Track

PYTHON_PROVIDER = """
import wave
from pathlib import Path

from mornye.core.base import BaseProvider
from mornye.core.models import DownloadResult


class FixtureProvider(BaseProvider):
    name = "pv-python-fixture"

    def __init__(self, settings):
        super().__init__()
        self.settings = settings

    async def download_track_async(self, metadata, output_dir, **kwargs):
        assert metadata.title == "Tone"
        if not self.settings["found"]:
            return DownloadResult.fail(self.name, "Track not found")
        path = Path(output_dir) / "tone.wav"
        with wave.open(str(path), "wb") as audio:
            audio.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            audio.writeframes(b"\\x00\\x00" * int(self.settings["samples"]))
        return DownloadResult.ok(self.name, str(path), "wav")
"""


def test_mornye_python_provider_uses_saved_configuration(tmp_path: Path) -> None:
    pytest.importorskip("mornye")
    extensions = tmp_path / "extensions"
    extension = extensions / "pv-python-fixture"
    extension.mkdir(parents=True)
    (extension / "manifest.json").write_text(
        json.dumps(
            {
                "name": extension.name,
                "runtime": "python",
                "entryPoint": "provider.py",
                "type": ["download_provider"],
                "settings": [{"key": "found", "type": "boolean", "default": True}],
            }
        )
    )
    (extension / "provider.py").write_text(PYTHON_PROVIDER)
    output = tmp_path / "output"
    output.mkdir()
    client = MornyeClient(extensions)
    track = Track("Tone", "Fixture", "", 1000)
    result = client.download(extension.name, {"samples": 8000}, track, output)
    assert result.path == output / "tone.wav"
    with wave.open(str(result.path), "rb") as audio:
        assert audio.getnframes() == 8000
    miss = client.download(extension.name, {"found": False}, track, output)
    assert miss.path is None
    assert not miss.temporary
