from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.clients.catalog import Track as CatalogTrack
from app.clients.mornye import Track
from app.clients.yandex import YandexCatalog, YandexDownloader


def test_anonymous_download_ignores_previews_and_caps_full_track_bitrate(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    hit = CatalogTrack("yandex", "42", "Song", "Artist", ("1",), 180, (), "")
    monkeypatch.setattr(YandexCatalog, "search_tracks", lambda *_: [hit])
    options = [
        SimpleNamespace(
            codec="mp3", bitrate_in_kbps=320, preview=True, download=Mock()
        ),
        SimpleNamespace(
            codec="mp3", bitrate_in_kbps=256, preview=False, download=Mock()
        ),
        SimpleNamespace(
            codec="aac", bitrate_in_kbps=192, preview=False, download=Mock()
        ),
    ]
    sdk = SimpleNamespace(
        Client=lambda _: SimpleNamespace(tracks_download_info=lambda _: options)
    )
    monkeypatch.setattr("app.clients.yandex.importlib.import_module", lambda _: sdk)
    downloader = YandexDownloader()
    song = Track("Song", "Artist", "", 180_000)

    assert downloader.download("", None, song, tmp_path).path == tmp_path / "track.mp3"
    options[1].download.assert_called_once_with(str(tmp_path / "track.mp3"))
    assert downloader.download("", 192, song, tmp_path).path == tmp_path / "track.m4a"
    options[2].download.assert_called_once_with(str(tmp_path / "track.m4a"))
    assert downloader.download("", 128, song, tmp_path).path is None
    options[0].download.assert_not_called()


def test_yandex_cover_restricts_requests_to_known_image_paths(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    get = Mock()
    monkeypatch.setattr("app.clients.yandex.requests.get", get)
    catalog = YandexCatalog()
    assert catalog.cover("https://example.com/image", 120) is None
    assert catalog.cover("123/../../elsewhere", 120) is None
    get.assert_not_called()
