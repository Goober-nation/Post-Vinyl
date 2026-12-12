"""Provider fallback and configuration survive a database reopen."""

from pathlib import Path

from app.services.download_providers import DownloadProviders, ProviderSettings
from app.services.encryption import SecretBox, generate_key
from app.services.provider_queue import ProviderQueue
from app.services.requests import RequestService
from app.services.sources import SourcePreferences
from app.stores.database import Database
from app.stores.download_providers import DownloadProvidersStore
from app.stores.requests import RequestsStore
from app.stores.users import UsersStore


def test_provider_order_and_attempts_survive_restart(tmp_path: Path) -> None:
    db = Database(tmp_path / "pv.db")
    db.migrate()
    box = SecretBox(generate_key())
    providers = DownloadProviders(db, box, soulseek_default=True)
    order = [
        ProviderSettings("extension-one", config={"token": "test-secret"}),
        ProviderSettings("slskd"),
        ProviderSettings("extension-two", config={}),
    ]
    providers.save(order)
    requests = RequestsStore()
    with db.transaction(write=True) as conn:
        user = UsersStore().upsert_on_login(conn, "alice", "e", False, 0)
        request = requests.create(conn, user.id, "catalog", 0)
        requests.set_track_state(conn, request.id, "searching")
        assert "test-secret" not in str(DownloadProvidersStore().ordered(conn))

    db = Database(db.path)
    providers = DownloadProviders(db, box, soulseek_default=True)
    prefs = SourcePreferences(
        db, {"download": ()}, download_providers=providers.enabled_ids
    )
    queue = ProviderQueue(providers, prefs)
    prefs.set_for_user(user.id, "download", ["extension-two", "slskd"], ["slskd"])
    assert queue.enabled(user.id) == ["extension-two", "extension-one"]
    prefs.set_for_user(user.id, "download", [], [])
    assert providers.get() == order
    with db.transaction(write=True) as conn:
        assert queue.candidates(conn, request.id, user.id) == [
            "extension-one",
            "slskd",
            "extension-two",
        ]
        assert queue.failed(conn, request.id, "extension-one", "searching", "notFound")

    for provider, remaining, outcome in [
        ("slskd", ["slskd", "extension-two"], "notDownloaded"),
        ("extension-two", ["extension-two"], "notFound"),
    ]:
        with db.transaction(write=True) as conn:
            assert queue.candidates(conn, request.id, user.id) == remaining
            assert requests.set_track_state(
                conn, request.id, "searching", expected="requested"
            )
            assert queue.failed(conn, request.id, provider, "searching", outcome)
    with db.transaction() as conn:
        current = requests.get(conn, request.id)
        assert current is not None
        assert current.track_state == "notDownloaded"
    RequestService(db).re_request(user.id, request.id)
    with db.transaction() as conn:
        assert queue.candidates(conn, request.id, user.id) == [
            "extension-one",
            "slskd",
            "extension-two",
        ]


def test_temporary_failure_waits_while_next_provider_is_tried(tmp_path: Path) -> None:
    db = Database(tmp_path / "pv.db")
    db.migrate()
    providers = DownloadProviders(db, SecretBox(generate_key()), soulseek_default=True)
    providers.save([ProviderSettings("slskd"), ProviderSettings("extension")])
    queue = ProviderQueue(
        providers, SourcePreferences(db, {}, download_providers=providers.enabled_ids)
    )
    requests = RequestsStore()
    with db.transaction(write=True) as conn:
        user = UsersStore().upsert_on_login(conn, "alice", "e", False, 0)
        request = requests.create(conn, user.id, "catalog", 0)
        requests.set_track_state(conn, request.id, "searching")
        assert queue.failed(
            conn, request.id, "slskd", "searching", "notFound", temporary=True
        )
        assert queue.candidates(conn, request.id, user.id) == ["extension"]
        requests.set_track_state(conn, request.id, "searching")
        assert queue.failed(conn, request.id, "extension", "searching", "notFound")
        current = requests.get(conn, request.id)
        assert current is not None
        assert current.track_state == "requested"
        assert not queue.candidates(conn, request.id, user.id)
