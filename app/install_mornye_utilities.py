"""Install the bundled Mornye runtime utilities into a new data directory."""

import importlib
import os
from pathlib import Path


def main() -> None:
    data = Path(os.environ["PV_DB_PATH"]).parent
    module = importlib.import_module("mornye.extensions.manager")
    manager = module.ExtensionManager(
        ext_dir=data / "mornye" / "extensions", auto_install_downloads=False
    )
    if manager.get_installed("utilities") is None:
        manager.install_from_file("/app/utilities.sflx")


if __name__ == "__main__":
    main()
