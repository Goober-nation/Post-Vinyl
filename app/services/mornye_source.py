"""Queue Mornye jobs and hand finished files to the existing file pipeline."""

from __future__ import annotations

import logging
import shutil
import sqlite3
import tempfile
import threading
import time
from pathlib import Path
from queue import Queue

from app.clients.mornye import MornyeClientBase, Track
from app.core import states
from app.services.download_providers import ProviderSettings
from app.services.provider_queue import ProviderQueue
from app.stores.database import Database
from app.stores.downloads import Download, DownloadsStore
from app.stores.requests import Request, RequestsStore
from app.stores.songs import Song

log = logging.getLogger(__name__)


class MornyeSource:
    def __init__(
        self,
        db: Database,
        client: MornyeClientBase,
        queue: ProviderQueue,
        downloads: Path,
    ) -> None:
        self._db = db
        self._client = client
        self._providers = queue
        self._downloads_dir = downloads
        self._requests = RequestsStore()
        self._downloads = DownloadsStore()
        self._jobs: Queue[tuple[ProviderSettings, Request, Song, Download]] = Queue()
        self._lock = threading.Lock()
        self._worker: threading.Thread | None = None

    def start(self, provider_id: str, request: Request, song: Song) -> bool:
        provider = next(
            (
                p
                for p in self._providers.providers.get()
                if p.id == provider_id and p.enabled
            ),
            None,
        )
        if provider is None:
            return False
        with self._db.transaction(write=True) as conn:
            claimed = self._requests.set_track_state(
                conn,
                request.id,
                states.start_search(request.track_state),
                expected=request.track_state,
            )
            if not claimed:
                return False
            download = self._downloads.create(
                conn,
                request.id,
                "yandex" if provider.id == "yandex" else f"mornye:{provider.id}",
                int(time.time()),
            )
        with self._lock:
            if self._worker is None:
                self._worker = threading.Thread(
                    target=self._work, name="mornye", daemon=True
                )
                self._worker.start()
        self._jobs.put((provider, request, song, download))
        return True

    def _work(self) -> None:
        while True:
            provider, request, song, download = self._jobs.get()
            try:
                self._download(provider, request, song, download)
            except Exception:
                log.exception(
                    "Mornye download failed for request %s (%s)",
                    request.id,
                    provider.id,
                )
                try:
                    self._fail(provider, request, download, temporary=True)
                except Exception:
                    log.exception("Could not release Mornye request %s", request.id)
            finally:
                self._jobs.task_done()

    def _live(self, conn: sqlite3.Connection, download: Download) -> bool:
        current = self._downloads.get(conn, download.id)
        return current is not None and current.state in {"queued", "downloading"}

    def _fail(
        self,
        provider: ProviderSettings,
        request: Request,
        download: Download,
        *,
        temporary: bool,
    ) -> None:
        with self._db.transaction(write=True) as conn:
            if self._live(conn, download):
                self._downloads.set_state(conn, download.id, "failed")
                self._providers.failed(
                    conn,
                    request.id,
                    provider.id,
                    "searching",
                    "notFound",
                    temporary=temporary,
                )

    def _download(
        self,
        provider: ProviderSettings,
        request: Request,
        song: Song,
        download: Download,
    ) -> None:
        enabled = provider.id in self._providers.enabled(request.user_id)
        with self._db.transaction(write=True) as conn:
            if not self._live(conn, download):
                return
            current = self._requests.get(conn, request.id)
            if current is None or current.track_state != "searching":
                self._downloads.set_state(conn, download.id, "cancelled")
                return
            if not enabled:
                self._downloads.set_state(conn, download.id, "cancelled")
                self._requests.set_track_state(
                    conn,
                    request.id,
                    states.release("searching"),
                    expected="searching",
                )
                return
            self._downloads.set_state(conn, download.id, "downloading")
        directory = Path(tempfile.mkdtemp(prefix="mornye-", dir=self._downloads_dir))
        committed = False
        try:
            result = self._client.download(
                provider.id,
                provider.config or {},
                Track(
                    song.title,
                    song.artist_name,
                    song.album_title or "",
                    (song.duration_s or 0) * 1000,
                ),
                directory,
            )
            if result.path is None:
                self._fail(provider, request, download, temporary=result.temporary)
                return
            location = result.path.relative_to(self._downloads_dir.resolve()).as_posix()
            with self._db.transaction(write=True) as conn:
                if not self._live(conn, download):
                    return
                if not self._requests.set_track_state(
                    conn,
                    request.id,
                    states.search_done("searching", found=True),
                    expected="searching",
                ):
                    self._downloads.set_state(conn, download.id, "cancelled")
                    return
                self._requests.set_track_state(
                    conn, request.id, states.start_download("found")
                )
                self._requests.set_track_state(
                    conn, request.id, states.download_done("midDownload")
                )
                self._downloads.complete(conn, download.id, location, int(time.time()))
            committed = True
        finally:
            if not committed:
                shutil.rmtree(directory)
