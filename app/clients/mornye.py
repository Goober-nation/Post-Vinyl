"""Run an installed JavaScript or Python extension through Mornye's provider runtime."""

from __future__ import annotations

import asyncio
import importlib
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class Track:
    title: str
    artist: str
    album: str
    duration_ms: int


@dataclass(frozen=True)
class ExtensionResult:
    path: Path | None = None
    temporary: bool = False


class MornyeClientBase(ABC):
    @abstractmethod
    def download(
        self,
        extension: str,
        config: dict[str, str | int | float | bool | None],
        track: Track,
        directory: Path,
    ) -> ExtensionResult: ...


class MornyeClient(MornyeClientBase):
    def __init__(self, extensions: Path) -> None:
        self._extensions = extensions

    def download(
        self,
        extension: str,
        config: dict[str, str | int | float | bool | None],
        track: Track,
        directory: Path,
    ) -> ExtensionResult:
        manager_module = importlib.import_module("mornye.extensions.manager")
        manager = manager_module.ExtensionManager(
            ext_dir=self._extensions, auto_install_downloads=False
        )
        installed = manager.get_installed(extension)
        if installed is None or installed.name != extension:
            raise ValueError(f"Mornye extension {extension!r} is not installed")
        if installed.types and not installed.is_download_provider:
            raise ValueError(f"Mornye extension {extension!r} cannot download tracks")
        models = importlib.import_module("mornye.core.models")
        metadata = models.TrackMetadata(
            id="",
            title=track.title,
            artists=track.artist,
            album=track.album,
            album_artist="",
            duration_ms=track.duration_ms,
        )
        if installed.runtime == "python":
            result = asyncio.run(
                self._download_python(manager, installed, config, metadata, directory)
            )
        elif installed.runtime == "javascript":
            provider_module = importlib.import_module("mornye.extensions.provider")
            with provider_module.JSExtensionProvider(
                extension,
                settings=config,
                ext_dir=str(self._extensions),
            ) as provider:
                result = asyncio.run(
                    provider.download_track_async(metadata, str(directory))
                )
        else:
            raise ValueError(f"Unsupported Mornye runtime for {extension!r}")
        if not result.success:
            error = (result.error or "").lower()
            return ExtensionResult(
                temporary=error
                not in {"not found", "track not found", "no matching track"}
                and not error.startswith("track not available: not found")
            )
        path = Path(result.file_path).resolve(strict=True)
        if not path.is_relative_to(directory.resolve()) or not path.is_file():
            raise ValueError("Mornye returned a path outside the download directory")
        return ExtensionResult(path)

    async def _download_python(
        self,
        manager: Any,
        installed: Any,
        config: dict[str, str | int | float | bool | None],
        metadata: Any,
        directory: Path,
    ) -> Any:
        extension = installed.name
        module = importlib.import_module("mornye.extensions.python_provider")
        manager.preload_python_modules(only={extension})
        entry = module._load(installed)
        candidates = [
            cls
            for cls in vars(entry).values()
            if isinstance(cls, type)
            and issubclass(cls, module.BaseProvider)
            and cls is not module.BaseProvider
        ]
        if len(candidates) != 1:
            raise TypeError(
                f"Mornye extension {extension!r} must expose one BaseProvider"
            )
        settings = manager.load_settings(extension)
        settings.update(config)
        provider = candidates[0](**({"settings": settings} if settings else {}))
        try:
            adapted = await module._metadata_with_provider_hint(provider, metadata)
            return await provider.download_track_async(adapted, str(directory))
        finally:
            close = getattr(provider, "close", None)
            if callable(close):
                close()
