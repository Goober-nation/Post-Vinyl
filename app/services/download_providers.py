"""Administrator-managed download priority and extension configuration."""

from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass

from app.services.encryption import SecretBox
from app.stores.database import Database
from app.stores.download_providers import DownloadProvider, DownloadProvidersStore


@dataclass(frozen=True)
class ProviderSettings:
    id: str
    enabled: bool = True
    config: dict[str, str | int | float | bool | None] | None = None


class DownloadProvidersBase(ABC):
    @abstractmethod
    def get(self) -> list[ProviderSettings]: ...

    @abstractmethod
    def save(self, providers: list[ProviderSettings]) -> None: ...

    @abstractmethod
    def reorder(self, order: list[str], off: list[str]) -> None: ...


class DownloadProviders(DownloadProvidersBase):
    def __init__(self, db: Database, box: SecretBox, soulseek_default: bool) -> None:
        self._db = db
        self._box = box
        self._soulseek_default = soulseek_default
        self._store = DownloadProvidersStore()

    def enabled_ids(self) -> tuple[str, ...]:
        with self._db.transaction() as conn:
            rows = self._store.ordered(conn)
        if not rows:
            return ("slskd",) if self._soulseek_default else ()
        return tuple(row.id for row in rows if row.enabled)

    def get(self) -> list[ProviderSettings]:
        with self._db.transaction() as conn:
            rows = self._store.ordered(conn)
        if not rows:
            return [ProviderSettings("slskd", self._soulseek_default)]
        return [
            ProviderSettings(
                row.id,
                row.enabled,
                json.loads(self._box.decrypt(row.settings_encrypted))
                if row.settings_encrypted is not None
                else None,
            )
            for row in rows
        ]

    def yandex_token(self) -> str:
        for provider in self.get():
            if provider.id == "yandex" and provider.config:
                token = provider.config.get("token")
                return token.strip() if isinstance(token, str) else ""
        return ""

    def save(self, providers: list[ProviderSettings]) -> None:
        ids = [provider.id for provider in providers]
        if "slskd" not in ids or len(ids) != len(set(ids)):
            raise ValueError("List Soulseek exactly once and use unique extension IDs.")
        rows = []
        for provider in providers:
            if provider.id == "slskd":
                if provider.config is not None:
                    raise ValueError(
                        "Configure Soulseek in the existing server settings."
                    )
                encrypted = None
            else:
                if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", provider.id):
                    raise ValueError("Invalid Mornye extension ID.")
                if provider.id == "yandex" and provider.config:
                    token = provider.config.get("token")
                    cap = provider.config.get("max_bitrate_kbps")
                    if token is not None and not isinstance(token, str):
                        raise ValueError("Yandex token must be text.")
                    if cap is not None and (type(cap) is not int or cap <= 0):
                        raise ValueError(
                            "Yandex maximum bitrate must be a positive integer or null."
                        )
                try:
                    config = json.dumps(provider.config or {}, allow_nan=False)
                except ValueError as exc:
                    raise ValueError("Invalid value in extension config.") from exc
                encrypted = self._box.encrypt(config)
            rows.append(DownloadProvider(provider.id, provider.enabled, encrypted))
        with self._db.transaction(write=True) as conn:
            self._store.replace(conn, rows)

    def reorder(self, order: list[str], off: list[str]) -> None:
        with self._db.transaction(write=True) as conn:
            rows = self._store.ordered(conn) or [
                DownloadProvider("slskd", self._soulseek_default)
            ]
            by_id = {row.id: row for row in rows}
            if (
                len(order) != len(by_id)
                or set(order) != set(by_id)
                or not set(off) <= set(order)
            ):
                raise ValueError(
                    "The provider list changed. Reload the settings and try again."
                )
            self._store.replace(
                conn,
                [
                    DownloadProvider(id, id not in off, by_id[id].settings_encrypted)
                    for id in order
                ],
            )
