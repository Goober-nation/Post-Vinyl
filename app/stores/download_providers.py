"""Installation-wide ordering and encrypted configuration of download providers."""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass


@dataclass(frozen=True)
class DownloadProvider:
    id: str
    enabled: bool
    settings_encrypted: str | None = None


class DownloadProvidersStore:
    def ordered(self, conn: sqlite3.Connection) -> list[DownloadProvider]:
        rows = conn.execute(
            "SELECT id, enabled, settings_encrypted FROM download_providers ORDER BY position"
        )
        return [
            DownloadProvider(row["id"], bool(row["enabled"]), row["settings_encrypted"])
            for row in rows
        ]

    def replace(
        self, conn: sqlite3.Connection, providers: list[DownloadProvider]
    ) -> None:
        conn.execute("DELETE FROM download_providers")
        conn.executemany(
            """INSERT INTO download_providers (id, position, enabled, settings_encrypted)
               VALUES (?, ?, ?, ?)""",
            [
                (provider.id, position, provider.enabled, provider.settings_encrypted)
                for position, provider in enumerate(providers)
            ],
        )


class ProviderAttemptsStore:
    def attempts(
        self, conn: sqlite3.Connection, request_id: int
    ) -> dict[str, tuple[str, int | None]]:
        rows = conn.execute(
            "SELECT provider_id, outcome, retry_at FROM download_provider_attempts WHERE request_id = ?",
            (request_id,),
        )
        return {row["provider_id"]: (row["outcome"], row["retry_at"]) for row in rows}

    def record(
        self,
        conn: sqlite3.Connection,
        request_id: int,
        provider_id: str,
        outcome: str,
        retry_at: int | None,
    ) -> None:
        conn.execute(
            """INSERT INTO download_provider_attempts VALUES (?, ?, ?, ?)
               ON CONFLICT (request_id, provider_id) DO UPDATE
               SET outcome = excluded.outcome, retry_at = excluded.retry_at""",
            (request_id, provider_id, outcome, retry_at),
        )

    def clear(self, conn: sqlite3.Connection, request_id: int) -> None:
        conn.execute(
            "DELETE FROM download_provider_attempts WHERE request_id = ?", (request_id,)
        )
