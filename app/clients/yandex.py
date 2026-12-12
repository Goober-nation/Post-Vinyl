"""Yandex search over HTTP and audio retrieval through the pinned ymd library."""

from __future__ import annotations

import importlib
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import requests

from app.clients.catalog import (
    Album,
    Artist,
    CatalogBusy,
    CatalogError,
    CatalogNotFound,
    CatalogSource,
)
from app.clients.catalog import Track as CatalogTrack
from app.clients.mornye import ExtensionResult, MornyeClientBase, Track
from app.core import matcher

_ROOT = "https://api.music.yandex.net"
_AVATARS = "avatars.yandex.net/get-music-content/"
_COVER_KEY = re.compile(r"[0-9]+/[A-Za-z0-9._-]{1,160}")
_MAX_COVER_BYTES = 2 * 1024 * 1024


def _cover_id(uri: object) -> str:
    if not isinstance(uri, str):
        return ""
    template = uri.removeprefix("https://").removeprefix("//")
    if not template.startswith(_AVATARS) or not template.endswith("/%%"):
        return ""
    key = template[len(_AVATARS) : -3]
    return key if _COVER_KEY.fullmatch(key) else ""


def _artist(raw: dict[str, Any]) -> Artist:
    return Artist(
        "yandex",
        str(raw["id"]),
        raw["name"],
        "",
        _cover_id((raw.get("cover") or {}).get("uri")),
    )


def _album(raw: dict[str, Any]) -> Album:
    return Album(
        "yandex",
        str(raw["id"]),
        raw["title"],
        ", ".join(a["name"] for a in raw.get("artists", [])),
        "Album",
        (),
        str(raw.get("year") or ""),
        cover_id=_cover_id(raw.get("coverUri")),
        track_count=raw.get("trackCount") or 0,
    )


def _track(raw: dict[str, Any]) -> CatalogTrack:
    artists = raw.get("artists") or []
    albums = raw.get("albums") or []
    return CatalogTrack(
        "yandex",
        str(raw["id"]),
        raw["title"],
        ", ".join(a["name"] for a in artists),
        tuple(str(a["id"]) for a in artists),
        raw["durationMs"] / 1000 if raw.get("durationMs") else None,
        (),
        raw.get("version") or "",
        cover_id=_cover_id(raw.get("coverUri"))
        or (_cover_id(albums[0].get("coverUri")) if albums else ""),
        album=albums[0]["title"] if albums else "",
    )


class YandexCatalog(CatalogSource):
    source = "yandex"

    def __init__(self, token: Callable[[], str] = lambda: "") -> None:
        self._token = token

    def _get(self, path: str, **params: str | int) -> Any:
        token = self._token()
        headers = {"Authorization": f"OAuth {token}"} if token else {}
        try:
            response = requests.get(
                f"{_ROOT}/{path}", params=params, headers=headers, timeout=15
            )
            if response.status_code == 404:
                raise CatalogNotFound("Yandex item was not found")
            if response.status_code == 429:
                raise CatalogBusy("Yandex request limit reached")
            response.raise_for_status()
            return response.json()["result"]
        except (requests.RequestException, ValueError, KeyError) as exc:
            raise CatalogError("Yandex Music request failed") from exc

    def cover(self, cover_id: str, size: int) -> bytes | None:
        if not _COVER_KEY.fullmatch(cover_id) or not 32 <= size <= 600:
            return None
        try:
            with requests.get(
                f"https://{_AVATARS}{cover_id}/{size}x{size}",
                timeout=10,
                allow_redirects=False,
                stream=True,
            ) as response:
                if response.status_code != 200:
                    return None
                data = bytearray()
                for chunk in response.iter_content(chunk_size=65536):
                    data.extend(chunk)
                    if len(data) > _MAX_COVER_BYTES:
                        return None
        except requests.RequestException:
            return None
        return (
            bytes(data)
            if data.startswith((b"\xff\xd8", b"\x89PNG\r\n\x1a\n"))
            else None
        )

    def ping(self) -> None:
        self._get("search", text="music", type="track", page=0)

    def _search(self, kind: str, query: str, limit: int) -> list[dict[str, Any]]:
        hits = self._get("search", text=query, type=kind, page=0)
        return (hits.get(f"{kind}s") or {}).get("results", [])[:limit]

    def search_tracks(
        self, title: str, artist: str | None = None, limit: int = 25
    ) -> list[CatalogTrack]:
        return [
            _track(t)
            for t in self._search("track", f"{artist or ''} {title}".strip(), limit)
        ]

    def search_artists(self, name: str, limit: int = 25) -> list[Artist]:
        return [_artist(a) for a in self._search("artist", name, limit)]

    def search_albums(
        self, title: str, artist: str | None = None, limit: int = 25
    ) -> list[Album]:
        return [
            _album(a)
            for a in self._search("album", f"{artist or ''} {title}".strip(), limit)
        ]

    def get_track(self, track_id: str) -> CatalogTrack:
        if not track_id.isdecimal():
            raise CatalogNotFound("Invalid Yandex track ID")
        tracks = self._get(f"tracks/{track_id}")
        if not tracks:
            raise CatalogNotFound("Yandex track was not found")
        return _track(tracks[0])

    def tracks_by_isrc(self, isrc: str) -> list[CatalogTrack]:
        return []

    def artist_albums(self, artist_id: str) -> list[Album]:
        if not artist_id.isdecimal():
            raise CatalogNotFound("Invalid Yandex artist ID")
        page = 0
        albums: list[Album] = []
        while True:
            result = self._get(
                f"artists/{artist_id}/direct-albums", page=page, pageSize=50
            )
            batch = result.get("albums") or []
            albums.extend(_album(album) for album in batch)
            if len(batch) < 50:
                return albums
            page += 1

    def edition_tracks(self, edition_id: str) -> list[CatalogTrack]:
        if not edition_id.isdecimal():
            raise CatalogNotFound("Invalid Yandex album ID")
        album = self._get(f"albums/{edition_id}/with-tracks")
        return [_track(track) for disc in album.get("volumes", []) for track in disc]


class YandexDownloader:
    def download(
        self,
        token: str,
        max_bitrate: int | None,
        track: Track,
        directory: Path,
    ) -> ExtensionResult:
        catalog = YandexCatalog(lambda: token)
        target = matcher.Song(
            track.title, track.artist, track.album, track.duration_ms / 1000 or None
        )
        candidate = next(
            (
                hit
                for hit in catalog.search_tracks(track.title, track.artist)
                if matcher.is_match(
                    f"{hit.artist}/{hit.album or 'Yandex'}/{hit.title} {hit.disambiguation}.mp3",
                    hit.duration_s,
                    target,
                )
            ),
            None,
        )
        if candidate is None:
            return ExtensionResult()
        sdk = importlib.import_module("yandex_music")
        client = sdk.Client(token or None)
        if not token:
            options = [
                item
                for item in client.tracks_download_info(candidate.id)
                if item.preview is False
                and item.codec in {"mp3", "aac", "flac"}
                and (max_bitrate is None or item.bitrate_in_kbps <= max_bitrate)
            ]
            if not options:
                return ExtensionResult()
            item = max(options, key=lambda item: item.bitrate_in_kbps)
            suffix = "m4a" if item.codec == "aac" else item.codec
            output = directory / f"track.{suffix}"
            item.download(str(output))
            return ExtensionResult(output.resolve())

        tracks = client.tracks(candidate.id)
        if not tracks:
            return ExtensionResult()
        ymd = importlib.import_module("ymd.api")
        errors = importlib.import_module("yandex_music.exceptions")
        options = []
        for tier in (
            ymd.ApiTrackQuality.LOSSLESS,
            ymd.ApiTrackQuality.NORMAL,
            ymd.ApiTrackQuality.LOW,
        ):
            try:
                info = ymd.get_download_info(tracks[0], tier)
            except (errors.BadRequestError, errors.NotFoundError):
                continue
            if max_bitrate is None or 0 < info.bitrate <= max_bitrate:
                options.append(info)
        if not options:
            return ExtensionResult()
        info = max(
            options,
            key=lambda info: (info.file_format.codec == ymd.Codec.FLAC, info.bitrate),
        )
        suffix = {
            ymd.Container.MP3: "mp3",
            ymd.Container.MP4: "m4a",
            ymd.Container.FLAC: "flac",
        }
        output = directory / f"track.{suffix[info.file_format.container]}"
        output.write_bytes(ymd.download_track(client, info))
        return ExtensionResult(output.resolve())


class ConfiguredDownloadClient(MornyeClientBase):
    def __init__(self, mornye: MornyeClientBase) -> None:
        self._mornye = mornye
        self._yandex = YandexDownloader()

    def download(
        self,
        extension: str,
        config: dict[str, str | int | float | bool | None],
        track: Track,
        directory: Path,
    ) -> ExtensionResult:
        if extension != "yandex":
            return self._mornye.download(extension, config, track, directory)
        token = config.get("token") or ""
        cap = config.get("max_bitrate_kbps")
        if not isinstance(token, str) or (
            cap is not None and (type(cap) is not int or cap <= 0)
        ):
            raise ValueError("Invalid Yandex Music token or maximum bitrate")
        return self._yandex.download(token.strip(), cap, track, directory)
