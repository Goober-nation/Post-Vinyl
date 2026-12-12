"""Persist provider outcomes alongside the request state transition."""

from __future__ import annotations

import sqlite3
import time

from app.core import states
from app.services.download_providers import DownloadProviders
from app.services.sources import SourcePreferences
from app.stores.download_providers import ProviderAttemptsStore
from app.stores.requests import RequestsStore


class ProviderQueue:
    def __init__(self, providers: DownloadProviders, prefs: SourcePreferences) -> None:
        self.providers = providers
        self._prefs = prefs
        self._requests = RequestsStore()
        self._attempts = ProviderAttemptsStore()

    def enabled(self, user_id: int) -> list[str]:
        return self._prefs.for_user(user_id, "download")

    def candidates(
        self, conn: sqlite3.Connection, request_id: int, user_id: int
    ) -> list[str]:
        attempts = self._attempts.attempts(conn, request_id)
        now = int(time.time())
        enabled = self.enabled(user_id)
        # Try previously untouched providers before retrying any temporary failures.
        ready = {
            provider
            for provider, (_, retry_at) in attempts.items()
            if retry_at is not None and retry_at <= now
        }
        return [p for p in enabled if p not in attempts] + [
            p for p in enabled if p in ready
        ]

    def failed(
        self,
        conn: sqlite3.Connection,
        request_id: int,
        provider: str,
        old: str,
        outcome: str,
        *,
        temporary: bool = False,
    ) -> bool:
        request = self._requests.get(conn, request_id)
        if request is None or request.track_state != old:
            return False
        new = outcome
        if request.source != "slskd":
            retry_at = int(time.time()) + 60 if temporary else None
            self._attempts.record(conn, request_id, provider, outcome, retry_at)
            attempts = self._attempts.attempts(conn, request_id)
            enabled = self.enabled(request.user_id)
            if any(p not in attempts or attempts[p][1] is not None for p in enabled):
                new = "requested"
            else:
                outcomes = {value[0] for value in attempts.values()}
                new = next(
                    state
                    for state in ("badDownload", "notDownloaded", "notFound")
                    if state in outcomes
                )
        return self._requests.set_track_state(
            conn, request_id, states.provider_outcome(old, new), expected=old
        )
